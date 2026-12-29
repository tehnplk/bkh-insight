// รัน: node --test src/app/api/fund/ar-sync/sync.test.mjs
// เรียก runSync/runCaseSync/recomputeLedger และ route จริงผ่าน src/lib/db.ts กับ pg-pool ตัวจริง (client และ server จำลอง ไม่ต่อฐานข้อมูล):
// his กรองตามเงื่อนไขใน SQL ที่ส่งไปจริง, insight เก็บแถว ar_ledger ในหน่วยความจำ (ROLLBACK ตัดแถวที่ลงใน transaction นั้น)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, mock, test } from "node:test";
import { reset, server } from "../../../../lib/fake-pg.mjs";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  pg: new URL("../../../../lib/fake-pg.mjs", import.meta.url).href,
  "mysql2/promise": stub("export default { createPool: () => ({ on() {}, query: async (sql, params) => [await globalThis.fake.his(sql, params)] }) };"),
  // fake.noQueue = แอปรุ่นเก่าที่ยังไม่มีคิว (ใช้แทรกระหว่างงานที่อยู่ในคิว)
  "@/lib/db": stub(`import * as db from "${new URL("../../../../lib/db.ts", import.meta.url).href}";
    export const { hisQuery, insightQuery, insightTransaction, InsightBusyError, InsightJobError } = db;
    export const insightExclusive = (key, ms, fn) => (globalThis.fake.noQueue ? fn({ query: insightQuery, transaction: insightTransaction }) : db.insightExclusive(key, ms, fn));`),
  "@/auth": stub("export const auth = async () => globalThis.fake.session;"),
  "@/lib/thai-date": stub("export const todayIso = () => globalThis.fake.today, formatThaiDate = (s) => s;"),
  "../ar-trial-balance/trial-balance": stub("export const closedThrough = async () => globalThis.fake.closed ?? null;"),
  "../_lib/fund": stub(`export const badRequest = (error) => Response.json({ error }, { status: 400 }), unauthorized = () => Response.json({}, { status: 401 });
    export const isAuthed = async () => !!globalThis.fake.session, round2 = Number;`),
  "@/app/api/fund/ar-sync/sync": new URL("./sync.ts", import.meta.url).href,
  "@/app/api/admin/ar-funds/rules": new URL("../../admin/ar-funds/rules.ts", import.meta.url).href,
  "@/lib/ar-case-access": new URL("../../../../lib/ar-case-access.ts", import.meta.url).href,
  "@/app/api/fund/_lib/fund": stub('export const inList = (e, n) => `${e} IN (${Array(n).fill("?")})`; export const loadLookups = async () => ({});'),
  // เหมือน loadSubfunds จริง: OP ที่ส่ง range และเกิน 1,000 key อ่านตามวัน จึงไม่เห็นรายการที่ลงวันนอกช่วง (fake.late)
  "@/app/api/fund/_lib/subfund": stub(`export const loadSubfunds = async (side, ans, _lk, opts) => {
    globalThis.fake.onSubfund?.(side, ans, opts);
    const byDate = side === "OP" && opts?.range && ans.length > 1000;
    return new Map(ans.flatMap((an) => {
      const funds = [...(globalThis.fake.funds[an] ?? []), ...(byDate ? [] : globalThis.fake.late?.[an] ?? [])];
      return globalThis.fake.funds[an] || funds.length ? [[an, funds]] : [];
    }));
  }, latestRep = async (side, keys) => new Map(keys.flatMap((k) => (globalThis.fake.rep?.[k] ? [[k, globalThis.fake.rep[k]]] : [])));`),
  // byChunks: visit ที่ admit (ADMITTED_SQL) จาก fake.admitted ; SQL อื่น (ค้างชำระ) ส่งเข้า his จำลองทีละ 1,000 เหมือนตัวจริง
  "@/app/api/admin/ar-funds/sql": stub(`export const byChunks = async (vns, sql, tail = []) => {
    if (sql(1).includes("FROM ovst WHERE")) return (globalThis.fake.admitted ?? []).filter((vn) => vns.includes(vn)).map((vn) => ({ vn }));
    const out = [];
    for (let i = 0; i < vns.length; i += 1000) out.push(...(await globalThis.fake.his(sql(vns.slice(i, i + 1000).length), [...vns.slice(i, i + 1000), ...tail])));
    return out;
  }, loadFundRules = async () => globalThis.fake.fundRules ?? [], REP_SQL = "REP_SQL";`),
};
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: STUBS[spec], shortCircuit: true };
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
for (const db of ["HIS", "INSIGHT"]) for (const k of ["HOST", "PORT", "USER", "PASSWORD", "DATABASE"]) process.env[`${db}_${k}`] = "1";
const { InsightBusyError } = await import("../../../../lib/db.ts");
const { ADJUST_ADVICE, IPD_LOCK_FROM, SETTLED_SYNC, addDays, caseOutcome, ipdDue, planRecompute, toCents } = await import("./ledger.ts");
const { CANCEL_TOUCHED_SQL, CaseSettledError, HELD_RUNS_SQL, LOG_COLS, loadRules, recomputeLedger, runCaseSync, runSync } = await import("./sync.ts");
const { isCutDebt } = await import("../ar-settle/settle.ts");
const { POST: SYNC } = await import("./route.ts");
const { POST: CASE_SYNC } = await import("./case/route.ts");
const { POST: RECOMPUTE } = await import("../../admin/ar-accounts/recompute/route.ts");
const { GET: LEDGER } = await import("../ar-ledger/route.ts");
const { POST: ISSUE } = await import("../ar-dunning/issue/route.ts");
console.error = () => {}; // route/sync บันทึก error ที่เทสต์ตั้งใจให้เกิด
const unhandled = [];
for (const name of ["unhandledRejection", "uncaughtException"]) process.on(name, (e) => unhandled.push(e));

// SQL ที่ prove-query ผ่านแล้ว (1 ธ.ค. 2569) ต่างกันแค่เงื่อนไขช่วงของแต่ละแบบ
const PROVEN = (where) => `SELECT i.an, i.dchdate,
       s.pttype AS pttype,
       ta.hipdata_code, ta.pttype_eclaim_id,
       s.uc_money, i.finance_lock,
       ip.hospmain, hc.chwpart AS hospmain_chwpart, hc.hospital_type_id AS hospmain_type
FROM ipt i
JOIN an_stat s ON s.an = i.an
LEFT JOIN pttype ta ON ta.pttype = s.pttype
LEFT JOIN ipt_pttype ip ON ip.ipt_pttype_id = (
  SELECT p2.ipt_pttype_id FROM ipt_pttype p2 WHERE p2.an = i.an
  ORDER BY (p2.pttype = s.pttype) DESC, p2.ipt_pttype_id LIMIT 1)
LEFT JOIN hospcode hc ON hc.hospcode = NULLIF(ip.hospmain, '')
WHERE ${where}
  AND (i.finance_lock = 'Y' OR i.dchdate < '2026-10-01')
ORDER BY i.dchdate, i.an`;
const RANGE = PROVEN("i.dchdate BETWEEN ? AND ?"), CASE = PROVEN("i.an = ? AND i.dchdate >= ?");
const list = (n) => PROVEN(`i.an IN (${Array(n).fill("?").join(", ")})`);

const AN = "690000001", CR = `${AN}:CR`, LENS = `${AN}:LENS`;
const MAIN = "1102050101.202", SUB = "1102050101.217";
const admit = (an, dchdate, finance_lock, o = {}) => ({ an, dchdate, finance_lock, pttype: "89", hipdata_code: "UCS", uc_money: "18512.00", hospmain: null, hospmain_chwpart: null, hospmain_type: null, ...o });
const SPLIT = [{ code: "CARREF", amount: 500 }, { code: "LENS", amount: 2800 }];
/** แถวตัดหนี้จาก STM ของ ref */
const settle = (ref, amount) => ({ source: "stm", kind: "settle", ref, an: AN, patient_type: "IP", amount });

let db;
afterEach(async () => {
  mock.timers.reset();
  await flush();
  assert.deepEqual(unhandled.splice(0), []);
});
beforeEach(() => {
  delete globalThis.__insightPool;
  reset({
    run: (sql, params, client) => globalThis.fake.insight(sql, params, client),
    onQuery: async (sql, client) => {
      if (sql.includes("pg_advisory_xact_lock")) await globalThis.fake.beforeLock?.(client);
      await globalThis.fake.onQuery?.(sql, client);
    },
    onLock: (_key, client) => { client.mark = db.ledger.length; },
    onRollback: (client) => { db.ledger.length = client.mark; },
  });
  db = {
    ipt: [], ledger: [], his: [], logs: [],
    rules: [
      { right_code: "UCS", patient_type: "IP", loc: "any", account_code: MAIN, cap: null, debt_pct: null },
      { right_code: "SSS", patient_type: "IP", loc: "any", account_code: "1102050101.302", cap: null, debt_pct: "55.00" },
    ],
  };
  const cents = (rows) => rows.reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0) / 100;
  globalThis.fake = {
    today: "2026-12-01",
    session: { user: { name: "test", role: "admin" } },
    funds: {},
    late: {},
    his: async (sql, params = []) => {
      if (/FROM (vn_stat v|an_stat a|rcpt_print r|rcpt_abort ab)\n/.test(sql)) return paHis(sql, params);
      if (sql.includes("JOIN rcpt_print r ON r.vn = d.vn")) return agencyHis(sql, params);
      if (sql.includes("FROM rcpt_debt_cancel c")) {
        const rows = (db.cancels ?? []).filter((c) => (params.length === 1 ? c.vn === params[0] : c.cancel_datetime >= params[0] && c.cancel_datetime < params[1]));
        await fake.afterOpd?.("cancel", params);
        return rows;
      }
      if (sql.includes("FROM rcpt_debt d")) {
        const kind = sql.includes("d.vn = ? AND d.debt_date >= ?") ? "case" : sql.includes("d.vn IN (") ? "vns" : "range";
        // query ตาม VN ต้องต่างจาก query ช่วงแค่ตัวเลือก
        if (kind === "range") db.opdSql = sql;
        if (kind === "vns") {
          assert.equal(sql, (db.opdSql ?? sql).replace("d.debt_date BETWEEN ? AND ?", `d.vn IN (${Array(params.length - 1).fill("?").join(", ")}) AND d.debt_date >= ?`));
          assert.ok(params.length - 1 <= 500 && params.at(-1) === "2025-10-01");
          (db.vnChunks ??= []).push(params.length - 1);
        }
        const vns = new Set(params.slice(0, -1));
        const rows = (db.opd ?? []).filter((d) => d.status !== "ABORT" && (kind === "range" ? d.debt_date >= params[0] && d.debt_date <= params[1] : vns.has(d.vn) && d.debt_date >= params.at(-1))).map((d) => ({ ...d }));
        await fake.afterOpd?.(kind, params);
        return rows;
      }
      if (sql.includes("FROM hospcode WHERE")) return (db.hospcode ?? []).filter((h) => params.includes(h.hospcode));
      if (!sql.includes("FROM ipt i")) return [];
      db.his.push([sql, params]);
      const picked =
        sql === RANGE ? db.ipt.filter((r) => r.dchdate && r.dchdate >= params[0] && r.dchdate <= params[1])
        : sql === CASE ? db.ipt.filter((r) => r.an === params[0] && r.dchdate && r.dchdate >= params[1])
        : sql === list(params.length) ? db.ipt.filter((r) => params.includes(r.an))
        : assert.fail(`SQL ไม่ตรงที่ prove: ${sql}`);
      const rows = picked.filter((r) => r.finance_lock === "Y" || (r.dchdate && r.dchdate < "2026-10-01"));
      await globalThis.fake.afterHis?.(sql, params);
      return rows;
    },
    insight: async (sql, params = []) => {
      if (sql.includes("FROM ar_right_pttype")) return [{ pttype: "89", right_code: "UCS" }, { pttype: "26", right_code: "FREE" }, { pttype: "S1", right_code: "SSS" }, ...(db.agency ?? [])];
      if (sql.includes("FROM ar_right")) return db.rights ?? [{ code: "UCS", main_hcode: null, books_ar: true }, { code: "FREE", main_hcode: null, books_ar: false }, { code: "SSS", main_hcode: null, books_ar: true }];
      if (sql.includes("FROM ar_account_rule")) return db.rules;
      if (sql.startsWith("INSERT INTO ar_sync_log")) return [{ id: String(db.logs.push({ mode: params.length === 4 ? params[0] : "case", params })) }];
      if (sql.startsWith("UPDATE ar_sync_log")) {
        const log = db.logs[params[0] - 1];
        log.stored = JSON.parse(params[1]);
        const { held = null, ...counts } = log.stored;
        return [Object.assign(log, { id: params[0], counts, held, error: params[2] ?? null, started_at: "2026-12-01 01:00" })];
      }
      if (sql === "SELECT ref, vn FROM ar_ledger WHERE source = 'rcpt_debt' AND kind = 'set' AND vn = ANY($1::varchar[])") {
        const vns = new Set(params[0]);
        (db.vnRefs ??= []).push(vns.size);
        return db.ledger.filter((l) => l.source === "rcpt_debt" && l.kind === "set" && vns.has(l.vn)).map(({ ref, vn }) => ({ ref, vn }));
      }
      if (sql.startsWith("SELECT kind, ref, amount, rcpno, COALESCE(orig_entry_date"))
        return db.ledger.filter((l) => (l.source === "arrears" && l.kind === "settle" && (params[0].includes(l.ref) || params[1].includes(l.rcpno)))
          || (l.source === "rcpt_debt" && l.kind === "cancel" && params[0].includes(l.ref)));
      if (sql.startsWith("SELECT vn FROM ar_ledger WHERE source = 'rcpt_debt'"))
        return [...Map.groupBy(db.ledger.filter((l) => l.source === "rcpt_debt" && params[0].includes(l.vn) && params[1].includes(l.pttype)), (l) => l.vn)].filter(([, rows]) => cents(rows)).map(([vn]) => ({ vn }));
      if (sql.includes("WHERE source = 'arrears' AND ref IN")) {
        const [refs, rcpnos, pt, from, to] = params;
        const hit = new Set(db.ledger.filter((l) => l.source === "arrears" && (refs.includes(l.ref) || rcpnos.includes(l.rcpno)
          || (l.kind === "set" && l.patient_type === pt && l.ref_date >= from && l.ref_date <= to))).map((l) => l.ref));
        return db.ledger.filter((l) => l.source === "arrears" && hit.has(l.ref));
      }
      if (sql.startsWith("SELECT s.patient_type, s.ref FROM ar_ledger s")) {
        const of = (s) => db.ledger.filter((l) => l.source === "arrears" && l.patient_type === s.patient_type && l.ref === s.ref);
        return db.ledger.filter((l) => l.source === "arrears" && l.kind === "set" && l.ref.startsWith("PA-") && l.ref_date < params[l.patient_type === "OP" ? 0 : 1] && cents(of(l)))
          .map(({ patient_type, ref }) => ({ patient_type, ref }));
      }
      if (sql === HELD_RUNS_SQL) return db.heldRuns ?? [];
      if (sql === "REP_SQL") return (db.repSql ??= []).push(params) && (fake.repRows ?? []);
      if (sql === CANCEL_TOUCHED_SQL && db.cancelTouchedError) throw new Error("invalid input syntax for type integer");
      if (sql === CANCEL_TOUCHED_SQL) return [{ n: db.logs.reduce((n, l) => n + (l.stored?.opd_cancel_touched ?? 0), 0), found_at: null }];
      if (sql.startsWith("UPDATE ar_ledger l SET")) {
        for (const { patient_type, ref, ...set } of JSON.parse(params[0]))
          for (const l of db.ledger) if (l.patient_type === patient_type && l.ref === ref) Object.assign(l, set);
        return [];
      }
      if (sql.startsWith("INSERT INTO ar_ledger")) {
        fake.onInsert?.(params[0]);
        const added = JSON.parse(params[0]).filter((e) => (e.kind !== "set" || !db.ledger.some((l) => l.kind === "set" && l.ref === e.ref))
          && (!e.rcpno || !db.ledger.some((l) => l.rcpno === e.rcpno && Number(l.amount) > 0 === Number(e.amount) > 0))); // ar_ledger_rcpno_uq
        db.ledger.push(...added);
        return added;
      }
      const byRef = /LATERAL|GROUP BY s\.id/.test(sql) ? Map.groupBy(db.ledger, (l) => l.ref) : null;
      const state = (s) => {
        const own = byRef.get(s.ref);
        const mine = own.filter((l) => l.source === s.source);
        return {
          ...s, set_date: s.entry_date, cancelled: own.some((l) => l.kind === "cancel"), balance: cents(mine.filter((l) => l.kind !== "diff")), diff: cents(mine.filter((l) => l.kind === "diff")),
          settled: own.some((l) => l.source !== s.source && ["settle", "diff"].includes(l.kind)), touched: own.some((l) => l.source !== s.source),
          total: cents(own), agency_paid: own.some((l) => l.source === "arrears"),
        };
      };
      if (sql.includes("GROUP BY s.id")) return db.ledger.filter((l) => l.kind === "set").map(state);
      const sets = db.ledger.filter((l) => l.kind === "set" && l.source === params[0]);
      const wanted = new Set(sql.includes("CROSS JOIN LATERAL") ? params[1] : []);
      if (sql.includes("CROSS JOIN LATERAL"))
        return sets.filter((s) => wanted.has(s.ref) || (params[2] && s.ref_date >= params[2] && s.ref_date <= params[3])).map(state);
      if (sql.includes("count(DISTINCT s.ref)")) {
        const refs = sets.filter((s) => s.an === params[1] || s.vn === params[1]).map((s) => s.ref);
        const all = db.ledger.filter((l) => refs.includes(l.ref));
        return [{ settled: all.some((l) => l.kind === "settle" || (l.kind === "diff" && l.source !== params[0])), debts: refs.length, booked: cents(all.filter((l) => l.source === params[0] && l.kind !== "diff")), balance: cents(all) }];
      }
      return [];
    },
  };
});

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const noError = (log) => (assert.equal(log.error, null), log);
const month = (m) => runSync({ mode: "backfill", month: m }, "test").then(noError);
const daily = () => runSync({ mode: "daily" }, "test").then(noError);
/** รัน fn แบบแอปรุ่นเก่าที่ไม่รู้จักคิว */
const withoutQueue = async (fn) => {
  fake.noQueue = true;
  try {
    return await fn();
  } finally {
    fake.noQueue = false;
  }
};
/** แถวที่ลงเพิ่มระหว่าง fn */
const added = async (fn) => {
  const n = db.ledger.length;
  await fn();
  return db.ledger.slice(n).map((l) => [l.kind, l.ref, l.account_code, l.amount, l.entry_date]);
};
/** คงเหลือของ source HOSxP ต่อ ref (ไม่นับ diff) */
const balances = () => Object.fromEntries([...new Set(db.ledger.map((l) => l.ref))].map((ref) => [ref, db.ledger.filter((l) => l.ref === ref && l.source === "ipt" && l.kind !== "diff").reduce((n, l) => n + Number(l.amount), 0)]));

test("SQL ที่ส่งไปตรงกับที่ prove, วันตัดมาจาก IPD_LOCK_FROM ที่เดียว, ช่วงละไม่เกิน 31 วัน และเงื่อนไขตรงกับ ipdDue", async () => {
  db.ipt = ["2026-09-30", "2026-10-01"].flatMap((date, i) => ["Y", "N"].map((lock, j) => admit(`69000001${i * 2 + j}`, date, lock)));
  await daily();
  assert.deepEqual([...new Set(db.his.map(([sql]) => sql))], [RANGE]);
  for (const [, [from, to]] of db.his) assert.ok((Date.parse(to) - Date.parse(from)) / 86_400_000 <= 30, `${from}..${to}`);
  assert.deepEqual(Object.keys(balances()), db.ipt.filter((r) => ipdDue(r.dchdate, r.finance_lock)).map((r) => r.an));
  assert.deepEqual(Object.keys(balances()), ["690000010", "690000011", "690000012"]);
  // ค่าคงที่ประกาศที่ ledger.ts ที่เดียว ไฟล์อื่นห้ามเขียนวันที่ซ้ำ
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.equal(read("./ledger.ts").split(`"${IPD_LOCK_FROM}"`).length, 2);
  assert.ok(read("./sync.ts").includes("AND (i.finance_lock = 'Y' OR i.dchdate < '${IPD_LOCK_FROM}')"));
  for (const p of ["./sync.ts", "../ar-precheck/precheck.ts"]) assert.ok(!read(p).includes(IPD_LOCK_FROM), p);
});

test("ปีงบ 2569 ไม่ล็อก: ตั้งทุกสิทธิลงวันจำหน่ายพร้อม :CR/:LENS และ diff ; ยอด ≤ 0 และสิทธิที่ไม่ตั้งหนี้ไม่มีแถว ; รันซ้ำไม่ลงซ้ำ", async () => {
  fake.funds[AN] = SPLIT;
  db.ipt = [
    admit(AN, "2026-09-30", "N"), admit("690000002", "2026-09-30", "N", { pttype: "S1", hipdata_code: "SSS", uc_money: "1000" }),
    admit("690000003", "2026-09-30", "N", { uc_money: "0" }), admit("690000004", "2026-09-30", "N", { pttype: "26" }), admit("690000005", "2026-10-01", "N"),
  ];
  const run = async () => { await month("2026-09"); await month("2026-10"); await daily(); };
  assert.deepEqual(await added(run), [
    ["set", AN, MAIN, "15212.00", "2026-09-30"],
    ["set", CR, SUB, "500.00", "2026-09-30"],
    ["set", LENS, SUB, "2800.00", "2026-09-30"],
    ["set", "690000002", "1102050101.302", "1000.00", "2026-09-30"],
    ["diff", "690000002", "1102050101.302", "-450.00", "2026-09-30"],
  ]);
  assert.deepEqual(await added(run), []);
});

test("ปลดล็อก: ปีงบ 2569 ไม่มีแถวใหม่ ; ปีงบ 2570 กลับรายการทุก ref ครั้งเดียว แล้วล็อกอีกครั้งกลับมาครบ", async () => {
  for (const [date, m] of [["2026-09-30", "2026-09"], ["2026-10-01", "2026-10"]]) {
    db.ledger = [];
    fake.funds[AN] = SPLIT;
    db.ipt = [admit(AN, date, "Y")];
    await month(m);
    db.ipt = [admit(AN, date, "N")];
    const run = async () => { await month(m); await daily(); await runCaseSync({ an: AN }, "test"); };
    const rows = await added(run);
    assert.deepEqual(rows.map((r) => r.slice(0, 2)), date < IPD_LOCK_FROM ? [] : [["reverse", AN], ["reverse", CR], ["reverse", LENS]]);
    assert.deepEqual(await added(run), []);
    db.ipt = [admit(AN, date, "Y")];
    await run();
    assert.deepEqual(balances(), { [AN]: 15212, [CR]: 500, [LENS]: 2800 });
  }
});

test("รายวันตั้งเฉพาะ 120 วันล่าสุด เก่ากว่านั้นต้องดึงย้อนหลัง", async () => {
  db.ipt = [admit("690000001", "2026-08-03", "N"), admit("690000002", "2026-08-04", "N")];
  await daily();
  assert.deepEqual(Object.keys(balances()), ["690000002"]);
  assert.deepEqual(await added(() => month("2026-08")), [["set", "690000001", MAIN, "18512.00", "2026-08-03"]]);
});

test("ดึงใหม่รายราย: ปีงบ 2569 ไม่ล็อกตั้งและปรับได้ กดซ้ำไม่ลงซ้ำ ตัดแล้วตอบ 409 ; ปีงบ 2570 ไม่ล็อกไม่ตั้ง", async () => {
  fake.funds[AN] = SPLIT;
  db.ipt = [admit(AN, "2025-10-01", "N")];
  const again = () => runCaseSync({ an: AN }, "test");
  assert.deepEqual([(await again()).entries, (await again()).entries], [3, 0]);
  assert.deepEqual(balances(), { [AN]: 15212, [CR]: 500, [LENS]: 2800 });
  db.ipt = [admit(AN, "2025-10-01", "N", { uc_money: "18612" })];
  assert.deepEqual(await added(again), [["adjust", AN, MAIN, "100.00", fake.today]]);
  assert.equal((await again()).booked, 18612);
  db.ledger.push(settle(AN, "-100.00"));
  db.ipt = [admit(AN, "2025-10-01", "N", { uc_money: "1" })];
  assert.deepEqual(await added(() => assert.rejects(again(), CaseSettledError)), []);
  assert.equal(db.his.at(-1)[0], CASE);
  db.ledger = [];
  db.ipt = [admit(AN, "2026-10-01", "N")];
  assert.equal(await again(), null);
});

test("หนี้ปีงบ 2569 ที่เคยกลับรายการเพราะปลดล็อก: กลับมาเต็มยอดครบทุก ref และ diff ลงวันที่ sync ref_date เดิม หมายเหตุไม่อ้างการปิดสิทธิ รันซ้ำไม่ลงซ้ำ", async () => {
  const SSS = "690000002";
  fake.funds[AN] = SPLIT;
  db.ipt = [admit(AN, "2026-09-15", "Y"), admit(SSS, "2026-09-15", "Y", { pttype: "S1", hipdata_code: "SSS", uc_money: "1000" })];
  await month("2026-09");
  // แถวกลับรายการของกติกาเดิม
  const reverse = db.ledger.map((l) => ({ ...l, kind: l.kind === "diff" ? "diff" : "reverse", amount: (-Number(l.amount)).toFixed(2), entry_date: "2026-11-20" }));
  db.ledger.push(...reverse);
  db.ipt = db.ipt.map((r) => ({ ...r, finance_lock: "N" }));
  assert.deepEqual(await added(daily), [
    ["adjust", CR, SUB, "500.00", fake.today],
    ["adjust", LENS, SUB, "2800.00", fake.today],
    ["adjust", AN, MAIN, "15212.00", fake.today],
    ["adjust", SSS, "1102050101.302", "1000.00", fake.today],
    ["diff", SSS, "1102050101.302", "-450.00", fake.today],
  ]);
  assert.deepEqual(balances(), { [AN]: 15212, [CR]: 500, [LENS]: 2800, [SSS]: 1000 });
  assert.deepEqual([...new Set(db.ledger.map((l) => l.ref_date))], ["2026-09-15"]);
  assert.deepEqual(db.ledger.filter((l) => l.kind === "adjust" && [AN, SSS].includes(l.ref)).map((l) => l.note), ["ตั้งหนี้อีกครั้ง", "ตั้งหนี้อีกครั้ง"]);
  assert.deepEqual(await added(daily), []);
});

/** ตั้งหนี้ตอนจำหน่าย from แล้ว HOSxP แก้เป็น to ก่อนดึงย้อนหลัง ก.ย. และ ต.ค. สองรอบ */
async function moveDischarge(from, to, lock, paid) {
  db.ledger = [];
  db.ipt = [admit(AN, from, "Y")];
  const run = async () => { await month("2026-09"); await month("2026-10"); };
  await run();
  if (paid) db.ledger.push(settle(AN, "-100.00"));
  db.ipt = [admit(AN, to, lock)];
  return [await added(run), await added(run)].map((rows) => rows.map((r) => [r[0], r[3]]));
}

test("แก้วันจำหน่าย 1 ต.ค. -> 30 ก.ย.: เข้าปีงบ 2569 จึงคงหนี้ทั้ง lock Y/N ทั้งตัดแล้วและยังไม่ตัด ไม่มีแถวใหม่ แม้ดึงทีละเดือน ; ลบวันจำหน่ายหรือข้อมูลหาย = กลับรายการ", async () => {
  for (const lock of ["Y", "N"]) for (const paid of [false, true]) {
    assert.deepEqual(await moveDischarge("2026-10-01", "2026-09-30", lock, paid), [[], []]);
    assert.deepEqual(balances(), { [AN]: 18512 });
  }
  assert.ok(db.his.some(([sql]) => sql === list(1)));
  // ย้ายข้ามเดือนในปีงบ 2569 ก็คงหนี้
  db.ledger = [];
  db.ipt = [admit(AN, "2026-09-01", "N")];
  await month("2026-09");
  db.ipt = [admit(AN, "2026-08-31", "N")];
  assert.deepEqual(await added(async () => { await month("2026-08"); await month("2026-09"); }), []);
  for (const row of [admit(AN, null, "Y"), admit(AN, "2025-09-30", "Y")]) {
    db.ipt = [row];
    assert.deepEqual((await added(() => month("2026-09"))).map((r) => r.slice(0, 2)), [["reverse", AN]]);
    db.ledger = db.ledger.filter((l) => l.kind !== "reverse");
  }
  db.ipt = [];
  assert.deepEqual((await added(() => month("2026-09"))).map((r) => r.slice(0, 2)), [["reverse", AN]]);
});

test("แก้วันจำหน่าย 30 ก.ย. -> 1 ต.ค. แล้วยังไม่ล็อก: เข้าปีงบ 2570 จึงกลับรายการครั้งเดียว ; ตัดแล้วพักไว้ทุกรอบ ดึงใหม่รายรายตอบ 409", async () => {
  for (const paid of [false, true]) {
    assert.deepEqual(await moveDischarge("2026-09-30", "2026-10-01", "N", paid), paid ? [[], []] : [[["reverse", "-18512.00"]], []]);
    assert.deepEqual((await month("2026-09")).held, paid ? { total: 1, items: [{ patient_type: "IP", ref: AN, reason: "not_due" }] } : null);
    if (paid) await assert.rejects(runCaseSync({ an: AN }, "test"), CaseSettledError);
  }
});

const ORDERS = [false, true];
/**
 * ตั้งหนี้ (มีหนี้ย่อย) ที่วันจำหน่าย from แล้ว HOSxP แก้เป็น to พร้อม change() จากนั้นดึงเดือนของสองวัน (reversed = เดือนหลังก่อน) สองรอบ
 * คืนแถวเต็มที่ลงเพิ่มของแต่ละรอบ ; pair = เดือนที่ดึง (ค่าเริ่มต้นจาก from/to)
 */
async function moveAndSync(from, to, lock, { reversed = false, change = () => {}, pair = [from, to] } = {}) {
  db.ledger = [];
  fake.funds[AN] = SPLIT;
  const months = [...new Set(pair.map((d) => d.slice(0, 7)))].sort();
  if (reversed) months.reverse();
  const run = async () => {
    const n = db.ledger.length;
    for (const m of months) await month(m);
    return db.ledger.slice(n);
  };
  db.ipt = [admit(AN, from, "Y")];
  await run();
  db.ipt = [admit(AN, to, lock)];
  const rules = db.rules;
  change();
  const out = [await run(), await run()];
  db.rules = rules;
  return out;
}
const MOVES = [["2026-11-01", "2026-10-31"], ["2026-10-31", "2026-11-01"], ["2026-09-30", "2026-10-01"], ["2026-12-01", "2026-10-01"]];

test("แก้วันจำหน่ายเป็นปีงบ 2570 ที่ล็อกแล้ว: คงหนี้ทุก ref ไม่ว่าดึงเดือนใดก่อน ตัดแล้วหรือยังไม่ตัด ไม่มีแถวใหม่ทั้งสองรอบ ref_date/entry_date เดิม", async () => {
  for (const [from, to] of MOVES) for (const reversed of ORDERS) for (const paid of [null, AN, CR, LENS]) {
    const change = () => paid && db.ledger.push(settle(paid, "-100.00"));
    assert.deepEqual(await moveAndSync(from, to, "Y", { reversed, change }), [[], []], `${from} -> ${to} ${reversed} ${paid}`);
    assert.deepEqual(balances(), { [AN]: 15212, [CR]: 500, [LENS]: 2800 });
    const own = db.ledger.filter((l) => l.source === "ipt");
    assert.deepEqual([...new Set(own.flatMap((l) => [l.ref_date, l.entry_date]))], [from]);
  }
});

test("แก้วันจำหน่ายพร้อมเปลี่ยนยอด หนี้ย่อย สิทธิ หรือกติกาบัญชี: ได้แถวเดียวกับรายที่ไม่ย้าย ลงครั้งเดียวต่อรอบ รันซ้ำไม่ลงซ้ำ", async () => {
  const uc = (v) => () => { db.ipt[0].uc_money = v; };
  const pay = (ref) => () => { db.ledger.push(settle(ref, "-100.00")); db.ipt[0].uc_money = "18612"; };
  const CHANGES = {
    เพิ่มยอด: [uc("18612"), 1],
    ลดยอด: [uc("3000"), null],
    ยอดเป็นศูนย์: [uc("0"), 3],
    เปลี่ยนเลนส์: [() => { fake.funds[AN] = [SPLIT[0], { code: "LENS", amount: 700 }]; }, 2],
    เปลี่ยนสิทธิ: [() => Object.assign(db.ipt[0], { pttype: "S1", hipdata_code: "SSS" }), 0],
    เปลี่ยนกติกาบัญชี: [() => { db.rules = [{ ...db.rules[0], account_code: "1102050101.999", debt_pct: "50.00" }, db.rules[1]]; }, 4],
    ตัดหนี้หลักแล้วเพิ่มยอด: [pay(AN), 1],
    ตัดเลนส์แล้วเพิ่มยอด: [pay(LENS), 1],
    เคยถูกกลับรายการ: [() => db.ledger.push(...db.ledger.map((l) => ({ ...l, kind: "reverse", amount: (-Number(l.amount)).toFixed(2) }))), 3],
  };
  for (const [name, [change, n]] of Object.entries(CHANGES)) for (const [from, to] of MOVES.filter(([a]) => a >= IPD_LOCK_FROM)) for (const reversed of ORDERS) {
    const label = `${name} ${from} -> ${to} ${reversed}`;
    const pair = [from, to];
    const stay = await moveAndSync(from, from, "Y", { reversed, change, pair });
    const expected = balances();
    const moved = await moveAndSync(from, to, "Y", { reversed, change, pair });
    assert.deepEqual(moved, stay, label);
    assert.deepEqual(balances(), expected, label);
    assert.deepEqual(moved[1], [], label);
    if (n !== null) assert.equal(moved[0].length, n, label);
  }
});

test("แก้วันจำหน่ายเป็นปีงบ 2570 ที่ไม่ล็อก: กลับรายการทุก ref ครั้งเดียว ไม่ว่าดึงเดือนใดก่อน", async () => {
  for (const [from, to] of MOVES) for (const reversed of ORDERS) {
    const [first, second] = await moveAndSync(from, to, "N", { reversed });
    assert.deepEqual(first.map((r) => [r.kind, r.ref, r.amount]), [["reverse", AN, "-15212.00"], ["reverse", CR, "-500.00"], ["reverse", LENS, "-2800.00"]], `${from} -> ${to}`);
    assert.deepEqual(second, []);
  }
});

test("รายวันทุกคืน: ช่วง 31 วันเลื่อนทุกวันจนสองวันอยู่คนละช่วง หรือวันใหม่เก่ากว่า 120 วัน ก็ไม่มีแถวใหม่ ; ไม่ล็อกกลับรายการครั้งเดียว", async () => {
  const far = ["2026-12-20", "2026-10-15"];
  for (const [from, to] of [...MOVES, far]) for (const lock of ["Y", "N"]) {
    db.ledger = [];
    fake.funds[AN] = SPLIT;
    fake.today = from > to ? from : to;
    db.ipt = [admit(AN, from, "Y")];
    await daily();
    assert.equal(db.ledger.length, 3);
    db.ipt = [admit(AN, to, lock)];
    const nights = [];
    for (let i = 0; i <= 125; i++) {
      fake.today = addDays(fake.today, 1);
      const rows = await added(daily);
      if (rows.length) nights.push(rows.map((r) => r.slice(0, 2)));
    }
    assert.deepEqual(nights, lock === "Y" ? [] : [[["reverse", AN], ["reverse", CR], ["reverse", LENS]]], `${from} -> ${to} ${lock}`);
  }
});

test("รายวันที่ยอดของรายที่ย้ายเปลี่ยนทุกคืน: ปรับครั้งเดียวต่อคืนเมื่อวันใดวันหนึ่งยังอยู่ใน 120 วัน รวมคืนที่สองวันอยู่คนละช่วง", async () => {
  for (const [from, to] of MOVES) {
    db.ledger = [];
    const last = from > to ? from : to;
    fake.today = last;
    db.ipt = [admit(AN, from, "Y")];
    await daily();
    let split = 0;
    for (let i = 1; i <= 125; i++) {
      fake.today = addDays(fake.today, 1);
      db.ipt = [admit(AN, to, "Y", { uc_money: String(18512 + i) })];
      db.his = [];
      const rows = await added(daily);
      assert.deepEqual(rows, last >= addDays(fake.today, -119) ? [["adjust", AN, MAIN, "1.00", fake.today]] : [], `${from} -> ${to} ${fake.today}`);
      if (db.his.some(([sql]) => sql === list(1)) && db.his.some(([sql, p]) => sql === RANGE && to >= p[0] && to <= p[1])) split++;
    }
    assert.ok(split > 0, "ต้องมีคืนที่ทั้งสองช่วงอ่านรายนี้");
  }
});

// ---- งานในคิวกับแอปรุ่นเก่าที่ไม่รู้จักคิว (dropChanged): older อ่าน his แล้ว แต่ newer (his ใหม่กว่า) commit ก่อน older ได้ lock ----
const D = "2026-10-15";
const RUNS = { รายวัน: daily, ย้อนหลัง: () => month(D.slice(0, 7)), รายราย: () => runCaseSync({ an: AN }, "test") };
const PAIRS = Object.entries(RUNS).flatMap(([a, older]) => Object.entries(RUNS).map(([b, newer]) => [`${a} / ${b}`, older, newer]));
const REVERSE3 = [["reverse", AN], ["reverse", CR], ["reverse", LENS]];
/** รัน run แล้วแทรก inject หนึ่งครั้งหลังอ่าน his ของช่วงที่มี date (หรือของราย) ก่อนได้ lock ; คืนแถวที่ run ลงหลังจากนั้น */
async function race(run, inject, date = D) {
  db.his = [];
  let from = -1;
  fake.beforeLock = async () => {
    const read = db.his.findLast(([sql]) => sql === RANGE || sql === CASE);
    if (!read || (read[0] === RANGE && (date < read[1][0] || date > read[1][1]))) return;
    fake.beforeLock = null;
    await withoutQueue(inject);
    from = db.ledger.length;
  };
  await run();
  assert.notEqual(from, -1, "ต้องแทรกระหว่างอ่าน his กับ lock");
  return db.ledger.slice(from).map((l) => [l.kind, l.ref]);
}
const settleDown = async (label) => assert.deepEqual(await added(async () => { for (const run of Object.values(RUNS)) await run(); }), [], label);
const FULL = { [AN]: 15212, [CR]: 500, [LENS]: 2800 };

test("race หนี้ใหม่: รอบที่อ่าน his ก่อนล็อกไม่กลับรายการหนี้ที่อีกรอบเพิ่งตั้ง ไม่ว่ารอบใด commit ก่อน รันซ้ำไม่มีแถวใหม่ ตัดต่อแล้วหนี้ย่อยยังครบ ปลดล็อกทีหลังกลับรายการครั้งเดียว", async () => {
  fake.funds[AN] = SPLIT;
  const N = [admit(AN, D, "N")], Y = [admit(AN, D, "Y")];
  for (const [label, older, newer] of PAIRS) for (const olderLast of ORDERS) {
    db.ledger = [];
    if (olderLast) {
      db.ipt = N;
      assert.deepEqual(await race(older, async () => { db.ipt = Y; await newer(); }), [], label);
    } else {
      db.ipt = Y;
      const rows = await race(newer, async () => { db.ipt = N; await older(); db.ipt = Y; });
      assert.deepEqual(rows, [["set", AN], ["set", CR], ["set", LENS]], label);
    }
    assert.deepEqual(balances(), FULL, label);
    await settleDown(label);
    db.ledger.push(settle(AN, "-100.00"));
    await daily();
    assert.deepEqual(balances(), FULL, label);
    db.ledger.pop();
    db.ipt = N;
    assert.deepEqual((await added(older)).map((r) => r.slice(0, 2)), REVERSE3, label);
    await settleDown(label);
  }
});

test("race หนี้เดิม: อีกรอบตั้งคืนหลังเคยกลับรายการ ปรับยอด ปรับหนี้ย่อย หรือปรับแค่ diff ระหว่างอ่านกับ lock = ไม่กลับรายการด้วย his เก่า", async () => {
  const CASES = {
    ตั้งคืน: { reversed: true },
    ปรับยอด: { change: () => { db.ipt[0].uc_money = "18612"; } },
    ปรับหนี้ย่อย: { change: () => { fake.funds[AN] = [SPLIT[0], { code: "LENS", amount: 700 }]; } },
    "ปรับเฉพาะหนี้ย่อย หนี้หลักเท่าเดิม": { change: () => { db.ipt[0].uc_money = "18612"; fake.funds[AN] = [SPLIT[0], { code: "LENS", amount: 2900 }]; } },
    "ปรับแค่ diff": { sss: true, change: () => { db.rules = db.rules.map((r) => ({ ...r, debt_pct: r.debt_pct && "50.00" })); } },
  };
  const rules = db.rules;
  for (const [name, { reversed, sss, change = () => {} }] of Object.entries(CASES)) for (const [pair, older, newer] of PAIRS) {
    const label = `${name} ${pair}`;
    const row = (lock) => admit(AN, D, lock, sss && { pttype: "S1", hipdata_code: "SSS" });
    Object.assign(db, { ledger: [], rules, ipt: [row("Y")] });
    fake.funds[AN] = SPLIT;
    await daily();
    db.ipt = [row("N")];
    if (reversed) await daily();
    let wrote = 0;
    const own = await race(older, async () => {
      db.ipt = [row("Y")];
      change();
      wrote = (await added(newer)).length;
    });
    assert.ok(wrote > 0, label);
    assert.deepEqual(own, [], label);
    await settleDown(label);
    assert.ok(balances()[AN] > 0, label);
  }
});

test("race ที่ไม่เข้าเงื่อนไขจริง: กลับรายการครั้งเดียวแม้สองรอบซ้อนกัน หนี้ใหม่ของรายอื่นไม่ถูกกลับ และอ่าน his ตาม AN ยืนยันก่อน", async () => {
  const OTHER = "690000002";
  for (const [label, older, newer] of PAIRS) {
    db.ledger = [];
    fake.funds[AN] = SPLIT;
    db.ipt = [admit(AN, D, "Y")];
    await daily();
    const rows = await added(async () => {
      db.ipt = [admit(AN, D, "N")];
      assert.deepEqual(await race(older, newer), [], label);
    });
    assert.deepEqual(rows.map((r) => r.slice(0, 2)), REVERSE3, label);
    await settleDown(label);
  }
  // วันจำหน่ายว่าง ก่อน LEDGER_START ไม่พบใน his หรือปลดล็อก ; อีกรอบตั้งหนี้รายอื่นในช่วงเดียวกันก่อน lock ; ตัดระหว่างนั้น = พัก (ตัดสินจากสมุดใต้ lock)
  for (const run of [daily, RUNS.ย้อนหลัง]) for (const gone of [[admit(AN, null, "Y")], [admit(AN, "2025-09-30", "Y")], [], [admit(AN, D, "N")]]) for (const paid of [false, true]) {
    db.ledger = [];
    db.ipt = [admit(AN, D, "Y")];
    await daily();
    db.ipt = gone;
    const own = await race(run, async () => {
      db.ipt = [...gone, admit(OTHER, D, "Y")];
      await runCaseSync({ an: OTHER }, "test");
      if (paid) db.ledger.push(settle(AN, "-100.00"));
    });
    assert.deepEqual(own, paid ? [] : REVERSE3);
    assert.ok(db.his.some(([sql, p]) => sql === list(1) && p[0] === AN));
    assert.equal(balances()[OTHER], 18512);
    assert.deepEqual(await added(run), []);
  }
});

test("race แทรกทันทีหลังอ่าน his แต่ละครั้ง (ก่อนขอ lock): หนี้ใหม่หรือหนี้ที่ตั้งคืนไม่ถูกกลับ ลำดับอ่านสมุดก่อน his ต้องคงไว้", async () => {
  fake.funds[AN] = SPLIT;
  const covers = (sql, p) => sql === RANGE && D >= p[0] && D <= p[1];
  const POINTS = [[daily, covers], [RUNS.ย้อนหลัง, covers], [daily, (sql) => sql === list(1)], [RUNS.ย้อนหลัง, (sql) => sql === list(1)], [RUNS.รายราย, (sql) => sql === CASE]];
  for (const [older, at] of POINTS) for (const reversed of ORDERS) {
    db.ledger = [];
    if (reversed || at.toString().includes("list")) {
      db.ipt = [admit(AN, D, "Y")];
      await daily();
      db.ipt = [admit(AN, D, "N")];
      await daily();
    }
    db.ipt = [admit(AN, D, "N")];
    let fired = false;
    fake.afterHis = async (sql, params) => {
      if (fired || !at(sql, params)) return;
      fired = true;
      db.ipt = [admit(AN, D, "Y")];
      await withoutQueue(() => month("2026-10"));
    };
    const rows = await added(older);
    fake.afterHis = null;
    assert.ok(fired);
    assert.ok(rows.length === 3 && rows.every((r) => r[0] !== "reverse"), JSON.stringify(rows));
    assert.deepEqual(balances(), FULL);
    await settleDown();
  }
});

test("race ในรอบรายวันหลายช่วง: หนี้ใหม่ในช่วงใดก็ไม่ถูกกลับ และรายที่ย้ายวันซึ่งสองช่วงอ่านไม่ถูกกลับหรือปรับซ้ำ", async () => {
  fake.funds[AN] = SPLIT;
  // his ยังไม่มีราย (ไม่ขึ้นกับ lock) แล้วอีกรอบตั้งหนี้ในแต่ละช่วงของวันนี้
  for (const date of ["2026-08-10", "2026-09-20", "2026-10-20", "2026-11-20"]) for (const newer of [() => month(date.slice(0, 7)), RUNS.รายราย]) {
    db.ledger = [];
    db.ipt = [];
    assert.deepEqual(await race(daily, async () => { db.ipt = [admit(AN, date, "Y")]; await newer(); }, date), [], date);
    assert.deepEqual(balances(), FULL);
    assert.deepEqual(await added(daily), []);
  }
  // 27 พ.ย. สองวันนี้อยู่คนละช่วง
  for (const [from, to] of MOVES.slice(0, 2)) for (const at of [from, to]) {
    db.ledger = [];
    fake.today = "2026-11-26";
    db.ipt = [admit(AN, from, "Y")];
    await daily();
    fake.today = "2026-11-27";
    db.ipt = [admit(AN, to, "N")];
    // ยกเว้นย้ายไปข้างหน้าแล้วแทรกที่ช่วงหลัง (at = to): ช่วงของ from อ่าน his ตอนยัง N จริง จึงกลับรายการก่อนอีกรอบตั้งคืน
    const label = `${from} -> ${to} at ${at}`;
    const rows = await added(() => race(daily, async () => {
      db.ipt = [admit(AN, to, "Y", { uc_money: "18612" })];
      await RUNS.รายราย();
    }, at));
    if (at <= from) assert.deepEqual(rows.map((r) => [r[0], r[3]]), [["adjust", "100.00"]], label);
    assert.deepEqual(balances(), { ...FULL, [AN]: 15312 }, label);
    assert.deepEqual(await added(daily), [], label);
  }
});

test("คำนวณบัญชีใหม่: หนี้ปีงบ 2569 ที่ไม่ล็อกได้สิทธิล่าสุดจาก HOSxP ; ปีงบ 2570 ที่ไม่ล็อกคงสิทธิเดิม", async () => {
  for (const [date, n] of [["2026-09-30", 1], ["2026-10-01", 0]]) {
    db.ledger = [];
    db.ipt = [admit(AN, date, "Y")];
    await month(date.slice(0, 7));
    db.ipt = [admit(AN, date, "N", { pttype: "S1", hipdata_code: "SSS" })];
    const out = await recomputeLedger(false);
    assert.deepEqual([out.coverage_updated, out.reversed.refs, out.moves[0].to], [n, 0, n ? "1102050101.302" : MAIN]);
  }
});

// ---- หนี้ที่ตัดหรือปรับด้วยมือแล้ว: ไม่กลับรายการ ไม่เสียการแยกหนี้ย่อย ----
const J = "2026-10-15", JM = "2026-10";
const HELD = (reason, ref = AN) => ({ total: 1, items: [{ patient_type: "IP", ref, reason }] });
const manual = (ref, amount) => ({ source: "manual", kind: "adjust", ref, an: AN, patient_type: "IP", amount });
const diffRow = (ref, amount) => ({ ...settle(ref, amount), kind: "diff" });
/** คงเหลือทุก source ต่อ ref */
const totals = () => Object.fromEntries([AN, CR, LENS].map((ref) => [ref, db.ledger.filter((l) => l.ref === ref).reduce((n, l) => n + Number(l.amount), 0)]));
async function setUp(date = J) {
  db.ledger = [];
  fake.funds[AN] = SPLIT;
  db.ipt = [admit(AN, date, "Y")];
  await month(date.slice(0, 7));
  assert.deepEqual(balances(), FULL);
}

test("ตัวอย่าง 18,512 = 15,212 + 500 + 2,800: ตัดและปิดหนี้หลักแล้วปลดล็อก ล็อกคืน ทุก ref และการแยกต้องเท่าเดิม ; เงินที่ :CR หรือ :LENS อย่างเดียวก็พักทั้งครอบครัว", async () => {
  const PAID = {
    หลัก: [settle(AN, "-15000.00"), diffRow(AN, "-212.00")], CR: [settle(CR, "-500.00")], LENS: [settle(LENS, "-2800.00")],
    "ปรับด้วยมือ 200": [manual(AN, "-200.00")], "ปรับด้วยมือที่ LENS": [manual(LENS, "-200.00")],
    fwf: [{ ...settle(AN, "-100.00"), source: "fwf" }], capitation: [{ ...diffRow(AN, "-100.00"), source: "capitation" }],
  };
  for (const [name, rows] of Object.entries(PAID)) {
    await setUp();
    db.ledger.push(...rows);
    const before = totals();
    if (name === "หลัก") assert.deepEqual(before, { [AN]: 0, [CR]: 500, [LENS]: 2800 });
    const changes = await added(async () => {
      for (const gone of [[admit(AN, J, "N")], [admit(AN, null, "Y")], [admit(AN, "2025-09-30", "Y")], []]) {
        db.ipt = gone;
        assert.deepEqual([(await month(JM)).held, (await daily()).held], [HELD("not_due"), HELD("not_due")], name);
      }
      db.ipt = [admit(AN, J, "Y", { uc_money: "0" })];
      assert.deepEqual((await daily()).held, HELD("zero"), name);
      const rules = db.rules;
      db.ipt = [admit(AN, J, "Y")];
      assert.equal((await daily()).held, null);
      db.rules = rules;
    });
    assert.deepEqual(changes, [], name);
    assert.deepEqual([balances(), totals()], [FULL, before], name);
  }
});

test("ปีงบ 2569 ที่ตัดแล้ว: วันจำหน่ายว่าง ย้ายไปปีงบ 2570 ที่ไม่ล็อก หรือข้อมูลหาย = พัก ; ยอดเพิ่มยังลงที่หนี้หลัก ; ลดเกินคงเหลือ = พัก ลดเท่าคงเหลือลงได้", async () => {
  await setUp("2026-09-15");
  db.ledger.push(settle(AN, "-14700.00")); // หนี้หลักคงเหลือ 512
  for (const gone of [[admit(AN, null, "Y")], [admit(AN, "2026-10-01", "N")], []]) {
    db.ipt = gone;
    assert.deepEqual(await added(async () => assert.deepEqual((await month("2026-09")).held, HELD("not_due"))), []);
  }
  const at = async (uc) => {
    db.ipt = [admit(AN, "2026-09-15", "N", { uc_money: uc })];
    let log;
    const rows = await added(async () => { log = await month("2026-09"); });
    return [rows.map((r) => [r[0], r[1], r[3]]), log.held];
  };
  assert.deepEqual(await at("17999.99"), [[], HELD("negative")]); // ครอบครัวเหลือ 3,812 แต่หนี้หลักจะติดลบ
  assert.deepEqual(await at("18000.00"), [[["adjust", AN, "-512.00"]], null]);
  assert.deepEqual(await at("18512.00"), [[["adjust", AN, "512.00"]], null]);
});

test("ref_date ของหนี้ย่อยไม่ตรงหนี้หลัก (อยู่คนละช่วง): ยังเห็นครบทั้งครอบครัว ; ตัดที่หนี้ย่อย = พักทั้งหมด ไม่ตัด = กลับครบทุก ref", async () => {
  for (const which of [AN, CR, LENS]) for (const paid of [null, CR, LENS, AN]) {
    await setUp();
    db.ledger.filter((l) => l.ref === which).forEach((l) => { l.ref_date = "2026-11-20"; });
    if (paid) db.ledger.push(settle(paid, "-100.00"));
    db.ipt = [admit(AN, J, "N")];
    const rows = await added(async () => { await month("2026-10"); await month("2026-11"); await daily(); });
    assert.deepEqual(rows.map((r) => r.slice(0, 2)), paid ? [] : REVERSE3, `${which} ${paid}`);
    assert.equal(db.logs.at(-1).held?.total, paid ? 1 : undefined);
  }
});

test("รายที่พักนับเฉพาะชุดที่ COMMIT แล้ว: ชุดที่ ROLLBACK ไม่แสดง รอบที่ล้มบอกว่าไม่ครบ ตัวนับเป็นตัวเลขล้วน และหน้าลูกหนี้ได้รายที่ตรวจรูปแบบแล้ว", async () => {
  const [A, B, NEW] = ["690000011", "690000012", "690000013"];
  db.ipt = [admit(A, "2026-08-10", "Y"), admit(B, "2026-11-20", "Y")];
  await daily();
  const paid = (an) => ({ ...settle(an, "-18512.00"), an });
  db.ledger.push(paid(A), paid(B));
  // ช่วงแรกพัก A แล้วบันทึก ; ช่วงหลังพัก B แต่ลงหนี้ใหม่ไม่สำเร็จ
  db.ipt = [admit(A, "2026-08-10", "N", { uc_money: "0" }), admit(NEW, "2026-11-20", "Y")];
  fake.onInsert = (json) => { if (json.includes(NEW)) throw new Error("insert failed"); };
  const failed = await runSync({ mode: "daily" }, "test");
  assert.deepEqual([failed.error, failed.held], ["ผู้ป่วยใน: insert failed", { ...HELD("zero", A), partial: true }]);
  assert.ok(Object.values(failed.counts).every((n) => typeof n === "number"));
  assert.ok(!db.ledger.some((l) => l.ref === NEW));
  fake.onInsert = null;
  const ok = await daily();
  assert.deepEqual(ok.held, { total: 2, items: [...HELD("zero", A).items, ...HELD("not_due", B).items] });
  assert.ok(!/hn|name|cid|amount|18512/i.test(JSON.stringify(ok.held)));
  db.heldRuns = [{ found_at: "2026-12-01 01:00", held: ok.held }, { found_at: "2026-11-30 01:00", held: failed.held }, { found_at: "2026-11-29 01:00", held: { total: 1, items: [{ ref: "<b>" }] } }];
  const get = async () => LEDGER({ nextUrl: new URL("http://x/?month=2026-12") });
  const body = await (await get()).json();
  assert.deepEqual(body.held.cases.map((c) => [c.ref, c.found_at]), [[A, "2026-12-01 01:00"], [B, "2026-12-01 01:00"]]);
  assert.deepEqual(body.held.cut, [{ found_at: "2026-11-30 01:00", total: 1, shown: 1, partial: true }, { found_at: "2026-11-29 01:00", total: 1, shown: 0, partial: false }]);
  fake.session = null;
  assert.equal((await get()).status, 401);
});

test("SQL ของ log: counts แยก held, เรียงด้วยเวลาจริงของคอลัมน์ ไม่ใช่ข้อความระดับนาที และจำกัดจำนวนรอบต่อชนิด", () => {
  assert.ok(LOG_COLS.includes("counts - 'held' AS counts, counts->'held' AS held"));
  const route = readFileSync(new URL("../ar-ledger/route.ts", import.meta.url), "utf8");
  assert.ok(route.includes("ORDER BY ar_sync_log.started_at DESC, id DESC LIMIT 1"));
  // รายวัน: รอบที่สำเร็จล่าสุดเสมอ (ไม่กรอง held) + รอบที่ใหม่กว่าเท่านั้น
  assert.ok(HELD_RUNS_SQL.startsWith("WITH ok AS (") && HELD_RUNS_SQL.includes("WHERE mode = 'daily' AND finished_at IS NOT NULL AND error IS NULL\n"));
  assert.ok(HELD_RUNS_SQL.includes("(started_at, id) > (COALESCE((SELECT started_at FROM ok), '-infinity'), COALESCE((SELECT id FROM ok), 0))"));
  for (const mode of ["backfill", "case"]) assert.ok(HELD_RUNS_SQL.includes(`WHERE mode = '${mode}' AND finished_at IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 20)`));
  assert.deepEqual(HELD_RUNS_SQL.match(/ORDER BY started_at DESC, id DESC LIMIT \d+/g).map((s) => s.match(/\d+$/)[0]), ["1", "3", "20", "20"]);
  assert.ok(HELD_RUNS_SQL.endsWith("WHERE r.held IS NOT NULL OR r.mode = 'daily' ORDER BY r.started_at DESC, r.id DESC"));
  assert.ok(CANCEL_TOUCHED_SQL.includes("started_at >= now() - interval '31 days'") && CANCEL_TOUCHED_SQL.includes("jsonb_typeof(counts->'opd_cancel_touched') = 'number'"));
});

const post = async (handler, body) => {
  const res = await handler(new Request("http://x", { method: "POST", body: JSON.stringify(body) }));
  return [res.status, await res.json()];
};

test("ดึงใหม่รายราย: ปรับด้วยมืออย่างเดียวบอกเหตุที่พัก, สมุดเปลี่ยนระหว่างอ่านบอกให้ลองใหม่, ตัดแล้วยังตอบ 409 ; response มีเฉพาะช่องที่กำหนด", async () => {
  await setUp();
  db.ledger.push(manual(AN, "-200.00"));
  db.ipt = [admit(AN, J, "N")];
  const [status, body] = await post(CASE_SYNC, { an: AN });
  assert.deepEqual([status, body], [200, { sync_id: body.sync_id, counts: { ipd_rows: 0 }, entries: 0, debts: 3, booked: 18512, balance: 18312, held: ["not_due"], matched: 0, by_rule: 0, manual: true, no_account: false, changed: false, arrears: null }]);
  assert.deepEqual(db.logs.at(-1).stored, { ipd_rows: 0, held: HELD("not_due") });
  assert.deepEqual(balances(), FULL);
  db.ledger.push(settle(LENS, "-1.00"));
  const [s409, b409] = await post(CASE_SYNC, { an: AN });
  assert.deepEqual([s409, Object.keys(b409), b409.error.startsWith("รายนี้ตัดหนี้แล้ว"), b409.error.endsWith(`${SETTLED_SYNC} ${ADJUST_ADVICE}`)], [409, ["error"], true, true]);
  // แอปรุ่นเก่าตั้งคืนระหว่างอ่าน: ไม่กลับรายการ ไม่ใช่รายที่พัก
  await setUp();
  db.ipt = [admit(AN, J, "N")];
  await daily();
  let out;
  await race(async () => { out = await runCaseSync({ an: AN }, "test"); }, async () => { db.ipt = [admit(AN, J, "Y")]; await daily(); });
  assert.deepEqual([out.entries, out.held, out.changed, "held" in db.logs.at(-2).stored], [0, [], true, false]);
});

test("คำนวณบัญชีใหม่: สิทธิที่ไม่ตั้งลูกหนี้หรือย้ายบัญชีไม่กระทบหนี้ที่ตัดหรือปรับด้วยมือ แสดงทั้งตอนดูก่อนและยืนยัน ไม่เขียน log และไม่แก้ข้อมูลสิทธิของรายที่พัก", async () => {
  for (const row of [settle(AN, "-15212.00"), settle(CR, "-500.00"), manual(LENS, "-200.00")]) {
    await setUp();
    db.ledger.push(row);
    const logs = db.logs.length;
    server.log.length = 0;
    db.ipt = [admit(AN, J, "Y", { pttype: "26", hipdata_code: null })];
    for (const apply of [false, true]) {
      const rows = await added(async () => {
        const [status, out] = await post(RECOMPUTE, { apply });
        assert.deepEqual([status, out.applied, out.held, out.reversed.refs, out.coverage_updated, out.cr_split.refs], [200, apply, HELD("no_ar"), 0, 0, 0]);
      });
      assert.deepEqual(rows, []);
    }
    assert.ok(!server.log.some((x) => x.sql.startsWith("UPDATE ar_ledger")));
    assert.equal(db.logs.length, logs);
    // เลนส์หายจาก HOSxP หรือกติกาย้ายบัญชี: หนี้ย่อยไม่ถูกรวมกลับ
    db.ipt = [admit(AN, J, "Y")];
    fake.funds[AN] = [];
    db.rules = db.rules.map((r) => ({ ...r, account_code: r.account_code === MAIN ? "1102050101.999" : r.account_code }));
    assert.deepEqual(await added(() => recomputeLedger(true)), []);
    db.rules = db.rules.map((r) => ({ ...r, account_code: r.account_code === "1102050101.999" ? MAIN : r.account_code }));
  }
  // ไม่มีการตัดหรือปรับ: กลับรายการครบเหมือนเดิม
  await setUp();
  db.ipt = [admit(AN, J, "Y", { pttype: "26", hipdata_code: null })];
  assert.deepEqual((await added(() => recomputeLedger(true))).map((r) => r.slice(0, 2)), REVERSE3);
});

// ---- คิว ar_sync ----
const ENTRIES = {
  รายวัน: [SYNC, { mode: "daily" }], ย้อนหลัง: [SYNC, { mode: "backfill", month: JM }], รายราย: [CASE_SYNC, { an: AN }], ยืนยันปรับสมุด: [RECOMPUTE, { apply: true }],
};
const isWrite = (sql) => /^(INSERT|UPDATE|DELETE)/.test(sql);
/** รันงานแล้วคืนคำสั่งที่ถึง server */
const trace = async (handler, body) => {
  server.log.length = 0;
  db.his.length = 0;
  return [await post(handler, body), server.log.slice()];
};

test("คิว: ถือตั้งแต่ก่อนอ่านสมุดหรือ HOSxP ครั้งแรกจนเขียนเสร็จ ทุกคำสั่งที่เขียนและอ่านสมุดใช้ connection ที่ถือคิว ; ดูก่อนปรับไม่เข้าคิว", async () => {
  await setUp();
  db.ipt = [admit(AN, J, "Y", { uc_money: "18600" })];
  fake.afterHis = () => assert.ok(server.locks.has("ar_sync"));
  for (const [name, [handler, body]] of Object.entries(ENTRIES)) {
    db.ipt[0].uc_money = String(Number(db.ipt[0].uc_money) + 1);
    const [[status], log] = await trace(handler, body);
    assert.equal(status, 200, name);
    const id = log[0].id;
    assert.deepEqual([log[0].sql, log.at(-1).sql, log.at(-1).id], ["SELECT pg_try_advisory_lock(hashtext($1)) AS ok", "SELECT pg_advisory_unlock(hashtext($1)) AS ok", id], name);
    // นอก connection ที่ถือคิวมีแค่การอ่านกติกาของ loadRules
    assert.ok(log.filter((x) => x.id !== id).every((x) => /^SELECT .* FROM ar_(right|right_pttype|account_rule)$/.test(x.sql)), name);
    if (name !== "ยืนยันปรับสมุด") assert.ok(log.some((x) => isWrite(x.sql) && x.sql.includes("ar_sync_log")) && log.some((x) => x.sql.startsWith("INSERT INTO ar_ledger")), name);
    // ลำดับ lock ar_sync -> ar_ledger และไม่มี transaction เปิดค้างตอนอ่าน HOSxP
    assert.ok(log.findIndex((x) => x.sql.includes("pg_advisory_xact_lock")) > 0, name);
  }
  fake.afterHis = async () => assert.ok(!server.clients.some((c) => c.tx));
  for (const [handler, body] of Object.values(ENTRIES)) assert.equal((await post(handler, body))[0], 200);
  fake.afterHis = null;
  const [[status], log] = await trace(RECOMPUTE, { apply: false });
  assert.deepEqual([status, log.some((x) => x.sql.includes("hashtext($1)"))], [200, false]);
  assert.deepEqual([server.locks.size, server.pool.totalCount - server.pool.idleCount], [0, 0]);
});

test("คิวไม่ว่าง (process เดียวกันและ process อื่น): ทุกทางตอบ 409 code busy ทันที ไม่มีแถว log ไม่อ่านสมุดหรือ HOSxP ; ดูก่อนปรับและงานอื่นที่ใช้ ar_ledger ยังทำได้", async () => {
  await setUp();
  const logs = db.logs.length;
  const refused = async () => {
    for (const [name, [handler, body]] of Object.entries(ENTRIES)) {
      const n = server.log.length;
      const [status, out] = await post(handler, body);
      assert.deepEqual([status, out.code, out.error], [409, "busy", "มีการดึงยอดหรือปรับสมุดลูกหนี้ทำอยู่ รอให้เสร็จแล้วลองใหม่"], name);
      assert.ok(server.log.slice(n).every((x) => x.sql.includes("pg_try_advisory_lock")), name);
    }
    assert.deepEqual([db.logs.length, db.his.length], [logs, 0]);
    assert.equal((await post(RECOMPUTE, { apply: false }))[0], 200);
    const { locked } = await import("./sync.ts"); // ar-settle และงานอื่นใช้ตัวนี้
    assert.equal(await locked(async () => "settled"), "settled");
    db.his.length = 0;
  };
  db.his.length = 0;
  server.locks.set("ar_sync", { id: "process อื่น" });
  await refused();
  server.locks.clear();
  let go;
  fake.afterHis = () => new Promise((r) => (go = r));
  const running = daily();
  await flush(10);
  fake.afterHis = null;
  db.his.length = 0;
  db.logs.length--; // แถวของงานที่กำลังทำ
  const started = { mode: "daily" };
  await refused();
  db.logs.push(started);
  go();
  await running;
  for (const [handler, body] of Object.values(ENTRIES)) assert.equal((await post(handler, body))[0], 200);
  // 409 ของงวดปิดไม่มี code busy และไม่แตะคิว
  fake.closed = JM;
  const n = server.log.length;
  const [status, out] = await post(SYNC, { mode: "backfill", month: JM });
  assert.deepEqual([status, out.code, server.log.length], [409, undefined, n]);
  await assert.rejects(runSync({ mode: "backfill", month: "2020-01" }, "test"), RangeError);
  assert.equal(server.log.length, n);
});

test("connection หลุดหรือหมดเวลาระหว่างอ่าน HOSxP: ทุกทางตอบ 503 ให้ตรวจสมุดก่อน งานเดิมไม่เขียนต่อแม้ HOSxP ตอบทีหลัง และแถว log ไม่มีผล", async () => {
  for (const [name, [handler, body]] of Object.entries(ENTRIES)) for (const timeout of [false, true]) {
    const label = `${name} ${timeout}`;
    await setUp();
    db.ipt = [admit(AN, J, "Y", { uc_money: "19000" })];
    let answer;
    fake.afterHis = () => new Promise((r) => (answer = r));
    if (timeout) mock.timers.enable({ apis: ["setTimeout"] });
    const rows = await added(async () => {
      const running = post(handler, body);
      await flush(10);
      assert.ok(answer, label);
      fake.afterHis = null;
      const holder = server.locks.get("ar_sync");
      if (timeout) mock.timers.tick(10 * 60_000);
      else holder.drop();
      const [status, out] = await running;
      mock.timers.reset();
      assert.deepEqual([status, out.code, out.error.includes(timeout ? "เกิน 10 นาที" : "หลุด"), out.error.endsWith("ตรวจสมุดลูกหนี้ก่อนลองใหม่")], [503, undefined, true, true], label);
      server.log.length = 0;
      answer();
      await flush(20);
      assert.ok(!server.log.some((x) => isWrite(x.sql) || x.id === holder.id), label);
    });
    assert.deepEqual(rows, [], label);
    const last = db.logs.at(-1);
    if (body.mode) assert.deepEqual([last.mode, last.stored], [body.mode, undefined], label);
    assert.equal((await post(handler, body))[0], 200, label); // คิวว่างแล้ว งานใหม่ทำได้
  }
});

test("หลุดระหว่างเขียน = ROLLBACK ชุดนั้น ชุดก่อนหน้าคงอยู่ ; หลุดหรือหมดเวลาที่ COMMIT หรือระหว่างรอ ar_ledger บอกผลตามจริง", async () => {
  const [A, B] = ["690000021", "690000022"];
  const start = () => Object.assign(db, { ledger: [], ipt: [admit(A, "2026-08-10", "Y"), admit(B, "2026-11-20", "Y")] });
  start();
  server.run = async (sql, params, c) => {
    if (sql.startsWith("INSERT INTO ar_ledger") && params[0].includes(B)) return c.drop(), [];
    return fake.insight(sql, params, c);
  };
  let [status, out] = await post(SYNC, { mode: "daily" });
  assert.deepEqual([status, out.error.includes("ไม่ทราบ"), out.error.includes("ชุดก่อนหน้าอาจบันทึกแล้ว"), Object.keys(balances())], [503, false, true, [A]]);
  server.run = (sql, params, c) => fake.insight(sql, params, c);

  start();
  fake.onQuery = (sql, c) => { if (sql === "COMMIT") c.drop(); };
  [status, out] = await post(SYNC, { mode: "daily" });
  assert.deepEqual([status, out.error.includes("ไม่ทราบว่ารายการชุดสุดท้ายบันทึกแล้วหรือไม่")], [503, true]);

  start();
  fake.onQuery = (sql) => (sql === "COMMIT" ? new Promise(() => {}) : undefined);
  mock.timers.enable({ apis: ["setTimeout"] });
  let running = post(SYNC, { mode: "daily" });
  await flush(20);
  mock.timers.tick(10 * 60_000);
  [status, out] = await running;
  assert.deepEqual([status, out.error.includes("ไม่ทราบ"), out.error.includes("เกิน 10 นาที")], [503, true, true]);
  mock.timers.reset();
  fake.onQuery = null;

  start();
  server.locks.set("ar_ledger", { id: "ar-settle" });
  mock.timers.enable({ apis: ["setTimeout"] });
  running = post(SYNC, { mode: "daily" });
  await flush(20);
  mock.timers.tick(10 * 60_000);
  [status, out] = await running;
  assert.deepEqual([status, out.error.includes("ไม่ทราบ")], [503, false]);
  mock.timers.reset();
  server.locks.delete("ar_ledger");
  await flush(20);
  assert.deepEqual(db.ledger, []);
  await daily();
  assert.deepEqual(Object.keys(balances()), [A, B]);
});

test("งานซ้อนกันที่เคยทำให้สมุดผิด: ไม่มีคิว (แอปรุ่นเก่า) ผิดจริง ; ทุกงานอยู่ในคิว งานที่แทรกถูกปฏิเสธ แล้วรันใหม่ได้ผลถูกต้อง", async () => {
  const CASES = {
    // ยืนยันปรับสมุดอ่านก่อนมีหนี้ แล้วรวมหนี้ย่อยที่เพิ่งตั้งกลับหนี้หลัก
    "ปรับสมุดกับหนี้ที่เพิ่งตั้ง": { first: () => recomputeLedger(true), before: () => { db.ipt = []; }, change: () => { db.ipt = [admit(AN, J, "Y")]; }, good: FULL, bad: { [AN]: 18512, [CR]: 0, [LENS]: 0 } },
    // ยอดเก่าที่อ่านไว้ก่อนทับยอดใหม่กว่า
    ยอดเก่าทับยอดใหม่: { first: daily, before: setUp, change: () => { db.ipt = [admit(AN, J, "Y", { uc_money: "18612" })]; }, good: { ...FULL, [AN]: 15312 }, bad: FULL },
    // อ่านว่าล็อกอยู่ แล้วอีกงานกลับรายการเพราะปลดล็อก งานแรกตั้งคืน
    "ตั้งคืนหนี้ที่ปลดล็อกแล้ว": { first: daily, before: setUp, change: () => { db.ipt = [admit(AN, J, "N")]; }, good: { [AN]: 0, [CR]: 0, [LENS]: 0 }, bad: FULL },
  };
  for (const [name, { first, before, change, good, bad }] of Object.entries(CASES)) for (const queue of [false, true]) {
    db.ledger = [];
    fake.funds[AN] = SPLIT;
    await before();
    db.his.length = 0;
    let refused = false, fired = false;
    fake.beforeLock = async () => {
      const last = db.his.findLast(([sql]) => sql === RANGE);
      if (fired || (first === daily && (!last || J < last[1][0] || J > last[1][1]))) return;
      fired = true;
      change();
      if (queue) await assert.rejects(daily(), InsightBusyError).then(() => { refused = true; });
      else await withoutQueue(daily);
    };
    await first();
    fake.beforeLock = null;
    assert.deepEqual([fired, refused], [true, queue], name);
    if (queue) {
      await daily();
      assert.deepEqual(balances(), good, name);
      assert.deepEqual(await added(async () => { await first(); await daily(); }), [], name);
    } else assert.deepEqual(balances(), bad, name);
  }
});

test("N5 ฝั่งผู้ป่วยนอก: recompute ที่อ่านก่อนมีหนี้ เขียนบัญชีและที่ตั้งหน่วยบริการผิดให้หนี้ที่เพิ่งตั้ง (ไม่มีคิว) ; ในคิวงานที่แทรกถูกปฏิเสธ แล้วรันใหม่ได้บัญชีถูก", async () => {
  const REF = "501", at203 = { account_code: "1102050101.203", hospmain_chwpart: "65", hospmain_type: "5" };
  const opRule = (loc, account_code, cap = null) => ({ right_code: "UCS", patient_type: "OP", loc, account_code, cap, debt_pct: null });
  db.rights = [{ code: "UCS", main_hcode: "11252", books_ar: true }];
  db.rules = [opRule("province_moph", "1102050101.203", "700"), opRule("unknown", "1102050101.216")];
  db.hospcode = [{ hospcode: "10676", chwpart: "65", hospital_type_id: 5 }];
  const debt = { debt_id: REF, vn: "691201080000", debt_date: "2026-12-01", vstdate: "2026-12-01", pttype: "89", hipdata_code: "UCS", amount: "900.00", hospmain: "10676", hospmain_chwpart: "65", hospmain_type: "5" };
  const state = () => ({
    rows: db.ledger.map((l) => [l.kind, l.ref, l.amount]),
    info: [...new Set(db.ledger.map((l) => JSON.stringify({ account_code: l.account_code, hospmain_chwpart: l.hospmain_chwpart, hospmain_type: l.hospmain_type })))].map(JSON.parse),
  });
  const GOOD = { rows: [["set", REF, "900.00"], ["diff", REF, "-200.00"]], info: [at203] };
  for (const queue of [false, true]) {
    Object.assign(db, { ledger: [], opd: [] });
    let fired = false;
    fake.beforeLock = async () => {
      if (fired) return;
      fired = true;
      db.opd = [debt];
      if (queue) await assert.rejects(daily(), InsightBusyError);
      else await withoutQueue(daily);
    };
    await recomputeLedger(true);
    fake.beforeLock = null;
    assert.ok(fired);
    if (!queue) {
      assert.deepEqual(state(), { rows: [...GOOD.rows, ["diff", REF, "200.00"]], info: [{ account_code: "1102050101.216", hospmain_chwpart: null, hospmain_type: null }] });
      continue;
    }
    assert.deepEqual(state(), { rows: [], info: [] });
    await daily();
    await recomputeLedger(true);
    assert.deepEqual(state(), GOOD);
  }
});

test("หนี้หลักย้ายบัญชีแล้ว (ตัวอย่าง -500/-2,800/+3,300, LENS ปรับ -200): รายวัน ย้อนหลัง รายราย และยืนยัน recompute ทุกลำดับไม่ลงแถว และบอกว่าคงการแยกเดิม", async () => {
  const NEW = "1102050101.999";
  const rules = db.rules;
  const apply = () => recomputeLedger(true);
  const RUN = { recompute: apply, daily, month: () => month(JM), case: () => runCaseSync({ an: AN }, "test") };
  for (const order of [["recompute", "daily", "month", "case"], ["daily", "case", "recompute", "month"], ["case", "recompute", "daily", "recompute"]]) {
    db.rules = rules;
    await setUp();
    db.ledger.push(manual(LENS, "-200.00"));
    const before = totals();
    db.rules = rules.map((r) => ({ ...r, account_code: r.account_code === MAIN ? NEW : r.account_code }));
    assert.deepEqual(await added(async () => { for (const step of order) await RUN[step](); }), [], order.join());
    assert.deepEqual([balances(), totals(), before[LENS]], [FULL, before, 2600]);
    assert.deepEqual([AN, CR, LENS].map((ref) => db.ledger.find((l) => l.ref === ref).account_code), [NEW, SUB, SUB]);
    assert.deepEqual([(await daily()).counts.ipd_split_kept, (await RUN.case()).counts.ipd_split_kept, (await recomputeLedger(false)).settled_skipped], [1, 1, 1]);
  }
  // ไม่ตัดไม่ปรับ: รวมกลับหนี้หลักเหมือนเดิม
  db.rules = rules;
  await setUp();
  db.rules = rules.map((r) => ({ ...r, account_code: r.account_code === MAIN ? NEW : r.account_code }));
  assert.deepEqual((await added(daily)).map((r) => [r[1], r[3]]), [[CR, "-500.00"], [LENS, "-2800.00"], [AN, "3300.00"]]);
});

test("ใบที่ยกเลิกหลังปรับด้วยมือหรือตัดแล้ว: ยังลดหนี้เหมือนเดิม (ข้อ 20) แต่นับเป็นจำนวนล้วนหลัง COMMIT แม้รายนั้นถูกพักในรอบเดียวกัน ; แถวเก่าไม่แสดง", async () => {
  const REF = "501", VN = "691201080000";
  const row = (ref, account_code, amount, o = {}) => ({
    source: "rcpt_debt", kind: "set", ref, vn: VN, an: null, patient_type: "OP", ref_date: "2026-11-30", entry_date: "2026-11-30", pttype: "89", hipdata_code: "UCS",
    hospmain: null, hospmain_chwpart: null, hospmain_type: null, account_code, amount, ...o,
  });
  const other = { source: "manual", kind: "adjust" };
  const total = (ref) => db.ledger.filter((l) => l.ref === ref).reduce((n, l) => n + Number(l.amount), 0);
  const start = (extra) => {
    db.ledger = [row(REF, "1102050101.201", "700.00"), row(`${REF}:CR`, "1102050101.216", "300.00"), ...extra];
    // HOSxP เปลี่ยนยอดเป็น 0 (planOpd พัก) และยกเลิกใบในรอบเดียวกัน
    db.opd = [{ debt_id: REF, vn: VN, debt_date: "2026-11-30", vstdate: "2026-11-30", pttype: "89", hipdata_code: "UCS", amount: "0", hospmain: null, hospmain_chwpart: null, hospmain_type: null }];
    db.cancels = [{ debt_id: REF, vn: VN, cancel_datetime: "2026-12-01 09:00:00" }];
  };
  db.rules = [...db.rules, { right_code: "UCS", patient_type: "OP", loc: "any", account_code: "1102050101.201", cap: null, debt_pct: null }];
  const get = async () => (await (await LEDGER({ nextUrl: new URL("http://x/?month=2026-12") })).json()).cancelTouched.n;
  db.logs.push({ mode: "daily", stored: { opd_rows: 3 } }); // แถวเก่า
  assert.equal(await get(), 0);

  for (const extra of [[row(REF, null, "-700.00", other)], [row(`${REF}:CR`, null, "-300.00", { source: "stm", kind: "settle" })]]) {
    start(extra);
    const log = await daily();
    assert.deepEqual([log.held, log.counts.opd_cancel_touched, "held" in db.logs.at(-1).stored], [null, 1, false]);
    assert.deepEqual(db.ledger.filter((l) => l.kind === "cancel").map((l) => [l.ref, l.amount]), [[REF, "-700.00"], [`${REF}:CR`, "-300.00"]]);
    assert.deepEqual([total(REF), total(`${REF}:CR`)], extra[0].source === "manual" ? [-700, 0] : [0, -300]);
    assert.ok(!JSON.stringify(log.counts).includes(REF));
    assert.equal((await daily()).counts.opd_cancel_touched, undefined); // นับเฉพาะรอบที่ลดหนี้
  }
  assert.equal(await get(), 2);
  // ไม่ touched = ไม่นับ
  start([]);
  assert.equal((await daily()).counts.opd_cancel_touched, undefined);
  // ชุดยกเลิกถูก ROLLBACK = ไม่นับ แต่รายที่พักยังอยู่
  start([row(REF, null, "-700.00", other)]);
  fake.onInsert = () => { throw new Error("insert failed"); };
  const failed = await runSync({ mode: "daily" }, "test");
  fake.onInsert = null;
  assert.deepEqual([failed.error, failed.counts.opd_cancel_touched, failed.held], ["ผู้ป่วยนอก: insert failed", undefined, { total: 1, items: [{ patient_type: "OP", ref: REF, reason: "zero" }], partial: true }]);
  // ดึงใหม่รายราย (ปรับด้วยมืออย่างเดียว) เตือนให้ตรวจยอดติดลบ
  const [status, body] = await post(CASE_SYNC, { vn: VN });
  assert.deepEqual([status, body.entries, body.held, body.counts.opd_cancel_touched, total(REF)], [200, 2, [], 1, -700]);
  assert.ok(caseOutcome(body).warn && caseOutcome(body).text.includes("ตรวจว่าคงเหลือติดลบหรือไม่"));
  assert.equal(await get(), 3);
  // CANCEL_TOUCHED_SQL แปลงเป็น int: ตัวนับทุกตัวที่บันทึกต้องเป็นจำนวนเต็มไม่ติดลบ
  for (const { stored } of db.logs) for (const [k, n] of Object.entries(stored)) if (k !== "held") assert.ok(Number.isSafeInteger(n) && n >= 0, k);
  // query นี้ล้ม: หน้ายังได้ส่วนอื่นครบ และบอกว่าโหลดไม่ได้ (null) ไม่ใช่ 0 ; query อื่นล้มไม่ถูกกลบ
  db.heldRuns = [{ mode: "case", found_at: "2026-12-01 09:00", held: HELD("zero"), status: "ok" }];
  const page = () => LEDGER({ nextUrl: new URL("http://x/?month=2026-12") });
  const ok = await (await page()).json();
  db.cancelTouchedError = true;
  const res = await page();
  assert.deepEqual([res.status, await res.json()], [200, { ...ok, cancelTouched: null }]);
  assert.deepEqual(ok.held.cases.map((c) => c.ref), [AN]);
  const { insight } = fake;
  fake.insight = async (sql, ...a) => (sql === HELD_RUNS_SQL ? Promise.reject(new Error("held failed")) : insight(sql, ...a));
  await assert.rejects(page(), /held failed/);
});

// ---- recompute กับครอบครัวที่ตัดแล้ว (S5 ข้อ ก) ----
const NEW_ACCOUNT = "1102050101.999";
const snapshot = () => JSON.parse(JSON.stringify(db.ledger));
/** แถวตัดหนี้/ปรับด้วยมือที่คัดลอกบัญชีและข้อมูลสิทธิของ ref เหมือนของจริง */
const onRef = (row) => ({ ...db.ledger.find((l) => l.ref === row.ref && l.kind === "set"), ...row });
const moveRules = (rules, from = MAIN) => rules.map((r) => ({ ...r, account_code: r.account_code === from ? NEW_ACCOUNT : r.account_code }));
/** ดูก่อน แล้วยืนยันสองครั้ง ; คืน response ของทุกครั้ง */
const threeTimes = async () => {
  const out = [];
  for (const apply of [false, true, true]) {
    const [status, body] = await post(RECOMPUTE, { apply });
    assert.deepEqual([status, body.applied], [200, apply]);
    out.push(body);
  }
  return out;
};

test("recompute: ตัดที่หนี้หลัก :CR หรือ :LENS แล้ว บัญชีและข้อมูลสิทธิทุกช่องของทุกแถว (รวมแถวรับชำระ) คงเดิม นับครั้งเดียว ทั้งดูก่อนและยืนยันซ้ำ ; ปรับด้วยมืออย่างเดียวยังเปลี่ยนตามกติกา", async () => {
  const rules = db.rules;
  const CHANGES = {
    pttype: { pttype: "S1" }, hipdata_code: { hipdata_code: "XXX" }, hospmain: { hospmain: "99999" }, hospmain_chwpart: { hospmain_chwpart: "10" },
    hospmain_type: { hospmain_type: "9" }, สิทธิที่ไม่ตั้งลูกหนี้: { pttype: "26" }, กติกาบัญชี: {}, "กติกาและสิทธิ": { hospmain: "99999" },
  };
  for (const [name, change] of Object.entries(CHANGES)) for (const ref of [AN, CR, LENS]) for (const row of [settle(ref, "-100.00"), diffRow(ref, "-100.00"), manual(ref, "-100.00")]) {
    db.rules = rules;
    await setUp();
    db.ledger.push(onRef(row));
    db.ipt = [admit(AN, J, "Y", change)];
    if (name.startsWith("กติกา")) db.rules = moveRules(rules);
    const before = snapshot();
    const results = await threeTimes();
    const label = `${name} ${ref} ${row.source} ${row.kind}`;
    if (row.source === "manual") {
      if (name !== "สิทธิที่ไม่ตั้งลูกหนี้") assert.notDeepEqual(snapshot(), before, label);
      continue;
    }
    assert.deepEqual(snapshot(), before, label);
    const held = name === "สิทธิที่ไม่ตั้งลูกหนี้";
    for (const r of results)
      assert.deepEqual([r.settled_skipped, r.held?.total ?? 0, r.settled_no_account, r.coverage_updated, r.rows_moved, r.rows_inserted, r.diffs, r.no_rule.refs], [held ? 0 : 1, held ? 1 : 0, 0, 0, 0, 0, [], 0], label);
    assert.ok(before.every((l) => isCutDebt({ ref: l.ref, account_code: db.ledger.find((x) => x.ref === l.ref && x.kind === l.kind).account_code, settles_by_stm: true })), label);
  }
});

test("recompute OPD: ที่ตั้งหน่วยบริการเปลี่ยน, admit และไม่มีบัญชี ของรายที่ตัดแล้วคงเดิม (admit นับที่พักอย่างเดียว ไม่มีบัญชีนับแยก) ; ยังไม่ตัดเปลี่ยนเหมือนเดิม ; การปิดงวดยังตรวจแถวที่ไม่มีบัญชี", async () => {
  const VN = "691201080000", FROM = "1102050101.201";
  db.rules = [{ right_code: "UCS", patient_type: "OP", loc: "any", account_code: NEW_ACCOUNT, cap: null, debt_pct: null }];
  db.hospcode = [{ hospcode: "10676", chwpart: "64", hospital_type_id: 7 }];
  const base = { source: "rcpt_debt", kind: "set", vn: VN, an: null, patient_type: "OP", ref_date: "2026-11-30", entry_date: "2026-11-30", pttype: "89", hipdata_code: "UCS", hospmain: "10676", hospmain_chwpart: "65", hospmain_type: "5" };
  const start = (account_code, extra) => {
    db.ledger = [{ ...base, ref: "501", account_code, amount: "700.00" }, { ...base, ref: "501:CR", account_code: "1102050101.216", amount: "300.00" }];
    db.ledger.push(...extra.map((row) => onRef(row)));
  };
  const paidRow = (ref) => ({ source: "stm", kind: "settle", ref, amount: "-100.00" });
  for (const admitted of [[], [VN]]) for (const account of [FROM, null]) for (const ref of ["501", "501:CR"]) {
    fake.admitted = admitted;
    start(account, [paidRow(ref)]);
    const before = snapshot();
    for (const r of await threeTimes()) {
      assert.deepEqual([r.held?.items.map((h) => h.reason) ?? [], r.settled_skipped, r.settled_no_account, r.coverage_updated], [admitted.length ? ["admit"] : [], admitted.length || !account ? 0 : 1, account ? 0 : 1, 0]);
      assert.equal(r.moves.filter((m) => m.from !== m.to).length, 0);
    }
    assert.deepEqual(snapshot(), before);
    // ปรับด้วยมืออย่างเดียว (รวม admit): ย้ายบัญชีและแก้ข้อมูลสิทธิทุก ref เหมือนเดิม รวมเติมบัญชีที่ว่าง
    start(account, [{ ...paidRow(ref), source: "manual", kind: "adjust" }]);
    const [preview] = await threeTimes();
    assert.deepEqual([preview.coverage_updated, preview.settled_no_account], [2, 0]);
    assert.ok(db.ledger.every((l) => l.hospmain_chwpart === "64" && l.hospmain_type === "7" && l.account_code === (l.ref === "501" ? NEW_ACCOUNT : "1102050101.216")));
  }
  assert.ok(readFileSync(new URL("../../admin/ar-periods/route.ts", import.meta.url), "utf8").includes("FROM ar_ledger WHERE account_code IS NULL"));
});

test("recompute กับการตัดหนี้ที่ไม่อยู่ในคิว: ตัดระหว่างอ่านกับ lock = 409 changed ยังไม่เขียนอะไร (ดูก่อนและยืนยัน) ; ตัดก่อนอ่าน = คงเดิม ; ตัดหลัง recompute ได้ lock = รอแล้วเห็นบัญชีใหม่", async () => {
  const rules = db.rules;
  const { locked } = await import("./sync.ts");
  const start = async () => {
    db.rules = rules;
    await setUp();
    db.rules = moveRules(rules);
    db.ipt = [admit(AN, J, "Y", { hospmain: "99999" })];
    server.log.length = 0;
  };
  const refused = ([status, body], before) => {
    assert.deepEqual([status, body], [409, { error: 'มีการตัดหนี้ระหว่างคำนวณ ระบบหยุดแล้วและยังไม่ได้บันทึกอะไร กด "ดูผลก่อนปรับ" ใหม่', code: "changed" }]);
    assert.ok(!server.log.some((x) => isWrite(x.sql)));
    assert.deepEqual(snapshot().slice(0, before.length), before);
    assert.deepEqual([server.locks.size, server.pool.totalCount - server.pool.idleCount], [0, 0]);
  };
  for (const apply of [false, true]) for (const ref of [AN, CR, LENS]) {
    // ตัดเสร็จหลังอ่านครั้งแรก
    await start();
    let before = snapshot();
    fake.beforeLock = async () => {
      fake.beforeLock = null;
      await locked(async () => db.ledger.push(onRef(settle(ref, "-100.00"))));
    };
    refused(await post(RECOMPUTE, { apply }), before);
    // กดใหม่: รายที่ตัดแล้วคงเดิม
    const cut = snapshot();
    const [status, body] = await post(RECOMPUTE, { apply });
    assert.deepEqual([status, body.settled_skipped, snapshot()], [200, 1, cut]);

    // การตัดถือ lock อยู่ก่อน recompute รอ lock แล้วเห็นการตัด
    await start();
    before = snapshot();
    let go;
    const cutting = locked(async () => {
      await new Promise((r) => (go = r));
      db.ledger.push(onRef(settle(ref, "-100.00")));
    });
    await flush(10);
    const waiting = post(RECOMPUTE, { apply });
    await flush(20);
    go();
    await cutting;
    refused(await waiting, before);
  }
  // จำนวนครอบครัวที่ตัดแล้วเท่าเดิมแต่เป็นคนละราย ก็ต้องหยุด
  const OTHER = "690000002";
  await start();
  db.ipt.push(admit(OTHER, J, "Y"));
  await month(JM);
  db.ledger.push(onRef(settle(AN, "-100.00")));
  server.log.length = 0;
  fake.beforeLock = async () => {
    fake.beforeLock = null;
    db.ledger = [...db.ledger.filter((l) => l.source !== "stm"), onRef({ ...settle(OTHER, "-100.00"), an: OTHER })];
  };
  refused(await post(RECOMPUTE, { apply: true }), snapshot().filter((l) => l.source !== "stm"));
  // recompute ได้ lock ก่อน: การตัดรอ แล้วอ่านบัญชีที่ย้ายแล้ว แถวรับชำระจึงใช้บัญชีใหม่
  await start();
  let cutting, seen;
  fake.onQuery = async (sql) => {
    if (cutting || !sql.startsWith("UPDATE ar_ledger l SET account_code")) return;
    cutting = locked(async () => {
      seen = db.ledger.find((l) => l.ref === AN).account_code;
      db.ledger.push(onRef(settle(AN, "-100.00")));
    });
    await flush(10);
    assert.equal(seen, undefined);
  };
  const [status, body] = await post(RECOMPUTE, { apply: true });
  fake.onQuery = null;
  await cutting;
  assert.deepEqual([status, body.applied, seen, db.ledger.at(-1).account_code], [200, true, NEW_ACCOUNT, NEW_ACCOUNT]);
  const cut = snapshot();
  await threeTimes();
  assert.deepEqual(snapshot(), cut);
  // ปรับด้วยมือหรือรายอื่นที่ยังไม่ตัดเปลี่ยนระหว่างนั้น ไม่ต้องหยุด
  await start();
  fake.beforeLock = async () => {
    fake.beforeLock = null;
    db.ledger.push(onRef(manual(AN, "-100.00")));
  };
  assert.equal((await post(RECOMPUTE, { apply: true }))[0], 200);
});

// ---- CR เป็นยอดของทั้ง visit: ต้องเห็นทุกใบของ VN แม้อยู่นอกช่วงที่ดึง (C1) และ sync กับ recompute ต้องนิ่งที่ผลเดียวกัน (C2) ----
const V1 = "691120080000", MAIN_OP = "1102050101.201", CR_OP = "1102050101.216";
const slip = (id, debt_date, amount, o = {}) => ({
  debt_id: id, vn: V1, debt_date, vstdate: "2026-10-20", pttype: "89", hipdata_code: "UCS", amount: String(amount), hospmain: null, hospmain_chwpart: null, hospmain_type: null, status: null, an: null, ...o,
});
const opStart = (opd, crs) => {
  Object.assign(db, { ledger: [], opd, cancels: [], vnChunks: [], vnRefs: [], logs: [] });
  fake.fundRules = [{ account_op: CR_OP, code: "HC" }];
  fake.admitted = [];
  for (const [vn, amount] of Object.entries(crs)) fake.funds[vn] = [{ code: "HC", amount }];
  if (!db.rules.some((r) => r.patient_type === "OP")) db.rules = [...db.rules, { right_code: "UCS", patient_type: "OP", loc: "any", account_code: MAIN_OP, cap: null, debt_pct: null }];
};
const hosxp = (ref) => Math.round(db.ledger.filter((l) => l.ref === String(ref) && l.source === "rcpt_debt").reduce((n, l) => n + Number(l.amount), 0) * 100) / 100;
const crs = (...ids) => ids.map((id) => hosxp(`${id}:CR`));
const onDay = (today) => { fake.today = today; return daily(); };
const apply = () => recomputeLedger(true);
const caseOf = (vn) => runCaseSync({ vn }, "test");
/** match = บอกว่ายอดที่ลงจาก HOSxP ตรง, rule = ไม่ต้องลงรายการตามกติกา */
const claim = (text) => (text.includes("ตรงกับ HOSxP แล้ว") ? "match" : text.includes("ไม่ต้องลงรายการตามกติกา") ? "rule" : false);

test("C1 รายวัน: ใบ 1 (1,000, 20 พ.ย.) หลุดช่วง 14 วัน ใบ 2 (500, 22 พ.ย.) ไม่ได้ CR 300 ซ้ำ ; recompute รายราย และคืนถัดไปไม่มีแถวใหม่", async () => {
  opStart([slip(1, "2026-11-20", 1000), slip(2, "2026-11-22", 500)], { [V1]: 300 });
  await onDay("2026-12-03");
  assert.deepEqual(crs(1, 2), [300, 0]);
  const more = await added(async () => {
    for (const day of ["2026-12-04", "2026-12-05", "2026-12-06"]) {
      const log = await onDay(day);
      assert.deepEqual([log.counts.opd_rows, log.counts.opd_extra_rows ?? 0, log.counts.opd_outside_set], day < "2026-12-06" ? [1, 1, undefined] : [0, 0, undefined], day);
      await apply();
      await caseOf(V1);
    }
  });
  assert.deepEqual(more, []);
  assert.deepEqual([crs(1, 2), hosxp(1), hosxp(2)], [[300, 0], 700, 500]);
});

test("C1 ย้อนหลัง: ใบ 31 ต.ค. และ 2 พ.ย. (และ VN ที่มีใบ 4 เดือน) ได้ผลเดียวกันทุกลำดับเดือน ใบนอกเดือนตั้งลงวันรับบริการและนับแยก", async () => {
  const opd = [slip(1, "2026-10-31", 200), slip(2, "2026-11-02", 500)];
  const wide = [slip(1, "2026-08-31", 100), slip(2, "2026-09-30", 100), slip(3, "2026-10-01", 50), slip(4, "2026-11-30", 1000)];
  for (const [slips, months, want] of [[opd, ["2026-10", "2026-11"], [200, 100]], [wide, ["2026-08", "2026-09", "2026-10", "2026-11"], [100, 100, 50, 50]]]) {
    for (const order of [months, [...months].reverse(), [months.at(-1), ...months.slice(0, -1)]]) {
      opStart(slips, { [V1]: 300 });
      const logs = [];
      const run = async () => { for (const m of order) logs.push(await month(m)); };
      await run();
      assert.deepEqual(crs(...slips.map((s) => s.debt_id)), want, order.join());
      assert.equal(logs[0].counts.opd_outside_set, slips.length - 1);
      assert.ok(logs.slice(1).every((l) => l.counts.opd_outside_set === undefined));
      assert.deepEqual([...new Set(db.ledger.flatMap((l) => [l.ref_date, l.entry_date]))], ["2026-10-20"]); // วันรับบริการ ไม่ใช่ debt_date หรือเดือนที่รัน
      assert.deepEqual(await added(async () => { await run(); await apply(); await caseOf(V1); }), [], order.join());
    }
  }
});

test("C1 แถวผิดเดิม 300/300: sync รอบถัดไปแก้รายที่ไม่ touched เอง ; touched คงไว้ นับ และยอดรวมไม่เกินที่ถืออยู่ ; CR ใน HOSxP เป็น 0 ก็เห็นใบนอกช่วง", async () => {
  const start = async (extra = [], his = 300) => {
    opStart([slip(1, "2026-11-20", 1000), slip(2, "2026-11-22", 500)], { [V1]: 300 });
    await onDay("2026-12-03");
    const copy = (ref, o) => ({ ...db.ledger.find((l) => l.ref === "2" && l.kind === "set"), kind: "adjust", ref, ...o });
    db.ledger.push(copy("2", { amount: "-300.00" }), copy("2:CR", { kind: "set", account_code: CR_OP, amount: "300.00" }));
    db.ledger.push(...extra.map((row) => onRef(row)));
    assert.deepEqual(crs(1, 2), [300, 300]);
    fake.funds[V1] = his ? [{ code: "HC", amount: his }] : [];
  };
  const steps = { daily: () => onDay("2026-12-04"), month: () => month("2026-11"), case: () => caseOf(V1), apply };
  for (const first of Object.keys(steps)) for (const his of [300, 100, 0]) {
    await start([], his);
    await steps[first]();
    assert.deepEqual([crs(1, 2), hosxp(1) + hosxp("1:CR"), hosxp(2) + hosxp("2:CR")], [[his, 0], 1000, 500], `${first} ${his}`);
    assert.deepEqual(await added(async () => { for (const f of Object.values(steps)) await f(); }), [], first);
  }
  const op = (source, kind, ref) => ({ source, kind, ref, amount: "-50.00" });
  for (const row of [op("stm", "settle", "2:CR"), op("stm", "settle", "2"), op("manual", "adjust", "2:CR"), op("manual", "adjust", "2")]) for (const first of ["daily", "month", "apply"]) {
    await start([row]);
    const out = await steps[first]();
    assert.deepEqual(crs(1, 2), [0, 300], first); // ใบ 2 ถือไว้ 300 = HOSxP ใบ 1 จึงไม่ได้
    await start([row, op("stm", "settle", "1:CR")]);
    const both = await steps[first]();
    assert.deepEqual(crs(1, 2), [300, 300]);
    assert.ok(out && (first === "apply" ? both.settled_skipped : both.counts.opd_split_kept) >= 1);
    assert.deepEqual(await added(async () => { await onDay("2026-12-04"); await month("2026-11"); await apply(); }), []);
  }
});

// AE/AE_DRUG ย้ายตาม REP ล่าสุด (CR_SPLIT.rep): REP มาหลังใบพ้นช่วงรายวัน 14 วัน รายวันอ่าน VN ซ้ำจาก REP_SQL ; ตัดเหมาจ่ายแล้วไม่ย้าย (opd_split_kept)
const OPAE = "อุบัติเหตุฉุกเฉิน (AE) / OPAE (1.1*4*5)";
const AE_RULES = [
  { account_op: CR_OP, code: "HC_DRUG", rep_keys: ["DRUG"], rep_sub_funds: ["HERB_FS"] },
  { account_op: CR_OP, code: "AE", rep_keys: [OPAE], rep_sub_funds: [] },
  { account_op: CR_OP, code: "AE_DRUG", rep_keys: ["DRUG"], rep_sub_funds: ["OPAE-DRUG"] },
];
test("AE จาก REP: รายวันที่ใบพ้นช่วงแล้วย้าย 450 ไป :CR ครั้งเดียว ทุกทางนิ่ง ; REP ไม่จ่ายแล้วดึงย้อนหลังคืน .201 ; ตัดเหมาจ่ายแล้วคงไว้และนับ", async () => {
  const start = () => {
    opStart([slip(1, "2026-11-20", 1000)], {});
    fake.fundRules = AE_RULES;
    fake.rep = {};
    fake.repRows = [];
    db.repSql = [];
  };
  const repArrives = () => {
    fake.rep[V1] = { fund_amounts: { [OPAE]: 400, DRUG: 50 }, sub_fund: ["OPAE", "OPAE-DRUG"] };
    fake.repRows = [{ vn: V1, key: OPAE, sub_fund: ["OPAE", "OPAE-DRUG"] }];
  };
  try {
    start();
    await onDay("2026-11-21");
    assert.deepEqual([crs(1), hosxp(1)], [[0], 1000]);
    repArrives();
    const log = await onDay("2026-12-10");
    assert.deepEqual([crs(1), hosxp(1), log.counts.opd_rows ?? 0, log.counts.opd_rep_reads], [[450], 550, 0, 1]);
    assert.deepEqual(db.repSql.at(-1), ["2026-10-27", "2026-11-27", [OPAE, "DRUG"]]);
    assert.deepEqual(db.ledger.filter((l) => l.ref === "1:CR").map((l) => [l.kind, l.account_code, l.entry_date]), [["set", CR_OP, "2026-10-20"]]); // แยกครั้งแรกลงวันรับบริการ
    assert.deepEqual(await added(async () => { await onDay("2026-12-11"); await apply(); await caseOf(V1); await month("2026-11"); }), []);
    // REP ใหม่ไม่จ่าย AE: รายวันไม่เห็น (shortcut) ดึงย้อนหลังคืนยอด
    fake.rep[V1] = { fund_amounts: {}, sub_fund: [] };
    fake.repRows = [];
    await onDay("2026-12-12");
    assert.deepEqual(crs(1), [450]);
    await month("2026-11");
    assert.deepEqual([crs(1), hosxp(1)], [[0], 1000]);

    // recompute อย่างเดียวได้ผลเดียวกับรายวัน
    start();
    await onDay("2026-11-21");
    repArrives();
    await apply();
    assert.deepEqual(crs(1), [450]);
    assert.deepEqual(await added(async () => { await onDay("2026-12-10"); await caseOf(V1); }), []);

    // ตัดเหมาจ่ายก่อน REP มา: ไม่ย้าย นับ split_kept
    start();
    await onDay("2026-11-21");
    db.ledger.push(onRef({ source: "capitation", kind: "settle", ref: "1", amount: "-1000.00" }));
    repArrives();
    const kept = await onDay("2026-12-10");
    assert.deepEqual([crs(1), kept.counts.opd_split_kept], [[0], 1]);
  } finally {
    fake.rep = {};
    fake.repRows = [];
  }
});

test("ใบที่ยกเลิก: ใบที่เหลือได้ CR ในรอบเดียวกันทั้งในช่วงและนอกช่วง (นอกช่วงอ่าน CR ตาม VN และนับ) ; รายการยกเลิกที่ยังไม่อยู่ในรอบนี้ปลอดภัยและนิ่งในรอบถัดไป ; บัญชีของ planCancels เดิม", async () => {
  const cancel = (id, at) => {
    db.cancels.push({ debt_id: id, vn: V1, cancel_datetime: `${at} 09:00:00` });
    db.opd.find((d) => d.debt_id === id).status = "ABORT";
  };
  const calls = [];
  fake.onSubfund = (side, keys, opts) => side === "OP" && calls.push([keys.length, !!opts.range]);
  // ในช่วง: ยกเลิกใบ 1 ออกใบ 2 แทน
  opStart([slip(1, "2026-11-25", 1000)], { [V1]: 300 });
  await onDay("2026-12-01");
  db.opd.push(slip(2, "2026-12-02", 1000));
  cancel(1, "2026-12-02");
  assert.deepEqual((await added(() => onDay("2026-12-02"))).map((r) => [r[0], r[1], r[3]]), [["set", "2", "700.00"], ["set", "2:CR", "300.00"], ["cancel", "1", "-700.00"], ["cancel", "1:CR", "-300.00"]]);
  assert.deepEqual(await added(async () => { await onDay("2026-12-03"); await apply(); await caseOf(V1); await month("2026-11"); }), []);

  // นอกช่วงทั้งสองใบ
  opStart([slip(1, "2026-10-20", 1000), slip(2, "2026-10-21", 500)], { [V1]: 300 });
  await month("2026-10");
  assert.deepEqual(crs(1, 2), [300, 0]);
  cancel(1, "2026-12-01");
  calls.length = 0;
  let log = await onDay("2026-12-02");
  assert.deepEqual([crs(1, 2), log.counts.opd_rows, log.counts.opd_cr_reads, calls], [[0, 300], 0, 1, [[1, false]]]); // ตาม VN ไม่ส่งช่วงวันที่
  log = await onDay("2026-12-03");
  assert.deepEqual([log.counts.opd_cr_reads, await added(async () => { await onDay("2026-12-03"); await apply(); await caseOf(V1); })], [undefined, []]);
  // ไม่มีใบอื่น หรือ admit แล้ว = ไม่อ่าน opitemrece เพิ่ม
  for (const o of [null, { an: "690012345" }]) {
    opStart([slip(1, "2026-10-20", 1000), ...(o ? [slip(2, "2026-10-21", 500)] : [])], { [V1]: 300 });
    await month("2026-10");
    if (o) db.opd.forEach((d) => Object.assign(d, o));
    cancel(1, "2026-12-01");
    calls.length = 0;
    log = await onDay("2026-12-02");
    assert.deepEqual([calls, log.counts.opd_cr_reads, crs(1, 2)], [[], undefined, [0, 0]]);
  }

  // HOSxP ยกเลิกระหว่างอ่าน (หลังอ่านรายการยกเลิก / หลังอ่านใบในช่วง): รอบนี้ CR รวมไม่เกิน HOSxP รอบถัดไปถูก
  for (const when of ["cancel", "range", "vns"]) {
    opStart([slip(1, "2026-11-25", 1000)], { [V1]: 300 });
    await onDay("2026-11-30");
    db.opd.push(slip(2, "2026-12-01", 1000));
    fake.afterOpd = (kind) => {
      if (kind !== when) return;
      fake.afterOpd = null;
      cancel(1, "2026-12-01");
    };
    await onDay("2026-12-01");
    assert.equal(fake.afterOpd, null, when);
    assert.ok(crs(1, 2).reduce((a, b) => a + b) <= 300, when);
    await onDay("2026-12-02");
    assert.deepEqual([crs(1, 2), hosxp(1), hosxp(2)], [[0, 300], 0, 700], when);
    assert.deepEqual(await added(async () => { await onDay("2026-12-03"); await apply(); await caseOf(V1); }), [], when);
  }
  // ใบที่กำลังยกเลิกไม่นับเป็นใบที่หายไป
  opStart([slip(1, "2026-11-25", 1000), slip(2, "2026-11-26", 500)], { [V1]: 300 });
  await onDay("2026-11-30");
  cancel(1, "2026-12-01");
  log = await onDay("2026-12-01");
  assert.deepEqual([log.counts.opd_missing, crs(1, 2)], [undefined, [0, 300]]);
  // อยู่ในรายการยกเลิกแต่ HOSxP ยังส่งใบมา: ลดครั้งเดียวและไม่รับ CR ; ตัวนับใบยกเลิกที่แตะหนี้ touched เหมือนเดิม
  for (const paid of [false, true]) {
    opStart([slip(1, "2026-11-25", 1000), slip(2, "2026-11-26", 500)], { [V1]: 300 });
    await onDay("2026-11-30");
    if (paid) db.ledger.push(onRef({ source: "stm", kind: "settle", ref: "1:CR", amount: "-300.00" }));
    db.cancels.push({ debt_id: 1, vn: V1, cancel_datetime: "2026-12-01 09:00:00" });
    log = await onDay("2026-12-01");
    assert.deepEqual([crs(1, 2), hosxp(1), log.counts.opd_cancel_touched, db.ledger.filter((l) => l.kind === "cancel").map((l) => l.amount)], [[0, 300], 0, paid ? 1 : undefined, ["-700.00", "-300.00"]]);
    assert.deepEqual(await added(async () => { await onDay("2026-12-02"); await apply(); }), []);
  }
});

test("ใบในสมุดที่ HOSxP ไม่ส่งมาแล้วและไม่มีรายการยกเลิก: ยอดรวมของหนี้คงเดิม CR ของ VN ไม่เกิน HOSxP sync/รายราย/recompute ได้ผลเดียวกัน และนับให้เห็น", async () => {
  for (const gone of [(d) => { d.status = "ABORT"; }, (d) => db.opd.splice(db.opd.indexOf(d), 1)]) for (const id of [1, 2]) for (const his of [300, 900, 0]) {
    const finals = [];
    for (const first of ["daily", "apply", "case", "month"]) {
      opStart([slip(1, "2026-11-20", 500), slip(2, "2026-11-25", 500)], { [V1]: 300 });
      await onDay("2026-12-01");
      gone(db.opd.find((d) => d.debt_id === id));
      fake.funds[V1] = his ? [{ code: "HC", amount: his }] : [];
      const steps = { daily: () => onDay("2026-12-02"), apply, case: () => caseOf(V1), month: () => month("2026-11") };
      const out = await steps[first]();
      if (first !== "apply") assert.equal(out.counts.opd_missing, 1);
      for (const f of Object.values(steps)) await f();
      assert.deepEqual([hosxp(1) + hosxp("1:CR"), hosxp(2) + hosxp("2:CR")], [500, 500]);
      finals.push(crs(1, 2).join());
      assert.ok(crs(1, 2).reduce((a, b) => a + b) <= his);
      assert.deepEqual(await added(async () => { for (const f of Object.values(steps)) await f(); }), []);
    }
    assert.equal(new Set(finals).size, 1, finals.join(" | "));
  }
  // HOSxP ไม่ส่งใบใดของ VN เลย: รายรายไม่อ่านว่า CR เป็น 0
  opStart([slip(1, "2026-11-20", 500), slip(2, "2026-11-25", 500)], { [V1]: 300 });
  await onDay("2026-12-01");
  db.opd.length = 0;
  assert.deepEqual([await added(async () => { await caseOf(V1); await onDay("2026-12-02"); }), crs(1, 2)], [[], [300, 0]]);
  // ยอดใบเปลี่ยนระหว่างอ่านช่วงกับอ่านทั้ง VN: ใช้ชุดที่อ่านทั้ง VN
  opStart([slip(1, "2026-11-20", 500), slip(2, "2026-11-25", 500)], { [V1]: 300 });
  fake.afterOpd = (kind) => { if (kind === "range") db.opd[0].amount = "900"; };
  await onDay("2026-12-01");
  fake.afterOpd = null;
  assert.equal(hosxp(1) + hosxp("1:CR"), 900);
  // สิทธิของหนี้นั้นไม่ตั้งลูกหนี้แล้ว: sync ไม่ปิดหนี้ที่ไม่เห็นใน HOSxP
  opStart([slip(1, "2026-11-20", 500, { pttype: "26" }), slip(2, "2026-11-25", 500)], { [V1]: 300 });
  await onDay("2026-12-01");
  db.ledger.push({ ...db.ledger[0], ref: "3", pttype: "26", amount: "500.00" });
  assert.deepEqual(await added(() => onDay("2026-12-02")), []);
});

test("ดึงใหม่รายราย: สมุดยังมียอดที่ HOSxP ไม่ยืนยัน ห้ามบอกว่ายอดตรง ; ไม่ลงหรือปิดหนี้ใดเพิ่ม และไม่อ่านว่า CR เป็น 0", async () => {
  /** ผ่าน route จริง ; คืน [จำนวนแถวที่ลง, opd_missing, opd_cancel_left, ipd_missing, claim ของข้อความ] */
  const press = async (c) => {
    const n = db.ledger.length;
    const [status, body] = await post(CASE_SYNC, c);
    const { warn, text } = caseOutcome(body);
    assert.deepEqual([status, body.entries, warn && claim(text), body.counts.opd_differs ?? body.counts.ipd_differs], [200, db.ledger.length - n, false, undefined]);
    const { opd_missing = 0, opd_cancel_left = 0, ipd_missing = 0 } = body.counts;
    return [body.entries, opd_missing, opd_cancel_left, ipd_missing, claim(text)];
  };
  const op = () => press({ vn: V1 });
  const start = async (opd, cr = 300) => { opStart(opd, { [V1]: cr }); await onDay("2026-12-01"); };
  const two = () => [slip(1, "2026-11-20", 500), slip(2, "2026-11-25", 500)];
  const fix = (ref, amount) => db.ledger.push(onRef({ source: "manual", kind: "adjust", ref, amount }));

  // HOSxP ไม่ส่งใบใดของ VN และไม่มีรายการยกเลิก: ใบหาย, ABORT, ย้าย VN, debt_date ก่อนวันเริ่มสมุด (query A ไม่คืนแถวทุกแบบ)
  const changes = [{ status: "ABORT", amount: "0" }, { vn: "691120089999" }, { debt_date: "2025-09-30" }];
  for (const gone of [() => { db.opd = []; }, ...changes.map((o) => () => db.opd.forEach((d) => Object.assign(d, o)))]) {
    await start(two());
    gone();
    assert.deepEqual([await op(), await op(), crs(1, 2), hosxp(1), hosxp(2)], [[0, 2, 0, 0, false], [0, 2, 0, 0, false], [300, 0], 200, 500]);
  }
  // มียอดเฉพาะ :CR (ใบที่แยกเป็น CR ทั้งใบ) ; หลักกับ :CR หักกันเป็น 0 พอดีก็ยังมียอดค้างทั้งสอง ref
  await start([slip(1, "2026-11-25", 300)]);
  db.opd = [];
  assert.deepEqual([await op(), hosxp(1), crs(1)], [[0, 1, 0, 0, false], 0, [300]]);
  db.ledger.push(onRef({ ref: "1", kind: "adjust", amount: "-300.00" }));
  assert.deepEqual([await op(), hosxp(1), crs(1)], [[0, 1, 0, 0, false], -300, [300]]);
  // HOSxP ส่งใบยอด 0 ที่ไม่ ABORT = ยืนยันว่าเป็น 0 จึงปรับเป็น 0 แล้วตรง ; ทุก ref เป็น 0 แล้วใบหาย ไม่นับว่าหาย
  await start(two());
  db.opd.forEach((d) => { d.amount = "0"; });
  fake.funds[V1] = [];
  assert.deepEqual([await op(), await op()], [[3, 0, 0, 0, false], [0, 0, 0, 0, "match"]]);
  db.opd = [];
  assert.deepEqual(await op(), [0, 0, 0, 0, "rule"]);
  // ใบหาย: ยอดของ HOSxP เป็น 0 แต่มียอดที่ปรับด้วยมือ หรือปรับด้วยมือจนคงเหลือ 0 แต่ยอดของ HOSxP ยังค้าง ก็ยังไม่ตรง
  fix("1", "50.00");
  assert.deepEqual(await op(), [0, 1, 0, 0, false]);
  await start([slip(1, "2026-11-25", 500)], 0);
  fix("1", "-500.00");
  assert.deepEqual(await op(), [0, 0, 0, 0, "match"]); // HOSxP ยังส่งใบ 500 เท่ายอดที่ลงจาก HOSxP (ส่วนที่ปรับด้วยมือแสดงใน "คงเหลือ")
  db.opd = [];
  assert.deepEqual(await op(), [0, 1, 0, 0, false]);

  // มีรายการยกเลิก: ลดเป็น 0 ไม่นับว่าหาย ; ยกเลิกใบเดียวและอีกใบหาย นับเฉพาะใบที่หาย
  const cancel = (id) => ({ debt_id: id, vn: V1, cancel_datetime: "2026-12-01 09:00:00" });
  for (const [ids, left] of [[[1, 2], 0], [[1], 1]]) {
    await start(two());
    db.opd = [];
    db.cancels = ids.map(cancel);
    assert.deepEqual([await op(), await op()], [[3 - left, left, 0, 0, false], [0, left, 0, 0, left ? false : "rule"]]);
    assert.deepEqual([hosxp(1), hosxp(2), crs(1, 2)], [0, left * 500, [0, 0]]);
  }
  // ปรับด้วยมือก่อนแล้วใบถูกยกเลิก (ข้อ 20): คงเหลือติดลบ กดครั้งต่อไปก็ห้ามบอกว่าตรง ทั้งที่ HOSxP ส่งใบยอด 0 และไม่ส่งใบ
  for (const status of ["ABORT", null]) {
    await start([slip(1, "2026-11-25", 500)], 0);
    fix("1", "-500.00");
    Object.assign(db.opd[0], { status, amount: "0" });
    db.cancels = [cancel(1)];
    const [, body] = await post(CASE_SYNC, { vn: V1 });
    assert.deepEqual([body.entries, body.counts.opd_cancel_touched, body.counts.opd_cancel_left, body.balance], [1, 1, undefined, -500]);
    assert.deepEqual([await op(), await op()], [[0, 0, 1, 0, false], [0, 0, 1, 0, false]]);
  }

  // admit: กลับรายการใบที่ HOSxP ส่งตามกติกาเดิม ใบที่หายไม่แตะแต่ต้องบอก ; HOSxP ส่งครบ = ตรง
  for (const left of [0, 1]) {
    await start(two());
    db.opd.forEach((d) => { d.an = "69"; });
    fake.admitted = [V1];
    if (left) db.opd.pop();
    assert.deepEqual([await op(), await op()], [[3 - left, left, 0, 0, false], [0, left, 0, 0, left ? false : "rule"]]);
    assert.deepEqual([hosxp(1), hosxp(2), crs(1, 2)], [0, left * 500, [0, 0]]);
  }
  // บางใบหาย (ทำงานอยู่แล้ว)
  await start(two());
  db.opd.pop();
  assert.deepEqual(await op(), [0, 1, 0, 0, false]);
  // แอปรุ่นเก่าตั้งหนี้หลังเราอ่านสมุด (HOSxP ที่อ่านยังไม่มีใบ): ให้ลองใหม่ ไม่บอกว่าใบหาย ; ตัดแล้วยังตอบ 409 และไม่ลงแถว
  await start([slip(1, "2026-11-25", 500)], 0);
  const [row] = db.ledger;
  Object.assign(db, { ledger: [], opd: [], cancels: [cancel(9)] });
  fake.beforeLock = async () => { fake.beforeLock = null; db.ledger.push(row); };
  const [, late] = await post(CASE_SYNC, { vn: V1 });
  assert.deepEqual([late.changed, late.counts.opd_missing, claim(caseOutcome(late).text)], [true, undefined, false]);
  db.ledger.push(onRef({ source: "stm", kind: "settle", ref: "1", amount: "-100.00" }));
  assert.deepEqual([(await post(CASE_SYNC, { vn: V1 }))[0], db.ledger.length], [409, 2]);

  // IPD ที่ HOSxP ไม่คืน AN หรือไม่เข้าเงื่อนไข: ปกติกลับรายการแล้วจึงตรง ; ปรับด้วยมือ = พัก (บอกเหตุแล้ว ไม่นับซ้ำ)
  const ip = () => press({ an: AN });
  for (const next of [[], [admit(AN, J, "N")], [admit(AN, null, "N")]]) {
    await setUp();
    db.ipt = next;
    assert.deepEqual([await ip(), await ip(), balances()], [[3, 0, 0, 0, false], [0, 0, 0, 0, "rule"], { [AN]: 0, [CR]: 0, [LENS]: 0 }]);
    db.ledger.push(manual(AN, "50.00")); // ยอดของ HOSxP เป็น 0 แต่ยังมียอดอื่นที่ HOSxP ไม่ยืนยัน
    assert.deepEqual(await ip(), [0, 0, 0, 1, false]);
    await setUp();
    db.ledger.push(manual(AN, "-200.00"));
    db.ipt = next;
    assert.deepEqual([await ip(), balances()], [[0, 0, 0, 0, false], FULL]);
    // หนี้ที่ตั้งตามวันจำหน่ายเกินวันนี้ (คีย์ผิด) อยู่นอกช่วงที่ planIpd กลับรายการ
    db.ledger = [];
    db.ipt = [admit(AN, "2026-12-15", "Y")];
    assert.deepEqual([await ip(), await ip()], [[3, 0, 0, 0, false], [0, 0, 0, 0, "match"]]);
    db.ipt = next;
    assert.deepEqual([await ip(), await ip(), balances()], [[0, 0, 0, 1, false], [0, 0, 0, 1, false], FULL]);
  }
  for (const { stored } of db.logs) for (const [k, n] of Object.entries(stored)) if (k !== "held") assert.ok(Number.isSafeInteger(n) && n >= 0, k);
});

test("ใบนอกช่วงที่ยังไม่เคยตั้ง: ตั้งเฉพาะ VN ที่มี CR (HOSxP หรือสมุด) ลงวันรับบริการ นับแยก ; ไม่ตั้งก่อน LEDGER_START, visit ที่ admit, ใบยอด 0/ABORT และไม่ตั้งซ้ำ", async () => {
  const old = (o = {}) => slip(1, "2026-02-03", 500, { vstdate: "2026-02-02", ...o });
  const now = (o = {}) => slip(2, "2026-12-01", 500, { vstdate: "2026-02-02", ...o });
  const run = async (opd, cr) => {
    opStart(opd, { [V1]: cr });
    const log = await onDay("2026-12-02");
    return [[...new Set(db.ledger.map((l) => l.ref))].sort().join(), log.counts.opd_outside_set ?? 0, log.counts.opd_extra_rows ?? 0];
  };
  assert.deepEqual(await run([old(), now()], 300), ["1,1:CR,2", 1, 1]);
  assert.deepEqual([...new Set(db.ledger.flatMap((l) => [l.ref_date, l.entry_date]))], ["2026-02-02"]);
  assert.deepEqual(await added(async () => { await onDay("2026-12-03"); await caseOf(V1); await apply(); }), []);
  assert.deepEqual(await run([old(), now()], 0), ["2", 0, 0]); // ไม่มี CR ไม่อ่านใบอื่น
  assert.deepEqual(await run([old({ debt_date: "2025-09-30" }), now()], 300), ["2,2:CR", 0, 0]);
  assert.deepEqual(await run([old({ amount: "0" }), now()], 300), ["2,2:CR", 0, 1]);
  assert.deepEqual(await run([old({ status: "ABORT" }), now()], 300), ["2,2:CR", 0, 0]);
  fake.admitted = [V1];
  opStart([old({ an: "69" }), now({ an: "69" })], { [V1]: 300 });
  fake.admitted = [V1];
  await onDay("2026-12-02");
  assert.deepEqual([db.ledger, db.vnChunks], [[], []]);
  // เคยตั้งและแยก CR แล้วจึง admit: กลับรายการเฉพาะใบในช่วงตามกติกาเดิม ไม่อ่านหรือแตะใบนอกช่วง
  opStart([slip(1, "2026-11-10", 500), slip(2, "2026-12-01", 500)], { [V1]: 700 });
  await month("2026-11");
  await onDay("2026-12-01");
  assert.deepEqual(crs(1, 2), [500, 200]);
  fake.admitted = [V1];
  db.opd.forEach((d) => { d.an = "69"; });
  db.vnChunks.length = 0;
  await onDay("2026-12-02");
  assert.deepEqual([crs(1, 2), hosxp(2), db.vnChunks], [[500, 0], 0, []]);
  fake.admitted = [];
  // admit หลังอ่านช่วงแต่ก่อนอ่านทุกใบ: ไม่ตั้ง
  opStart([old(), now()], { [V1]: 300 });
  fake.afterOpd = (kind) => { if (kind === "range") db.opd.forEach((d) => { d.an = "69"; }); };
  await onDay("2026-12-02");
  fake.afterOpd = null;
  assert.deepEqual(db.ledger, []);
});

test("ใต้ lock พบหนี้ที่ไม่เคยเห็น (แอปรุ่นเก่า): ข้ามทั้ง VN นับ แล้วรอบถัดไปถูก ; รายรายบอกให้ลองใหม่ ; ตัดหนี้ระหว่างนั้นใช้กติกา touched", async () => {
  const addOld = () => {
    const base = db.ledger.find((l) => l.ref === "1" && l.kind === "set");
    db.ledger.push({ ...base, ref: "2", amount: "200.00" }, { ...base, ref: "2:CR", account_code: CR_OP, amount: "300.00" });
  };
  const start = async () => {
    opStart([slip(1, "2026-11-25", 1000)], { [V1]: 300 });
    await onDay("2026-12-01");
    db.opd.push(slip(2, "2026-11-26", 500));
    db.opd[0].amount = "900";
  };
  for (const run of [() => onDay("2026-12-02"), () => month("2026-11"), () => caseOf(V1)]) {
    await start();
    let n;
    fake.beforeLock = async () => { fake.beforeLock = null; addOld(); n = db.ledger.length; };
    const out = await run();
    assert.deepEqual([db.ledger.length, out.changed ?? out.counts.opd_changed], [n, out.changed === undefined ? 1 : true]);
    await onDay("2026-12-03");
    assert.deepEqual([crs(1, 2), hosxp(1), hosxp(2)], [[300, 0], 600, 500]);
  }
  // ตัดหนี้ระหว่างอ่านกับ lock: แถวผิด 300/300 ที่เพิ่งตัดไม่ถูกลด
  for (const ref of ["2", "2:CR"]) {
    await start();
    addOld();
    db.opd[0].amount = "1000";
    fake.beforeLock = async () => { fake.beforeLock = null; db.ledger.push(onRef({ source: "stm", kind: "settle", ref, amount: "-10.00" })); };
    await onDay("2026-12-02");
    assert.deepEqual(crs(1, 2), [0, 300]);
  }
});

test("จำนวน query: 18,000 VN ส่งเป็น array เดียว, อ่านใบตาม VN ทีละไม่เกิน 500, อ่าน CR ครั้งเดียวตาม VN ; ใบยกเลิกนอกช่วง 1,100 VN อ่าน CR เพิ่มครั้งเดียวตาม VN", async () => {
  const vnOf = (i) => String(691101000000 + i);
  const N = 18_000, CRS = 1_200;
  const calls = [];
  fake.onSubfund = (side, keys, opts) => side === "OP" && calls.push(opts?.range ? "range" : keys.length);
  opStart(Array.from({ length: N }, (_, i) => slip(i + 1, "2026-11-05", 100, { vn: vnOf(i), vstdate: "2026-11-05" })), Object.fromEntries(Array.from({ length: CRS }, (_, i) => [vnOf(i), 10])));
  await month("2026-11");
  assert.deepEqual([db.vnChunks, db.vnRefs, calls], [[500, 500, 200], [N, CRS], [N]]);
  assert.equal(db.ledger.length, N + CRS);

  const M = 1_100;
  opStart(Array.from({ length: M }, (_, i) => [1, 2].map((k) => slip(i * 2 + k, "2026-10-05", 100, { vn: vnOf(i), vstdate: "2026-10-05" }))).flat(), Object.fromEntries(Array.from({ length: M }, (_, i) => [vnOf(i), 10])));
  await month("2026-10");
  for (let i = 0; i < M; i++) {
    db.opd[i * 2].status = "ABORT";
    db.cancels.push({ debt_id: i * 2 + 1, vn: vnOf(i), cancel_datetime: "2026-12-01 09:00:00" });
  }
  calls.length = 0;
  db.vnChunks.length = 0;
  const log = await onDay("2026-12-01");
  assert.deepEqual([calls, db.vnChunks, log.counts.opd_cr_reads], [[1100], [500, 500, 100], M]);
  assert.ok(Array.from({ length: M }, (_, i) => hosxp(`${i * 2 + 2}:CR`)).every((n) => n === 10));
  fake.onSubfund = null;
});

test("B4 รายการที่ลงวันต่างจาก visit: อ่าน CR ตาม VN เสมอ รายวัน ย้อนหลัง รายราย และ recompute ได้ CR เท่ากัน (เดิมเกิน 1,000 VN อ่านตามวันจึงไม่เห็นรายการนอกช่วง)", async () => {
  const vnOf = (i) => String(691125000000 + i);
  const N = 1_001;
  const ranges = [];
  fake.onSubfund = (side, keys, opts) => side === "OP" && opts?.range && ranges.push(keys.length);
  opStart(Array.from({ length: N }, (_, i) => slip(i + 1, "2026-11-25", 1000, { vn: vnOf(i), vstdate: "2026-11-25" })), { [vnOf(0)]: 100 });
  fake.late = { [vnOf(0)]: [{ code: "HC", amount: 200 }] }; // HC ที่ลงวันหลัง visit
  const steps = { month: () => month("2026-11"), daily: () => onDay("2026-12-02"), case: () => caseOf(vnOf(0)), apply };
  for (const first of Object.keys(steps)) {
    db.ledger = [];
    if (first === "apply" || first === "case") await onDay("2026-12-02");
    await steps[first]();
    assert.deepEqual(crs(1), [300], first);
    assert.deepEqual(await added(async () => { for (const f of Object.values(steps)) await f(); }), [], first);
  }
  assert.deepEqual(ranges, []); // ar-sync ไม่ส่ง range อีก
  fake.onSubfund = null;
  fake.late = {};
});

/** mulberry32: คาบ 2^32 (LCG เดิมคูณเกิน 2^53 จึงวนซ้ำทุก 10,466 ค่า) */
const random = (seed) => (n) => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
};
const SEED = 20261201;
/** รันยาว: AR_SYNC_SEEDS="<เริ่ม>-<ถึง>" node --test ... (ค่าเริ่มต้น 1-3) */
const [SEED_FROM, SEED_TO] = (process.env.AR_SYNC_SEEDS ?? "1-3").split("-").map(Number);
const SEEDS = Array.from({ length: SEED_TO - SEED_FROM + 1 }, (_, i) => SEED_FROM + i);
/** เคสที่ไม่ซ้ำ: ข้อมูลของ VN โดยไม่มีเลขที่ใบหรือ VN */
const cases = new Set();

/**
 * ตรวจทุก VN ของหนึ่งลำดับ: รันซ้ำ (again) แล้วดึงรายรายทุก VN ไม่มีแถวเพิ่ม, CR ไม่เกิน และ CR ที่ขาดถูกพักหรือนับ (checkCr)
 * คืน refs = ยอดของ HOSxP ต่อ ref (0 = ไม่มี), totals = ยอดต่อใบ (key มี VN ในสมุด) ทั้งทุก source และเฉพาะ HOSxP ไม่นับ diff
 */
async function settled(again, vns, label) {
  assert.deepEqual(await added(async () => {
    await again();
    for (const vn of vns) await caseOf(vn).catch((e) => assert.ok(e instanceof CaseSettledError, e.stack));
  }), [], label);
  const short = await checkCr(vns, label);
  const totals = {};
  for (const l of db.ledger) {
    const t = (totals[`${l.vn}/${l.ref.split(":")[0]}`] ??= { all: 0, hosxp: 0 });
    const cents = Math.round(Number(l.amount) * 100);
    t.all += cents;
    if (l.source === "rcpt_debt" && l.kind !== "diff") t.hosxp += cents;
  }
  return { short, totals, refs: Object.fromEntries([...new Set(db.ledger.map((l) => l.ref))].sort().map((ref) => [ref, hosxp(ref)]).filter(([, n]) => n)) };
}

/**
 * ผลต่างตามลำดับรอบที่ยอมได้ (finals = ผลของ settled ทุกลำดับ ซึ่งตรวจความนิ่ง CR เกิน และ CR ขาดของทุกลำดับแล้ว)
 * VN ต้องมีครอบครัว touched และมีใบที่ถูกยกเลิก และยอดต่อใบและ VN เท่ากันทุกลำดับ (ต่างได้แค่หลัก/:CR)
 * คืนสภาพของใบที่ยกเลิก settled/manual/untouched ; null = ไม่ยอม
 */
function orderReason(vn, start, finals) {
  const of = ({ totals }) => Object.entries(totals).filter(([k]) => k.startsWith(`${vn}/`)).sort();
  if (finals.some((f) => JSON.stringify(of(f)) !== JSON.stringify(of(finals[0])))) return null;
  const others = start.filter((l) => l.vn === vn && l.source !== "rcpt_debt");
  const gone = new Set(db.cancels.map((c) => String(c.debt_id)).filter((id) => start.some((l) => l.vn === vn && l.ref === id)));
  if (!others.length || !gone.size) return null;
  const rows = others.filter((l) => gone.has(l.ref.split(":")[0]));
  return rows.some((l) => l.kind === "settle") ? "settled" : rows.length ? "manual" : "untouched";
}

/** สุ่มรายวัน/ย้อนหลัง/recompute 4 ลำดับ rounds × 120 VN ; moves = มีใบที่ย้ายไป VN อื่น */
async function randomOrders(seed, rounds, moves) {
  fake.today = "2026-12-01"; // ผลของ seed ต้องไม่ขึ้นกับรอบก่อนหน้า
  const rnd = random(seed), rndMove = random(seed ^ 0x5bd1e995);
  const pick = (xs) => xs[rnd(xs.length)];
  const DATES = ["2026-08-31", "2026-09-01", "2026-09-30", "2026-10-01", "2026-10-31", "2026-11-01", "2026-11-18", "2026-11-19", "2026-11-25", "2026-12-01", "2026-12-02"];
  const TODAY = "2026-12-02", MONTHS = ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
  const STEPS = { daily: () => onDay(TODAY), apply, ...Object.fromEntries(MONTHS.map((m) => [m, () => month(m)])) };
  const ORDERS_ = [
    ["daily", ...MONTHS, "apply"], ["apply", ...[...MONTHS].reverse(), "daily"], [MONTHS[2], "apply", MONTHS[4], "daily", MONTHS[0], MONTHS[3], "apply", MONTHS[1]], [MONTHS[4], "daily", "apply", MONTHS[3], MONTHS[2], MONTHS[1], MONTHS[0]],
  ];
  const stats = { shortfalls: 0, dup: 0, match: 0, rule: 0, warned: 0, moved: 0, settled: 0, manual: 0, untouched: 0, outside: [] };
  for (let round = 0; round < rounds; round++) {
    const vns = Array.from({ length: 120 }, (_, i) => String(690000000000 + round * 1000 + i));
    const opd = [];
    let id = 0;
    for (const vn of vns) {
      const dates = Array.from({ length: 1 + rnd(4) }, () => pick(DATES));
      const vstdate = [...dates].sort()[0];
      for (const debt_date of dates) opd.push(slip(++id, debt_date, pick([0, 50, 100, 300, 500, 1000]), { vn, vstdate, pttype: rnd(12) ? "89" : pick(["26", "S1"]) }));
    }
    opStart(opd, Object.fromEntries(vns.map((vn) => [vn, pick([0, 0, 30, 100, 300, 700, 2000])])));
    for (const m of MONTHS.filter(() => rnd(3))) await month(m);
    // แถวเดิม: CR ซ้ำแบบ C1, ปรับด้วยมือ และตัดหนี้
    for (const s of db.ledger.filter((l) => l.kind === "set" && !l.ref.includes(":") && l.account_code === MAIN_OP)) {
      const main = hosxp(s.ref), n = Math.min(main, 30);
      if (n > 0 && !rnd(6) && !db.ledger.some((l) => l.ref === `${s.ref}:CR`)) {
        db.ledger.push({ ...s, kind: "adjust", amount: (-n).toFixed(2) }, { ...s, ref: `${s.ref}:CR`, account_code: CR_OP, amount: n.toFixed(2) });
        stats.dup++;
      }
    }
    for (const s of db.ledger.filter((l) => l.kind === "set")) {
      const type = rnd(8);
      if (type < 2) db.ledger.push({ ...s, source: type ? "stm" : "manual", kind: type ? "settle" : "adjust", amount: pick(["-10.00", "-50.00", "-300.00"]) });
    }
    // HOSxP เปลี่ยน (ใบที่ยกเลิกเป็น ABORT เสมอ: ใบที่แยกเป็น CR ทั้งใบ ยกเลิกแล้ว แต่ HOSxP ยังส่งมา = บั๊กเดิมที่ยอดกลับมาได้ ยังไม่แก้)
    for (const d of opd) {
      const what = rnd(14);
      if (what === 0) d.amount = pick(["0", "20", "200", "600"]);
      else if (what === 1) d.status = "ABORT"; // หายโดยไม่มีรายการยกเลิก
      else if (what === 2) { d.status = "ABORT"; db.cancels.push({ debt_id: d.debt_id, vn: d.vn, cancel_datetime: `${pick(["2026-11-05", "2026-12-01", "2026-12-02"])} 08:00:00` }); }
    }
    for (const vn of vns) {
      if (!rnd(4)) fake.funds[vn] = rnd(3) ? [{ code: "HC", amount: pick([10, 100, 400, 900]) }] : [];
      if (!rnd(15)) { fake.admitted.push(vn); opd.filter((d) => d.vn === vn).forEach((d) => { d.an = "69"; }); }
    }
    const movedIds = new Set();
    if (moves) for (const d of opd) {
      if (rndMove(8)) continue;
      const to = vns[rndMove(vns.length)];
      if (to === d.vn) continue;
      movedIds.add(String(d.debt_id));
      Object.assign(d, { vn: to, vstdate: opd.find((x) => x.vn === to)?.vstdate ?? d.vstdate, an: fake.admitted.includes(to) ? "69" : null });
      for (const c of db.cancels) if (c.debt_id === d.debt_id) c.vn = to;
    }
    stats.moved += movedIds.size;
    const start = snapshot();
    for (const vn of vns) {
      const ids = new Map([...new Set([...opd.filter((d) => d.vn === vn).map((d) => String(d.debt_id)), ...start.filter((l) => l.vn === vn).map((l) => l.ref.split(":")[0])])].sort((x, y) => x - y).map((id, i) => [id, i]));
      cases.add(JSON.stringify([
        fake.funds[vn], fake.admitted.includes(vn), opd.filter((d) => ids.has(String(d.debt_id))).map((d) => [ids.get(String(d.debt_id)), d.vn === vn, d.debt_date, d.vstdate, d.amount, d.status, d.pttype, d.an]),
        start.filter((l) => l.vn === vn).map((l) => [ids.get(l.ref.split(":")[0]), l.ref.includes(":"), l.source, l.kind, l.amount, l.entry_date]), db.cancels.filter((c) => ids.has(String(c.debt_id))).map((c) => [ids.get(String(c.debt_id)), c.cancel_datetime]),
      ]));
    }
    const finals = [];
    for (const order of ORDERS_) {
      db.ledger = JSON.parse(JSON.stringify(start));
      db.logs = [];
      const cycle = async () => { for (const s of order) await STEPS[s](); };
      await cycle();
      await cycle();
      finals.push(await settled(cycle, vns, `seed ${seed} moves ${moves} round ${round} ${order.join()}`));
      stats.shortfalls += finals.at(-1).short;
    }
    // ทุกลำดับต้องได้ผลเดียวกัน ยกเว้นตาม orderReason ; ยอดต่อใบและ VN ต้องเท่ากันเสมอ
    for (const f of finals) assert.deepEqual(f.totals, finals[0].totals, `seed ${seed} moves ${moves} round ${round}`);
    const vnOf = (ref) => db.ledger.find((l) => l.ref === ref).vn;
    const refs = new Set(finals.flatMap((f) => Object.keys(f.refs)));
    for (const vn of new Set([...refs].filter((ref) => finals.some((f) => f.refs[ref] !== finals[0].refs[ref])).map(vnOf))) {
      const reason = orderReason(vn, start, finals);
      if (reason) stats[reason]++;
      else stats.outside.push(`seed ${seed} moves ${moves} round ${round} ${vn} ${JSON.stringify(finals.map((f) => Object.entries(f.refs).filter(([ref]) => vnOf(ref) === vn)))}`);
    }
    // ใบที่ย้าย: ยอดรวมและ VN ไม่เปลี่ยน ยกเว้นถูกยกเลิก หรือกติกา/การ admit ของ VN ในสมุดทำให้ recompute กลับรายการ
    for (const id of movedIds) {
      const set = start.find((l) => l.ref === id && l.kind === "set");
      if (!set) continue;
      const total = (rows) => Math.round(rows.filter((l) => l.ref.split(":")[0] === id && l.source === "rcpt_debt" && l.kind !== "diff").reduce((n, l) => n + Number(l.amount) * 100, 0));
      const closed = db.cancels.some((c) => String(c.debt_id) === id) || fake.admitted.includes(set.vn) || set.pttype === "26";
      assert.ok(total(db.ledger) === total(start) || (closed && total(db.ledger) === 0), `seed ${seed} round ${round} ใบ ${id}`);
      assert.ok(db.ledger.every((l) => l.ref.split(":")[0] !== id || l.vn === set.vn));
    }

    // รายรายอ้างว่าตรงหรือตามกติกาได้เมื่อทุกใบที่ HOSxP ส่งอยู่ VN เดียวกับสมุดและยอดถูก และใบที่ไม่ส่งไม่มียอดของ source ใดเหลือแม้ ref เดียว
    for (const vn of vns) {
      const out = await caseOf(vn).catch((e) => assert.ok(e instanceof CaseSettledError, e.stack));
      if (!out || out.entries) continue;
      const says = claim(caseOutcome(out).text);
      stats[says || "warned"]++;
      if (!says) continue;
      const label = `seed ${seed} round ${round} ${vn}`;
      const live = opd.filter((d) => d.vn === vn && d.status !== "ABORT");
      for (const d of live) assert.equal(vnIn(d.debt_id) ?? vn, vn, label);
      for (const ref of new Set(db.ledger.filter((l) => l.vn === vn).map((l) => l.ref.split(":")[0]))) {
        const d = live.find((x) => String(x.debt_id) === ref);
        const total = (r) => Math.round(db.ledger.filter((l) => l.ref === r).reduce((n, l) => n + Number(l.amount) * 100, 0));
        if (!d || d.an || d.pttype === "26") assert.deepEqual([hosxp(ref) + crs(ref)[0], total(ref), total(`${ref}:CR`)], [0, 0, 0], label);
        else assert.equal(familyOf(ref), Number(d.amount), label);
      }
      for (const d of live) if (!d.an && d.pttype === "89") assert.equal(familyOf(d.debt_id), Number(d.amount), label);
    }
  }
  return stats;
}
const vnIn = (id) => db.ledger.find((l) => l.ref === String(id) && l.kind === "set")?.vn;
async function recomputePlan() {
  const states = (await fake.insight("GROUP BY s.id")).map((s) => ({ ...s, balance: toCents(s.balance), diff: toCents(s.diff), total: toCents(s.total) }));
  const cr = new Map(Object.entries(fake.funds).flatMap(([vn, f]) => (fake.admitted.includes(vn) || !f?.length ? [] : [[vn, toCents(f[0].amount)]])));
  const held = new Map();
  return { states, cr, held, plan: planRecompute(states, await loadRules(), cr, new Set(fake.admitted), new Map(), held) };
}

test("C1 + C2 + B2 สุ่มหลาย seed: VN 1–4 ใบหลายเดือน ยอด/CR เปลี่ยน ยกเลิก หาย admit ย้าย VN ปรับด้วยมือ ตัดหนี้ และแถวซ้ำเดิม: ทุกลำดับนิ่ง ยอดต่อใบเท่ากัน CR ไม่เกินที่ถือ/HOSxP ส่วนที่ขาดถูกนับหรือพัก ผลต่างกันได้ตาม orderReason เท่านั้น และรายรายไม่อ้างผิด", async () => {
  const sum = {};
  const outside = [];
  const add = ({ outside: found, ...x }) => {
    outside.push(...found);
    for (const [k, n] of Object.entries(x)) sum[k] = (sum[k] ?? 0) + n;
  };
  for (const n of SEEDS) for (const moves of [false, true]) add(await randomOrders(SEED + n, 2, moves));
  // seed ที่พบ B6
  for (const moves of [false, true]) {
    const b6 = await randomOrders(SEED + 87110, 6, moves);
    assert.ok(moves || b6.settled === 1, JSON.stringify(b6));
    add(b6);
  }
  if (process.env.AR_SYNC_SEEDS) console.log("สุ่มลำดับ", JSON.stringify({ ...sum, outside: outside.length, cases: cases.size }));
  assert.deepEqual(outside, []); // ห้ามเพิ่มข้อยกเว้นที่กว้างกว่า orderReason
  assert.ok(sum.shortfalls > 0 && sum.dup > 0 && sum.match > 100 && sum.rule > 20 && sum.warned > 20 && sum.moved > 50, JSON.stringify(sum));
});

/** HOSxP ไม่มีใบของ VN นี้เหลือ แต่สมุดยังมีใบที่ย้ายออก: sync ไม่โหลด CR ของ VN นี้ CR ที่คืนจากใบยกเลิกจึงยังไม่แบ่งให้ใบที่ย้ายจนกว่าจะ recompute (ขาดได้ ไม่เกิน) */
const onlyMoved = (vn) => !db.opd.some((d) => d.vn === vn && d.status !== "ABORT") && db.opd.some((d) => d.vn !== vn && d.status !== "ABORT" && vnIn(d.debt_id) === vn);
/** (waits = VN ที่ยอมให้ขาดโดยยังไม่ถูกนับ) ทุก VN: CR รวมไม่เกินที่ครอบครัว touched ถือหรือ HOSxP ; ขาดจากที่แยกได้ = recompute ต้องนับหรือพักหนี้ใน VN นั้น ; คืนจำนวน VN ที่ขาด */
async function checkCr(vns, label, waits = () => false) {
  const { states, cr, held, plan } = await recomputePlan();
  // เฉพาะหนี้ .201 ที่แยก CR ได้ ซึ่งพักหรืออยู่ใน settled_skipped (ไม่รวมที่ไม่มีบัญชี) ไม่ใช่หนี้สิทธิอื่นของ VN
  const reported = new Set(plan.filter((p) => p.state.account_code === MAIN_OP && !p.noAccount && (p.settledSkip || held.has(`OP:${p.state.ref}`))).map((p) => p.state.vn));
  const byVn = Map.groupBy(states, (s) => s.vn);
  let short = 0;
  for (const vn of vns) {
    const all = byVn.get(vn) ?? [];
    const sub = (s) => all.find((x) => x.ref === `${s.ref}:CR`);
    const mains = all.filter((s) => !s.ref.includes(":"));
    const sum = mains.reduce((n, s) => n + (sub(s)?.balance ?? 0), 0);
    const hold = mains.filter((s) => s.touched || sub(s)?.touched).reduce((n, s) => n + (sub(s)?.balance ?? 0), 0);
    const his = cr.get(vn) ?? 0;
    assert.ok(sum <= Math.max(his, hold), `${label} ${vn} CR ${sum} HIS ${his} hold ${hold}`);
    const room = mains.filter((s) => !s.cancelled && s.account_code === MAIN_OP && s.pttype === "89").reduce((n, s) => n + Math.max(s.balance + (sub(s)?.balance ?? 0), 0), 0);
    if (sum >= Math.min(his, room)) continue;
    assert.ok(reported.has(vn) || waits(vn), `${label} ${vn} CR ${sum} HIS ${his} room ${room} ไม่ถูกนับหรือพัก`);
    short++;
  }
  return short;
}

test("C1 + C2 + B2 สุ่มรายวัน 40 คืนหลาย seed: ออกใบเพิ่ม ยกเลิกแล้วออกใหม่ (รวมนอก 14 วัน) ยอด/CR เปลี่ยน ย้าย VN ตัดหนี้และปรับด้วยมือ: ทุกคืน CR ไม่เกินและส่วนที่ขาดถูกนับ ; รัน recompute ทุกคืนได้ผลเดียวกันในรายที่ไม่ touched", async () => {
  const days = Array.from({ length: 40 }, (_, i) => addDays("2026-10-24", i));
  const simulate = async (seed, moves, withRecompute) => {
    const rnd = random(seed), rndMove = random(seed ^ 0x5bd1e995);
    const vns = Array.from({ length: 80 }, (_, i) => String(691024000000 + i));
    opStart([], {});
    let id = 0, reads = 0, moved = 0;
    const waits = new Set();
    const touched = new Set();
    for (const vn of vns) fake.funds[vn] = [{ code: "HC", amount: [0, 100, 300, 800][rnd(4)] }];
    for (const [i, day] of days.entries()) {
      fake.today = day;
      // ย้ายก่อนที่ HOSxP เปลี่ยนยอดหรือ CR ของคืนนั้น (VN ที่ไม่มีใบเหลือในช่วงแล้วรายวันไม่อ่าน เป็นข้อจำกัดเดิม)
      if (moves) for (const d of db.opd) {
        if (rndMove(150)) continue;
        const to = vns[rndMove(vns.length)];
        Object.assign(d, { vn: to, vstdate: db.opd.find((x) => x.vn === to)?.vstdate ?? d.vstdate });
        for (const c of db.cancels) if (c.debt_id === d.debt_id) c.vn = to;
      }
      for (const vn of vns) {
        const own = db.opd.filter((d) => d.vn === vn), live = own.filter((d) => d.status !== "ABORT");
        const inWindow = live.some((d) => d.debt_date > addDays(day, -14));
        if (own.length < 4 && (!own.length ? !rnd(4) : !rnd(12))) db.opd.push(slip(++id, day, [100, 300, 500, 1000][rnd(4)], { vn, vstdate: own[0]?.vstdate ?? day }));
        else if (live.length && !rnd(25)) {
          const d = live[rnd(live.length)];
          d.status = "ABORT";
          db.cancels.push({ debt_id: d.debt_id, vn, cancel_datetime: `${day} 10:00:00` });
          if (rnd(2)) db.opd.push(slip(++id, day, d.amount, { vn, vstdate: d.vstdate }));
        } else if (inWindow && !rnd(20)) {
          // HOSxP เปลี่ยน CR หรือยอดได้เฉพาะตอนที่ยังมีใบในช่วง (นอกช่วงรายวันไม่อ่าน เป็นข้อจำกัดเดิม)
          if (rnd(2)) fake.funds[vn] = [{ code: "HC", amount: [0, 50, 200, 600][rnd(4)] }];
          else if (live.length) live.find((d) => d.debt_date > addDays(day, -14) && (d.amount = "700"));
        }
        const set = db.ledger.filter((l) => l.kind === "set" && l.vn === vn);
        const when = rnd(60), which = rnd(8), kind = rnd(2);
        if (set.length && !when) {
          const ref = (set.find((l) => l.ref.includes(":") === !!(which % 2)) ?? set[0]).ref;
          db.ledger.push(onRef({ source: kind ? "stm" : "manual", kind: kind ? "settle" : "adjust", ref, amount: "-20.00" }));
          touched.add(vn);
        }
      }
      const log = await daily();
      reads += log.counts.opd_cr_reads ?? 0;
      moved += log.counts.opd_moved ?? 0;
      // รอ recompute ตั้งแต่เหลือแต่ใบที่ย้ายออก จนกว่ารายวันจะอ่าน VN นั้นอีก (มีใบในช่วง)
      for (const vn of vns) {
        if (db.opd.some((d) => d.vn === vn && d.status !== "ABORT" && d.debt_date > addDays(day, -14))) waits.delete(vn);
        else if (onlyMoved(vn)) waits.add(vn);
      }
      await checkCr(vns, `seed ${seed} ${day}`, (vn) => waits.has(vn));
      if (withRecompute) {
        const n = db.ledger.length;
        await apply(); // sync ลงครบแล้ว recompute ต้องไม่มีแถวเพิ่ม ยกเว้น VN ที่เหลือแต่ใบที่ย้ายออก
        assert.deepEqual(db.ledger.slice(n).filter((l) => !waits.has(l.vn)), [], `seed ${seed} ${day}`);
        waits.clear();
        assert.deepEqual(await added(apply), []);
        if (i % 10 === 0) await month(day.slice(0, 7));
      }
    }
    const months = ["2026-10", "2026-11", "2026-12"];
    const all = async (list) => { for (const m of list) await month(m); await apply(); await daily(); };
    await all(months);
    assert.deepEqual(await added(async () => { await all([...months].reverse()); await all(months); }), []);
    await checkCr(vns, "จบ");
    const result = Object.fromEntries([...new Set(db.ledger.filter((l) => l.kind === "set" && !touched.has(l.vn)).map((l) => l.ref))].sort().map((ref) => [ref, hosxp(ref)]).filter(([, n]) => n));
    return { result, reads, moved, touched: touched.size, slips: id };
  };
  const sum = { reads: 0, moved: 0, touched: 0, slips: 0 };
  for (const n of SEEDS.slice(0, 40)) for (const moves of [false, true]) {
    const { result, ...alone } = await simulate(SEED + n, moves, false), both = await simulate(SEED + n, moves, true);
    assert.deepEqual(both.result, result, `seed ${SEED + n}`);
    for (const k of Object.keys(sum)) sum[k] += alone[k];
  }
  if (process.env.AR_SYNC_SEEDS) console.log("สุ่ม 40 คืน", JSON.stringify(sum));
  assert.ok(sum.reads > 0 && sum.moved > 0 && sum.touched > 30 && sum.slips > 500, JSON.stringify(sum));
});

test("C2 ตัวอย่าง (ใบ 1 หลัก 700 ปรับด้วยมือเหลือ 350, CR 100, HOSxP ลดเหลือ 200 ; ใบ 2 600 ; CR ทั้ง VN 500) และยอด 0: sync กับ recompute นิ่งที่ผลเดียวกันทุกลำดับ ใบที่พักไม่เปลี่ยน ส่วนที่แยกไม่ได้ถูกนับหรือพัก", async () => {
  for (const amount of ["200", "0"]) for (const order of [["daily", "apply"], ["apply", "daily"], ["case", "apply"], ["month", "apply", "daily"]]) {
    opStart([slip(1, "2026-11-25", 800), slip(2, "2026-11-26", 600)], { [V1]: 100 });
    await onDay("2026-12-01");
    db.ledger.push(onRef({ source: "manual", kind: "adjust", ref: "1", amount: "-350.00" }));
    assert.deepEqual([hosxp(1), crs(1, 2)], [700, [100, 0]]);
    db.opd[0].amount = amount;
    fake.funds[V1] = [{ code: "HC", amount: 500 }];
    const steps = { daily: () => onDay("2026-12-02"), month: () => month("2026-11"), case: () => caseOf(V1), apply };
    const rows = await added(async () => { for (let i = 0; i < 3; i++) for (const s of order) await steps[s](); });
    assert.deepEqual([rows, crs(1, 2), hosxp(1), hosxp(2)], [[], [100, 0], 700, 600], `${amount} ${order}`);
    assert.deepEqual((await steps.daily()).held.items.map((h) => h.ref), ["1"]);
    assert.equal((await recomputeLedger(false)).settled_skipped, 1);
  }
});

// ---- ใบที่ย้ายไป VN อื่น, ลำดับรอบที่ให้ผลต่างกัน, สมุดเปลี่ยนระหว่างอ่าน และรอบที่ล้มกลางทาง ----
const V2 = "691120080001";
const familyOf = (id) => hosxp(id) + crs(id)[0];
/** แก้ทุกแถวของ ref */
const editRef = (ref, o) => db.ledger.filter((l) => l.ref === ref).forEach((l) => Object.assign(l, o));
const permute = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => permute(xs.toSpliced(i, 1)).map((rest) => [x, ...rest])));
const manualRow = (ref, amount) => db.ledger.push(onRef({ source: "manual", kind: "adjust", ref, amount }));
const stmRow = (ref, amount) => db.ledger.push(onRef({ source: "stm", kind: "settle", ref, amount }));
const cancelRow = (id, at, vn = V1) => ({ debt_id: id, vn, cancel_datetime: `${at} 09:00:00` });

test("ใบย้ายไป VN อื่น: รายวัน ย้อนหลัง รายรายทั้งสอง VN และ recompute ทุกลำดับนิ่งที่ผลเดียวกัน ไม่แก้ยอดหรือ VN ของใบนั้น VN เดิมยังกันส่วนแบ่ง CR ; นับและเตือนทั้งสอง VN", async () => {
  const STEPS = { daily: () => onDay("2026-12-02"), month: () => month("2026-11"), old: () => caseOf(V1), new: () => caseOf(V2), apply };
  const orders = permute(Object.keys(STEPS));
  // ใบ 1 (V1) ย้ายไป V2 ; others = ใบอื่นของสอง VN, after = สิ่งที่ HOSxP เปลี่ยนพร้อมการย้าย
  const run = async (others, want, { after, missing = 1, cr1 = 500, cr2 = 300, every = orders } = {}) => {
    for (const order of every) {
      opStart([slip(1, "2026-11-25", 1000), ...others()], { [V1]: 500, [V2]: 300 });
      await onDay("2026-12-01");
      const rows = db.ledger.filter((l) => l.ref.startsWith("1"));
      db.opd[0].vn = V2;
      for (const [vn, n] of [[V1, cr1], [V2, cr2]]) fake.funds[vn] = n ? [{ code: "HC", amount: n }] : [];
      after?.();
      for (const s of order) await STEPS[s]();
      const ids = db.opd.map((d) => d.debt_id);
      const label = order.join();
      assert.deepEqual([crs(...ids), familyOf(1)], [want, 1000], label);
      assert.deepEqual(await added(async () => { for (const s of [...order].reverse()) await STEPS[s](); }), [], label);
      assert.ok(rows.every((r) => db.ledger.includes(r) && r.vn === V1) && db.ledger.every((l) => !l.ref.startsWith("1") || l.vn === V1));
      const log = await STEPS.daily();
      assert.deepEqual([log.counts.opd_moved, log.counts.opd_missing], [1, undefined], label);
    }
    const [was, now] = [await caseOf(V1), await caseOf(V2)];
    assert.deepEqual([was.counts.opd_missing, was.counts.opd_moved, now.counts.opd_moved, now.counts.opd_missing, now.counts.opd_differs], [missing, undefined, 1, undefined, undefined]);
    for (const r of [was, now]) assert.ok(caseOutcome(r).warn && !/ตรงกับ HOSxP แล้ว|ไม่ต้องลงรายการ/.test(caseOutcome(r).text), caseOutcome(r).text);
  };
  // ตัวอย่างของผู้ตรวจ: V1 เหลือใบ 2 ; V2 ไม่มีใบอื่น
  await run(() => [slip(2, "2026-11-26", 800)], [500, 0]);
  // ใบเดียวของ V1
  await run(() => [], [500]);
  // V2 มีใบของตัวเอง: ได้ CR ของ V2 เต็ม ส่วนใบ 1 ยังกัน CR ของ V1
  await run(() => [slip(2, "2026-11-26", 800), slip(3, "2026-11-26", 900, { vn: V2 })], [500, 0, 300]);
  // ยอดและ CR ของทั้งสอง VN เปลี่ยนพร้อมการย้าย: ยอดรวมของใบ 1 ไม่ตาม HOSxP การแบ่งกับหนี้ย่อยยังตาม CR ของ VN เดิมเหมือน recompute
  await run(() => [slip(2, "2026-11-26", 800), slip(3, "2026-11-26", 900, { vn: V2 })], [400, 0, 100], { cr1: 400, cr2: 100, after: () => { db.opd[0].amount = "50"; }, every: orders.slice(0, 40) });

  // ใบย้ายที่ตัดแล้ว ปรับด้วยมือ หรือ V2 admit: ไม่ลงแถว ใบอื่นไม่ได้ CR ซ้ำ
  for (const touch of [() => stmRow("1:CR", "-10.00"), () => manualRow("1", "-20.00"), () => {}]) for (const an of [null, "69"]) {
    opStart([slip(1, "2026-11-25", 1000), slip(2, "2026-11-26", 800)], { [V1]: 500, [V2]: 300 });
    await onDay("2026-12-01");
    touch();
    Object.assign(db.opd[0], { vn: V2, an });
    if (an) fake.admitted = [V2];
    const rows = await added(async () => { for (const s of ["new", "daily", "month", "apply", "daily"]) await STEPS[s](); });
    assert.deepEqual([rows, crs(1, 2), (await STEPS.new()).counts.opd_moved], [[], [500, 0], 1]);
  }
  // V1 admit แล้วใบย้ายไป V2: sync ไม่ตั้งคืนหลัง recompute กลับรายการ
  opStart([slip(1, "2026-11-25", 1000)], { [V1]: 500, [V2]: 300 });
  await onDay("2026-12-01");
  db.opd[0].vn = V2;
  fake.admitted = [V1];
  await apply();
  assert.deepEqual([familyOf(1), await added(async () => { await STEPS.daily(); await STEPS.new(); await apply(); })], [0, []]);
  assert.equal((await STEPS.new()).counts.opd_moved, 1); // HOSxP ยังส่งใบ 1,000 ที่ V2

  // ใบย้ายถูกยกเลิก: รายวันลดเป็น 0 ตามเดิม V1 ได้ CR คืน ; รายรายของ V2 ไม่ลงใบของ VN อื่น (409 ตรวจเฉพาะหนี้ของ V2) แต่เตือนจนกว่ายอดเป็น 0
  for (const paid of [false, true]) {
    opStart([slip(1, "2026-11-25", 1000), slip(2, "2026-11-26", 800)], { [V1]: 500, [V2]: 300 });
    await onDay("2026-12-01");
    Object.assign(db.opd[0], { vn: V2, status: "ABORT", amount: "0" });
    db.cancels = [cancelRow(1, "2026-12-02", V2)];
    if (paid) stmRow("1:CR", "-500.00");
    const first = await added(STEPS.new), { counts } = await STEPS.new();
    assert.deepEqual([first, counts.opd_moved, counts.opd_cancel_left], [[], 1, undefined]);
    await STEPS.daily();
    assert.deepEqual([familyOf(1), crs(2)], [0, [500]]);
    assert.deepEqual(await added(async () => { await STEPS.new(); await STEPS.daily(); await apply(); }), []);
    assert.equal((await STEPS.new()).counts.opd_moved, paid ? 1 : undefined);
  }

  // ไม่ใช่การย้าย: VN ในสมุดว่างหรือต่างแค่ช่องว่าง ยังปรับยอดตามเดิม
  for (const vn of [null, "", ` ${V1} `]) {
    opStart([slip(1, "2026-11-25", 1000)], { [V1]: 0 });
    await onDay("2026-12-01");
    editRef("1", { vn });
    db.opd[0].amount = "1100";
    const log = await onDay("2026-12-02");
    assert.deepEqual([log.counts.opd_moved, familyOf(1)], [undefined, 1100]);
  }
  // หนี้หลักกับ :CR อยู่คนละ VN ในสมุด: วางแผนตาม VN ของหนี้หลักเหมือน recompute แต่นับและเตือนทั้งสอง VN
  for (const order of orders.slice(0, 24)) {
    opStart([slip(1, "2026-11-25", 1000), slip(2, "2026-11-26", 800), slip(3, "2026-11-26", 900, { vn: V2 })], { [V1]: 500, [V2]: 300 });
    await onDay("2026-12-01");
    editRef("1:CR", { vn: V2 });
    fake.funds[V1] = [{ code: "HC", amount: 450 }];
    for (const s of order) await STEPS[s]();
    assert.deepEqual([crs(1, 2, 3), await added(async () => { for (const s of order) await STEPS[s](); })], [[450, 0, 300], []], order.join());
    assert.equal((await STEPS.daily()).counts.opd_moved, 1);
    for (const r of [await caseOf(V1), await caseOf(V2)]) assert.ok(r.counts.opd_moved === 1 && r.counts.opd_missing === undefined && !r.changed && caseOutcome(r).warn);
  }
  // ย้ายระหว่างอ่านช่วงกับอ่านทุกใบของ V2: ใช้แถวที่อ่านทีหลัง ไม่วางแผนด้วย VN เดิม
  opStart([slip(1, "2026-11-25", 1000), slip(3, "2026-11-26", 900, { vn: V2 })], { [V1]: 0, [V2]: 300 });
  await onDay("2026-12-01");
  db.opd[0].amount = "1200";
  fake.afterOpd = (kind) => { if (kind === "range") db.opd[0].vn = V2; };
  const log = await onDay("2026-12-02");
  fake.afterOpd = null;
  assert.deepEqual([familyOf(1), crs(1, 3), log.counts.opd_moved], [1000, [0, 300], 1]);
});

test("รายราย: หนี้หลักใหม่เข้าสมุดระหว่างอ่าน HOSxP (แอปรุ่นเก่า) = changed ไม่ลงแถวใด แล้วกดใหม่ได้ผลถูก ; ต้องอ่านสมุดก่อน HOSxP", async () => {
  opStart([slip(1, "2026-11-25", 1000)], { [V1]: 300 });
  await onDay("2026-12-01");
  db.opd[0].amount = "900";
  let n;
  fake.afterOpd = (kind) => {
    if (kind !== "case") return;
    fake.afterOpd = null;
    // HOSxP ที่อ่านไปแล้วยังไม่มีใบ 2
    db.opd.push(slip(2, "2026-11-26", 500));
    db.ledger.push(onRef({ ref: "1", amount: "500.00" }));
    db.ledger.at(-1).ref = "2";
    n = db.ledger.length;
  };
  const out = await caseOf(V1);
  assert.deepEqual([out.changed, out.entries, db.ledger.length, out.counts.opd_missing, out.counts.opd_differs], [true, 0, n, undefined, undefined]);
  assert.ok(caseOutcome(out).warn);
  await caseOf(V1);
  assert.deepEqual([familyOf(1), familyOf(2), crs(1, 2)], [900, 500, [300, 0]]);
});

/** ใบ 1 (500 = 400 + CR 100, ต.ค.) ปรับ −50 แล้ว HOSxP เพิ่มเป็น 600 ; ใบ 2 (500, CR 100, ธ.ค.) ตัดแล้ว แล้วถูกยกเลิก ; CR ใน HOSxP 200 */
const b6Start = async () => {
  opStart([slip(1, "2026-10-20", 100), slip(2, "2026-12-01", 500)], { [V1]: 200 });
  await month("2026-10");
  await month("2026-12");
  db.opd[0].amount = "500";
  // แยก 100/100 ไว้ก่อน (ใบ 1 เคยยอด 100 จึงได้ CR 100 เต็มใบ ใบ 2 ได้ที่เหลือ) แล้วใบ 1 เพิ่มเป็น 500
  stmRow("2", "-10.00");
  stmRow("2:CR", "-10.00");
  await month("2026-10");
  assert.deepEqual([hosxp(1), hosxp(2), crs(1, 2)], [400, 400, [100, 100]]);
  manualRow("1", "-50.00");
  db.opd[0].amount = "600";
  Object.assign(db.opd[1], { status: "ABORT", amount: "0" });
  db.cancels = [cancelRow(2, "2026-12-01")];
};

test("B6 ข้อจำกัดที่ทราบ: ใบปรับด้วยมือที่ยังไม่ตัดยอดเพิ่ม และใบที่ตัดแล้วของ VN เดียวกันถูกยกเลิกคนละรอบ ผลขึ้นกับลำดับรอบ ; รอบที่ไม่ให้ CR เพิ่มถูกนับ ยอดรวมเท่ากันเสมอ", async () => {
  const STEPS = { oct: () => month("2026-10"), dec: () => month("2026-12"), daily: () => onDay("2026-12-02") };
  const finals = [];
  let start;
  for (const [order, want] of [[["oct", "dec"], [500, 100]], [["oct", "daily"], [500, 100]], [["dec", "oct"], [400, 200]], [["daily", "oct"], [400, 200]]]) {
    await b6Start();
    start = snapshot();
    fake.today = "2026-12-02";
    for (const s of order) await STEPS[s]();
    assert.deepEqual([[hosxp(1), ...crs(1)], familyOf(2)], [want, 0], order.join());
    assert.equal((await recomputeLedger(false)).settled_skipped, want[1] === 100 ? 1 : 0, order.join());
    assert.equal((await STEPS.oct()).counts.opd_split_kept, want[1] === 100 ? 1 : undefined, order.join());
    finals.push(await settled(async () => { for (const s of [...order, "dec", "oct", "daily"]) await STEPS[s](); await apply(); }, [V1], order.join()));
    assert.equal(finals.at(-1).short, want[1] === 100 ? 1 : 0); // 400/200 แยกครบแล้ว ไม่ใช่ CR ขาด
  }
  assert.equal(orderReason(V1, start, finals), "settled");
});

test("ใกล้เคียง B6 (พบจากการสุ่ม): ใบที่ยกเลิกปรับด้วยมือหรือไม่ touched ก็ให้ผลขึ้นกับลำดับได้ ; ยอดรวมเท่ากัน CR ไม่เกิน HOSxP และลำดับที่ได้ CR น้อยถูกนับ", async () => {
  const STEPS = { oct: () => month("2026-10"), daily: () => onDay("2026-12-02") };
  /** หนี้ที่ตั้งแล้ว total แยก CR ไว้ cr */
  const family = (id, total, cr) => {
    const row = { source: "rcpt_debt", kind: "set", ref: String(id), vn: V1, an: null, patient_type: "OP", ref_date: "2026-10-20", entry_date: "2026-10-20", pttype: "89", hipdata_code: "UCS", account_code: MAIN_OP, amount: `${total}.00` };
    db.ledger.push(row, { ...row, kind: "adjust", amount: `-${cr}.00` }, { ...row, ref: `${id}:CR`, account_code: CR_OP, amount: `${cr}.00` });
  };
  // ใบ f (ต.ค.) ปรับด้วยมือแล้วยอดเพิ่มเป็น 600, ใบ g (พ.ย.) ถูกยกเลิก ธ.ค. ; ผล = [หลัก f, CR f, recompute นับ]
  const CASES = [
    // ใบ g ปรับด้วยมือ: เหมือน B6
    { f: 1, g: 2, cr: 100, start: () => { family(1, 50, 50); family(2, 1000, 50); manualRow("1", "-10.00"); manualRow("2:CR", "-50.00"); }, reason: "manual", oct: [550, 50, 1], daily: [500, 100, 0] },
    // ใบ g ไม่ touched: กลับทิศ ลำดับที่เห็นยอดเพิ่มก่อนยกเลิกได้ CR มากกว่า และถูกนับทั้งสองลำดับ
    { f: 2, g: 1, cr: 400, start: () => { family(1, 100, 30); family(2, 300, 30); manualRow("2", "-300.00"); }, reason: "untouched", oct: [300, 300, 1], daily: [570, 30, 1] },
  ];
  for (const { f, g, cr, start, reason, ...want } of CASES) {
    const finals = [];
    let before;
    for (const order of [["oct", "daily"], ["daily", "oct"]]) {
      opStart([slip(f, "2026-10-20", 600), slip(g, "2026-11-25", 0, { status: "ABORT" })], { [V1]: cr });
      start();
      db.cancels = [cancelRow(g, "2026-12-02")];
      before = snapshot();
      fake.today = "2026-12-02";
      for (const s of order) await STEPS[s]();
      assert.deepEqual([hosxp(f), ...crs(f), (await recomputeLedger(false)).settled_skipped], want[order[0]], `${f} ${order}`);
      finals.push(await settled(async () => { for (const s of [...order].reverse()) await STEPS[s](); await apply(); }, [V1], `${f} ${order}`));
      assert.equal(familyOf(g), 0);
    }
    assert.equal(orderReason(V1, before, finals), reason);
    // ขาดข้อใดข้อหนึ่งไม่ยอม: ยอดต่อใบหรือ VN ไม่เท่ากัน, ไม่มีใบที่ยกเลิก, ไม่มีครอบครัว touched
    const broken = (edit) => finals.map((x, i) => (i ? { ...x, totals: edit(structuredClone(x.totals)) } : x));
    assert.equal(orderReason(V1, before, broken((t) => (t[`${V1}/${f}`].all++, t))), null);
    assert.equal(orderReason(V1, before, broken((t) => (t[`${V1}/${f}`].hosxp++, t))), null);
    assert.equal(orderReason(V1, before, broken(({ [`${V1}/${f}`]: x, ...t }) => ({ ...t, [`${V2}/${f}`]: x }))), null);
    assert.equal(orderReason(V1, before.filter((l) => l.source === "rcpt_debt"), finals), null);
    db.cancels = [];
    assert.equal(orderReason(V1, before, finals), null);
  }
});

test("VN เดิมที่ HOSxP ไม่มีใบเหลือ (เหลือแต่ใบที่ย้ายออก): CR ที่คืนจากใบยกเลิกรอ recompute ระหว่างนั้น CR ขาดแต่ไม่เกิน แล้วนิ่งทุกทาง", async () => {
  opStart([slip(1, "2026-11-25", 500), slip(2, "2026-11-26", 800)], { [V1]: 500, [V2]: 0 });
  await onDay("2026-12-01");
  db.opd[1].vn = V2;
  Object.assign(db.opd[0], { status: "ABORT", amount: "0" });
  db.cancels = [cancelRow(1, "2026-12-02")];
  for (let i = 0; i < 2; i++) {
    const log = await onDay("2026-12-02");
    assert.deepEqual([familyOf(1), crs(1, 2), log.counts.opd_moved], [0, [0, 0], 1]);
  }
  await apply();
  assert.deepEqual([hosxp(2), crs(1, 2)], [300, [0, 500]]); // เท่า CR ของ V1 ใน HOSxP ไม่เกิน
  assert.equal((await settled(async () => { await onDay("2026-12-02"); await month("2026-11"); await apply(); }, [V1, V2], "onlyMoved")).short, 0);
});

test("B8.1 รอบล้มทีละขั้น: OPD กับใบยกเลิกบันทึกคนละ transaction ใบยกเลิกที่ลงไม่ได้จึงไม่กัน OPD ; ล้มระหว่างสองขั้น CR ซ้ำชั่วคราวจนกว่ารอบที่ครอบวันเดียวกันสำเร็จ", async () => {
  const start = async () => {
    opStart([slip(1, "2026-11-25", 500), slip(2, "2026-11-26", 500)], { [V1]: 500 });
    await onDay("2026-12-01");
    assert.deepEqual(crs(1, 2), [500, 0]);
    Object.assign(db.opd[0], { status: "ABORT", amount: "0" });
    db.cancels = [cancelRow(1, "2026-12-02")];
    db.ipt = [];
  };
  const failAt = (match) => { fake.onInsert = (json) => { if (JSON.parse(json).some(match)) throw new Error("insert failed"); }; };
  const run = async (mode) => {
    fake.today = "2026-12-02";
    return runSync(mode, "test");
  };
  for (const mode of [{ mode: "daily" }, { mode: "backfill", month: "2026-12" }]) for (const [match, mid] of [
    [(e) => e.kind === "adjust", [500, 0]], // ล้มตอนลง OPD: ยังไม่ลงอะไร
    [(e) => e.kind === "cancel", [500, 500]], // ลง OPD แล้วล้มที่ใบยกเลิก: CR ซ้ำชั่วคราว (HOSxP มี 500)
  ]) {
    await start();
    failAt(match);
    const failed = await run(mode);
    fake.onInsert = null;
    // backfill ธ.ค. อ่านเฉพาะใบที่ออกใน ธ.ค. จึงไม่มีรายการ OPD ให้ล้ม แต่ใบยกเลิกของ ธ.ค. ทำให้อ่าน V1 ทั้ง VN
    assert.deepEqual([failed.error, crs(1, 2)], ["ผู้ป่วยนอก: insert failed", mid]);
    assert.equal((await run(mode)).error, null);
    assert.deepEqual([familyOf(1), crs(1, 2), await added(async () => { await run(mode); await run({ mode: "daily" }); await apply(); })], [0, [0, 500], []]);
  }
  // ใบยกเลิกรายการเดียวที่ลงไม่ได้ (เช่น วันที่ใน HOSxP ผิด) ล้มทุกคืน แต่หนี้ OPD ยังลงได้ รวม transaction แล้วจะลงไม่ได้ทั้งรอบ
  await start();
  db.opd.push(slip(3, "2026-12-02", 700, { vn: V2 }));
  failAt((e) => e.kind === "cancel");
  for (let i = 0; i < 2; i++) assert.equal((await run({ mode: "daily" })).error, "ผู้ป่วยนอก: insert failed");
  fake.onInsert = null;
  assert.equal(familyOf(3), 700);
  // รายรายลง OPD กับใบยกเลิกใน transaction เดียว: ล้มแล้วไม่เหลือแถว
  await start();
  failAt((e) => e.kind === "cancel");
  assert.deepEqual([await added(() => assert.rejects(caseOf(V1), /insert failed/)), crs(1, 2)], [[], [500, 0]]);
  fake.onInsert = null;
  await caseOf(V1);
  assert.deepEqual(crs(1, 2), [0, 500]);
});

test("รอบที่ผู้ป่วยนอกล้ม (อ่านใบยกเลิก, ตั้งหนี้ หรือลงใบยกเลิก) ยังลงผู้ป่วยใน แต่ทั้งรอบยังไม่สำเร็จ และบอกทุกขั้นที่ล้ม ; หลุด/หมดเวลาหยุดทั้งหมดเหมือนเดิม", async () => {
  const start = () => {
    opStart([slip(1, "2026-12-01", 500), slip(2, "2026-12-02", 400)], { [V1]: 0 });
    db.cancels = [cancelRow(1, "2026-12-02")];
    db.ipt = [admit(AN, "2026-12-01", "Y")];
    fake.funds[AN] = [];
    fake.today = "2026-12-02";
  };
  const opRows = () => db.ledger.filter((l) => l.patient_type === "OP").map((l) => [l.ref, l.kind]);
  const failOn = (text) => { fake.onInsert = (json) => { if (json.includes(text)) throw new Error("insert failed"); }; };
  const STEPS = {
    // อ่านใบยกเลิกไม่ได้: ยังไม่ตั้งหรือยกเลิกหนี้ผู้ป่วยนอกใด
    read: [() => { fake.afterOpd = (kind) => { if (kind === "cancel") throw new Error("his down"); }; }, "ผู้ป่วยนอก: his down", []],
    // ตั้งหนี้ไม่ได้: ไม่ลงใบยกเลิก (ขั้นต่อไปของผู้ป่วยนอก)
    set: [() => failOn('"OP"'), "ผู้ป่วยนอก: insert failed", []],
    // ลงใบยกเลิกไม่ได้: หนี้ที่ตั้งแล้วคงอยู่
    cancel: [() => failOn('"cancel"'), "ผู้ป่วยนอก: insert failed", [["1", "set"], ["2", "set"]]],
  };
  for (const mode of [{ mode: "daily" }, { mode: "backfill", month: "2026-12" }]) for (const [name, [arm, error, op]] of Object.entries(STEPS)) {
    const label = `${mode.mode} ${name}`;
    start();
    arm();
    const [status, log] = await post(SYNC, mode);
    fake.afterOpd = fake.onInsert = null;
    assert.deepEqual([status, log.error, opRows(), balances()[AN], log.counts.ipd_rows], [500, error, op, 18512, 1], label);
    const ok = await post(SYNC, mode);
    assert.deepEqual([ok[0], ok[1].error, opRows().length], [200, null, 3], label); // รอบที่สำเร็จลงส่วนที่เหลือ
    assert.deepEqual(await added(() => post(SYNC, mode)), [], label);
  }
  // หลายขั้นล้ม: บอกทุกขั้นตามลำดับ
  start();
  failOn('"OP"');
  fake.afterHis = (sql) => { if (sql.includes("BETWEEN")) throw new Error("ipd his down"); };
  const both = await runSync({ mode: "daily" }, "test");
  fake.afterHis = fake.onInsert = null;
  assert.deepEqual([both.error, db.ledger], ["ผู้ป่วยนอก: insert failed · ผู้ป่วยใน: ipd his down", []]);
  // รายที่พักของผู้ป่วยในในรอบที่ผู้ป่วยนอกล้มยังบันทึก และบอกว่ารายชื่อไม่ครบ
  start();
  await daily();
  db.ipt = [admit(AN, "2026-12-01", "N")];
  db.ledger.push(manual(AN, "-10.00"));
  db.opd[1].amount = "450";
  failOn('"OP"');
  const held = await runSync({ mode: "daily" }, "test");
  fake.onInsert = null;
  assert.deepEqual([held.error, held.held], ["ผู้ป่วยนอก: insert failed", { ...HELD("not_due"), partial: true }]);

  // หลุดระหว่างผู้ป่วยนอก: ไม่อ่านหรือลงผู้ป่วยในเลย 503 เหมือนเดิม
  start();
  db.his.length = 0;
  fake.afterOpd = (kind) => { if (kind === "range") server.locks.get("ar_sync").drop(); };
  const [status, out] = await post(SYNC, { mode: "daily" });
  fake.afterOpd = null;
  await flush(20); // งานเดิมยังทำต่อได้หลังตอบ 503 ต้องไม่ไปอ่านหรือลงผู้ป่วยใน
  assert.deepEqual([status, out.error.endsWith("ตรวจสมุดลูกหนี้ก่อนลองใหม่"), db.his.length, balances()[AN]], [503, true, 0, undefined]);
});

test("รายรายเทียบทุกใบที่ HOSxP ส่งกับสมุดหลังลงครบ: ต่าง = opd_differs/ipd_differs ไม่ลงหรือปิดหนี้ใด ; diff ตามเพดาน/สัดส่วนไม่นับ ; ที่ไม่เทียบต้องมีคำเตือนของตัวเอง", async () => {
  const OP_RULES = [
    { right_code: "UCS", patient_type: "OP", loc: "any", account_code: MAIN_OP, cap: null, debt_pct: null },
    { right_code: "CAP", patient_type: "OP", loc: "any", account_code: "1102050101.203", cap: "700", debt_pct: null },
    { right_code: "SSS", patient_type: "OP", loc: "any", account_code: "1102050101.301", cap: null, debt_pct: "45.00" },
  ];
  db.rules = [...db.rules, ...OP_RULES];
  const { insight } = fake;
  fake.insight = async (sql, ...a) => {
    const rows = await insight(sql, ...a);
    if (sql.includes("FROM ar_right_pttype")) return [...rows, { pttype: "CP", right_code: "CAP" }];
    return sql.includes("FROM ar_right") ? [...rows, { code: "CAP", main_hcode: null, books_ar: true }] : rows;
  };
  /** ผ่าน route จริง ; คืน [จำนวนแถวที่ลง, differs, claim, เตือน] */
  const press = async (c) => {
    const n = db.ledger.length;
    const [status, body] = await post(CASE_SYNC, c);
    const { warn, text } = caseOutcome(body);
    assert.deepEqual([status, body.entries, warn && claim(text)], [200, db.ledger.length - n, false]);
    return [body.entries, body.counts.opd_differs ?? body.counts.ipd_differs ?? 0, claim(text), warn];
  };
  const op = () => press({ vn: V1 });
  const ip = () => press({ an: AN });
  const OK = [0, 0, "match", false], DIFF = [0, 1, false, true], RULE = [0, 0, "rule", false];
  const start = async (opd, cr = 0) => { opStart(opd, { [V1]: cr }); await onDay("2026-12-01"); };
  const one = (o) => slip(1, "2026-11-25", 500, o);

  // HOSxP ยังส่งใบ 500 ที่สมุดยกเลิกเป็น 0 แล้ว: ทั้งที่รายการยกเลิกหายไป และที่ยังมีรายการยกเลิกแต่ใบไม่เป็น ABORT
  for (const gone of [true, false]) {
    await start([one()]);
    db.cancels = [cancelRow(1, "2026-12-01")];
    await onDay("2026-12-01");
    assert.equal(familyOf(1), 0);
    if (gone) db.cancels = [];
    assert.deepEqual([await op(), await op(), familyOf(1)], [DIFF, DIFF, 0]);
    manualRow("1", "-500.00"); // ยกเลิกแล้วยังมียอด: ถ้ามีรายการยกเลิกใช้คำเตือนนั้นอย่างเดียว
    const { counts } = await caseOf(V1);
    assert.deepEqual([counts.opd_differs, counts.opd_cancel_left], gone ? [1, undefined] : [undefined, 1]);
  }
  // admit (HOSxP ยอด 0 หรือ 500) และสิทธิที่ไม่ตั้งลูกหนี้: สมุดเป็น 0 ทุก ref = ตามกติกา ; ปรับด้วยมือ +50 หรือหลัก/CR หักกันเป็น 0 = ต่าง
  for (const amount of ["0", "500"]) {
    await start([one()], 300);
    Object.assign(db.opd[0], { an: "69", amount });
    fake.admitted = [V1];
    await caseOf(V1);
    assert.deepEqual([await op(), familyOf(1)], [RULE, 0]);
    const at = db.ledger.length;
    manualRow("1", "50.00");
    assert.deepEqual([await op(), await op()], [DIFF, DIFF]);
    manualRow("1:CR", "-50.00");
    assert.deepEqual(await op(), DIFF);
    db.ledger.length = at;
    assert.deepEqual(await op(), RULE);
  }
  await start([one({ pttype: "26" })]);
  assert.deepEqual([await op(), db.ledger.length], [RULE, 0]);
  db.ledger.push({ ...slip(1), source: "manual", kind: "adjust", ref: "1", vn: V1, patient_type: "OP", amount: "0.00" }, { source: "rcpt_debt", kind: "set", ref: "1", vn: V1, patient_type: "OP", ref_date: "2026-11-25", entry_date: "2026-11-25", pttype: "26", account_code: MAIN_OP, amount: "500.00" });
  assert.deepEqual([(await caseOf(V1)).held, await op()], [["no_ar"], [0, 0, false, true]]); // พักบอกเหตุแล้ว ไม่นับซ้ำ
  // เพดาน 700 และสัดส่วน 45%: เทียบค่ารักษาเต็ม ไม่นับ diff
  for (const [pttype, diff] of [["CP", "-300.00"], ["S1", "-550.00"]]) {
    await start([slip(1, "2026-11-25", 1000, { pttype }), slip(2, "2026-11-26", 300, { pttype: "89" })]);
    assert.deepEqual([db.ledger.find((l) => l.kind === "diff").amount, await op()], [diff, OK]);
    db.opd[0].amount = "1200.01";
    assert.deepEqual([(await op())[0], await op()], [2, OK]);
    db.ledger.push(onRef({ ref: "1", kind: "adjust", source: "rcpt_debt", amount: "0.01" })); // ต่าง 1 สตางค์ = ปรับให้ตรง
    assert.deepEqual([(await op())[0] > 0, await op()], [true, OK]);
  }
  // แยก CR, หลายใบ, ใบยอด 0 และติดลบ, งวดปิด (trigger เลื่อนวัน), ใบก่อน LEDGER_START ที่ไม่เคยตั้ง
  await start([slip(1, "2026-11-25", 300), slip(2, "2026-11-25", 800), slip(3, "2026-11-26", 0), slip(4, "2026-11-26", -120), slip(5, "2025-09-30", 900)], 500);
  assert.deepEqual([crs(1, 2), familyOf(4), await op()], [[300, 200], -120, OK]);
  db.ledger.forEach((l) => { l.entry_date = "2026-12-01"; });
  db.opd[1].amount = "850";
  assert.deepEqual([(await op())[0], await op()], [1, OK]);
  await start([slip(5, "2025-09-30", 900)]);
  assert.equal((await post(CASE_SYNC, { vn: V1 }))[0], 404);
  // สิทธิใน HOSxP เปลี่ยนหลังตั้งหนี้: ใช้สิทธิในสมุดเหมือน planOpd
  await start([one()]);
  db.opd[0].pttype = "26";
  assert.deepEqual([await op(), familyOf(1)], [OK, 500]);
  editRef("1", { pttype: "26" });
  db.opd[0].pttype = "89";
  assert.deepEqual([(await op())[0], await op(), familyOf(1)], [1, RULE, 0]);
  // ใบหนึ่งปกติ อีกใบสิทธิที่ไม่ตั้งลูกหนี้
  await start([one(), slip(2, "2026-11-26", 400, { pttype: "26" })]);
  assert.equal(caseOutcome(await caseOf(V1)).text, "ยอดที่ลงจาก HOSxP ตรงกับ HOSxP แล้ว ไม่มีรายการใหม่ · อีก 1 ใบไม่ต้องลงรายการตามกติกา");
  // พักหนึ่งใบไม่กันการเทียบใบอื่น: ใบ 1 พัก (บอกเหตุ) ใบ 2 ที่ยกเลิกแล้วแต่ HOSxP ยังส่ง = ต่าง
  await start([one(), slip(2, "2026-11-26", 400)]);
  db.cancels = [cancelRow(2, "2026-12-01")];
  await onDay("2026-12-01");
  db.cancels = [];
  manualRow("1", "-400.00");
  db.opd[0].amount = "0";
  assert.deepEqual([(await caseOf(V1)).held, await op()], [["zero"], DIFF]);

  // หนี้หลักของ :CR ที่มีแต่หนี้ย่อย (ข้อมูลผิด): ตั้งหนี้หลักแล้วยอดรวมเกิน HOSxP = ต่าง ; IP แบบเดียวกัน
  const orphan = (ref, source, patient_type, amount, o) => ({ source, kind: "set", ref, vn: null, an: null, patient_type, ref_date: J, entry_date: J, pttype: "89", account_code: SUB, amount, ...o });
  db.ledger = [orphan(CR, "ipt", "IP", "700.00", { an: AN })];
  fake.funds[AN] = SPLIT;
  db.ipt = [admit(AN, J, "Y")];
  assert.equal((await ip())[1], 1);
  assert.deepEqual([await ip(), balances()[CR]], [[1, 0, false, false], 500]); // รอบถัดไปปรับเอง
  assert.deepEqual(await ip(), OK);
  // IP ปกติ, ยอดรวมหลัก + CR + LENS, 55%, ปรับด้วยมือ +70 ที่ยอด HOSxP ตรง, ยอดติดลบที่ไม่เคยตั้ง, สิทธิที่ไม่ตั้งลูกหนี้
  for (const o of [{}, { pttype: "S1", hipdata_code: "SSS", uc_money: "1000.01" }, { uc_money: "0" }]) {
    db.ledger = [];
    db.ipt = [admit(AN, J, "Y", o)];
    await runCaseSync({ an: AN }, "test");
    assert.deepEqual(await ip(), OK);
  }
  await setUp();
  db.ledger.push(manual(AN, "70.00"));
  assert.deepEqual(await ip(), OK);
  db.ledger = [];
  db.ipt = [admit(AN, J, "Y", { uc_money: "-50" })];
  assert.deepEqual([await ip(), db.ledger], [DIFF, []]);
  db.ipt = [admit(AN, J, "Y", { pttype: "26" })];
  assert.deepEqual([await ip(), db.ledger], [RULE, []]);
  db.ipt = [admit(AN, J, "Y")];
  await ip();
  for (const ref of [AN, CR, LENS]) editRef(ref, { pttype: "26" });
  await ip();
  assert.deepEqual([balances(), await ip()], [{ [AN]: 0, [CR]: 0, [LENS]: 0 }, RULE]);
  db.ledger.push(manual(LENS, "70.00"));
  assert.deepEqual([await ip(), await ip()], [DIFF, DIFF]);
});

test("ข้อความรายราย: มีรายการปรับด้วยมือต้องบอกแม้รวมเป็น 0, หนี้ไม่มีบัญชีเตือนทุกครั้ง, ใบที่หายและคงเหลือ 0 ยังเตือน (B1)", async () => {
  const say = async (c) => {
    const [, body] = await post(CASE_SYNC, c);
    return { ...caseOutcome(body), body };
  };
  const MANUAL = "มีรายการปรับด้วยมือ ซึ่งไม่ได้เทียบกับ HOSxP ให้ตรวจจากยอดคงเหลือ";
  opStart([slip(1, "2026-11-25", 500)], { [V1]: 0 });
  await onDay("2026-12-01");
  assert.deepEqual((await say({ vn: V1 })).text, "ยอดที่ลงจาก HOSxP ตรงกับ HOSxP แล้ว ไม่มีรายการใหม่");
  manualRow("1", "-500.00");
  let r = await say({ vn: V1 });
  assert.deepEqual([r.warn, r.text, r.body.manual, r.body.balance], [false, `ยอดที่ลงจาก HOSxP ตรงกับ HOSxP แล้ว ไม่มีรายการใหม่ · ${MANUAL}`, true, 0]);
  manualRow("1", "500.00"); // รวมเป็น 0
  r = await say({ vn: V1 });
  assert.deepEqual([r.text.endsWith(MANUAL), r.body.booked, r.body.balance], [true, 500, 500]);
  db.opd[0].amount = "600";
  assert.equal((await say({ vn: V1 })).text, `ลงสมุดเพิ่ม 1 รายการ · ${MANUAL}`);
  await setUp();
  db.ledger.push(manual(LENS, "50.00"), manual(LENS, "-50.00"));
  assert.ok((await say({ an: AN })).text.endsWith(MANUAL));

  // ไม่มีบัญชี (pttype ไม่มีกลุ่มสิทธิ): เตือนทั้งครั้งที่ลงและครั้งที่ไม่มีอะไรลง แม้ยอดเป็น 0
  const NONE = "หนี้ของรายนี้ยังไม่มีบัญชี จึงยังปิดงวดไม่ได้ แจ้งผู้ดูแลระบบให้ตรวจกติกาที่หน้า บัญชีลูกหนี้ตามสิทธิ";
  opStart([slip(1, "2026-11-25", 500, { pttype: "ZZ" })], { [V1]: 0 });
  fake.today = "2026-12-01";
  for (const text of [`ลงสมุดเพิ่ม 1 รายการ · ${NONE}`, NONE, NONE]) assert.deepEqual([(r = await say({ vn: V1 })).warn, r.text], [true, text]);
  db.opd[0].amount = "0";
  for (const text of [`ลงสมุดเพิ่ม 1 รายการ · ${NONE}`, NONE]) assert.equal((await say({ vn: V1 })).text, text);
  db.ledger = [];
  db.ipt = [admit(AN, J, "Y", { pttype: "ZZ" })];
  for (const text of [`ลงสมุดเพิ่ม 1 รายการ · ${NONE}`, NONE]) assert.equal((await say({ an: AN })).text, text);

  // B1: ใบ 1 (CR 500) ออกใหม่เป็นใบ 2 โดย HOSxP ไม่มีรายการยกเลิก การเงินปรับใบ 1 เป็น 0 ทุก ref: ใบ 1 ยังกัน CR ใบ 2 จึงอยู่ .201 ทั้งใบ (ลำดับเดิม) และยังต้องเตือนทุกครั้ง
  const GONE = "สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว 1 ใบ คงเหลือเป็น 0 แล้ว แต่ใบนี้ยังไม่ผ่านการกระทบยอด ห้ามตัดหนี้ทุกใบของ VN นี้จนกว่าการเงินจะตรวจใบนี้และใบอื่นของ VN เดียวกัน";
  opStart([slip(1, "2026-11-25", 800)], { [V1]: 500 });
  await onDay("2026-12-01");
  db.opd = [slip(2, "2026-12-02", 800)];
  await onDay("2026-12-02");
  r = await say({ vn: V1 });
  assert.deepEqual([r.text.startsWith("สมุดมีใบลูกหนี้ที่ HOSxP ไม่ส่งมาแล้ว 1 ใบ ยอดรวมของใบนั้นคงเดิม"), r.body.counts.opd_missing_zero], [true, undefined]);
  manualRow("1", "-300.00");
  manualRow("1:CR", "-500.00");
  for (let i = 0; i < 2; i++) {
    assert.deepEqual([await added(async () => { await onDay("2026-12-02"); await apply(); }), crs(1, 2), hosxp(2)], [[], [500, 0], 800]);
    r = await say({ vn: V1 });
    assert.deepEqual([r.warn, r.text, r.body.counts.opd_missing, r.body.counts.opd_missing_zero], [true, `${GONE} · ${MANUAL}`, 1, 1]);
  }
  assert.equal((await onDay("2026-12-02")).counts.opd_missing, 1);
  // หลัก +50 กับ CR −50 หักกันเป็น 0 ไม่ใช่คงเหลือ 0 ทุก ref
  manualRow("1", "50.00");
  manualRow("1:CR", "-50.00");
  assert.equal((await say({ vn: V1 })).body.counts.opd_missing_zero, undefined);
});

// ---------- ลูกหนี้ค้างชำระของผู้ป่วย (source arrears) ----------
// SQL ที่ prove-query ผ่านแล้ว (3 ธ.ค. 2569 ; ยอดจากรายการ opitemrece prove ใหม่ ธ.ค. 2569)
const PA_OP = (where, admitted = "") => `SELECT v.vn, v.vstdate, v.pttype,
       ROUND(COALESCE((SELECT SUM(IF(x.paidst IN ('00','01','03'), x.sum_price, 0))
                       FROM opitemrece x FORCE INDEX (ix_vn) WHERE x.vn = v.vn), v.paid_money, 0), 2) AS paid_money,${admitted}
       COALESCE((SELECT SUM(r.total_amount) FROM rcpt_print r
                 WHERE r.vn = v.vn AND r.status = 'OK' AND r.bill_date <= v.vstdate), 0) AS rcpt_before
FROM vn_stat v
JOIN ovst o ON o.vn = v.vn
WHERE ${where}`;
const PA_IP = (where) => `SELECT a.an, a.dchdate, a.pttype,
       ROUND(COALESCE((SELECT SUM(IF(x.paidst IN ('00','01','03'), x.sum_price, 0))
                       FROM opitemrece x FORCE INDEX (ix_an) WHERE x.an = a.an), a.paid_money, 0), 2) AS paid_money, i.finance_lock,
       COALESCE((SELECT SUM(r.total_amount) FROM rcpt_print r
                 WHERE r.vn = a.an AND r.status = 'OK' AND r.bill_date <= a.dchdate), 0) AS rcpt_before
FROM an_stat a
JOIN ipt i ON i.an = a.an
WHERE ${where}`;
const PA_RCPT = (where) => `SELECT r.vn AS ref, r.rcpno, r.bill_date, r.total_amount,
       CASE WHEN v.vn IS NOT NULL THEN 'OP' ELSE 'IP' END AS side
FROM rcpt_print r
LEFT JOIN vn_stat v ON v.vn = r.vn
LEFT JOIN an_stat a ON a.an = r.vn AND v.vn IS NULL
WHERE ${where}`;
const qs = (n) => Array(n).fill("?").join(", ");
const PA_SQL = {
  opRange: PA_OP("v.vstdate BETWEEN ? AND ?\n  AND v.pttype <> '89'\n  AND (o.an IS NULL OR o.an = '')\nHAVING paid_money > 0"),
  opBy: (n) => PA_OP(`v.vn IN (${qs(n)})`, "\n       (o.an IS NOT NULL AND o.an <> '') AS admitted,"),
  ipRange: PA_IP("a.dchdate BETWEEN ? AND ?\n  AND a.pttype <> '89'\nHAVING paid_money > 0"),
  ipBy: (n) => PA_IP(`a.an IN (${qs(n)})`),
  rcptRange: PA_RCPT("r.bill_date BETWEEN ? AND ?\n  AND r.status = 'OK'\n  AND r.bill_date > COALESCE(v.vstdate, a.dchdate)\nORDER BY r.bill_date, r.finance_number"),
  rcptBy: (n) => PA_RCPT(`r.vn IN (${qs(n)}) AND r.status = 'OK'`),
  abort: `SELECT ab.rcpno, ab.abort_date
FROM rcpt_abort ab
LEFT JOIN rcpt_print r ON r.rcpno = ab.rcpno
WHERE ab.abort_date BETWEEN ? AND ?`,
};
/** his จำลองของ A/A2/B/B2/C/C2/D ตามเงื่อนไขของ SQL ; SQL อื่นที่ไม่ตรงที่ prove = fail */
function paHis(sql, p) {
  const pa = db.pa ?? { op: [], ip: [], rcpt: [], abort: [] };
  const n = (v) => Number(v);
  const before = (ref, date) => pa.rcpt.filter((r) => r.vn === ref && r.status === "OK" && r.bill_date <= date).reduce((s, r) => s + n(r.total_amount), 0).toFixed(2);
  // items = [paidst, ยอด][] ของ opitemrece ; ไม่มีรายการ = paid_money ของ vn_stat/an_stat
  const due = (v) => (v.items?.length ? Math.round(v.items.reduce((s, [st, x]) => s + (["00", "01", "03"].includes(st) ? x : 0), 0) * 100) / 100 : n(v.paid_money));
  const opRow = (v, admitted) => ({ vn: v.vn, vstdate: v.vstdate, pttype: v.pttype, paid_money: due(v), ...(admitted && { admitted: v.an ? 1 : 0 }), rcpt_before: before(v.vn, v.vstdate) });
  const ipRow = (a) => ({ an: a.an, dchdate: a.dchdate, pttype: a.pttype, paid_money: due(a), finance_lock: a.finance_lock, rcpt_before: before(a.an, a.dchdate) });
  const dateOf = (ref) => pa.op.find((v) => v.vn === ref)?.vstdate ?? pa.ip.find((a) => a.an === ref)?.dchdate;
  const rcptRow = (r) => ({ ref: r.vn, rcpno: r.rcpno, bill_date: r.bill_date, total_amount: r.total_amount, side: pa.op.some((v) => v.vn === r.vn) ? "OP" : "IP" });
  (db.paSql ??= []).push(sql);
  if (sql === PA_SQL.opRange) return pa.op.filter((v) => v.vstdate >= p[0] && v.vstdate <= p[1] && due(v) > 0 && v.pttype !== "89" && !v.an).map((v) => opRow(v));
  if (sql === PA_SQL.opBy(p.length)) return pa.op.filter((v) => p.includes(v.vn)).map((v) => opRow(v, true));
  if (sql === PA_SQL.ipRange) return pa.ip.filter((a) => a.dchdate >= p[0] && a.dchdate <= p[1] && due(a) > 0 && a.pttype !== "89").map(ipRow);
  if (sql === PA_SQL.ipBy(p.length)) return pa.ip.filter((a) => p.includes(a.an)).map(ipRow);
  if (sql === PA_SQL.rcptRange) return pa.rcpt.filter((r) => r.status === "OK" && r.bill_date >= p[0] && r.bill_date <= p[1] && dateOf(r.vn) && r.bill_date > dateOf(r.vn)).map(rcptRow);
  if (sql === PA_SQL.rcptBy(p.length)) return pa.rcpt.filter((r) => r.status === "OK" && p.includes(r.vn)).map(rcptRow);
  if (sql === PA_SQL.abort) return pa.abort.filter((a) => a.abort_date >= p[0] && a.abort_date <= p[1]).map(({ rcpno, abort_date }) => ({ rcpno, abort_date }));
  assert.fail(`SQL ค้างชำระไม่ตรงที่ prove: ${sql}`);
}
const PA_V = "690910000001", PA_A = "690000777";
const paStart = () => {
  db.pa = {
    op: [{ vn: PA_V, vstdate: "2026-09-10", pttype: "10", paid_money: "500.00", an: null },
      { vn: "690910000002", vstdate: "2026-09-11", pttype: "89", paid_money: "30.00", an: null },
      { vn: "690910000003", vstdate: "2026-09-12", pttype: "10", paid_money: "800.00", an: "690000888" }],
    ip: [{ an: PA_A, dchdate: "2026-09-25", pttype: "10", paid_money: "3000.00", finance_lock: "N" }],
    rcpt: [
      { vn: PA_V, rcpno: "10:1", bill_date: "2026-09-10", total_amount: "100.00", status: "OK" },
      { vn: PA_V, rcpno: "10:2", bill_date: "2026-09-20", total_amount: "150.00", status: "OK" },
      { vn: PA_V, rcpno: "10:3", bill_date: "2026-10-05", total_amount: "250.00", status: "OK" },
      { vn: PA_V, rcpno: "10:4", bill_date: "2026-09-21", total_amount: "0.00", status: "ABORT" },
      { vn: PA_A, rcpno: "20:1", bill_date: "2026-09-25", total_amount: "1000.00", status: "OK" },
      { vn: PA_A, rcpno: "20:2", bill_date: "2026-10-10", total_amount: "500.00", status: "OK" },
    ],
    abort: [{ rcpno: "10:4", vn: PA_V, abort_date: "2026-10-01" }],
  };
};
const paLedger = () => db.ledger.filter((l) => l.source === "arrears").map((l) => [l.kind, l.ref, l.account_code, l.amount, l.entry_date, l.rcpno]).sort((a, b) => a.join().localeCompare(b.join()));

test("ค้างชำระ: ย้อนหลังสองเดือนสลับลำดับได้แถวเท่ากัน รันซ้ำไม่ลง ; ไม่ตั้ง 89/admit ; ใบเสร็จก่อนตั้งหนี้ลงเมื่อหนี้ถูกตั้ง ; SQL ตรงที่ prove", async () => {
  const runs = [];
  for (const order of [["2026-09", "2026-10"], ["2026-10", "2026-09"]]) {
    db.ledger = [];
    paStart();
    for (const m of order) await month(m);
    runs.push(paLedger());
    assert.deepEqual(await added(async () => { for (const m of order) await month(m); await daily(); }), []);
  }
  assert.deepEqual(runs[0], runs[1]);
  assert.deepEqual(runs[0], [
    ["set", `PA-${PA_A}`, "1102050102.107", "2000.00", "2026-09-25", null],
    ["set", `PA-${PA_V}`, "1102050102.106", "400.00", "2026-09-10", null],
    ["settle", `PA-${PA_A}`, "1102050102.107", "-500.00", "2026-10-10", "20:2"],
    ["settle", `PA-${PA_V}`, "1102050102.106", "-150.00", "2026-09-20", "10:2"],
    ["settle", `PA-${PA_V}`, "1102050102.106", "-250.00", "2026-10-05", "10:3"],
  ]);
  assert.ok(db.ledger.filter((l) => l.source === "arrears").every((l) => (l.patient_type === "OP" ? l.vn === PA_V && !l.an : l.an === PA_A && !l.vn)));
});

test("ค้างชำระรายวัน: ใบเสร็จที่ยกเลิกภายหลังกลับรายการลงวันยกเลิก, ยอด HOSxP ลด = ปรับ, ลดจนคงเหลือติดลบ = พัก ; ดึงรายรายตั้งและตรวจใบที่ยกเลิก", async () => {
  paStart();
  db.pa.rcpt = db.pa.rcpt.filter((r) => r.rcpno !== "10:3"); // ยังไม่ออกใบ
  fake.today = "2026-09-22";
  const log = await daily();
  assert.deepEqual([log.counts.arrears_set, log.counts.arrears_receipt], [1, 1]); // IP ยังไม่จำหน่าย
  db.pa.rcpt[1].status = "ABORT";
  db.pa.abort.push({ rcpno: "10:2", vn: PA_V, abort_date: "2026-09-23" });
  fake.today = "2026-09-24";
  assert.deepEqual(await added(daily), [["settle", `PA-${PA_V}`, "1102050102.106", "150.00", "2026-09-23"]]);
  db.pa.op[0].paid_money = "300.00"; // 400 → 200 ไม่มีรับชำระคงเหลือ ; วันรับบริการพ้น 14 วันแล้ว รายวันยังอ่านซ้ำเพราะคงเหลือไม่เป็น 0
  assert.deepEqual(await added(daily), [["adjust", `PA-${PA_V}`, "1102050102.106", "-200.00", "2026-09-24"]]);
  assert.deepEqual(await added(() => month("2026-09")), []);
  db.ledger.push({ source: "arrears", kind: "settle", ref: `PA-${PA_V}`, vn: PA_V, an: null, patient_type: "OP", ref_date: "2026-09-10", account_code: "1102050102.106", amount: "-150.00", entry_date: "2026-09-24", rcpno: "10:9" });
  db.pa.op[0].paid_money = "100.00"; // คงเหลือ 50 ลดอีก 200 = −150
  const held = await month("2026-09");
  assert.deepEqual([held.held.items, paLedger().length], [[{ patient_type: "OP", ref: `PA-${PA_V}`, reason: "arrears_negative" }], 5]);

  // รายราย: ตั้งหนี้ IP ใหม่พร้อมใบเสร็จหลังจำหน่าย ; ใบที่ลงไว้แล้วหายจาก OK = กลับรายการวันนี้
  fake.today = "2026-10-12";
  const r = await runCaseSync({ an: PA_A }, "test");
  assert.deepEqual([r.entries, r.counts.arrears_set, r.counts.arrears_receipt], [2, 1, 1]);
  assert.deepEqual([r.debts, r.arrears], [0, { entries: 2, booked: 2000, balance: 1500 }]);
  assert.ok(!/ตรงกับ HOSxP|ไม่ต้องลงรายการ|ลงสมุดแล้ว/.test(caseOutcome(r, String).text), caseOutcome(r, String).text);
  db.pa.rcpt.find((x) => x.rcpno === "20:2").status = "ABORT";
  assert.deepEqual(await added(() => runCaseSync({ an: PA_A }, "test")), [["settle", `PA-${PA_A}`, "1102050102.107", "500.00", "2026-10-12"]]);
  assert.deepEqual(await added(() => runCaseSync({ an: PA_A }, "test")), []);
  assert.equal(await runCaseSync({ vn: "690910000099" }, "test"), null);
});

test("ค้างชำระรายวันอ่านซ้ำหนี้ที่พ้นช่วง: แก้สิทธิหลัง 20 วัน = ปรับเป็น 0 ลงวันนี้ รันซ้ำไม่ลง ; ย้อนหลังเดือนอื่นไม่อ่าน ; ใบเสร็จและใบยกเลิกที่พลาดลงครบ ; จ่ายบางส่วน = พัก ; HOSxP ไม่ส่ง = คงยอดและนับ", async () => {
  const start = async () => {
    Object.assign(db, { ledger: [], paSql: [] });
    paStart();
    db.pa.rcpt = db.pa.rcpt.filter((r) => ["10:1", "20:1"].includes(r.rcpno));
    fake.today = "2026-09-25";
    await month("2026-09");
    fake.today = "2027-02-10"; // พ้นทั้ง 14 และ 120 วัน
    db.paSql = [];
  };
  const OP = `PA-${PA_V}`, IP = `PA-${PA_A}`;
  await start();
  assert.deepEqual(await added(daily), []); // ไม่เปลี่ยน
  assert.ok(db.paSql.includes(PA_SQL.opBy(1)) && db.paSql.includes(PA_SQL.ipBy(1)));
  db.pa.op[0].pttype = "53";
  db.pa.op[0].paid_money = "0.00";
  db.paSql = [];
  assert.deepEqual(await added(() => month("2026-10")), []);
  assert.ok(!db.paSql.includes(PA_SQL.opBy(1)));
  assert.deepEqual(await added(daily), [["adjust", OP, "1102050102.106", "-400.00", "2027-02-10"]]);
  assert.deepEqual(await added(daily), []);

  // ใบเสร็จนอกช่วงที่รายวันพลาด ลงวันที่ใบเสร็จ ; ใบที่ลงแล้วถูกยกเลิกนอกช่วง ลงวันนี้ ส่วนที่ยกเลิกในช่วงลงวันยกเลิก
  await start();
  const paid = { vn: PA_V, rcpno: "10:2", bill_date: "2026-11-05", total_amount: "150.00", status: "OK" };
  const paidIp = { vn: PA_A, rcpno: "20:2", bill_date: "2026-11-06", total_amount: "500.00", status: "OK" };
  db.pa.rcpt.push(paid, paidIp);
  assert.deepEqual(await added(daily), [["settle", OP, "1102050102.106", "-150.00", "2026-11-05"], ["settle", IP, "1102050102.107", "-500.00", "2026-11-06"]]);
  paid.status = paidIp.status = "ABORT";
  db.pa.abort.push({ rcpno: "10:2", abort_date: "2026-12-01" }, { rcpno: "20:2", abort_date: "2027-02-08" });
  assert.deepEqual(await added(daily), [["settle", IP, "1102050102.107", "500.00", "2027-02-08"], ["settle", OP, "1102050102.106", "150.00", "2027-02-10"]]);
  assert.deepEqual(await added(daily), []);

  // จ่ายบางส่วนแล้ว HOSxP ลดต่ำกว่าที่รับ = พัก
  await start();
  db.pa.rcpt.push({ ...paid, status: "OK" });
  await daily();
  db.pa.op[0].paid_money = "200.00"; // ต้องจ่าย 100 หลังใบแรก แต่รับแล้ว 150
  const held = await daily();
  assert.deepEqual([held.held.items, left(OP)], [[{ patient_type: "OP", ref: OP, reason: "arrears_negative" }], 250]);

  // HOSxP ไม่ส่ง VN/AN: คงยอด นับ ไม่ลง แม้มีใบเสร็จที่ลงไว้
  db.pa = { op: [], ip: [], rcpt: [], abort: [] };
  const n = db.ledger.length;
  const missing = await daily();
  assert.deepEqual([missing.counts.arrears_missing, db.ledger.length], [2, n]);

  // อ่านไม่ได้ = รอบไม่สำเร็จ ไม่ลงอะไร
  const his = fake.his;
  fake.his = async (sql, params) => { if (sql.startsWith(PA_SQL.ipBy(1))) throw new Error("his down"); return his(sql, params); };
  const failed = await runSync({ mode: "daily" }, "test");
  assert.deepEqual([failed.error, db.ledger.length], ["ค้างชำระ: his down", n]);
});

test("ค้างชำระคิดจากรายการ opitemrece ไม่ใช่ paid_money ที่ค้างค่าเก่า: เอารายการออก/เปลี่ยนสิทธิ = 0, เพิ่มรายการ = ปรับเพิ่ม ทั้งในช่วง นอกช่วง ย้อนหลัง และรายราย ; รันซ้ำไม่ลง ; ต่ำกว่าที่รับแล้ว = พัก", async () => {
  const [V30, V170, VNO] = ["690910000011", "690910000012", "690910000013"];
  const runs = {
    "ในช่วงรายวัน": ["2026-09-26", daily],
    "นอกช่วงรายวัน": ["2027-02-10", daily],
    "ย้อนหลัง": ["2027-02-10", () => month("2026-09")],
    "รายราย": ["2027-02-10", async () => { for (const c of [{ vn: V30 }, { vn: V170 }, { an: PA_A }]) await runCaseSync(c, "test"); }],
  };
  const start = async (on) => {
    Object.assign(db, { ledger: [], paSql: [] });
    db.pa = {
      op: [{ vn: V30, vstdate: "2026-09-20", pttype: "10", paid_money: "30.00", an: null, items: [["01", 30], ["02", 445]] },
        { vn: V170, vstdate: "2026-09-20", pttype: "10", paid_money: "170.00", an: null, items: [["00", 100], ["03", 70]] },
        { vn: VNO, vstdate: "2026-09-20", pttype: "10", paid_money: "55.00", an: null }],
      ip: [{ an: PA_A, dchdate: "2026-09-21", pttype: "10", paid_money: "2200.50", finance_lock: "N", items: [["01", 2200.5]] }],
      rcpt: [], abort: [],
    };
    fake.today = "2026-09-25";
    await daily();
    assert.deepEqual([V30, V170, VNO, PA_A].map((x) => left(`PA-${x}`)), [30, 170, 55, 2200.5]);
    // งานประกันแก้ใน HOSxP ทีหลัง: paid_money ไม่เปลี่ยน
    db.pa.op[0].items = [["02", 445]];
    db.pa.op[1].items.push(["01", 250]);
    Object.assign(db.pa.ip[0], { pttype: "53", items: [["02", 2200.5]] });
    fake.today = on;
    db.paSql = [];
  };
  for (const [name, [on, run]] of Object.entries(runs)) {
    await start(on);
    assert.deepEqual((await added(run)).sort((a, b) => a[1].localeCompare(b[1])), [
      ["adjust", `PA-${PA_A}`, "1102050102.107", "-2200.50", on],
      ["adjust", `PA-${V30}`, "1102050102.106", "-30.00", on],
      ["adjust", `PA-${V170}`, "1102050102.106", "250.00", on],
    ], name);
    assert.deepEqual([V30, V170, VNO, PA_A].map((x) => left(`PA-${x}`)), [0, 420, 55, 0], name);
    // ผลไม่ขึ้นกับวิธีอ่าน: รันทุกแบบต่อกันไม่ลงเพิ่ม
    for (const [again, [, rerun]] of Object.entries(runs)) assert.deepEqual(await added(rerun), [], `${name} → ${again}`);
  }
  for (const on of ["2026-09-26", "2027-02-10"]) {
    // อ่านซ้ำพบว่าเป็น 0 ไม่ใช่ HOSxP ไม่ส่ง
    await start(on);
    assert.equal((await daily()).counts.arrears_missing, undefined);
    assert.ok(db.paSql.some((s) => s.includes("v.vn IN (")) && db.paSql.some((s) => s.includes("a.an IN (")));
    // รับเงินแล้ว 20 จาก 30 แล้วรายการถูกเอาออก: กติกาพักเดิม
    await start(on);
    db.ledger.push({ ...db.ledger.find((l) => l.ref === `PA-${V30}`), kind: "settle", amount: "-20.00", rcpno: "30:1", entry_date: "2026-09-22" });
    db.pa.rcpt.push({ vn: V30, rcpno: "30:1", bill_date: "2026-09-22", total_amount: "20.00", status: "OK" });
    assert.deepEqual([(await daily()).held.items, left(`PA-${V30}`)], [[{ patient_type: "OP", ref: `PA-${V30}`, reason: "arrears_negative" }], 10], on);
  }
});

test("ออกหนังสือทวงถาม: ออกเฉพาะ HN ที่ทุกหนี้ในฉบับตรงกับ HOSxP ; ไม่ตรง ไม่พบ สมุดเปลี่ยนหลังอ่าน หรือใบ 16/44 ที่ยกเลิกแล้ว = ไม่ออกทั้งฉบับ ; อ่าน HOSxP ไม่ได้ = 503", async () => {
  const V = (i) => `69091000001${i}`;
  const HN = { [V(1)]: "1001", [V(2)]: "1001", [V(3)]: "1003", [V(4)]: "1004", [V(5)]: "1005", [PA_A]: "1006" };
  const refused = ["690009"];
  let letters, down, onRead;
  const [insight, his] = [fake.insight, fake.his];
  const bal = (s) => db.ledger.filter((l) => l.ref === s.ref).reduce((n, l) => n + Number(l.amount), 0);
  fake.his = async (sql, params) => {
    if (down) throw new Error("his down");
    if (sql.startsWith("SELECT o.vn, o.hn")) return params.map((vn) => ({ vn, hn: HN[vn], vstdate: "2026-09-10", pttype: "10" }));
    if (sql.startsWith("SELECT i.an, i.hn")) return params.map((an) => ({ an, hn: HN[an], regdate: "2026-09-20" }));
    const rows = await his(sql, params);
    if (sql.includes("FROM rcpt_print r\nLEFT")) onRead?.();
    return rows;
  };
  fake.insight = async (sql, params, client) => {
    if (sql.includes("AS agency\nFROM ar_ledger s"))
      return db.ledger.filter((l) => l.kind === "set" && params[0].includes(l.account_code) && bal(l) > 0).map((s) => ({ ...s, balance: bal(s).toFixed(2), agency: s.pttype === "16" }));
    if (sql.includes("FROM ar_dunning_setting")) return [{ wait_days: 30, interval_months: 1, max_rounds: 3 }];
    if (sql.includes("FROM ar_agency_status_log")) return refused.map((ref) => ({ patient_type: "OP", ref, status: "refused" }));
    if (sql.startsWith("INSERT INTO ar_dunning_letter")) return [{ id: String(letters.push({ hn: params[0], total: params[3] })) }];
    if (sql.startsWith("INSERT INTO ar_dunning_item")) return Object.assign(letters.at(-1), { refs: params[2], balances: params[8] }) && [];
    if (sql.includes("ar_dunning_item")) return [];
    return insight(sql, params, client);
  };
  const start = async () => {
    opStart([agencySlip(690009, 700, { vn: V(5), vstdate: "2026-09-10", debt_date: "2026-09-10" })], {});
    db.agency = [{ pttype: "16", right_code: "SELF_AGENCY" }];
    db.rights = [{ code: "UCS", main_hcode: null, books_ar: true }, { code: "SELF_AGENCY", main_hcode: null, books_ar: true }];
    db.rules = [...db.rules, { right_code: "SELF_AGENCY", patient_type: "OP", loc: "any", account_code: AGENCY_OP, cap: null, debt_pct: null }];
    db.pa = {
      op: [1, 2, 3, 4].map((i) => ({ vn: V(i), vstdate: "2026-09-10", pttype: "10", paid_money: `${i}00.00`, an: null })),
      ip: [{ an: PA_A, dchdate: "2026-09-25", pttype: "10", paid_money: "3000.00", finance_lock: "N" }],
      rcpt: [{ vn: V(4), rcpno: "4:1", bill_date: "2026-09-20", total_amount: "50.00", status: "OK" }], abort: [],
    };
    fake.today = "2026-12-01";
    await month("2026-09");
    [letters, down, onRead] = [[], false, null];
  };
  const issue = async (...hns) => {
    const n = db.ledger.length;
    const res = await ISSUE(new Request("http://x", { method: "POST", body: JSON.stringify({ hns }) }));
    if (!onRead) assert.equal(db.ledger.length, n); // ไม่ลงสมุด
    return [res.status, await res.json()];
  };
  const why = (body) => body.withheld.map((w) => [w.hn, ...w.debts.map((d) => [d.ref, d.reason, d.ledger, d.his])]);

  // ตรงทุกคน (รวมจ่ายบางส่วน, IP และใบ 16 ที่หน่วยงานไม่จ่าย)
  await start();
  let [status, body] = await issue("1001", "1003", "1004", "1005", "1006", "9999");
  assert.deepEqual([status, body.ids.length, body.skipped, body.withheld], [200, 5, ["9999"], []]);
  assert.deepEqual(letters.map((l) => [l.hn, l.total]).sort(), [["1001", 300], ["1003", 300], ["1004", 350], ["1005", 700], ["1006", 3000]]);

  // เลือกปนกัน: รายการเดียวไม่ตรง = ไม่ออกทั้งฉบับของคนนั้น คนอื่นออกตามปกติ
  await start();
  Object.assign(db.pa.op[1], { pttype: "53", paid_money: "0.00" });
  db.pa.op = db.pa.op.filter((v) => v.vn !== V(3));
  db.pa.rcpt.push({ vn: PA_A, rcpno: "6:1", bill_date: "2026-11-20", total_amount: "1000.00", status: "OK" });
  db.opd[0].status = "ABORT";
  db.cancels.push({ debt_id: 690009, vn: V(5), cancel_datetime: "2026-11-30 09:00:00" });
  [status, body] = await issue("1001", "1003", "1004", "1005", "1006");
  assert.deepEqual([status, letters.map((l) => l.hn), why(body).sort()], [200, ["1004"], [
    ["1001", [`PA-${V(2)}`, "mismatch", 200, 0]],
    ["1003", [`PA-${V(3)}`, "missing", 300, null]],
    ["1005", ["690009", "mismatch", 700, 0]],
    ["1006", [`PA-${PA_A}`, "mismatch", 3000, 2000]],
  ]]);

  // รายการถูกเอาออกแต่ paid_money ยังค้างยอดเดิม = ไม่ออกหนังสือ
  await start();
  db.pa.op[2].items = [["02", 300]];
  [status, body] = await issue("1003", "1004");
  assert.deepEqual([letters.map((l) => l.hn), why(body)], [["1004"], [["1003", [`PA-${V(3)}`, "mismatch", 300, 0]]]]);

  // ใบเสร็จที่ยกเลิกแล้วกลับเป็น OK: sync ลงรับซ้ำไม่ได้ สมุดยังค้าง แต่ผู้ป่วยจ่ายแล้ว
  await start();
  const row = db.ledger.find((l) => l.rcpno === "4:1");
  db.ledger.push({ ...row, amount: "50.00", entry_date: "2026-10-01" });
  assert.deepEqual(why((await issue("1004"))[1]), [["1004", [`PA-${V(4)}`, "mismatch", 400, 350]]]);

  // สมุดเปลี่ยนหลังอ่าน HOSxP: ลงใบเสร็จที่ยังไม่อยู่ในผลที่อ่าน
  await start();
  onRead = () => { onRead = () => {}; db.ledger.push({ ...db.ledger.find((l) => l.ref === `PA-${V(3)}`), kind: "settle", amount: "-100.00", rcpno: "3:1", entry_date: "2026-12-01" }); };
  [status, body] = await issue("1003", "1004");
  assert.deepEqual([letters.map((l) => l.hn), why(body)], [["1004"], [["1003", [`PA-${V(3)}`, "mismatch", 200, 300]]]]);
  // สมุดเปลี่ยนหลังอ่านยอดของหนังสือใน transaction เดียวกัน
  await start();
  const inner = fake.insight;
  fake.insight = async (sql, params, client) => {
    if (sql.includes("WHERE source = 'arrears' AND ref IN")) db.ledger.push({ ...db.ledger.find((l) => l.ref === `PA-${V(3)}`), kind: "settle", amount: "-100.00", rcpno: "3:2", entry_date: "2026-12-01" });
    return inner(sql, params, client);
  };
  onRead = () => {};
  assert.deepEqual(why((await issue("1003"))[1]), [["1003", [`PA-${V(3)}`, "changed", 200, 300]]]);
  fake.insight = inner;

  // HOSxP ล่ม: ไม่ออกเลย และไม่ถือ lock
  await start();
  down = true;
  server.log.length = 0;
  [status, body] = await issue("1001", "1004");
  assert.deepEqual([status, letters, server.log.some((l) => l.sql.includes("ar_dunning'"))], [503, [], false]);
  assert.ok(body.error);
});

test("ทะเบียนรายที่พัก: รายที่พักของรอบเข้า ar_case ด้วย connection ของคิว ; ล้มไม่ทำให้รอบล้มแต่ผลของรอบบอก ; รายรายใช้ SAVEPOINT ใน transaction เดียวกัน", async () => {
  const insight = fake.insight;
  const calls = [];
  fake.insight = async (sql, params, client) => {
    if (sql.includes("INSERT INTO ar_case (")) {
      calls.push({ items: JSON.parse(params[0]), source: params[1], client: client.id });
      if (fake.caseFail) throw Object.assign(new Error("relation \"ar_case\" does not exist"), { code: "42P01" });
    }
    if (sql.startsWith("UPDATE ar_sync_log")) calls.push({ log: client.id });
    return insight(sql, params, client);
  };
  // รายวัน: AN ที่ตัดแล้วแต่ HOSxP เหลือ 0 = พัก (zero)
  db.ipt = [admit(AN, "2026-11-20", "Y")];
  await daily();
  assert.deepEqual(calls.filter((c) => c.items), []); // ไม่มีรายที่พัก = ไม่เขียนทะเบียน
  db.ledger.push(settle(AN, "-18512.00"));
  db.ipt = [admit(AN, "2026-11-20", "Y", { uc_money: "0" })];
  calls.length = 0;
  const ok = await daily();
  const [reg, log] = calls;
  assert.deepEqual(reg.items, [{ patient_type: "IP", ref: AN, vn: null, an: AN, reason: "zero", doc: null, amount: null }]);
  assert.deepEqual([reg.source, reg.client, "case_register_failed" in ok.counts], ["sync", log.log, false]);
  fake.caseFail = true;
  const failed = await daily();
  assert.deepEqual([failed.error, failed.counts.case_register_failed, failed.held.total], [null, 1, 1]);
  // รายราย: ล้มแล้ว ROLLBACK TO SAVEPOINT รายการที่ลงยังอยู่ใน transaction เดียวกันและบันทึกผลได้
  await setUp();
  db.ledger.push(manual(AN, "-200.00"));
  db.ipt = [admit(AN, J, "N")];
  server.log.length = 0;
  const out = await runCaseSync({ an: AN }, "test");
  const sqls = server.log.map((l) => l.sql);
  assert.deepEqual([out.held, out.counts.case_register_failed], [["not_due"], 1]);
  assert.ok(sqls.indexOf("SAVEPOINT ar_case") < sqls.indexOf("ROLLBACK TO SAVEPOINT ar_case") && sqls.indexOf("ROLLBACK TO SAVEPOINT ar_case") < sqls.findIndex((q) => q.startsWith("UPDATE ar_sync_log")));
  assert.equal(new Set(server.log.filter((l) => /ar_case|ar_sync_log/.test(l.sql)).map((l) => l.id)).size, 1);
  assert.equal(caseOutcome({ ...out, held: out.held }).warn, true);
  fake.caseFail = false;
  server.log.length = 0;
  const again = await runCaseSync({ an: AN }, "test");
  assert.deepEqual(["case_register_failed" in again.counts, server.log.some((l) => l.sql === "RELEASE SAVEPOINT ar_case")], [false, true]);
  fake.insight = insight;
});

// ---------- หน่วยงานชำระหนี้เรียกเก็บ (สิทธิ 16/44) ----------
// SQL ที่ prove-query ผ่านแล้ว (24 ธ.ค. 2569)
const PROVEN_AGENCY = (where) => `SELECT d.debt_id, d.vn, d.pttype, c.cancel_datetime, c.amount AS cancel_amount, r.rcpno, r.bill_date, r.total_amount
FROM rcpt_debt d
JOIN rcpt_debt_cancel c ON c.debt_id = d.debt_id
JOIN rcpt_print r ON r.vn = d.vn AND r.pttype = d.pttype AND r.status = 'OK' AND r.bill_date_time >= c.cancel_datetime AND r.bill_date = DATE(c.cancel_datetime)
WHERE ${where} AND d.pttype IN (?, ?) AND d.status = 'ABORT' AND LENGTH(d.vn) = 12
  AND NOT EXISTS (SELECT 1 FROM rcpt_debt n WHERE n.vn = d.vn AND n.debt_id > d.debt_id AND n.debt_date_time >= c.cancel_datetime AND n.debt_date_time <= r.bill_date_time)
ORDER BY d.debt_id, r.bill_date_time`;
function agencyHis(raw, params) {
  const sql = raw.replace(/\?,(?=\?)/g, "?, "); // inList จำลองไม่เว้นวรรค
  const ids = params.slice(0, -2);
  const byDebt = sql === PROVEN_AGENCY(`d.debt_id IN (${qs(ids.length)})`);
  if (!byDebt) assert.equal(sql, PROVEN_AGENCY(`d.vn IN (${qs(ids.length)})`));
  assert.deepEqual(params.slice(-2), ["16", "44"]);
  return db.opd.filter((d) => d.status === "ABORT" && ["16", "44"].includes(d.pttype) && ids.includes(byDebt ? String(d.debt_id) : d.vn)).flatMap((d) =>
    db.cancels.filter((c) => c.debt_id === d.debt_id).flatMap((c) =>
      db.pa.rcpt.filter((r) => r.vn === d.vn && r.pttype === d.pttype && r.status === "OK" && r.at >= c.cancel_datetime && r.bill_date === c.cancel_datetime.slice(0, 10)
        && !db.opd.some((n) => n.vn === d.vn && n.debt_id > d.debt_id && n.at >= c.cancel_datetime && n.at <= r.at))
        .map((r) => ({ debt_id: d.debt_id, vn: d.vn, pttype: d.pttype, cancel_datetime: c.cancel_datetime, cancel_amount: d.amount, rcpno: r.rcpno, bill_date: r.bill_date, total_amount: r.total_amount }))));
}
const A1 = "690811092519", A2 = "690811092619", AGENCY_OP = "1102050102.106", PAID = "2026-12-15";
const agencySlip = (id, amount, o = {}) => slip(id, "2026-11-20", amount, { vn: A1, vstdate: "2026-11-20", pttype: "16", hipdata_code: "CSH", at: "2026-11-20 10:00:00", ...o });
const receipt = (rcpno, total_amount, o = {}) => ({ vn: A1, pttype: "16", rcpno, bill_date: PAID, at: `${PAID} 09:01:30`, total_amount: String(total_amount), status: "OK", ...o });
/** ตั้งหนี้ก่อนหน่วยงานจ่าย */
const agencyStart = async (...slips) => {
  opStart(slips, {});
  db.agency = [{ pttype: "16", right_code: "SELF_AGENCY" }, { pttype: "44", right_code: "SELF_AGENCY" }];
  db.rights = [{ code: "UCS", main_hcode: null, books_ar: true }, { code: "SELF_AGENCY", main_hcode: null, books_ar: true }];
  if (!db.rules.some((r) => r.right_code === "SELF_AGENCY")) db.rules = [...db.rules, { right_code: "SELF_AGENCY", patient_type: "OP", loc: "any", account_code: AGENCY_OP, cap: null, debt_pct: null }];
  db.pa = { op: [], ip: [], rcpt: [], abort: [] };
  fake.today = "2026-12-01";
  await month("2026-11");
};
/** HOSxP ยกเลิกใบลูกหนี้ แล้วย้ายยอดไป paid_money ของ visit */
const abortSlip = (id, at = "09:00:00") => {
  const d = db.opd.find((x) => x.debt_id === id);
  d.status = "ABORT";
  db.cancels.push({ debt_id: id, vn: d.vn, cancel_datetime: `${PAID} ${at}` });
  db.pa.op = [...db.pa.op.filter((v) => v.vn !== d.vn), { vn: d.vn, vstdate: d.vstdate, pttype: d.pttype, paid_money: d.amount, an: null }];
};
const rowsFrom = (from = 0) => db.ledger.slice(from).map((l) => [l.source, l.kind, l.ref, Number(l.amount), l.entry_date, l.rcpno ?? null]);
const left = (ref) => Math.round(db.ledger.filter((l) => l.ref === String(ref)).reduce((n, l) => n + Number(l.amount), 0) * 100) / 100;
const short = (rows) => rows.map((r) => [r[0], r[1], r[3], r[4]]);
/** รันทุกทางซ้ำแล้วต้องไม่ลงเพิ่ม (รายรายของหนี้ที่ตัดแล้ว = 409) */
const nothingMore = async (label) => assert.deepEqual(await added(async () => {
  const one = () => runCaseSync({ vn: A1 }, "test").catch((e) => assert.ok(e instanceof CaseSettledError, e.stack));
  for (let i = 0; i < 2; i++) for (const run of [daily, () => month("2026-11"), () => month("2026-12"), apply, one]) await run();
}), [], label);

test("หน่วยงานจ่ายเต็ม: รายวัน ย้อนหลัง รายราย ลงรับชำระวันที่ใบเสร็จแทนยกเลิก ไม่ตั้ง PA- ซ้ำ ; รันซ้ำทุกทางไม่ลงเพิ่ม ; rcpt_debt_cancel ซ้ำแถวใช้ใบเสร็จครั้งเดียว", async () => {
  for (const [name, run] of Object.entries({ รายวัน: daily, ย้อนหลัง: () => month("2026-12"), รายราย: () => caseOf(A1) })) {
    await agencyStart(agencySlip(690002, 1561), agencySlip(690004, 1518, { vn: A2 }));
    abortSlip(690002);
    db.cancels.push({ ...db.cancels[0] });
    db.pa.rcpt.push(receipt("423:80", 1561));
    fake.today = "2026-12-16";
    const n = db.ledger.length;
    const out = await run();
    assert.deepEqual(rowsFrom(n), [["arrears", "settle", "690002", -1561, PAID, "423:80"]], name);
    const row = db.ledger.at(-1);
    assert.deepEqual([row.account_code, row.vn, row.ref_date, row.pttype, row.patient_type], [AGENCY_OP, A1, "2026-11-20", "16", "OP"]);
    assert.deepEqual([out.counts.opd_agency_paid, out.counts.cancel, out.counts.opd_cancel_touched, out.counts.opd_missing], [1, undefined, undefined, undefined], name);
    if (name === "รายราย") assert.deepEqual([out.held, caseOutcome(out).warn, claim(caseOutcome(out).text)], [[], false, false]);
    else assert.equal(out.held, null);
    assert.deepEqual([left(690002), left(690004)], [0, 1518]);
    await nothingMore(name);
    await assert.rejects(caseOf(A1), CaseSettledError);
  }
});

test("หน่วยงาน: ไม่มีใบเสร็จ หรือยกเลิกเพื่อออกใบแทน = ยกเลิกเหมือนเดิม ; สิทธิอื่นที่มีใบเสร็จแบบเดียวกันไม่เปลี่ยน ; ไม่มีสิทธิในกลุ่ม = ไม่ query", async () => {
  await agencyStart(agencySlip(1, 760));
  abortSlip(1);
  db.pa.op = [];
  assert.deepEqual(short(await added(() => onDay("2026-12-16"))), [["cancel", "1", "-760.00", PAID]]);
  await nothingMore("ไม่มีใบเสร็จ");

  // แก้ใบ: ใบ 2 ออกหลังยกเลิกใบ 1 ก่อนใบเสร็จ ใบเสร็จจึงเป็นของใบ 2 เท่านั้น แม้ยอดเท่ากัน
  await agencyStart(agencySlip(1, 760));
  abortSlip(1);
  db.opd.push(agencySlip(2, 760, { debt_date: PAID, at: `${PAID} 09:00:30` }));
  db.pa.op = [];
  assert.deepEqual(short(await added(() => onDay(PAID))), [["set", "2", "760.00", "2026-11-20"], ["cancel", "1", "-760.00", PAID]]);
  abortSlip(2, "09:01:00");
  db.pa.rcpt.push(receipt("423:90", 760));
  assert.deepEqual(short(await added(() => onDay("2026-12-16"))), [["settle", "2", "-760.00", PAID]]);
  assert.deepEqual([left(1), left(2)], [0, 0]);
  await nothingMore("ใบแทน");

  // สิทธิ UC ที่มีใบเสร็จหลังยกเลิกในวันเดียวกัน
  const uc = async () => {
    await agencyStart(agencySlip(1, 500, { pttype: "89", hipdata_code: "UCS" }));
    abortSlip(1);
    db.pa.rcpt.push(receipt("423:91", 500, { pttype: "89" }));
  };
  await uc();
  assert.deepEqual(short(await added(() => onDay("2026-12-16"))), [["cancel", "1", "-500.00", PAID]]);
  await uc();
  db.agency = [];
  const his = fake.his;
  fake.his = (sql, p) => (assert.ok(!sql.includes("JOIN rcpt_print r ON r.vn = d.vn")), his(sql, p));
  assert.deepEqual(short(await added(() => onDay("2026-12-16"))), [["cancel", "1", "-500.00", PAID]]);
});

test("หน่วยงาน: ยอดไม่เท่าหนี้ สองใบยอดเท่ากัน หรือใบเดียวหลายหนี้ = พัก ไม่ลงอะไรและไม่ยกเลิกทุกทาง ; รายรายบอกวิธีตรวจ ; แก้ใน HOSxP แล้วลงได้", async () => {
  const held = (ref) => ({ patient_type: "OP", ref: String(ref), reason: "agency_receipt" });
  const setups = {
    ไม่เท่า: { slips: [agencySlip(1, 760)], rcpts: [receipt("423:1", 700)], refs: [1] },
    สองใบ: { slips: [agencySlip(1, 760)], rcpts: [receipt("423:1", 760), receipt("423:2", 760)], refs: [1] },
    ใบเดียวตรงสองหนี้: { slips: [agencySlip(1, 760), agencySlip(2, 760)], rcpts: [receipt("423:1", 760)], refs: [1, 2] },
    ใบเดียวรวมสองหนี้: { slips: [agencySlip(1, 760), agencySlip(2, 768)], rcpts: [receipt("423:1", 1528)], refs: [1, 2] },
  };
  for (const [name, x] of Object.entries(setups)) {
    await agencyStart(...x.slips);
    x.refs.forEach((id) => abortSlip(id));
    db.pa.rcpt.push(...x.rcpts);
    const n = db.ledger.length;
    const log = await onDay("2026-12-16");
    assert.deepEqual([log.held.items, log.counts.cancel, log.counts.opd_cancel_touched], [x.refs.map(held), undefined, undefined], name);
    assert.deepEqual((await month("2026-12")).held.items, x.refs.map(held), name);
    const one = await caseOf(A1);
    const out = caseOutcome(one);
    assert.deepEqual([[...new Set(one.held)], out.warn, claim(out.text)], [["agency_receipt"], true, false], name);
    assert.match(out.text, /ให้การเงินเทียบใบเสร็จกับใบลูกหนี้ก่อนแก้/);
    assert.equal(db.ledger.length, n, name);
  }
  db.pa.rcpt = [receipt("423:3", 760), receipt("423:4", 768)]; // ใบรวมถูกยกเลิก ออกใหม่ใบละหนี้
  assert.deepEqual(short(await added(() => onDay("2026-12-17"))), [["settle", "1", "-760.00", PAID], ["settle", "2", "-768.00", PAID]]);
  await nothingMore("แก้แล้ว");
});

test("หน่วยงาน: ใบเสร็จถูกยกเลิกภายหลัง = กลับรายการลงวันยกเลิก หนี้กลับมาค้างและพัก ไม่ลงยกเลิก ไม่ตั้ง PA- ; ออกใบใหม่แล้วรับชำระอีกครั้ง", async () => {
  await agencyStart(agencySlip(690002, 1561));
  abortSlip(690002);
  db.pa.rcpt.push(receipt("423:80", 1561));
  await onDay("2026-12-16");
  db.pa.rcpt[0].status = "ABORT";
  db.pa.abort.push({ rcpno: "423:80", vn: A1, abort_date: "2026-12-17" });
  const n = db.ledger.length;
  const log = await onDay("2026-12-18");
  assert.deepEqual(rowsFrom(n), [["arrears", "settle", "690002", 1561, "2026-12-17", "423:80"]]);
  assert.deepEqual([left(690002), log.held.items], [1561, [{ patient_type: "OP", ref: "690002", reason: "agency_receipt" }]]);
  await nothingMore("ยกเลิกใบเสร็จ");
  assert.equal((await onDay("2026-12-19")).held.total, 1); // พักทุกรอบจนกว่าจะแก้
  db.pa.rcpt.push(receipt("423:99", 1561, { at: `${PAID} 10:00:00` }));
  assert.deepEqual(short(await added(daily)), [["settle", "690002", "-1561.00", PAID]]);
  assert.equal(left(690002), 0);
  await nothingMore("ใบใหม่");
});

test("หน่วยงาน: รอบที่อ่านระหว่างยกเลิกกับออกใบเสร็จลงยกเลิกไปก่อน รอบถัดไปกลับยกเลิกแล้วรับชำระ ; ย้อนหลังสลับลำดับเดือนได้แถวเท่ากัน", async () => {
  await agencyStart(agencySlip(690002, 1561));
  abortSlip(690002);
  await onDay(PAID);
  db.pa.rcpt.push(receipt("423:80", 1561));
  const n = db.ledger.findIndex((l) => l.kind === "cancel");
  await onDay("2026-12-16");
  assert.deepEqual(rowsFrom(n), [["rcpt_debt", "cancel", "690002", -1561, PAID, null], ["rcpt_debt", "reverse", "690002", 1561, PAID, null], ["arrears", "settle", "690002", -1561, PAID, "423:80"]]);
  await nothingMore("กลับยกเลิก");

  const totals = [];
  for (const order of [["2026-11", "2026-12"], ["2026-12", "2026-11"]]) {
    await agencyStart(agencySlip(690002, 1561));
    abortSlip(690002);
    db.pa.rcpt.push(receipt("423:80", 1561));
    fake.today = "2026-12-16";
    for (const m of order) await month(m);
    totals.push(rowsFrom());
    await nothingMore(order.join());
  }
  assert.deepEqual(totals[0], totals[1]);
});

test("ค้างชำระ PA- ที่ตั้งและรับชำระไว้แล้ว (ไม่มีใบลูกหนี้ในสมุด) คงเดิมแม้สิทธิเป็น 16 ; ใบเสร็จของ PA- ไม่ถูกใช้กับใบลูกหนี้", async () => {
  await agencyStart();
  db.pa = { op: [{ vn: A1, vstdate: "2026-11-20", pttype: "16", paid_money: "900.00", an: null }], ip: [], rcpt: [receipt("423:70", 900)], abort: [] };
  fake.today = "2026-12-16";
  await month("2026-11");
  await month("2026-12");
  assert.deepEqual(rowsFrom(), [["arrears", "set", `PA-${A1}`, 900, "2026-11-20", null], ["arrears", "settle", `PA-${A1}`, -900, PAID, "423:70"]]);
  await nothingMore("PA- เดิม");
  // ใบลูกหนี้ของ VN เดียวกันอยู่ในสมุดด้วยและถูกยกเลิก: เงินลงที่ PA- แล้ว จึงยกเลิกตามเดิม ไม่รับชำระซ้ำ
  db.ledger.push({ ...db.ledger[0], source: "rcpt_debt", ref: "1" });
  db.opd.push({ ...agencySlip(1, 900), status: "ABORT" });
  db.cancels.push({ debt_id: 1, vn: A1, cancel_datetime: `${PAID} 09:00:00` });
  await onDay("2026-12-17");
  assert.deepEqual(rowsFrom(3), [["rcpt_debt", "cancel", "1", -900, PAID, null]]);
  assert.deepEqual([left(1), left(`PA-${A1}`)], [0, 0]);
  await nothingMore("PA- กับใบลูกหนี้");
});

test("migration 202612241000: แถวที่เพิ่มเท่ากับที่รอบดึงยอดจะลงเอง (วัน ยอด ใบเสร็จ) และรอบถัดไปไม่ลงเพิ่ม", async () => {
  const sql = readFileSync(new URL("../../../../../db/migrations/202612241000_ar_agency_receipt.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");
  const pairs = [["690002", A1, "1561.00", "423:80"], ["690004", A2, "1518.00", "423:81"]];
  for (const p of pairs) assert.ok(p.every((v) => sql.includes(v)), p.join());
  assert.ok(sql.includes(PAID) && !/\b(UPDATE|DELETE|TRUNCATE)\b/.test(sql));
  const start = async () => {
    await agencyStart(...pairs.map(([id, vn, amount]) => agencySlip(Number(id), amount, { vn })));
    for (const [id] of pairs) abortSlip(Number(id));
    const op = db.pa.op;
    db.pa.op = [];
    await onDay(PAID); // แถว cancel ที่ลงผิดไว้
    assert.deepEqual(rowsFrom(2).map((r) => r[1]), ["cancel", "cancel"]);
    db.pa = { ...db.pa, op, rcpt: pairs.map(([, vn, amount, rcpno]) => receipt(rcpno, amount, { vn })) };
  };
  const sorted = () => rowsFrom(4).map((r) => r.join()).sort();
  await start();
  await onDay("2026-12-24");
  const synced = sorted();
  await start();
  for (const [ref, , amount, rcpno] of pairs) {
    const set = db.ledger.find((l) => l.ref === ref && l.kind === "set");
    db.ledger.push({ ...set, kind: "reverse", amount, entry_date: PAID }, { ...set, source: "arrears", kind: "settle", amount: `-${amount}`, entry_date: PAID, rcpno });
  }
  assert.deepEqual([sorted(), synced.length], [synced, 4]);
  fake.today = "2026-12-25";
  await nothingMore("หลัง migration");
});
