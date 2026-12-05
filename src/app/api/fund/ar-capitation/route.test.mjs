// รัน: node --test src/app/api/fund/ar-capitation/route.test.mjs
// route จริงของตัดหนี้เหมาจ่าย + ลงรับ/แก้เงินโอน บนฐานจำลองเดียวกันที่เก็บสถานะ (ไม่ต่อฐานข้อมูล) ; locked = คิวจริง และทุกคำสั่งรอคิวอื่นได้ จึงเห็นถ้ามีอะไรแทรก
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, mock, test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const LOCKED = stub("export const locked = (fn) => globalThis.locked(fn);");
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub('export const auth = async () => ({ user: { name: "การเงิน" } });'),
  "@/lib/db": stub("export const insightQuery = (...a) => globalThis.tx(...a);"),
  "@/lib/xlsx": stub("export const xlsxResponse = null;"),
  "../ar-sync/sync": LOCKED, "../../ar-sync/sync": LOCKED,
  "../fwf-card/data": stub('export const sessionUser = async () => ({ name: "การเงิน", userId: null }); export const fail = (error, status = 400) => Response.json({ error }, { status });'),
  "./smt": stub("export const SMT_SOURCES = null, fetchSmt = null, smtErrorText = null;"),
};
const src = new URL("../../../../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: STUBS[spec], shortCircuit: true };
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
  load(url, ctx, next) {
    if (!url.endsWith(".ts")) return next(url, ctx);
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext };
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions }).outputText };
  },
});
mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-02-10T03:00:00Z") });
const { GET, POST: CONFIRM } = await import("./route.ts");
const { ANYWHERE, anywhereSql, isAnywhere } = await import("./capitation.ts");
const { POST: RECEIPT } = await import("../ar-transfer/receipt/route.ts");
const { PATCH } = await import("../ar-transfer/route.ts");

const OP = "1102050101.201", PP = "1102050101.209", CAP = "4301020105.214", CAP_PP = "4301020105.217", PRIOR = "3102010102.201";
const FUND = "UC|4301020105.214|010101";
const sum = (xs, f) => Math.round(xs.reduce((s, x) => s + Number(f(x)) * 100, 0)) / 100;
const nextYear = (d) => `${+d.slice(0, 4) + 1}${d.slice(4)}`;

let db, log;
beforeEach(() => {
  db = { transfers: [], debts: [], batches: [], entries: [], map: [{ fund_key: FUND, side: "ALL", account_code: CAP, ignore: false }], through: null };
  log = [];
  let tail = Promise.resolve();
  globalThis.locked = (fn) => {
    const run = tail.then(async () => {
      log.push("LOCK");
      try {
        return await fn(globalThis.tx);
      } finally {
        log.push("UNLOCK");
      }
    });
    tail = run.catch(() => {});
    return run;
  };
  globalThis.tx = async (sql, params = []) => {
    log.push(sql);
    await new Promise(setImmediate);
    return query(sql, params);
  };
});

/** ผลของ SQL บนสถานะจำลอง ; เงื่อนไขเงินของ SQL สำคัญตรวจด้วย regex ว่าตรงกับที่จำลอง */
function query(sql, p) {
  const live = db.transfers.filter((t) => !t.cancelled_at);
  if (sql.includes("settles_by_stm")) return [{ code: "1102050101.202", name: "", stm: true }];
  if (sql.includes("clear_code IS NOT NULL")) return [
    { code: OP, name: "OP", clear_code: CAP, clear_short_code: "4301020105.229" }, { code: PP, name: "P&P", clear_code: CAP_PP, clear_short_code: "4301020105.257" },
  ];
  if (sql.includes("ar_period_close")) return [{ through: db.through }];
  if (sql.includes("FROM ar_transfer_fund_map")) return db.map;
  if (sql.includes("FROM ar_settle_batch")) return [];
  if (sql.includes("FROM ar_ledger s")) {
    return db.debts.map((d) => ({ ...d, balance: sum([{ amount: d.amount }, ...db.entries.filter((e) => e.ref === d.ref)], (x) => x.amount) }))
      .filter((d) => p[0].includes(d.account_code) && d.ref_date >= p[1] && d.ref_date <= p[2] && d.balance > 0);
  }
  if (sql.includes("DISTINCT clear_code, month")) {
    assert.ok(sql.includes(`t.receipt_date >= $3::date AND t.receipt_date < m.month + interval '1 month' AND ${anywhereSql("t")} = m.anywhere) AS received`));
    assert.match(sql, /SUM\(t\.amount\), 0\) FROM ar_transfer t WHERE t\.cancelled_at IS NULL AND t\.account_code = m\.clear_code\s+AND t\.receipt_date/);
    assert.match(sql, /SUM\(l\.amount\), 0\) FROM ar_capitation_batch b JOIN ar_ledger l ON l\.capitation_batch_id = b\.id\s+WHERE l\.kind = 'settle' AND b\.clear_code = m\.clear_code AND b\.month >= \$3::date AND b\.month <= m\.month AND \(b\.account_code = ANY\(\$4::text\[\]\)\) = m\.anywhere\) AS used/);
    assert.match(sql, /FROM \(SELECT DISTINCT clear_code, month, account_code = ANY\(\$4::text\[\]\) AS anywhere FROM ar_capitation_batch\s+WHERE clear_code = ANY\(\$1::text\[\]\) AND month >= date_trunc\('month', \$2::date\) AND month < \$3::date \+ interval '1 year'\) m/);
    const [codes, date, fyStart, anyAccounts] = p;
    const anyOf = (b) => anyAccounts.includes(b.account_code);
    return codes.flatMap((account_code) =>
      [...new Set(db.batches.filter((b) => b.clear_code === account_code && b.month >= `${date.slice(0, 7)}-01` && b.month < nextYear(fyStart)).map((b) => `${b.month.slice(0, 7)}|${anyOf(b)}`))].sort().map((mk) => {
        const [month, a] = mk.split("|"), anywhere = a === "true";
        const ids = new Set(db.batches.filter((b) => b.clear_code === account_code && anyOf(b) === anywhere && b.month >= fyStart && b.month <= `${month}-01`).map((b) => b.id));
        return {
          account_code, anywhere, month,
          received: String(sum(live.filter((t) => t.account_code === account_code && isAnywhere(t) === anywhere && t.receipt_date >= fyStart && t.receipt_date.slice(0, 7) <= month), (t) => t.amount)),
          used: String(-sum(db.entries.filter((e) => e.kind === "settle" && ids.has(e.batch)), (e) => e.amount)),
        };
      }));
  }
  if (sql.includes("AS received,") && sql.includes("AS used")) {
    assert.ok(sql.includes(`FROM ar_transfer t WHERE t.cancelled_at IS NULL AND t.account_code = $1 AND t.receipt_date BETWEEN $2::date AND $3::date\n    AND ${anywhereSql("t")} = $4) AS received`));
    assert.match(sql, /l\.kind = 'settle' AND b\.clear_code = \$1 AND b\.month >= \$2::date AND b\.month < \$2::date \+ interval '1 year' AND \(b\.account_code = ANY\(\$5::text\[\]\)\) = \$4\) AS used/);
    const ids = new Set(db.batches.filter((b) => b.clear_code === p[0] && p[4].includes(b.account_code) === p[3] && b.month >= p[1] && b.month < nextYear(p[1])).map((b) => b.id));
    return [{
      received: sum(live.filter((t) => t.account_code === p[0] && isAnywhere(t) === p[3] && t.receipt_date >= p[1] && t.receipt_date <= p[2]), (t) => t.amount),
      used: -sum(db.entries.filter((e) => e.kind === "settle" && ids.has(e.batch)), (e) => e.amount),
    }];
  }
  if (sql.includes("updated_by IS NOT NULL AS edited, transfer_date::text")) {
    assert.match(sql, /FROM ar_transfer WHERE cancelled_at IS NULL AND receipt_date IS NULL AND transfer_date <= \$1::date ORDER BY transfer_date, id$/);
    return live.filter((t) => !t.receipt_date && t.transfer_date <= p[0]).map((t) => ({ ...t, edited: t.updated_by !== null }));
  }
  if (sql.startsWith("INSERT INTO ar_capitation_batch")) {
    db.batches.push({ id: String(db.batches.length + 1), month: p[0], account_code: p[1], clear_code: p[2], clear_short_code: p[3], pool_before: p[4], pool_after: p[5], counts: JSON.parse(p[6]) });
    return [db.batches.at(-1)];
  }
  if (sql.startsWith("INSERT INTO ar_ledger")) {
    const rows = JSON.parse(p[0]).map((e) => ({ ...e, batch: p[1] }));
    db.entries.push(...rows);
    return rows.map(() => ({ shifted: false }));
  }
  if (/FROM ar_transfer WHERE id = \$1 [\s\S]*FOR UPDATE$/.test(sql))
    return live.filter((t) => t.id === p[0] && (!sql.includes("AND receipt_date IS") || !!t.receipt_date === /receipt_date IS NOT NULL/.test(sql))).map((t) => ({ ...t, edited: t.updated_by !== null }));
  if (sql.includes("receipt_no IS NOT DISTINCT FROM $4::text"))
    return live.filter((t) => [t.transfer_date, t.smt_key.split("|")[2], t.smt_key.split("|")[0], t.receipt_no, t.receipt_date].every((v, i) => v === p[i]));
  if (sql.includes("unreceive_history = ")) {
    for (const t of db.transfers) if (p[0].includes(t.id)) Object.assign(t, { receipt_no: null, receipt_date: null });
    return [];
  }
  if (sql.startsWith("UPDATE ar_transfer SET transfer_date")) {
    Object.assign(db.transfers.find((t) => t.id === p[0]), { transfer_date: p[1], account_code: p[2], amount: String(p[3]), note: p[4], updated_by: p[6] ? p[5] : null });
    return [];
  }
  if (sql.startsWith("UPDATE ar_transfer t SET receipt_no")) {
    for (const u of JSON.parse(p[0])) Object.assign(db.transfers.find((t) => t.id === u.id), { receipt_no: p[1], receipt_date: p[2], account_code: u.account_code });
    return [];
  }
  return [];
}

/** เงินโอน SMT เหมาจ่าย OP ; opts.by = งบปี 2 หลัก */
function transfer(id, transfer_date, amount, { by = "70", batch = `B${id}`, ...extra } = {}) {
  const be = `${+transfer_date.slice(0, 4) + 543}${transfer_date.slice(5, 7)}${transfer_date.slice(8)}`;
  db.transfers.push({
    id, smt_key: `UC|${be}|${batch}|OP ${id}|${by}010101|${CAP}`, ref_doc_no: `OP ${id}`, fund_key: FUND, fund_name: "เหมาจ่าย OP", transfer_date, account_code: CAP, amount: String(amount), note: null,
    receipt_no: null, receipt_date: null, updated_by: null, cancelled_at: null, ...extra,
  });
}
const debt = (ref, ref_date, amount, account_code = OP) => db.debts.push({ ref, ref_date, amount, account_code, patient_type: "OP", vn: ref, an: null });
const post = (run, body) => run(new Request("http://x", { method: "POST", body: JSON.stringify(body) }));
const confirm = (month, account = OP) => post(CONFIRM, { month, account });
const unreceive = (id) => post(RECEIPT, { action: "unreceive", id, reason: "วันที่ผิด" });
/** แก้ยอดหรือบัญชีจากค่าปัจจุบันของแถว */
const edit = (id, change) => {
  const t = db.transfers.find((x) => x.id === id);
  const now = { transfer_date: t.transfer_date, account_code: t.account_code, amount: Number(t.amount), note: t.note };
  return post(PATCH, { id, action: "edit", ...now, ...change, original: { ...now, receipt_no: t.receipt_no, receipt_date: t.receipt_date } });
};
/** เงินที่ลงรับแล้ว */
const got = (id, receipt_date, amount, extra) => transfer(id, receipt_date, amount, { receipt_no: "R/1", receipt_date, ...extra });
/** ต้องตอบ 409 ไม่เปลี่ยนเงินโอน บอกเดือน ยอดที่จะลด และยอดที่ยังลดได้ */
async function refused(run, month, removed, left, code = CAP) {
  const before = structuredClone(db.transfers);
  const res = await run();
  assert.deepEqual([res.status, db.transfers], [409, before]);
  const { error } = await res.json();
  assert.ok(error.includes(`เงินของบัญชี ${code} ใช้ตัดหนี้เหมาจ่ายถึงเดือน ${month} ไปแล้ว ครั้งนี้จะลดยอดรับ ${removed} บาท แต่ลดได้อีกไม่เกิน ${left} บาท`), error);
}
const receive = (id, receipt_date, amount) => post(RECEIPT, { action: "receive", id, n: 1, amount, receipt_no: `R/${id}`, receipt_date });
const preview = async (month) => {
  const request = new Request(`http://x?month=${month}`);
  request.nextUrl = new URL(request.url);
  return Object.fromEntries((await (await GET(request)).json()).accounts.map((a) => [a.code, a]));
};
const amounts = async (res) => {
  const b = await res.json();
  assert.equal(res.status, 200, b.error);
  return [b.settle_amount, b.diff_amount];
};

test("เงินมาช้า: ตัด พ.ย. แล้วลงรับใบเสร็จ 30 พ.ย. ได้ ; ธ.ค. ยืนยันได้หลังลงรับและใช้เงินนี้ครั้งเดียว", async () => {
  transfer("1", "2026-10-05", 1000, { receipt_no: "R/1", receipt_date: "2026-10-06" });
  debt("a", "2026-11-10", 600);
  assert.deepEqual(await amounts(await confirm("2026-11")), [600, 0]);
  transfer("2", "2026-11-28", 300);
  debt("b", "2026-12-05", 650);
  const blocked = await confirm("2026-12");
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /มีเงินโอนที่จะเข้า 4301020105\.214 รอออกใบเสร็จ 1 รายการ/);
  const a = (await preview("2026-12"))[OP];
  assert.deepEqual([a.can_confirm, a.waiting], [false, [{ transfer_date: "2026-11-28", ref_doc_no: "OP 2", fund_name: "เหมาจ่าย OP", amount: 300, unknown: false }]]);
  assert.equal((await receive("2", "2026-11-30", 300)).status, 200);
  assert.equal((await preview("2026-12"))[OP].pool_before, 700); // 1,000 + 300 − 600
  assert.deepEqual(await amounts(await confirm("2026-12")), [650, 0]);
  debt("c", "2027-01-05", 100);
  assert.deepEqual(await amounts(await confirm("2027-01")), [50, 50]);
  assert.equal(-sum(db.entries.filter((e) => e.kind === "settle"), (e) => e.amount), 1300); // เท่าเงินที่รับทั้งหมด
});

test("แถวรอใบเสร็จกันตามบัญชีตอนลงรับ: บันทึก .228 แต่จะเป็น .214 กันเฉพาะ .214 ; บันทึก .214 แต่จับคู่ใหม่เป็น .228 ไม่กัน ; โอนหลังสิ้นเดือน ยกเลิก หรือรับแล้วไม่นับ ; page และ POST ตรงกัน", async () => {
  debt("a", "2026-12-05", 10);
  debt("p", "2026-12-05", 10, PP);
  transfer("1", "2026-12-20", 100, { account_code: "4301020105.228" });
  transfer("2", "2027-01-02", 100);
  transfer("3", "2026-12-20", 100, { cancelled_at: "c" });
  transfer("4", "2026-12-20", 100, { receipt_date: "2026-12-21" });
  const p = await preview("2026-12");
  assert.deepEqual([p[OP].waiting.map((w) => w.ref_doc_no), p[PP].waiting, p[OP].can_confirm, p[PP].can_confirm], [["OP 1"], [], false, true]);
  assert.deepEqual([(await confirm("2026-12")).status, (await confirm("2026-12", PP)).status], [409, 200]);
  db.map = [{ fund_key: FUND, side: "ALL", account_code: "4301020105.228", ignore: false }];
  db.transfers[0].account_code = CAP;
  assert.deepEqual([(await preview("2026-12"))[OP].waiting, (await confirm("2026-12")).status], [[], 200]);
});

test("ไม่มี mapping ที่ใช้ได้: บัญชียังไม่แน่ชัด กันทุก pool ที่ยังเป็นไปได้พร้อมเหตุ ; งบปีก่อนและงวด IP ที่เป็นได้แค่ลูกหนี้/.201 ไม่กัน", async () => {
  debt("a", "2026-12-05", 10);
  debt("p", "2026-12-05", 10, PP);
  transfer("1", "2026-12-20", 100);
  for (const map of [[], [{ fund_key: FUND, side: "ALL", account_code: null, ignore: false }], [{ fund_key: FUND, side: "ALL", account_code: null, ignore: true }]]) {
    db.map = map;
    const p = await preview("2026-12");
    for (const [account, code] of [[OP, CAP], [PP, CAP_PP]]) {
      assert.deepEqual(p[account].waiting.map((w) => w.unknown), [true]);
      const res = await confirm("2026-12", account);
      assert.equal(res.status, 409);
      assert.equal((await res.json()).error, `บัญชีของรายการยังไม่แน่ชัด 1 รายการ อาจเข้า ${code} ให้ผู้ดูแลจับคู่กองทุนแล้วตรวจอีกครั้ง`);
    }
  }
  db.transfers = [];
  transfer("2", "2026-12-20", 100, { by: "69" });
  transfer("3", "2026-12-20", 100, { smt_key: "UC|25691220|B3|6908_IP_02|69010201|1102050101.202", account_code: "1102050101.202" });
  assert.deepEqual([(await confirm("2026-12")).status, (await confirm("2026-12", PP)).status], [200, 200]);
});

test("หลังตัด ก.ย.: ใบเสร็จปีงบเดิมเข้า pool ปีงบเดิมเท่านั้น (ตัด ก.ย. อีกครั้งเมื่อมีหนี้ใหม่จึงใช้ได้) ; ใบเสร็จปีงบใหม่ของงบปีก่อนลง .201 ไม่เข้า pool ใด และไม่กัน ต.ค.", async () => {
  debt("a", "2026-09-10", 10);
  assert.deepEqual(await amounts(await confirm("2026-09")), [0, 10]);
  transfer("1", "2026-09-28", 300, { by: "69" });
  transfer("2", "2026-09-29", 40, { by: "69" });
  debt("b", "2026-10-05", 50);
  assert.deepEqual((await preview("2026-09"))[OP].waiting.length, 2);
  assert.deepEqual((await preview("2026-10"))[OP].waiting, []);
  assert.equal((await receive("1", "2026-09-30", 300)).status, 200);
  assert.equal((await receive("2", "2026-10-05", 40)).status, 200);
  assert.deepEqual(db.transfers.map((t) => t.account_code), [CAP, PRIOR]);
  assert.deepEqual(await amounts(await confirm("2026-10")), [0, 50]);
  debt("late", "2026-09-20", 120);
  assert.deepEqual(await amounts(await confirm("2026-09")), [120, 0]);
  assert.equal((await preview("2026-09"))[OP].pool_before, 180);
});

test("ยอดติดลบที่มาช้า: ลงรับได้ ลด pool ของรอบถัดไป ถ้าเกินเงินที่เหลือ pool เป็น 0 และเงินใหม่ต้องชดเชยส่วนที่ติดลบก่อน", async () => {
  transfer("1", "2026-11-05", 1000, { receipt_date: "2026-11-06" });
  debt("a", "2026-11-10", 1000);
  assert.deepEqual(await amounts(await confirm("2026-11")), [1000, 0]);
  transfer("2", "2026-11-28", -200);
  debt("b", "2026-12-05", 50);
  assert.equal((await confirm("2026-12")).status, 409);
  assert.equal((await receive("2", "2026-11-30", -200)).status, 200);
  assert.deepEqual(await amounts(await confirm("2026-12")), [0, 50]);
  transfer("3", "2027-01-05", 500, { receipt_date: "2027-01-06" });
  assert.equal((await preview("2027-01"))[OP].pool_before, 300);
});

test("receiptLock: เงินที่มาช้าใส่วันที่ใบเสร็จผิด แก้ได้ถ้าเงินที่เหลือยังพอชุดที่ตัดแล้ว ; ใช้แล้วถอนได้ไม่เกินที่เหลือ", async () => {
  got("1", "2026-10-06", 1000);
  debt("a", "2026-11-10", 600);
  assert.deepEqual(await amounts(await confirm("2026-11")), [600, 0]);
  transfer("2", "2026-11-28", 300);
  assert.equal((await receive("2", "2026-11-29", 300)).status, 200);
  assert.equal((await unreceive("2")).status, 200); // เหลือ 700 ถอน 300
  assert.equal((await receive("2", "2026-11-30", 300)).status, 200);
  debt("b", "2026-12-05", 650);
  assert.deepEqual(await amounts(await confirm("2026-12")), [650, 0]);
  await refused(() => unreceive("2"), "ธ.ค. 2569", "300.00", "50.00");
  await refused(() => edit("2", { amount: 249.99 }), "ธ.ค. 2569", "50.01", "50.00");
  await refused(() => edit("2", { account_code: CAP_PP }), "ธ.ค. 2569", "300.00", "50.00");
  assert.equal((await edit("2", { amount: 250 })).status, 200);
  await refused(() => unreceive("2"), "ธ.ค. 2569", "250.00", "0.00");
  assert.equal((await edit("2", { amount: 400 })).status, 200); // เพิ่มเงินได้เสมอ
});

const BATCH = { scheme: "UC", transfer_date: "2026-11-20", batch: "X", receipt_no: "R/1", receipt_date: "2026-11-20" };
const unreceiveAll = (n, amount) => post(RECEIPT, { action: "unreceive", ...BATCH, n, amount, reason: "วันที่ผิด" });

test("receiptLock ทั้งชุด: แต่ละแถวพอแต่รวมกันไม่พอ = ไม่ยกเลิกเลย ; แถวติดลบหักได้เฉพาะในบัญชีเดียวกัน", async () => {
  got("0", "2026-10-06", 1000);
  got("1", "2026-11-20", 200, { batch: "X" });
  got("2", "2026-11-20", 200, { batch: "X" });
  debt("a", "2026-11-10", 1100);
  assert.deepEqual(await amounts(await confirm("2026-11")), [1100, 0]);
  const saved = structuredClone(db.transfers);
  for (const id of ["1", "2"]) {
    assert.equal((await unreceive(id)).status, 200);
    db.transfers = structuredClone(saved);
  }
  await refused(() => unreceiveAll(2, 400), "พ.ย. 2569", "400.00", "300.00");
  got("3", "2026-11-20", -150, { batch: "X", account_code: CAP_PP });
  await refused(() => unreceiveAll(3, 250), "พ.ย. 2569", "400.00", "300.00");
  // ใช้ไป 1,000: แถวบวกรวม 400 เกินที่เหลือ 250 แต่ถอนสุทธิ 250 พอดี
  db.transfers.at(-1).account_code = CAP;
  db.entries[0].amount = "-1000.00";
  log = [];
  assert.equal((await unreceiveAll(3, 250)).status, 200);
  assert.deepEqual([db.transfers.map((t) => t.receipt_date), log.filter((s) => s.includes("DISTINCT clear_code, month")).length], [["2026-10-06", null, null, null], 1]);
});

test("receiptLock: เงินไม่พออยู่แล้ว (มียอดติดลบ) ถอนแถวติดลบหรือถอนสุทธิ ≤ 0 ได้โดยไม่ต้องอ่าน pool แต่ถอนแถวบวกไม่ได้", async () => {
  got("0", "2026-10-06", 1000);
  debt("a", "2026-11-10", 1000);
  assert.deepEqual(await amounts(await confirm("2026-11")), [1000, 0]);
  got("1", "2026-11-20", 100, { batch: "X" });
  got("2", "2026-11-20", -500, { batch: "X" });
  await refused(() => unreceive("1"), "พ.ย. 2569", "100.00", "0.00");
  await refused(() => edit("2", { amount: -500.01 }), "พ.ย. 2569", "0.01", "0.00");
  const saved = structuredClone(db.transfers);
  log = [];
  for (const run of [() => unreceive("2"), () => unreceiveAll(2, -400), () => edit("2", { amount: -1 })]) {
    assert.equal((await run()).status, 200);
    db.transfers = structuredClone(saved);
  }
  assert.ok(!log.some((s) => s.includes("ar_capitation_batch")));
  assert.equal((await edit("2", { account_code: CAP_PP })).status, 200); // ยอดติดลบเข้า CAP_PP ที่ยังไม่เคยตัด
});

test("receiptLock: ย้ายแถวติดลบที่รับแล้วเข้าบัญชีที่ตัดเหมาจ่ายแล้วได้ไม่เกินเงินที่เหลือ รวมเปลี่ยนยอดพร้อมบัญชี ; ยอดบวกย้ายเข้าได้เสมอ ; ใบเสร็จหลังเดือนที่ตัดยังไม่ถูกกัน (รอการเงินข้อ 17)", async () => {
  const OTHER = "4301020105.228";
  got("0", "2026-10-06", 1000);
  debt("a", "2026-11-10", 600);
  assert.deepEqual(await amounts(await confirm("2026-11")), [600, 0]); // เหลือ 400
  got("1", "2026-11-20", -400.01, { account_code: OTHER });
  got("2", "2026-11-20", 5, { account_code: OTHER });
  got("3", "2026-12-02", -900, { account_code: OTHER });
  await refused(() => edit("1", { account_code: CAP }), "พ.ย. 2569", "400.01", "400.00");
  await refused(() => edit("2", { account_code: CAP, amount: -400.01 }), "พ.ย. 2569", "400.01", "400.00");
  const saved = structuredClone(db.transfers);
  assert.equal((await edit("1", { account_code: CAP, amount: -400 })).status, 200);
  await refused(() => edit("2", { account_code: CAP, amount: -0.01 }), "พ.ย. 2569", "0.01", "0.00");
  assert.equal((await edit("2", { account_code: CAP })).status, 200);
  db.transfers = structuredClone(saved);
  assert.equal((await edit("3", { account_code: CAP })).status, 200);
});

test("receiptLock: ตรวจทุกเดือนที่มีชุดตั้งแต่เดือนใบเสร็จในปีงบเดียวกัน รวมชุดซ้ำเดือนเดิม ; เงินหลังเดือนนั้นและแถวที่ยกเลิกไม่ช่วย ; ชุดปีงบอื่น บัญชีอื่น และเดือนก่อนใบเสร็จไม่กัน", async () => {
  got("1", "2026-10-06", 1000);
  got("2", "2026-11-06", 500);
  got("x", "2026-10-07", 9000, { cancelled_at: "c" });
  debt("a", "2026-10-10", 300);
  assert.deepEqual(await amounts(await confirm("2026-10")), [300, 0]);
  debt("b", "2026-10-11", 400); // หนี้ใหม่ของเดือนเดิม = ตัดซ้ำเดือนเดิม
  assert.deepEqual(await amounts(await confirm("2026-10")), [400, 0]);
  got("3", "2027-01-06", 5000);
  await refused(() => edit("1", { amount: 699.99 }), "ต.ค. 2569", "300.01", "300.00");
  const saved = structuredClone(db.transfers);
  for (const run of [() => edit("1", { amount: 700 }), () => unreceive("2")]) {
    assert.equal((await run()).status, 200); // ชุด ต.ค. ไม่ได้ใช้เงิน พ.ย.
    db.transfers = structuredClone(saved);
  }
  // ชุด ธ.ค. ใช้เงินถึงสิ้น ธ.ค. จนเหลือ 100: จำกัดทั้งเงิน ต.ค. และ พ.ย. ; เงิน ม.ค. ไม่ช่วย
  debt("c", "2026-12-05", 700);
  assert.deepEqual(await amounts(await confirm("2026-12")), [700, 0]);
  await refused(() => unreceive("2"), "ธ.ค. 2569", "500.00", "100.00");
  await refused(() => unreceive("1"), "ธ.ค. 2569", "1,000.00", "100.00");
  assert.equal((await unreceive("3")).status, 200);
  // ปีงบก่อนและบัญชีอื่น
  got("4", "2026-09-06", 50, { by: "69" });
  got("5", "2026-10-06", 50, { account_code: CAP_PP });
  for (const id of ["4", "5"]) assert.equal((await unreceive(id)).status, 200);
});

test("ยืนยันตัดหนี้กับยกเลิกการรับพร้อมกัน: คนแรกได้ lock คนที่สองเห็นผลแล้ว จึงไม่มีทางตัดเกินเงินที่รับ", async () => {
  for (const first of ["confirm", "unreceive"]) {
    Object.assign(db, { transfers: [], debts: [], batches: [], entries: [] });
    got("1", "2026-12-20", 100);
    debt("a", "2026-12-25", 80);
    log = [];
    const run = { confirm: () => confirm("2026-12"), unreceive: () => unreceive("1") };
    const a = run[first]();
    while (!log.includes("LOCK")) await new Promise(setImmediate);
    const [x, y] = await Promise.all([a, run[first === "confirm" ? "unreceive" : "confirm"]()]);
    assert.deepEqual([x.status, y.status], [200, 409]);
    assert.deepEqual(log.filter((s) => /^(UN)?LOCK$/.test(s)), ["LOCK", "UNLOCK", "LOCK", "UNLOCK"]);
    assert.deepEqual([db.transfers[0].receipt_date, sum(db.entries, (e) => e.amount)], first === "confirm" ? ["2026-12-20", -80] : [null, 0]);
  }
});

test("ยืนยันตัดหนี้กับลงรับพร้อมกัน: lock เดียวกัน ไม่มีคำสั่งแทรก ; ยืนยันก่อน = 409 แล้วลงรับได้ ; ลงรับก่อน = นับเงินใหม่ครบ", async () => {
  for (const first of ["confirm", "receive"]) {
    Object.assign(db, { transfers: [], debts: [], batches: [], entries: [] });
    transfer("1", "2026-12-20", 100);
    debt("a", "2026-12-05", 80);
    log = [];
    const run = { confirm: () => confirm("2026-12"), receive: () => receive("1", "2026-12-21", 100) };
    const second = first === "confirm" ? "receive" : "confirm";
    // ปล่อยให้คำขอแรกได้ lock ก่อนส่งคำขอที่สอง
    const a = run[first]();
    while (!log.includes("LOCK")) await new Promise(setImmediate);
    const status = { [first]: 0, [second]: 0 };
    const [x, y] = await Promise.all([a, run[second]()]);
    Object.assign(status, { [first]: x.status, [second]: y.status });
    assert.deepEqual(status, first === "confirm" ? { confirm: 409, receive: 200 } : { receive: 200, confirm: 200 });
    if (first === "receive") assert.deepEqual([sum(db.entries, (e) => e.amount), db.batches[0].pool_before, db.batches[0].pool_after], [-80, 100, 20]);
    else assert.deepEqual([db.batches, db.entries], [[], []]);
    assert.deepEqual(log.filter((s) => /^(UN)?LOCK$/.test(s)), ["LOCK", "UNLOCK", "LOCK", "UNLOCK"]);
    // แถวรอใบเสร็จ mapping และกติกาของการยืนยันอ่านใน lock เดียวกับที่เขียน
    const at = log.findIndex((s) => s.includes("transfer_date::text"));
    const start = log.lastIndexOf("LOCK", at), end = log.indexOf("UNLOCK", at);
    const inside = log.slice(start, end);
    for (const part of ["FROM ar_transfer_fund_map", "settles_by_stm", "AS used", "ar_period_close"]) assert.ok(inside.some((s) => s.includes(part)), part);
    assert.ok(!inside.some((s) => s.startsWith("UPDATE ar_transfer")));
  }
});

/* ---------- OP ANYWHERE: เงินเข้า .214 เหมือนเหมาจ่าย แต่เป็น pool แยก ใช้ตัดลูกหนี้นอก CUP ---------- */

const IN = "1102050101.203", OTHER_MOPH = "1102050102.201";
/** เงิน OP ANYWHERE ที่ลงรับแล้ว (fund_key เดียวกับเหมาจ่าย ต่างกันที่เลขที่เอกสาร) */
const anywhere = (id, receipt_date, amount, extra) => {
  const be = `${+receipt_date.slice(0, 4) + 543}${receipt_date.slice(5, 7)}${receipt_date.slice(8)}`;
  const ref = "OP ANYWHERE ในจังหวัด ปี 70";
  got(id, receipt_date, amount, { smt_key: `UC|${be}|A${id}|${ref}|70010101|${CAP}`, ref_doc_no: ref, ...extra });
};
const confirmAny = (month, mode) => post(CONFIRM, { month, account: ANYWHERE.code, ...(mode && { mode }) });

test("OP ANYWHERE: pool แยกจากเหมาจ่ายใน .214 ; ตัดสามบัญชีรวมกันตามวันที่ตั้งหนี้ ; ไม่ลงส่วนต่างจนกดเอง แล้วลง .239 ; ชุดละบัญชีลูกหนี้", async () => {
  got("c", "2026-10-06", 1000); // เหมาจ่าย
  anywhere("a", "2026-10-20", 500);
  debt("o1", "2026-10-10", 900); // .201
  debt("x2", "2026-10-12", 300, IN);
  debt("x1", "2026-10-05", 100, OTHER_MOPH);
  debt("x3", "2026-10-15", 250, IN);
  debt("z", "2026-10-15", 99, "1102050101.216"); // CR ต่างจังหวัด ไม่ใช่ OP ANYWHERE
  const p = await preview("2026-10");
  assert.deepEqual([p[OP].pool_before, p[ANYWHERE.code].pool_before], [1000, 500]);
  assert.deepEqual([p[ANYWHERE.code].totals.balance, p[ANYWHERE.code].totals.settle, p[ANYWHERE.code].totals.diff], [650, 500, 0]);
  assert.deepEqual([p[ANYWHERE.code].anywhere.short.diff, p[ANYWHERE.code].anywhere.accounts], [150, ANYWHERE.accounts]);
  assert.equal((await confirmAny("2026-10")).status, 400); // ต้องเลือก mode
  assert.deepEqual(await amounts(await confirmAny("2026-10", "settle")), [500, 0]);
  assert.deepEqual(db.entries.map((e) => [e.ref, e.kind, e.amount]), [["x1", "settle", "-100.00"], ["x2", "settle", "-300.00"], ["x3", "settle", "-100.00"]]);
  assert.deepEqual(db.batches.map((b) => [b.account_code, b.clear_code, b.clear_short_code, b.counts.settle_amount]), [[OTHER_MOPH, CAP, ANYWHERE.clear_short_code, 100], [IN, CAP, ANYWHERE.clear_short_code, 400]]);
  assert.match(db.entries[0].note, /OP ANYWHERE/);
  // เหมาจ่ายยังใช้เงินของตัวเองครบ 1,000 (ไม่ถูกเงิน OP ANYWHERE หรือชุดของนอก CUP ลด)
  assert.deepEqual(await amounts(await confirm("2026-10")), [900, 0]);
  const after = await preview("2026-10");
  assert.deepEqual([after[OP].pool_before, after[ANYWHERE.code].pool_before, after[ANYWHERE.code].totals.balance], [100, 0, 150]);
  assert.equal(after[ANYWHERE.code].blocked, "ไม่มีเงินเหลือให้ตัด");
  assert.deepEqual(await amounts(await confirmAny("2026-10", "short")), [0, 150]);
  assert.deepEqual(db.entries.filter((e) => e.kind === "diff").map((e) => [e.ref, e.amount, e.account_code]), [["x3", "-150.00", IN]]);
  assert.equal(db.entries.some((e) => e.ref === "z"), false);
});

test("OP ANYWHERE: เงินที่รอออกใบเสร็จกันเฉพาะ pool ของตัวเอง ; เหมาจ่ายที่รออยู่ไม่กัน OP ANYWHERE", async () => {
  debt("o1", "2026-11-10", 10);
  debt("x1", "2026-11-10", 10, IN);
  anywhere("a", "2026-11-20", 50, { receipt_no: null, receipt_date: null });
  let p = await preview("2026-11");
  assert.deepEqual([p[OP].can_confirm, p[ANYWHERE.code].can_confirm, p[ANYWHERE.code].waiting.map((w) => w.amount)], [true, false, [50]]);
  assert.equal((await confirmAny("2026-11", "short")).status, 409);
  db.transfers = [];
  transfer("c", "2026-11-20", 70);
  p = await preview("2026-11");
  assert.deepEqual([p[OP].can_confirm, p[ANYWHERE.code].waiting, p[ANYWHERE.code].anywhere.blocked], [false, [], null]);
  assert.deepEqual(await amounts(await confirmAny("2026-11", "short")), [0, 10]);
});

test("receiptLock: เงิน OP ANYWHERE ที่ใช้ตัดแล้วถอนได้ไม่เกินที่เหลือของ pool ตัวเอง แม้เหมาจ่ายใน .214 ยังเหลือ ; เหมาจ่ายก็เช่นกัน", async () => {
  got("1", "2026-10-06", 1000);
  anywhere("2", "2026-10-20", 500);
  debt("x1", "2026-10-10", 400, IN);
  debt("o1", "2026-10-10", 1000);
  assert.deepEqual(await amounts(await confirmAny("2026-10", "settle")), [400, 0]);
  const res = await unreceive("2");
  assert.equal(res.status, 409);
  assert.ok((await res.json()).error.includes(`เงินของบัญชี ${CAP} (OP ANYWHERE) ใช้ตัดหนี้เหมาจ่ายถึงเดือน ต.ค. 2569 ไปแล้ว ครั้งนี้จะลดยอดรับ 500.00 บาท แต่ลดได้อีกไม่เกิน 100.00 บาท`));
  assert.equal((await edit("2", { amount: 400 })).status, 200);
  assert.deepEqual(await amounts(await confirm("2026-10")), [1000, 0]);
  await refused(() => unreceive("1"), "ต.ค. 2569", "1,000.00", "0.00");
});
