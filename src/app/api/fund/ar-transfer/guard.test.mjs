// รัน: node --test src/app/api/fund/ar-transfer/guard.test.mjs
// route จริงบนฐานจำลองหลายแถวที่เก็บสถานะ (ไม่ต่อฐาน ไม่ยิง SMT): เงินที่มาหลังตัดหนี้, ประวัติส่งออก GL และการยืนยันว่ารายการถูกแทน
// locked = คิวจริง และทุกคำสั่งยอมให้คำขออื่นแทรกได้ ; ผล SQL จำลองใน query() และตรวจเงื่อนไขสำคัญของข้อความ SQL
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, mock, test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const LOCKED = stub("export const locked = (fn) => globalThis.locked(fn);");
const SMT = stub('export const SMT_SOURCES = ["UC", "LGO"]; export const fetchSmt = (...a) => globalThis.fetchSmt(...a); export const smtErrorText = (e) => `ดึงข้อมูล SMT ไม่สำเร็จ: ${e.message}`;');
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.session;"),
  "@/lib/db": stub("export const insightQuery = (...a) => globalThis.tx(...a); export const escapeLike = null, insightTransaction = null, hisQuery = null;"),
  "@/lib/xlsx": stub("export const xlsxResponse = null;"),
  "../ar-sync/sync": LOCKED, "../../ar-sync/sync": LOCKED, "./smt": SMT, "../smt": SMT,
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
mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T03:00:00Z") });
const { POST: RECEIPT } = await import("./receipt/route.ts");
const { PATCH, POST: CREATE } = await import("./route.ts");
const { POST: IMPORT } = await import("./import/route.ts");
const REPLACE = await import("./replace/route.ts");
const { loadFile, loadRep } = await import("../ar-settle/sql.ts");
const { repGateReason } = await import("../ar-settle/settle.ts");
const { LATE_ACCOUNT, PRIOR_YEAR_ACCOUNT, RECALL_ACCOUNT, exportBatch } = await import("./transfer.ts");
const L = LATE_ACCOUNT.code, P = PRIOR_YEAR_ACCOUNT.code, RC = RECALL_ACCOUNT.code;

const D202 = "1102050101.202", D802 = "1102050102.802", REV = "4301020105.228", PERIOD = "6910_IP_01", REP = "690100077";
const R = { receipt_no: "40485/60", receipt_date: "2026-11-25" };
const pgError = (code, message = code) => Object.assign(new Error(message), { code });
const sumBaht = (xs) => xs.reduce((s, x) => s + Math.round(Number(x.amount) * 100), 0) / 100;

let db, log;
/** แถว SMT ; ช่องที่มาจาก SMT อ่านจาก smt_key เหมือนฐานจริง ; created_at และ smt_seen_at เป็นเวลาบนนาฬิกาเดียวกัน (db.clock) */
function transfer(id, key, amount, extra = {}) {
  const [source, posting, , ref_doc_no, mou, moph] = key.split("|");
  const row = {
    id, source: "smt", smt_key: key, transfer_date: `${+posting.slice(0, 4) - 543}-${posting.slice(4, 6)}-${posting.slice(6)}`, ref_doc_no,
    fund_key: `${source}|${moph}|${mou.slice(2)}`, fund_name: `กองทุน ${mou.slice(2)}`, account_code: source === "LGO" ? D802 : D202,
    amount: Number(amount).toFixed(2), smt_amount: Number(amount).toFixed(2), note: null, receipt_no: null, receipt_date: null, updated_by: null,
    cancelled_at: null, cancelled_by: null, cancel_reason: null, replacement_id: null, replaced_by: null, replaced_at: null, replace_reason: null,
    replace_settle_mark: null, replace_history: [], smt_seen_at: null, created_at: ++db.clock, ...extra,
  };
  db.transfers.push(row);
  return row;
}
const CANCELLED = { cancelled_at: "c1", cancelled_by: "ก", cancel_reason: "ซ้ำ" };
const uc = (fund, { batch = "B1", ref = PERIOD, posting = "25691120", moph = D202 } = {}) => `UC|${posting}|${batch}|${ref}|70${fund}|${moph}`;
const lgo = ({ batch = "L1", rep = REP, posting = "25691120", source = "LGO" } = {}) => `${source}|${posting}|${batch}|${rep}|70086001|1102050102.801/802`;
const EITHER = "1102050101.222"; // mophId ของ 010406 ที่เป็น AE หรือ HC_DRUG
const FUNDS = [["010201", D202], ["010401", D202], ["010404", D202], ["010406", EITHER], ["019999", D202]];
const byId = (id) => db.transfers.find((t) => t.id === id);
/** แถว SMT สดของแถวในฐาน */
const live = (t, extra) => {
  const [budgetSource, postingDate, batchNo, refDocNo, mouGrpCode, mophId] = t.smt_key.split("|");
  return { budgetSource, postingDate, batchNo, refDocNo, mouGrpCode, mophId, total: Number(t.smt_amount), pmntStts: "P", efundDesc: "กองทุน", ...extra };
};
const line = (amounts, done_keys = [], section = "normal") => ({ id: "1", patient_type: "IP", an: "A", vn: null, section, fund_amounts: amounts, paid_total: "0", done_keys });

beforeEach(() => {
  globalThis.session = { user: { name: "ผู้ดูแล", role: "admin" } };
  db = {
    transfers: [], batches: [], settled: new Set(), reps: [{ tran_id: "t0", rep_no: REP, scheme: "LGO" }], ledger: [], caps: [], exports: [], through: null, appeal: { lines: 0, no_an: 0, open: 0 }, migrated: { 1510: true, 1530: true, 1600: true }, onHistoryLock: null, smt: null, clock: 0,
    map: [...FUNDS.map(([fund, moph]) => `UC|${moph}|${fund}`)].map((fund_key) => ({ fund_key, side: "ALL", account_code: D202, ignore: false })),
    files: [{ id: "7", period_month: "2026-10-01", run_no: 1, scheme: "UCS", patient_type: "IP", deduction: "0" }], lines: { 7: [line({ IP: 1000, AE: 100, HC_DRUG: 50 })] },
  };
  log = [];
  let tail = Promise.resolve();
  globalThis.locked = (fn) => {
    const run = tail.then(async () => {
      log.push("LOCK");
      const before = structuredClone(db.transfers);
      try {
        return await fn(globalThis.tx);
      } catch (e) {
        db.transfers = before; // ROLLBACK
        throw e;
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
    const rows = await query(sql, params);
    check();
    return structuredClone(rows);
  };
  globalThis.fetchSmt = async (fy, today, source) => {
    log.push(`SMT ${source} ${fy}`);
    await new Promise(setImmediate);
    const all = db.smt ?? db.transfers.filter((t) => t.smt_key).map((t) => live(t));
    const fyOf = (be) => +be.slice(0, 4) + (+be.slice(4, 6) >= 10 ? 1 : 0);
    return all.filter((r) => r.budgetSource === source && fyOf(r.postingDate) === fy);
  };
});

/** constraint ของ migration 202612011600 */
function check() {
  const used = db.transfers.flatMap((t) => t.replacement_id ?? []);
  if (new Set(used).size !== used.length) throw pgError("23505");
  for (const t of db.transfers)
    if (t.replacement_id === null ? [t.replaced_by, t.replaced_at, t.replace_reason, t.replace_settle_mark].some((v) => v !== null)
      : t.replacement_id === t.id || !t.cancelled_at || !t.replaced_at || t.replace_settle_mark === null || !t.replaced_by?.trim() || !t.replace_reason?.trim()) throw pgError("23514");
}
/** replacedSql: แถวสุดท้ายของสายที่แทนกันยังไม่ยกเลิก */
function replaced(t) {
  for (let r = byId(t.replacement_id); r; r = byId(r.replacement_id)) if (!r.cancelled_at) return true;
  return false;
}
/** movedSql: บรรทัดของ REP มีแถวในสมุด (ทุก kind) จากชุดของ REP อื่นหรือไม่มีชุด */
const moved = (rep_no, scheme) => db.reps.some((r) => r.rep_no === rep_no && r.scheme === scheme && db.ledger.some((l) => {
  const b = db.batches.find((x) => x.id === l.settle_batch_id);
  return l.rep_tran_id === r.tran_id && (b?.rep_no !== rep_no || b.rep_scheme !== scheme);
}));
const MOVED = (rep, scheme) => new RegExp(`EXISTS \\(SELECT 1 FROM rep_row mr JOIN ar_ledger ml ON ml\\.rep_tran_id = mr\\.tran_id\\s+LEFT JOIN ar_settle_batch mb ON mb\\.id = ml\\.settle_batch_id\\s+WHERE mr\\.rep_no = ${rep} AND mr\\.scheme = ${scheme} AND \\(mb\\.rep_no, mb\\.rep_scheme\\) IS DISTINCT FROM \\(mr\\.rep_no, mr\\.scheme\\)\\)`);
const GATE = /NOT EXISTS \(WITH RECURSIVE chain AS \([\s\S]+x\.id = \(to_jsonb\((t|c)\)->>'replacement_id'\)::bigint\s+UNION\s[\s\S]+chain\.cancelled_at IS NOT NULL\)\s+SELECT 1 FROM chain WHERE chain\.cancelled_at IS NULL\)/;
const source = (t) => t.smt_key?.split("|")[0];
const history = (t, by, reason) => (t.replacement_id === null ? t.replace_history : [...t.replace_history, {
  replacement_id: t.replacement_id, replaced_by: t.replaced_by, replaced_at: t.replaced_at, replace_reason: t.replace_reason, cleared_by: by, cleared_at: `t${++db.clock}`, clear_reason: reason,
}]);

async function query(sql, p) {
  const alive = db.transfers.filter((t) => !t.cancelled_at);
  // ---- ประวัติ GL ----
  if (sql.startsWith("LOCK TABLE gl_receipt_export")) {
    assert.equal(sql, "LOCK TABLE gl_receipt_export IN SHARE ROW EXCLUSIVE MODE");
    if (!db.migrated[1530]) throw pgError("42P01", 'relation "gl_receipt_export" does not exist');
    await db.onHistoryLock?.();
    return [];
  }
  if (sql.includes("FROM gl_receipt_export")) {
    assert.match(sql, /WHERE kind = 'receipt' AND void_at IS NULL AND smt_batch = ANY\(\$1::text\[\]\)/);
    return db.exports.filter((e) => e.kind === "receipt" && !e.voided && p[0].includes(e.smt_batch));
  }
  // ---- การยืนยันว่าถูกแทน ----
  if (sql.includes("to_jsonb(t) ? 'smt_seen_at'")) {
    assert.match(sql, /smt_key = ANY\(\$1::text\[\]\) AND t\.cancelled_at IS NOT NULL [\s\S]+ORDER BY t\.id FOR UPDATE$/);
    return db.migrated[1600] ? db.transfers.filter((t) => t.cancelled_at && p[0].includes(t.smt_key)) : [];
  }
  const replaceSql = /replace_settle_mark|o\.replacement_id|replacement_id::text/.test(sql);
  if (replaceSql && !db.migrated[1600]) throw pgError("42703", 'column "replacement_id" does not exist');
  if (sql.includes("smt_seen_at = CASE WHEN $4::boolean THEN clock_timestamp()")) {
    for (const t of db.transfers.filter((x) => p[0].includes(x.id) && x.cancelled_at)) {
      Object.assign(t, { replace_history: history(t, p[1], p[2]), ...(p[3] ? { smt_seen_at: ++db.clock } : {}) });
      Object.assign(t, { replacement_id: null, replaced_by: null, replaced_at: null, replace_reason: null, replace_settle_mark: null });
    }
    return [];
  }
  if (sql.includes("COALESCE(replace_settle_mark, (SELECT COALESCE(max(id), 0) FROM ar_settle_batch))")) {
    const t = byId(p[0]);
    if (!t?.cancelled_at) return [];
    Object.assign(t, {
      replace_history: history(t, p[2], `เปลี่ยนรายการที่มาแทน: ${p[3]}`), replace_settle_mark: t.replace_settle_mark ?? Math.max(0, ...db.batches.map((b) => b.id)),
      replacement_id: p[1], replaced_by: p[2], replaced_at: `t${++db.clock}`, replace_reason: p[3],
    });
    return [{ id: t.id }];
  }
  if (sql.includes("AS used_by")) {
    assert.match(sql, /\(SELECT COALESCE\(o\.smt_seen_at, o\.created_at\) >= t\.created_at FROM ar_transfer o WHERE o\.id = \$2\) AS coexisted\s+FROM/);
    const old = byId(p[1]);
    return db.transfers.filter((t) => p[0].includes(t.id)).sort((a, b) => a.id - b.id).map(({ id, smt_key, ref_doc_no, fund_key, amount, smt_amount, cancelled_at, replacement_id, smt_seen_at, created_at }) =>
      ({ id, smt_key, ref_doc_no, fund_key, amount, smt_amount, cancelled_at, replacement_id, smt_seen_at, created_at, used_by: db.transfers.find((o) => o.replacement_id === id)?.id ?? null,
        coexisted: old ? (old.smt_seen_at ?? old.created_at) >= created_at : null }));
  }
  if (sql.includes("JOIN ar_settle_batch b ON b.id > t.replace_settle_mark")) {
    const t = byId(p[0]);
    const file = (b) => db.files.find((f) => f.id === b.stm_file_id);
    return db.batches.filter((b) => b.id > t.replace_settle_mark
      && ((b.rep_no === t.ref_doc_no && b.rep_scheme === source(t)) || (file(b)?.period_month === p[1] && file(b)?.run_no === p[2]))).slice(0, 1);
  }
  if (sql.startsWith("SELECT id::text AS id, ref_doc_no, replacement_id::text")) return db.transfers.filter((t) => t.id === p[0]);
  if (sql.startsWith("SELECT r.id::text AS id, r.transfer_date")) {
    assert.match(sql, /AND r\.created_at > COALESCE\(t\.smt_seen_at, t\.created_at\)\s+WHERE t\.id = \$1/);
    const t = byId(p[0]);
    return t?.cancelled_at ? alive.filter((r) => r.id !== t.id && r.created_at > (t.smt_seen_at ?? t.created_at) && r.ref_doc_no === t.ref_doc_no && r.fund_key === t.fund_key && !db.transfers.some((o) => o.replacement_id === r.id)) : [];
  }
  // ---- การตัดหนี้ ----
  if (sql.includes("FROM unnest($1::text[], $2::text[]) AS x(scheme, rep_no)")) {
    assert.match(sql, /JOIN ar_ledger l ON l\.settle_batch_id = b\.id AND l\.kind = 'settle'\s+WHERE b\.rep_no = x\.rep_no AND b\.rep_scheme = x\.scheme\)\s+OR EXISTS[\s\S]+\) AS used,\s+EXISTS \(SELECT 1 FROM rep_row r WHERE r\.rep_no = x\.rep_no AND r\.scheme = x\.scheme\) AS found\s+FROM unnest/);
    assert.match(sql, MOVED("x\\.rep_no", "x\\.scheme"));
    assert.equal(p[0].length, p[1].length);
    return p[0].map((rep_scheme, i) => {
      const rep_no = p[1][i];
      return {
        rep_scheme, rep_no, used: db.batches.some((b) => b.rep_scheme === rep_scheme && b.rep_no === rep_no && db.settled.has(b.id)) || moved(rep_no, rep_scheme),
        found: db.reps.some((x) => x.rep_no === rep_no && x.scheme === rep_scheme),
      };
    });
  }
  if (sql.includes("->>'smt_batch' = $1::text")) return db.batches.filter((b) => (p[0] !== null && b.smt_batch === p[0]) || (p[1] !== null && b.rep_no === p[1] && b.rep_scheme === p[2]));
  if (sql.startsWith("WITH lines AS MATERIALIZED")) {
    assert.match(sql, /r\.section IN \('appeal', 'd1_appeal'\)[\s\S]+f\.period_month = \$1::date AND f\.run_no = \$2\)/);
    assert.match(sql, /JOIN ar_account a ON a\.code = s\.account_code AND a\.settles_by_stm[\s\S]+s\.source = 'ipt' AND s\.patient_type = 'IP'[\s\S]+AND b\.balance > 0\)::int AS open$/);
    db.appealAsked = p;
    return [db.appeal];
  }
  if (sql.includes("FROM stm_file\nWHERE scheme = 'UCS' AND patient_type = 'IP'")) return db.files.filter((f) => f.period_month === p[0] && f.run_no === p[1]);
  if (sql.includes("FROM stm_file WHERE id = $1")) return db.files.filter((f) => f.id === p[0]);
  if (sql.includes("FROM stm_row r JOIN stm_file f")) {
    assert.match(sql, /COALESCE\(l\.settle_key, ''\) FROM ar_ledger l WHERE l\.stm_row_id = r\.id AND l\.kind = 'settle'\) AS done_keys/);
    if (!db.migrated[1510]) throw pgError("42703", 'column l.settle_key does not exist');
    return db.lines[p[0]] ?? [];
  }
  if (sql.includes("AS batch_no")) {
    assert.match(sql, /t\.source = 'smt' AND t\.cancelled_at IS NULL AND split_part\(t\.smt_key,'\|',1\) = 'UC' AND t\.ref_doc_no = \$1/);
    return alive.filter((t) => source(t) === "UC" && t.ref_doc_no === p[0]).map((t) => ({ ...t, batch_no: t.smt_key.split("|")[2], moph_id: t.smt_key.split("|")[5], fund: t.smt_key.split("|")[4].slice(-6) }));
  }
  if (sql.startsWith("SELECT count(*)::int AS n FROM ar_transfer t")) {
    assert.match(sql, GATE);
    return [{ n: db.transfers.filter((t) => t.cancelled_at && source(t) === "UC" && t.ref_doc_no === p[0] && !replaced(t)).length }];
  }
  if (sql.includes("AS cancelled_n")) {
    assert.match(sql, GATE);
    assert.match(sql, MOVED("\\$1", "\\$2"));
    const mine = db.transfers.filter((t) => t.ref_doc_no === p[0] && source(t) === p[1]), on = mine.filter((t) => !t.cancelled_at), done = on.filter((t) => t.receipt_date);
    return [{
      n: on.length, pending_n: on.length - done.length, other_n: 0, total: sumBaht(on).toFixed(2), receipt_no: done[0]?.receipt_no ?? null, receipt_date: done[0]?.receipt_date ?? null,
      receipts: done.length ? 1 : 0, cancelled_n: mine.filter((t) => t.cancelled_at && !replaced(t)).length, moved: moved(p[0], p[1]),
    }];
  }
  if (sql.includes("FROM rep_row r JOIN rep_file f")) return [{ id: p[0], scheme: "LGO", patient_type: "IP", net_total: "1000.00" }];
  if (sql.startsWith("SELECT m.clear_code AS account_code")) return db.caps.filter((c) => p[0].includes(c.account_code));
  // ---- ทั่วไป ----
  if (sql.startsWith("SELECT code FROM ar_account WHERE settles_by_stm")) return [D202, "1102050101.216", "1102050101.217", D802].map((code) => ({ code }));
  if (sql.includes("FROM ar_transfer_fund_map")) return db.map;
  if (sql.includes("ar_period_close")) return [{ through: db.through }];
  // ---- ar_transfer ----
  const pending = (t) => !t.receipt_date, edited = (ts_) => ts_.map((t) => ({ ...t, edited: t.updated_by !== null }));
  if (sql.startsWith("SELECT smt_key FROM ar_transfer WHERE id = $1")) return db.transfers.filter((t) => t.id === p[0]);
  if (sql.includes("AS cancelled,")) return edited(db.transfers.filter((t) => p[0].includes(t.smt_key))).map((t) => ({ ...t, cancelled: !!t.cancelled_at, received: !!t.receipt_date }));
  if (sql.startsWith("SELECT smt_key, amount, smt_amount, cancelled_at")) return db.transfers.filter((t) => t.id === p[0] && t.cancelled_at);
  if (/FROM ar_transfer[\s\S]+FOR UPDATE$/.test(sql)) {
    const batch = (t) => t.transfer_date === p[0] && t.smt_key?.split("|")[2] === p[1];
    if (sql.includes("IS NOT DISTINCT FROM $4::text")) return alive.filter((t) => batch(t) && source(t) === p[2] && t.receipt_no === p[3] && t.receipt_date === p[4]);
    if (sql.includes("split_part(smt_key, '|', 3) = $2")) return edited(alive.filter((t) => batch(t) && pending(t)));
    return edited(alive.filter((t) => t.id === p[0] && (!sql.includes("AND receipt_date IS") || pending(t) === sql.includes("AND receipt_date IS NULL"))));
  }
  if (sql.startsWith("UPDATE ar_transfer t SET receipt_no")) {
    for (const u of JSON.parse(p[0])) Object.assign(byId(u.id), { receipt_no: p[1], receipt_date: p[2], account_code: u.account_code });
    return [];
  }
  if (sql.includes("unreceive_history = ")) {
    for (const t of db.transfers) if (p[0].includes(t.id)) Object.assign(t, { receipt_no: null, receipt_date: null });
    return [];
  }
  if (sql.startsWith("INSERT INTO ar_transfer (source, transfer_date")) return [{ id: "new" }];
  if (sql.startsWith("UPDATE ar_transfer SET transfer_date")) {
    Object.assign(byId(p[0]), { transfer_date: p[1], account_code: p[2], amount: p[3].toFixed(2), note: p[4], ...(p[6] ? { updated_by: p[5] } : {}) });
    return [];
  }
  if (sql.startsWith("UPDATE ar_transfer SET cancelled_at = now()")) {
    Object.assign(byId(p[0]), { cancelled_at: `c${++db.clock}`, cancelled_by: p[1], cancel_reason: p[2] });
    return [];
  }
  if (sql.includes("cancel_history = cancel_history ||")) {
    const t = byId(p[0]);
    if (!t?.cancelled_at || t.cancelled_at !== p[3] || t.smt_key !== p[4] || t.smt_amount !== p[5]) return [];
    Object.assign(t, { cancelled_at: null, cancelled_by: null, cancel_reason: null, receipt_no: null, receipt_date: null });
    return [{ amount: t.amount, smt_amount: t.smt_amount, edited: false }];
  }
  return [];
}

const call = async (run, body, method = "POST") => {
  const res = await run(new Request("http://x", { method, body: JSON.stringify(body) }));
  return { status: res.status, ...(await res.json()) };
};
const receive = (id, extra) => call(RECEIPT, { action: "receive", id, n: 1, amount: Number(byId(id).amount), ...R, ...extra });
const receiveBatch = (rows, extra) => call(RECEIPT, { action: "receive", transfer_date: rows[0].transfer_date, batch: rows[0].smt_key.split("|")[2], n: rows.length, amount: sumBaht(rows), ...R, ...extra });
const unreceive = (id) => call(RECEIPT, { action: "unreceive", id, reason: "ผิด" });
const edit = (id, change) => {
  const t = byId(id), now = { transfer_date: t.transfer_date, account_code: t.account_code, amount: Number(t.amount), note: t.note };
  return call(PATCH, { id, action: "edit", ...now, ...change, original: { ...now, receipt_no: t.receipt_no, receipt_date: t.receipt_date } });
};
const importSmt = async (fy = 2570) => {
  const request = new Request(`http://x?fy=${fy}`, { method: "POST" });
  request.nextUrl = new URL(request.url);
  const res = await IMPORT(request);
  return { status: res.status, ...(await res.json()) };
};
const restore = (id) => call(PATCH, { id, action: "restore", reason: "นำกลับ" });
const exclude = (id) => call(PATCH, { id, action: "cancel", reason: "ไม่ใช้" });
const settle = (...keys) => (db.lines[7][0].done_keys = keys);
/** ต้องตอบ 409 เพราะยังตัดสินบัญชีไม่ได้ ไม่เปลี่ยนแถวใด */
async function late(run, why) {
  const before = structuredClone(db.transfers);
  const res = await run();
  assert.deepEqual([res.status, db.transfers], [409, before]);
  assert.match(res.late[0].reason, why);
  assert.match(res.error, /ยังรับไม่ได้ตามเหตุผลของแต่ละรายการ ให้คงรายการไว้ที่รอออกใบเสร็จ ห้ามเปลี่ยนบัญชีหรือวันที่ เพิ่มรายการเอง หรือเลือกไม่นำมาลงบัญชี/);
  // การเงินตอบข้อ 13 แล้วสำหรับ UC ; เงิน อปท. ที่ใช้ตัดแล้วยังรอข้อ 16 ; ไม่มี REP ไม่ใช่เรื่องที่รอการเงิน
  assert.equal(/คำถามข้อ 16/.test(res.late[0].reason), /^REP .* มีรายการที่ใช้ตัดหนี้ไปแล้ว/.test(res.late[0].reason));
  return res;
}

/* ---------- เงินที่มาหลังตัดหนี้ (การเงินตอบข้อ 13) และอุทธรณ์ยอดบวก (ข้อ 9.1) ---------- */

/** ลงรับได้และได้บัญชีนี้ */
async function booked(run, id, account) {
  assert.equal((await run()).status, 200);
  assert.equal(byId(id).account_code, account);
}

test("UC ผู้ป่วยใน: กองทุนที่ตัดแล้ว ลงรับเข้า .232 (บวก) / .231 (ลบ) ปีงบเดียวกับเลขงวด ไม่เข้าลูกหนี้ ทั้งชุดโอนเดิมและชุดใหม่ ; ข้ามปีงบ 3102010102.201 ; กองทุนอื่นของงวดเดียวกันเข้าลูกหนี้", async () => {
  transfer("1", uc("010201"), 1000, R);
  settle("IP"); // ตัดบางรายก็ใช้เงินกองทุนนี้แล้ว (ส่วนของรายที่พักไว้อยู่ในใบเสร็จเดิม)
  transfer("2", uc("010201", { posting: "25691125", batch: "B2" }), 30);
  transfer("3", uc("010201", { moph: D202, posting: "25691126", batch: "B3" }), -30);
  await booked(() => receive("2", { receipt_date: "2026-12-01" }), "2", L);
  await booked(() => receive("3", { receipt_date: "2026-12-01" }), "3", RC);
  db.transfers = [];
  transfer("4", uc("010201", { batch: "B1" }), 5);
  await booked(() => receive("4"), "4", L);
  transfer("5", uc("010401", { posting: "25691125", batch: "B2" }), 100);
  await booked(() => receive("5"), "5", D202);
  // งวดปีงบ 2569 ที่ใบเสร็จปีงบ 2570
  db.files = [{ ...db.files[0], period_month: "2026-09-01" }];
  transfer("6", uc("010201", { ref: "6909_IP_01", batch: "B6" }), 7);
  await booked(() => receive("6"), "6", P);
});

test("AE/HC_DRUG ใช้กองทุน SMT ร่วมกัน: ยอดบอกกองทุนได้ใช้ผลนั้น ; แยกไม่ได้และตัดไปแล้วบางกองทุน = ให้คนตรวจ ; ยังไม่ตัดเลย = รับได้", async () => {
  const either = (id, amount) => transfer(id, uc("010406", { moph: EITHER, posting: "25691125", batch: "B2" }), amount);
  transfer("1", uc("010401"), 100, R); // AE อยู่ในแถวที่รู้กองทุนแล้ว
  settle("AE");
  either("2", 50);
  assert.equal((await receive("2")).status, 200); // เท่า HC_DRUG
  db.transfers = db.transfers.slice(0, 1);
  either("3", 70);
  await late(() => receive("3"), /แยกไม่ได้ว่าเงินนี้เป็นของกองทุนใด \(ฉุกเฉิน\/ค่าพาหนะ, ยาค่าใช้จ่ายสูง\) และงวด 6910_IP_01 ตัดหนี้ไปแล้วบางกองทุน ต้องให้การเงินตรวจ/);
  const saved = structuredClone(db.transfers);
  settle("AE", "HC_DRUG"); // ทุกกองทุนที่เป็นไปได้ตัดแล้ว = มาหลังตัดหนี้แน่นอน
  await booked(() => receive("3"), "3", L);
  db.transfers = saved;
  settle("IP");
  await booked(() => receive("3"), "3", D202);
});

test("ตัดทั้งบรรทัดแบบเดิม = ทุกกองทุน ; กองทุนที่ไม่รู้จัก = ให้คนตรวจเมื่อมีกองทุนใดตัดแล้ว ; ปิดส่วนต่างอย่างเดียวหรือตัดเฉพาะส่วนอุทธรณ์ไม่นับ ; ไฟล์หลายไฟล์ของงวดนับรวม", async () => {
  transfer("1", uc("010401"), 100);
  transfer("2", uc("019999", { batch: "B9" }), 5);
  settle("");
  for (const id of ["1", "2"]) await late(() => receive(id), /งวด 6910_IP_01 ตัดหนี้แบบเดิมทั้งบรรทัด .*ห้ามลงรับจนกว่าจะสร้างสมุดลูกหนี้ใหม่/);
  settle("IP");
  await late(() => receive("2"), /แยกไม่ได้.*กองทุนที่ระบบไม่รู้จัก/);
  settle(); // แถว diff ไม่อยู่ใน done_keys (LINES_SQL นับเฉพาะ kind settle)
  db.lines[7].push(line({ IP: 5 }, [""], "appeal"));
  db.batches.push({ id: 9, stm_file_id: "7", smt_batch: null });
  const saved = structuredClone(db.transfers);
  for (const id of ["1", "2"]) assert.equal((await receive(id)).status, 200);
  db.transfers = saved;
  db.files.push({ ...db.files[0], id: "8" });
  db.lines[8] = [line({ AE: 100 }, ["AE"])];
  await booked(() => receive("1"), "1", L);
});

test("งวดเดียวหลายไฟล์ที่มีส่วนปกติ: ไม่แยกกองทุนร่วมด้วยยอดรวมที่ตรงโดยบังเอิญ ; ไฟล์ที่มีแต่อุทธรณ์ไม่ทำให้แยกไม่ได้", async () => {
  transfer("1", uc("010401"), 100, R);
  settle("AE");
  transfer("2", uc("010406", { moph: EITHER, posting: "25691125", batch: "B2" }), 50);
  db.files.push({ ...db.files[0], id: "8", deduction: "999" });
  db.lines[8] = [line({ HC_DRUG: 5 }, [], "appeal")];
  const saved = structuredClone(db.transfers);
  assert.equal((await receive("2")).status, 200);
  db.transfers = saved;
  db.lines[8] = [line({ HC_DRUG: 20 })];
  Object.assign(byId("2"), { amount: "70.00", smt_amount: "70.00" }); // = HC_DRUG 50 + 20 ของสองไฟล์
  await late(() => receive("2"), /แยกไม่ได้ว่าเงินนี้เป็นของกองทุนใด/);
});

test("อปท.: REP ที่มีแถว settle รับเพิ่มไม่ได้ (บวกหรือลบ) ; ชุดปิดส่วนต่างอย่างเดียว REP อื่น หรือ scheme อื่นไม่กัน", async () => {
  transfer("1", lgo(), 100);
  transfer("2", lgo({ batch: "L2" }), -100);
  db.batches.push({ id: 5, rep_no: REP, rep_scheme: "LGO", ...R });
  const saved = structuredClone(db.transfers);
  for (const id of ["1", "2"]) assert.equal((await receive(id)).status, 200);
  db.transfers = saved;
  db.settled.add(5);
  for (const id of ["1", "2"]) await late(() => receive(id), /REP 690100077 มีรายการที่ใช้ตัดหนี้ไปแล้ว จึงพักเงินทั้ง REP แม้บางรายการยังไม่เคยตัด/);
  for (const change of [{ rep_no: "690100078" }, { rep_scheme: "BKK" }]) {
    db.batches = [{ id: 5, rep_no: REP, rep_scheme: "LGO", ...change }];
    db.transfers = structuredClone(saved);
    assert.equal((await receive("1")).status, 200);
  }
});

// REP อุทธรณ์ upsert tran_id เดิมมาเป็นของตัวเอง: t1 ลงสมุดแล้วด้วยชุด #1 ของ REP เดิม 690100070
const reps = (...ids) => (db.reps = ids.map((tran_id) => ({ tran_id, rep_no: REP, scheme: "LGO" })));
const own = () => db.batches.push({ id: 2, rep_no: REP, rep_scheme: "LGO" });
const post = (rep_tran_id, settle_batch_id = 1, kind = "settle") => db.ledger.push({ rep_tran_id, settle_batch_id, kind });
for (const [name, set, used, blocked] of [
  ["บรรทัดเดิมทั้งหมดย้ายมา", () => (reps("t1"), post("t1")), true, true],
  ["มีทั้งบรรทัดเดิมและใหม่", () => (reps("t1", "t2"), post("t1")), true, true],
  ["REP ปกติที่ยังไม่ตัด", () => (reps("t2", "t3"), post("t1")), false, false],
  ["ตัดบางส่วนด้วยชุดของตัวเอง", () => (own(), reps("t2", "t3"), post("t2", 2), db.settled.add(2)), true, false],
  ["ชุดของตัวเองมีแต่แถวปิดส่วนต่าง", () => (own(), reps("t2"), post("t2", 2, "diff")), false, false],
  // REP เดิม A=100 B=0 แล้วปิดส่วนต่าง: settle อยู่ที่ A แต่ diff อยู่ที่ B (บรรทัดสุดท้าย) ; REP อุทธรณ์จ่าย B=50 แต่ B เป็น done แล้ว เงิน 50 จึงตัดไม่ได้
  ["บรรทัดที่ย้ายมามีแต่แถวปิดส่วนต่างของ REP เดิม", () => (reps("t1"), post("t1", 1, "diff")), true, true],
  ["เลขที่ REP เดียวกันแต่คนละสิทธิ", () => (reps("t2"), post("t2", 3)), true, true],
  ["แถวในสมุดไม่มีชุดตัดหนี้", () => (reps("t2"), post("t2", null)), true, true],
])
  test(`REP อุทธรณ์ที่ใช้ tran_id เดิม: ${name} = ${used ? "รับเงินไม่ได้" : "รับเงินได้"} ${blocked ? "ตัดหนี้และปิดส่วนต่างไม่ได้ (แม้รับเงินก่อนบรรทัดย้ายมา)" : "ตัดหนี้ตามปกติ"}`, async () => {
    db.batches = [{ id: 1, rep_no: "690100070", rep_scheme: "LGO" }, { id: 3, rep_no: REP, rep_scheme: "BKK" }];
    set();
    const [a, b] = [transfer("1", lgo(), 1000), transfer("2", uc("010401", { batch: "L1" }), 100)];
    if (used) {
      await late(() => receive("1"), /REP 690100077 มีรายการที่ใช้ตัดหนี้ไปแล้ว จึงพักเงินทั้ง REP แม้บางรายการยังไม่เคยตัด/);
      const { rest } = await receiveBatch([a, b]);
      assert.deepEqual(rest.lines.map((x) => x.id), ["2"]);
      if (blocked) {
        Object.assign(byId("1"), { account_code: REV, ...R });
        assert.match((await edit("1", { account_code: D802 })).error, /ย้ายเงินนี้เข้าบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้: REP 690100077 มีรายการที่ใช้ตัดหนี้ไปแล้ว/);
      }
    } else assert.equal((await receive("1")).status, 200);
    Object.assign(byId("1"), { account_code: D802, ...R }); // รับเงินก่อนบรรทัดย้ายมา หรือก่อนมีการตรวจนี้
    const { gate } = await loadRep(globalThis.tx, REP);
    assert.equal(gate.status, blocked ? "moved" : "ready");
    const reason = repGateReason(gate, String);
    if (blocked) assert.match(reason, /ยังตัดหนี้และปิดส่วนต่างไม่ได้ทั้ง REP แม้บางบรรทัดยังไม่เคยตัด.*คำถามข้อ 16.*รอออกใบเสร็จ.*ถามหัวหน้าการเงิน/);
    else assert.equal(reason, null);
  });

// REP ฉบับเก่าที่นำเข้าทีหลัง upsert บรรทัดกลับไปเป็นของ REP เก่า REP ใหม่จึงไม่เหลือบรรทัด: ตัดด้วย REP ใหม่ไม่ได้ ถ้ารับเงิน เงินจะไม่เข้าสมุด
const NO_REP = /ไม่พบรายการของ REP 690100077 ในระบบ .*ให้นำเข้า REP นี้ก่อน ถ้าเคยนำเข้าแล้ว รายการอาจย้ายไปอยู่ REP อื่น ให้หยุดและแจ้งทีมพัฒนา$/;
for (const [name, set] of [
  ["ไม่เคยนำเข้า", () => (db.reps = [])],
  ["บรรทัดย้ายกลับไป REP เก่าทั้งหมดก่อนตัด", () => (db.reps = [{ tran_id: "t0", rep_no: "690100070", scheme: "LGO" }])],
  ["มีเฉพาะเลขที่ REP เดียวกันของสิทธิอื่น", () => (db.reps = [{ tran_id: "t0", rep_no: REP, scheme: "BKK" }])],
])
  test(`อปท. ไม่พบบรรทัดของ REP (${name}): ลงรับรายแถว ทั้งชุด แถวที่นำกลับมา และย้ายเข้าบัญชีลูกหนี้ไม่ได้ ; แถวอื่นในชุดรับได้ ; นำเข้า REP แล้วรับได้`, async () => {
    set();
    const [a, b] = [transfer("1", lgo(), 100), transfer("2", uc("010401", { batch: "L1" }), 50)];
    transfer("3", lgo({ batch: "L3" }), 20, CANCELLED);
    transfer("4", lgo({ batch: "L4" }), 30, { ...R, account_code: REV });
    transfer("5", lgo({ batch: "L5" }), 40, { account_code: REV });
    assert.equal((await restore("3")).status, 200);
    for (const id of ["1", "3"]) await late(() => receive(id), NO_REP);
    const { rest } = await late(() => receiveBatch([a, b]), NO_REP);
    assert.deepEqual(rest.lines.map((x) => x.id), ["2"]);
    assert.equal((await receiveBatch([a, b], { ids: ["1", "2"], n: 2, amount: 150 })).status, 409);
    await refuse(() => edit("4", { account_code: D802 }), 409, /ย้ายเงินนี้เข้าบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้: ไม่พบรายการของ REP 690100077 .*แจ้งทีมพัฒนา ถ้าย้าย เงินจะหายจากสมุดรายวัน ให้คงบัญชีเดิมไว้/);
    assert.equal((await edit("5", { account_code: D802 })).status, 200); // ยังรอใบเสร็จ ตรวจตอนลงรับ
    await late(() => receive("5"), NO_REP);
    byId("5").account_code = REV; // บัญชีอื่นลงสมุดเอง ไม่ต้องมี REP
    for (const id of ["2", "5"]) assert.equal((await receive(id)).status, 200);
    db.reps = [{ tran_id: "t0", rep_no: REP, scheme: "LGO" }];
    for (const id of ["1", "3"]) assert.equal((await receive(id)).status, 200);
    assert.equal((await edit("4", { account_code: D802 })).status, 200);
  });

test("อปท. ตัดด้วย REP นี้แล้วบรรทัดย้ายออกหมด: บอกว่าใช้ตัดแล้ว ไม่ใช่ให้นำเข้า REP ; UC ไม่ถาม REP", async () => {
  db.reps = [];
  db.batches = [{ id: 5, rep_no: REP, rep_scheme: "LGO" }];
  db.settled.add(5);
  transfer("1", lgo(), 100);
  await late(() => receive("1"), /มีรายการที่ใช้ตัดหนี้ไปแล้ว/);
  log = [];
  transfer("2", uc("010201"), 100);
  assert.equal((await receive("2")).status, 200);
  assert.ok(!log.some((s) => s.includes("AS found")));
});

/* ---------- แถวเพิ่มเองในบัญชีลูกหนี้ที่ตัดรายตัว (F2) ---------- */

const manual = (id, extra) => transfer(id, "x|25691120|B|r|70010201|m", 10, { source: "manual", smt_key: null, ref_doc_no: "โอนเอง", ...extra });
const add = (account_code, receipt) => call(CREATE, { transfer_date: "2026-11-20", account_code, amount: 10, ...receipt });
const DENIED = /บัญชี 1102050101\.202 เป็นลูกหนี้ที่ตัดรายตัว .*เงินจะไม่เข้าสมุดรายวัน ให้พักเงินนี้ไว้โดยไม่ลงรับ แล้วถามหัวหน้าการเงิน ห้ามใช้บัญชีอื่นแทน$/;

test("เพิ่มเอง: เข้าบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้ทั้งมีและไม่มีใบเสร็จ ตรวจใต้ lock ; บัญชีอื่นเพิ่มได้", async () => {
  for (const receipt of [{}, R]) {
    log = [];
    const res = await add(D202, receipt);
    assert.equal(res.status, 409);
    assert.match(res.error, DENIED);
    assert.ok(log.indexOf("LOCK") < log.findIndex((s) => s.includes("settles_by_stm")) && !log.some((s) => s.startsWith("INSERT")));
    assert.equal((await add(REV, receipt)).status, 200);
    assert.ok(log.some((s) => s.startsWith("INSERT")));
  }
});

test("แถวเพิ่มเอง: เปลี่ยนเข้าบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้ทั้งรอออกใบเสร็จและรับแล้ว ; แถวเดิมในบัญชีนี้แก้หมายเหตุหรือย้ายออกได้ ; แถว SMT ไม่เกี่ยว", async () => {
  for (const extra of [{}, R]) {
    db.transfers = [];
    manual("1", { account_code: REV, ...extra });
    manual("2", { account_code: D202, ...extra });
    await refuse(() => edit("1", { account_code: D202, amount: 5 }), 409, DENIED);
    assert.equal((await edit("2", { note: "ตรวจแล้ว" })).status, 200);
    await refuse(() => edit("2", { account_code: "1102050101.217" }), 409, /บัญชี 1102050101\.217/);
    assert.equal((await edit("2", { account_code: REV })).status, 200);
    transfer("3", uc("010201"), 10, { account_code: REV, ...extra });
    assert.equal((await edit("3", { account_code: D202 })).status, 200);
  }
});

test("ลงรับแถวเพิ่มเองที่ค้างในบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้ รวมแถวที่นำกลับมา ; บัญชีอื่นรับได้", async () => {
  manual("1", { account_code: D202 });
  manual("2", { account_code: D202, ...CANCELLED, smt_amount: null });
  manual("3", { account_code: REV });
  await refuse(() => receive("1"), 409, DENIED);
  assert.equal((await restore("2")).status, 200);
  await refuse(() => receive("2"), 409, DENIED);
  assert.equal((await receive("3")).status, 200);
});

test("บัญชีที่ STM ตัดหนี้บางสิทธิ (.108/.109 รถไฟ, STM_SHARED_ACCOUNTS): เพิ่มเอง เปลี่ยนเข้า หรือลงรับแถวเพิ่มเองไม่ได้ ให้ใช้บันทึกรับเงินแทน ; แถว SMT ไม่เกี่ยว", async () => {
  const SHARED = /บัญชี 1102050102\.108 มีหนี้ที่ตัดด้วย STM .*ให้บันทึกรับเงินรายตัวหรือหลายรายที่หน้าลูกหนี้ตามผังบัญชีแทน$/;
  for (const receipt of [{}, R]) {
    const res = await add("1102050102.108", receipt);
    assert.equal(res.status, 409);
    assert.match(res.error, SHARED);
  }
  db.transfers = [];
  manual("1", { account_code: REV });
  await refuse(() => edit("1", { account_code: "1102050102.109" }), 409, /บัญชี 1102050102\.109 มีหนี้ที่ตัดด้วย STM/);
  manual("2", { account_code: "1102050102.108" });
  await refuse(() => receive("2"), 409, SHARED);
  transfer("3", uc("010201"), 10, { account_code: REV });
  assert.equal((await edit("3", { account_code: "1102050102.108" })).status, 200);
});

/* ---------- ย้ายบัญชีของแถวที่รับแล้วกับเงินเหมาจ่าย (F4) ---------- */

const C214 = "4301020105.214", C217 = "4301020105.217";
/** เงินสะสมถึงเดือนที่ตัดแล้ว: รับ 100 ใช้ used */
const pool = (account_code, used) => ({ account_code, month: "2026-11", received: "100.00", used: String(used) });

test("ย้ายยอดติดลบที่รับแล้วเข้าบัญชีเหมาจ่าย: ลดเงินของบัญชีนั้น จึงต้องไม่เกินที่เหลือ ; ยอดบวกเข้าได้เสมอ ; เปลี่ยนยอดพร้อมบัญชีใช้ยอดใหม่ ; บัญชีเดิมยังตรวจยอดเดิม", async () => {
  for (const [from, amount, to, change, caps, ok] of [
    [REV, -40, C214, {}, [pool(C214, 70)], false], // เหลือ 30
    [REV, -30, C214, {}, [pool(C214, 70)], true],
    [REV, -40, C214, {}, [], true], // ยังไม่มีชุดตัดหนี้
    [REV, 40, C214, {}, [pool(C214, 100)], true], // ยอดบวกแม้ไม่เหลือ
    [REV, -30, C214, { amount: -40 }, [pool(C214, 70)], false],
    [REV, -40, C214, { amount: -30 }, [pool(C214, 70)], true],
    [REV, 40, C214, { amount: -40 }, [pool(C214, 70)], false],
    [C217, 40, C214, {}, [pool(C217, 70)], false], // เงินของบัญชีเดิมไม่พอ
    [C217, 30, C214, { amount: 999 }, [pool(C217, 70)], true],
    [C217, -40, C214, {}, [pool(C217, 100), pool(C214, 70)], false],
    [C217, -40, C214, {}, [pool(C217, 100), pool(C214, 60)], true],
    [C214, 40, C214, { amount: 10 }, [pool(C214, 70)], true], // บัญชีเดิม: เฉพาะส่วนที่ลด
    [C214, 41, C214, { amount: 10 }, [pool(C214, 70)], false],
  ]) {
    db.transfers = [];
    db.caps = caps;
    transfer("1", uc("010201", { ref: "OP REFER 1" }), amount, { ...R, account_code: from });
    const run = () => edit("1", { account_code: to, ...change });
    const name = JSON.stringify([from, amount, to, change, caps]);
    if (ok) assert.equal((await run()).status, 200, name);
    else await refuse(run, 409, /ใช้ตัดหนี้เหมาจ่ายถึงเดือน พ\.ย\. 2569 ไปแล้ว .*ลดได้อีกไม่เกิน/);
  }
});

test("ไม่เข้าเงื่อนไข: งวดมีคำต่อท้าย (ไม่ใช่อุทธรณ์ยอดบวก) เอกสารอื่น UC ผู้ป่วยนอก บัญชีรายได้ งวดที่ไม่มีไฟล์ STM และแถวเพิ่มเอง", async () => {
  settle("");
  for (const [i, ref] of ["6910_IP_01(ยกเลิก Rerun)", "OP REFER 1", "6910_OP_01", "6910_IP_02"].entries()) {
    transfer(String(10 + i), uc("010401", { ref, batch: `X${i}` }), 100);
    assert.equal((await receive(String(10 + i))).status, 200, ref);
  }
  transfer("20", uc("010201"), 100);
  db.map[0].account_code = REV;
  assert.equal((await receive("20")).status, 200);
  assert.equal(byId("20").account_code, REV);
  transfer("21", uc("010201"), 100, { source: "manual", smt_key: null, ref_doc_no: PERIOD, account_code: REV });
  assert.equal((await receive("21")).status, 200);
});

// แถว 1 มาหลังตัด IP (ลง .232 ได้), แถว 2 กองทุนที่ยังไม่ตัด, แถว 3 อุทธรณ์ยอดบวกที่ยังไม่มีไฟล์ส่วนอุทธรณ์ (พัก)
const mixed = () => [transfer("1", uc("010201"), 10), transfer("2", uc("010401"), 100), transfer("3", uc("010201", { ref: "6910_IP_01_อุทธรณ์" }), 7.5)];

test("ชุดที่มีทั้งแถวที่ยังรับไม่ได้และแถวอื่น: ครั้งแรกไม่รับแถวใด คืนแถวพร้อมเหตุและแถวที่รับได้ ; ยืนยัน ids ตรงกันพอดีจึงรับเฉพาะที่เหลือ โดยแถวมาช้าลง .232", async () => {
  const rows = mixed();
  settle("IP");
  const res = await late(() => receiveBatch(rows), /ยังไม่พบรายการส่วนอุทธรณ์ของ STM งวด 6910_IP_01/);
  assert.deepEqual(res.late.map((x) => [x.id, x.ref_doc_no, x.amount]), [["3", "6910_IP_01_อุทธรณ์", 7.5]]);
  assert.deepEqual([res.rest.n, res.rest.amount, res.rest.lines.map((x) => x.id)], [2, 110, ["1", "2"]]);
  const { n, amount } = res.rest;
  for (const bad of [{ ids: ["1", "2", "3"], n: 3, amount: 117.5 }, { ids: ["3"], n: 1, amount: 7.5 }, { ids: ["2"], n: 1, amount: 100 }, { ids: ["1", "2", "99"] }, { ids: ["1", "2"], n: 1 }, { ids: ["1", "2"], amount: 109.99 }]) {
    const before = structuredClone(db.transfers);
    const r = await receiveBatch(rows, { n, amount, ...bad });
    assert.deepEqual([r.status, db.transfers], [409, before], JSON.stringify(bad));
    assert.match(r.error, /เปลี่ยนจากที่แสดง/);
  }
  assert.deepEqual(await receiveBatch(rows, { ids: ["2", "1"], n, amount }), { status: 200, n: 2 });
  assert.deepEqual(db.transfers.map((t) => [t.receipt_date, t.account_code]), [[R.receipt_date, L], [R.receipt_date, D202], [null, D202]]);
  const again = await late(() => receiveBatch([rows[2]]), /ส่วนอุทธรณ์/);
  assert.equal(again.rest, null);
  for (const ids of [[], ["x"], ["2", "2"], "2", [2]]) assert.equal((await receiveBatch(rows, { ids, n, amount })).status, 400, JSON.stringify(ids));
  assert.equal((await receive("1", { ids: ["1"] })).status, 400);
});

test("ระหว่าง 409 กับการยืนยัน: มีแถวเพิ่ม แถวที่พักกลายเป็นรับได้ หรือแถวที่รับได้กลายเป็นพัก = 409 ไม่รับแถวใด ; แถวที่เหลือยังต้องใช้ใบเสร็จเดิมของชุดที่ตัดแล้ว", async () => {
  const open = () => (db.appeal = { lines: 1, no_an: 0, open: 0 });
  for (const change of [() => transfer("4", uc("010404"), 1), open, () => settle("")]) {
    db.transfers = [];
    db.appeal = { lines: 0, no_an: 0, open: 0 };
    const rows = mixed();
    settle("IP");
    const { rest } = await receiveBatch(rows);
    change();
    const before = structuredClone(db.transfers);
    const r = await receiveBatch(rows, { ids: rest.lines.map((x) => x.id), n: rest.n, amount: rest.amount });
    assert.deepEqual([r.status, db.transfers], [409, before]);
    assert.match(r.error, /รายการที่รับได้ของชุดนี้เปลี่ยนจากที่แสดง/);
  }
  db.transfers = [];
  db.appeal = { lines: 0, no_an: 0, open: 0 };
  const rows = mixed();
  settle("IP");
  db.batches.push({ id: 3, smt_batch: "2026-11-20|B1", receipt_no: "1/1", receipt_date: "2026-11-24" });
  const body = { ids: ["1", "2"], n: 2, amount: 110 };
  assert.match((await receiveBatch(rows, body)).error, /ต้องลงรับด้วยใบเสร็จเดิม/);
  assert.equal((await receiveBatch(rows, { ...body, receipt_no: "1/1", receipt_date: "2026-11-24" })).status, 200);
});

test("อุทธรณ์ UC IP ยอดบวก (ข้อ 9.1): ตรวจรายในส่วนอุทธรณ์ของ STM งวดเดียวกัน ; ไม่มีไฟล์ หา AN ไม่ได้ หรือยังมีหนี้คงเหลือ = พัก ; ไม่มีหนี้คงเหลือ = .232 / 3102010102.201 ตามปีงบของเลขงวด", async () => {
  const APPEAL = "6910_IP_01_อุทธรณ์";
  transfer("1", uc("010401", { ref: APPEAL }), 100);
  await late(() => receive("1"), /ยังไม่พบรายการส่วนอุทธรณ์ของ STM งวด 6910_IP_01 .*นำเข้าไฟล์ STM ที่มีส่วนอุทธรณ์/);
  assert.deepEqual(db.appealAsked, ["2026-10-01", 1]);
  db.appeal = { lines: 3, no_an: 1, open: 0 };
  await late(() => receive("1"), /มี 1 รายการที่หา AN ไม่ได้ .*ต้องให้การเงินตรวจ/);
  db.appeal = { lines: 3, no_an: 0, open: 2 };
  await late(() => receive("1"), /มี 2 AN ที่ยังมีหนี้คงเหลือ เงินอุทธรณ์ต้องตัดหนี้เหล่านี้ก่อน \(การเงินตอบข้อ 9\.1\) แต่หน้าตัดลูกหนี้ยังตัดส่วนอุทธรณ์ไม่ได้/);
  db.appeal = { lines: 3, no_an: 0, open: 0 };
  await booked(() => receive("1"), "1", L);
  // ข้ามปีงบ: งวด 6909 ใบเสร็จปีงบ 2570 ; ตรวจแม้บัญชีระหว่างรอเป็นรายได้ (แถวที่ยังไม่แก้)
  db.map[1].account_code = REV;
  transfer("2", uc("010401", { ref: "6909_IP_02_อุทธรณ์", batch: "B2" }), 50, { account_code: REV });
  db.appeal = { lines: 0, no_an: 0, open: 0 };
  await late(() => receive("2"), /งวด 6909_IP_02/);
  db.appeal = { lines: 1, no_an: 0, open: 0 };
  await booked(() => receive("2"), "2", P);
  assert.deepEqual(db.appealAsked, ["2026-09-01", 2]);
  // งวดก่อนเริ่มสมุด: ไม่มีหนี้ในสมุด ไม่ต้องอ่านส่วนอุทธรณ์
  db.appealAsked = null;
  transfer("3", uc("010401", { ref: "6809_IP_01_อุทธรณ์", batch: "B3" }), 20);
  await booked(() => receive("3"), "3", P);
  assert.equal(db.appealAsked, null);
  // แถวที่การเงินแก้ไปบัญชีอื่นแล้ว ไม่ตรวจและคงบัญชีนั้น ; แก้เข้าลูกหนี้ยังตรวจ
  db.appeal = { lines: 0, no_an: 0, open: 0 };
  transfer("4", uc("010401", { ref: APPEAL, batch: "B4" }), 30, { account_code: REV, updated_by: "การเงิน" });
  await booked(() => receive("4"), "4", REV);
  transfer("5", uc("010401", { ref: APPEAL, batch: "B5" }), 30, { updated_by: "การเงิน" });
  await late(() => receive("5"), /ส่วนอุทธรณ์/);
  // อุทธรณ์ยอดติดลบเป็นเงินเรียกคืน ไม่ตรวจหนี้คงเหลือ
  db.appealAsked = null;
  transfer("6", uc("010401", { ref: APPEAL, batch: "B6" }), -30);
  await booked(() => receive("6"), "6", RC);
  assert.equal(db.appealAsked, null);
});

test("ตรวจใต้ lock เดียวกับการตัดหนี้: ตัดก่อน = ลง .232 ; รับก่อน = ลงลูกหนี้ ; อ่านข้อมูลการตัดหลังล็อกแถวและก่อนเขียน", async () => {
  const cut = () => globalThis.locked(async (tx) => { await tx("SELECT 1"); settle("IP"); });
  for (const first of ["cut", "receive"]) {
    db.transfers = [];
    transfer("1", uc("010201"), 10);
    settle();
    log = [];
    const a = first === "cut" ? cut() : receive("1");
    while (!log.includes("LOCK")) await new Promise(setImmediate);
    const b = first === "cut" ? receive("1") : cut();
    const [x, y] = await Promise.all([a, b]);
    assert.equal((first === "cut" ? y : x).status, 200);
    assert.equal(byId("1").account_code, first === "cut" ? L : D202);
    assert.deepEqual(log.filter((s) => /^(UN)?LOCK$/.test(s)), ["LOCK", "UNLOCK", "LOCK", "UNLOCK"]);
  }
  const at = (s) => log.findIndex((x) => x.includes(s));
  assert.ok(at("LOCK") < at("FOR UPDATE") && at("FOR UPDATE") < at("AS done_keys") && at("AS done_keys") < at("UPDATE ar_transfer t"));
});

test("แก้แถวที่รับแล้วเข้าบัญชีลูกหนี้: เงินของกองทุน/REP ที่ตัดแล้วย้ายไม่ได้ ; ยังไม่ตัด แก้ยอด แก้หมายเหตุ หรืออยู่บัญชีลูกหนี้เดิมอยู่แล้วทำได้ ; แถวเดิมไม่ถูกตรวจย้อนหลัง", async () => {
  transfer("1", uc("010201"), 10, { ...R, account_code: REV });
  transfer("2", uc("010201", { batch: "B2" }), 10, R);
  transfer("3", lgo(), 10, { ...R, account_code: REV });
  settle("IP");
  db.batches.push({ id: 5, rep_no: "x", rep_scheme: "LGO" });
  for (const account_code of [D202, "1102050101.217"]) {
    const res = await edit("1", { account_code });
    assert.equal(res.status, 409);
    assert.match(res.error, /ย้ายเงินนี้เข้าบัญชีลูกหนี้ที่ตัดรายตัวไม่ได้: ไม่มีหนี้ให้เงินนี้ตัดแล้ว .*ตามกติกาการเงิน ถ้าย้าย เงินจะหายจากสมุดรายวัน ให้คงบัญชีเดิมไว้/);
  }
  assert.equal(byId("1").account_code, REV);
  assert.equal((await edit("2", { account_code: "1102050101.217" })).status, 200);
  for (const change of [{ amount: 9 }, { note: "x" }]) assert.equal((await edit("1", change)).status, 200);
  assert.equal((await edit("3", { account_code: D802 })).status, 200);
  settle();
  assert.equal((await edit("1", { account_code: D202 })).status, 200);
});

test("นำแถวกลับมาแล้วลงรับยังตรวจเงินที่มาหลังตัดหนี้ ; ก่อนรัน migration 1510 ตอบ 503 เฉพาะงวดที่มีไฟล์ STM", async () => {
  transfer("1", uc("010201"), 10, CANCELLED);
  transfer("2", uc("010201", { batch: "B2" }), 10);
  settle("IP");
  assert.equal((await restore("1")).status, 200);
  await booked(() => receive("1"), "1", L);
  db.migrated[1510] = false;
  const res = await receive("2");
  assert.equal(res.status, 503);
  assert.match(res.error, /202612011510_ar_settle_receipt\.sql/);
  db.files = [];
  await booked(() => receive("2"), "2", D202);
});

/* ---------- ประวัติส่งออก GL ---------- */

const record = (extra) => ({ id: "12", kind: "receipt", key: R.receipt_no, smt_batch: "2026-11-20|B1", doc_date: R.receipt_date, confirmed: false, ...extra });
const wholeBatch = () => call(RECEIPT, { action: "unreceive", scheme: "UC", transfer_date: "2026-11-20", batch: "B1", ...R, n: 2, amount: 110, reason: "ผิด" });
const changes = {
  ยกเลิกการรับ: () => unreceive("1"), ยกเลิกทั้งชุด: wholeBatch, แก้วันที่โอน: () => edit("1", { transfer_date: "2026-11-19" }),
  แก้บัญชี: () => edit("1", { account_code: REV }), แก้ยอด: () => edit("1", { amount: 9 }),
};
const twoRows = () => [transfer("1", uc("010201"), 10, R), transfer("2", uc("010401"), 100, R)];

for (const [name, run] of Object.entries(changes)) {
  test(`${name}: ใบเสร็จของชุดโอนอยู่ในประวัติส่งออก GL = 409 บอกเลขประวัติ ใบเสร็จ สถานะและขั้นตอน ไม่เปลี่ยนแถว ; void, ไฟล์ปิดส่วนต่าง และชุดอื่นไม่กัน`, async () => {
    twoRows();
    const before = structuredClone(db.transfers);
    for (const [extra, text] of [
      [{}, /\(ยังไม่ยืนยันนำเข้า\) ให้ค้นใบนี้ใน GL ก่อน ถ้าพบให้ลบหรือกลับใบใน GL .*จึงยกเลิกรายการนี้ในประวัติส่งออก GL แล้วลองใหม่/],
      [{ confirmed: true }, /\(ยืนยันนำเข้าแล้ว\) ให้ลบหรือกลับใบใน GL ก่อน แล้วให้ผู้ดูแลระบบยกเลิก/],
    ]) {
      db.exports = [record(extra)];
      log = [];
      const res = await run();
      assert.deepEqual([res.status, db.transfers], [409, before]);
      assert.match(res.error, /ชุดโอน B1 วันที่ 20 พ\.ย\. 2569 ส่งออกเข้า GL แล้ว: ประวัติ #12 ใบเสร็จ 40485\/60 วันที่ 25 พ\.ย\. 2569/);
      assert.match(res.error, text);
      assert.match(res.error, /ระบบจะตรวจเงื่อนไขอื่นอีกครั้ง ระบบมองไม่เห็นข้อมูลใน GL/);
      // ar_ledger -> ประวัติ -> แถวเงินโอน และอ่านประวัติหลังได้ lock
      const at = (s) => log.findIndex((x) => x.includes(s));
      assert.ok(log.indexOf("LOCK") < at("SET LOCAL lock_timeout = '15s'") && at("SET LOCAL lock_timeout") < at("LOCK TABLE"));
      assert.ok(at("LOCK TABLE") < at("FOR UPDATE") && at("FOR UPDATE") < at("FROM gl_receipt_export") && at("LOCK TABLE") < at("FROM gl_receipt_export"));
    }
    for (const exports of [[record({ voided: true })], [record({ kind: "diff", smt_batch: null })], [record({ smt_batch: "2026-11-20|B2" })], []]) {
      db.transfers = structuredClone(before);
      db.exports = exports;
      assert.equal((await run()).status, 200);
    }
  });

  test(`${name}: รอประวัติ GL นานเกิน = 409 ; มีการส่งออก commit ระหว่างรอ = เห็นและกัน ; ก่อนรัน migration 1530 = 503 ; ไม่เปลี่ยนแถว`, async () => {
    twoRows();
    const before = structuredClone(db.transfers);
    db.onHistoryLock = async () => { throw pgError("55P03"); };
    const busy = await run();
    assert.equal(busy.status, 409);
    assert.match(busy.error, /มีคนกำลังส่งออก/);
    db.onHistoryLock = async () => { await new Promise(setImmediate); db.exports = [record()]; };
    assert.match((await run()).error, /ประวัติ #12/);
    db.onHistoryLock = null;
    db.migrated[1530] = false;
    const old = await run();
    assert.equal(old.status, 503);
    assert.match(old.error, /202612011530_gl_receipt_export\.sql/);
    assert.deepEqual(db.transfers, before);
  });
}

test("ประวัติ GL: ชุดโอนมาจาก smt_key แม้แก้วันที่โอนไปแล้ว ; UC และ อปท. ที่ชุดตรงกันติดด้วยกัน ; ลงรับ แก้หมายเหตุ แถวรอใบเสร็จ และแถวเพิ่มเองไม่แตะประวัติ (ใช้ได้แม้ยังไม่รัน 1530)", async () => {
  transfer("1", uc("010201"), 10, { ...R, transfer_date: "2026-11-18" });
  transfer("2", lgo({ batch: "B1" }), 10, R);
  db.exports = [record()];
  for (const id of ["1", "2"]) assert.equal((await unreceive(id)).status, 409);
  db.exports = [record({ smt_batch: "2026-11-18|B1" })];
  assert.equal((await unreceive("1")).status, 200);

  db.exports = [record()];
  db.migrated[1530] = false;
  log = [];
  transfer("3", uc("010401"), 100);
  transfer("4", "x|25691120|B|r|70010201|m", 10, { ...R, source: "manual", smt_key: null, account_code: REV });
  transfer("5", uc("010201"), 10);
  assert.equal((await edit("2", { note: "x" })).status, 200);
  assert.equal((await edit("5", { amount: 5 })).status, 200);
  assert.equal((await receive("3")).status, 200);
  assert.equal((await edit("4", { amount: 5 })).status, 200);
  assert.equal((await unreceive("4")).status, 200);
  assert.ok(!log.some((s) => s.includes("gl_receipt_export") || s.includes("lock_timeout")));
});

test("ชุดโอนที่ ar-gl/receipt.ts บันทึกในประวัติส่งออก = ชุดที่ใช้กันการแก้ แม้แก้วันที่โอนแล้ว ; แถวเพิ่มเองไม่มีชุด", async () => {
  const { glReceipts, smtCheck } = await import("../ar-gl/receipt.ts");
  const batchOf = (row) => glReceipts("2026-11", { transfers: [{ ...row, account_name: null, settles_by_stm: true }], batches: [], ledger: [], manual: [], history: [], smt: smtCheck([]) })[0].smt_batch;
  for (const key of [uc("010201"), uc("010201", { batch: "0238", posting: "25690930" }), uc("010201", { posting: "bad" }), lgo()]) {
    db.transfers = [];
    const row = transfer("1", key, 10, { ...R, transfer_date: "2026-11-18" });
    db.exports = [record({ smt_batch: batchOf(row) })];
    assert.deepEqual([batchOf(row), (await unreceive("1")).status], [exportBatch(key), 409]);
  }
  assert.equal(batchOf(manual("2", R)), null);
});

test("ประวัติ GL ตรวจท้ายสุด: ติดข้ออื่นอยู่ (งวดปิด ใช้ตัดหนี้แล้ว) บอกข้อนั้นก่อน จึงไม่ต้องไปยกเลิกประวัติเปล่า", async () => {
  twoRows();
  db.exports = [record()];
  db.batches.push({ id: 1, smt_batch: "2026-11-20|B1", ...R });
  assert.match((await unreceive("1")).error, /ใช้ตัดลูกหนี้ไปแล้ว/);
  assert.match((await edit("1", { transfer_date: "2026-11-19" })).error, /ใช้ตัดลูกหนี้ไปแล้ว/);
  db.through = "2026-11";
  assert.match((await unreceive("1")).error, /ปิดแล้ว/);
});

/* ---------- ยืนยันว่ารายการถูกแทน ---------- */

const DOCS = {
  "UC ผู้ป่วยใน": { key: (o) => uc("010201", o), ref: PERIOD, gate: async () => (await loadFile(globalThis.tx, "7")).receipts[0].cancelled, batch: { stm_file_id: "7" } },
  "REP อปท.": { key: (o) => lgo(o), ref: REP, gate: async () => (await loadRep(globalThis.tx, REP)).gate.cancelled, batch: { rep_no: REP, rep_scheme: "LGO" } },
};
/** แถวเดิม (ยกเลิก คีย์หายจาก SMT) และแถวที่มาแทน */
function pair(doc = DOCS["UC ผู้ป่วยใน"], newAmount = 1000) {
  transfer("1", doc.key({ batch: "OLD" }), 1000, CANCELLED);
  transfer("2", doc.key({ batch: "NEW", posting: "25691122" }), newAmount, R);
  db.smt = [live(byId("2"))];
}
const replace = (extra) => call(REPLACE.POST, { id: "1", replacement_id: "2", reason: " rerun ", old_amount: 1000, new_amount: Number(byId("2")?.amount), ...extra });
const undo = (extra) => call(REPLACE.DELETE, { id: "1", replacement_id: "2", reason: "เลือกผิด", ...extra }, "DELETE");
const NO_LINK = [null, null, null, null, null];
const linkOf = (id) => ["replacement_id", "replaced_by", "replaced_at", "replace_reason", "replace_settle_mark"].map((k) => byId(id)[k]);
async function refuse(run, status, why) {
  const before = structuredClone(db.transfers);
  const res = await run();
  assert.deepEqual([res.status, db.transfers], [status, before]);
  assert.match(res.error, why);
}

for (const [name, doc] of Object.entries(DOCS)) {
  test(`${name}: ยืนยันแล้วเงื่อนไขตัดหนี้ไม่นับแถวเดิม ; ลงรับ/แก้แถวที่มาแทนไม่เปลี่ยนผล ; แถวที่มาแทนถูกยกเลิก = นับทั้งสองแถว นำกลับมา = ไม่นับ`, async () => {
    pair(doc);
    assert.equal(await doc.gate(), 1);
    log = [];
    assert.deepEqual(await replace(), { status: 200, id: "1" });
    assert.deepEqual([byId("1").replacement_id, byId("1").replaced_by, byId("1").replace_reason, byId("1").replace_settle_mark, !!byId("1").cancelled_at], ["2", "ผู้ดูแล", "rerun", 0, true]);
    const at = (s) => log.findIndex((x) => x.startsWith(s));
    assert.ok(at("SMT") < at("LOCK") && at("LOCK") < log.findIndex((x) => x.includes("FOR UPDATE OF t")) && log.lastIndexOf("UNLOCK") > at("UPDATE ar_transfer"));
    assert.equal(await doc.gate(), 0);
    assert.equal((await unreceive("2")).status, 200);
    assert.equal(await doc.gate(), 0);
    assert.equal((await edit("2", { amount: 999 })).status, 200);
    assert.equal(await doc.gate(), 0);
    assert.equal((await exclude("2")).status, 409); // ยังอยู่ใน SMT = เงินเข้าจริง ต้องลงรับ (ข้อ 15)
    const smt = db.smt;
    db.smt = []; // คีย์หายจาก SMT แล้วจึงไม่นำมาลงบัญชีได้
    assert.equal((await exclude("2")).status, 200);
    assert.equal(await doc.gate(), 2);
    db.smt = smt;
    assert.equal((await restore("2")).status, 200);
    assert.equal(await doc.gate(), 0);
  });

  test(`${name}: ยกเลิกการยืนยันได้ถ้ายังไม่มีชุดตัดหนี้หลังยืนยัน ; มีแล้วไม่ได้ (รวมชุดปิดส่วนต่าง) แต่เปลี่ยนแถวที่มาแทนได้ ; ชุดก่อนยืนยันหรือเอกสารอื่นไม่กัน ; ประวัติครบ`, async () => {
    pair(doc);
    db.batches.push({ id: 4, ...doc.batch });
    assert.equal((await replace()).status, 200);
    assert.equal(byId("1").replace_settle_mark, 4);
    db.batches.push({ id: 5, rep_no: "690100099", rep_scheme: "LGO" }, { id: 6, rep_no: REP, rep_scheme: "BKK" });
    assert.equal((await undo()).status, 200);
    assert.deepEqual([linkOf("1"), await doc.gate()], [NO_LINK, 1]);
    assert.equal((await replace()).status, 200);
    db.batches.push({ id: 8, ...doc.batch });
    await refuse(undo, 409, new RegExp(`ชุดตัดหนี้ #8 ของ ${doc.ref} .*ให้เปลี่ยนเป็นรายการที่ถูกต้อง.*แจ้งหัวหน้าการเงินและทีมพัฒนา`));
    transfer("3", doc.key({ batch: "NEW2", posting: "25691123" }), 1000);
    db.smt.push(live(byId("3")));
    assert.equal((await replace({ replacement_id: "3", new_amount: 1000, reason: "เลือกผิดแถว" })).status, 200);
    assert.deepEqual([byId("1").replacement_id, byId("1").replace_settle_mark, await doc.gate()], ["3", 6, 0]);
    await refuse(() => undo({ replacement_id: "3" }), 409, /ชุดตัดหนี้ #8/);
    assert.deepEqual(byId("1").replace_history.map((h) => [h.replacement_id, h.replace_reason, h.cleared_by, h.clear_reason]),
      [["2", "rerun", "ผู้ดูแล", "เลือกผิด"], ["2", "rerun", "ผู้ดูแล", "เปลี่ยนรายการที่มาแทน: เลือกผิดแถว"]]);
    // แถว 2 ว่างแล้ว จึงใช้แทนแถวอื่นที่ถูกต้องได้
    transfer("4", doc.key({ batch: "OLD2" }), 1000, { ...CANCELLED, created_at: 0 });
    assert.equal((await replace({ id: "4" })).status, 200);
  });

  test(`${name}: คีย์เดิมกลับมาใน SMT (ทุกสถานะ) ตอนดึง หรือตอนนำกลับทั้งที่นำกลับได้และไม่ได้ = ล้างการยืนยัน เก็บประวัติ กันการตัดหนี้ และบอกผู้ใช้ แม้ตัดหนี้ไปแล้ว`, async () => {
    for (const [run, extra, why, gate] of [
      [importSmt, { pmntStts: "W" }, "พบรายการเดิมใน SMT อีกครั้งตอนดึงจาก SMT", 1],
      [() => restore("1"), { pmntStts: "W" }, "พบรายการเดิมใน SMT อีกครั้งตอนนำรายการกลับมา", 1],
      [() => restore("1"), { total: 0 }, "พบรายการเดิมใน SMT อีกครั้งตอนนำรายการกลับมา", 1],
      [() => restore("1"), {}, "พบรายการเดิมใน SMT อีกครั้งตอนนำรายการกลับมา", 0],
    ]) {
      Object.assign(db, { transfers: [], batches: [] });
      pair(doc);
      assert.equal((await replace()).status, 200);
      db.batches.push({ id: 9, ...doc.batch });
      await refuse(() => restore("1"), 409, /ไม่พบรายการเดิมใน SMT/); // คีย์ยังหาย การยืนยันคงอยู่
      assert.deepEqual((await importSmt()).cleared, []);
      assert.equal(byId("1").replacement_id, "2");
      db.smt.push(live(byId("1"), extra));
      const res = await run();
      assert.deepEqual([linkOf("1"), byId("1").replace_history.map((h) => [h.replacement_id, h.clear_reason])], [NO_LINK, [["2", why]]]);
      assert.ok(byId("1").smt_seen_at);
      if (run === importSmt) assert.deepEqual([res.status, res.cleared], [200, [{ id: "1", ref_doc_no: doc.ref, fund_name: byId("1").fund_name }]]);
      else if (gate) assert.deepEqual([res.status, /ล้างการยืนยันว่ารายการนี้ถูกแทนแล้ว รายการนี้จึงกลับมากันการตัดหนี้/.test(res.error)], [409, true]);
      else assert.deepEqual([res.status, res.cleared, byId("1").cancelled_at], [200, true, null]);
      assert.equal(await doc.gate(), gate);
    }
  });
}

test("ยืนยัน: ทุกเงื่อนไขในฐานตรวจแยกกัน ไม่ถาม SMT ไม่เขียน", async () => {
  for (const [change, why, extra] of [
    [() => Object.assign(byId("1"), { cancelled_at: null }), /ต้องเป็นรายการ SMT ที่เลือกไม่นำมาลงบัญชี/],
    [() => Object.assign(byId("1"), { smt_key: null, source: "manual" }), /ต้องเป็นรายการ SMT ที่เลือกไม่นำมาลงบัญชี/],
    [() => {}, /ต้องเป็นรายการ SMT อื่น/, { replacement_id: "1" }],
    [() => {}, /ต้องเป็นรายการ SMT อื่น/, { replacement_id: "99", new_amount: 1000 }],
    [() => Object.assign(byId("2"), { smt_key: null, source: "manual" }), /ต้องเป็นรายการ SMT อื่น/],
    [() => Object.assign(byId("2"), CANCELLED), /ถูกเลือกไม่นำมาลงบัญชี/],
    [() => transfer("3", uc("010201", { batch: "Z" }), 1, { ...CANCELLED, replacement_id: "2", replaced_by: "ก", replaced_at: "t", replace_reason: "r", replace_settle_mark: 0 }), /มาแทนรายการอื่นแล้ว/],
    [() => Object.assign(byId("2"), { ref_doc_no: "6910_IP_02" }), /เลขที่เอกสาร/],
    [() => Object.assign(byId("2"), { fund_key: "UC|x|010401" }), /กองทุนเดียวกับ/],
    [() => Object.assign(byId("2"), { smt_key: byId("2").smt_key.replace("UC", "LGO") }), /แหล่งเงิน/],
    [() => Object.assign(byId("1"), { ref_doc_no: null }) && Object.assign(byId("2"), { ref_doc_no: null }), /เลขที่เอกสาร/],
    [() => (byId("2").created_at = byId("1").created_at), /ไม่ได้ถูกนำเข้าหลังครั้งสุดท้ายที่ระบบพบรายการเดิม.*ให้หัวหน้าการเงินและทีมพัฒนาตรวจ/],
    [() => {}, /ยอดเปลี่ยนจากที่แสดง/, { old_amount: 999 }],
    [() => {}, /ยอดเปลี่ยนจากที่แสดง/, { new_amount: 999 }],
  ]) {
    db.transfers = [];
    pair();
    change();
    log = [];
    await refuse(() => replace(extra), 409, why);
    assert.ok(!log.some((s) => s.startsWith("SMT") || s === "LOCK"));
  }
});

test("ยืนยัน: ทุกเงื่อนไขของ SMT ตรวจแยกกัน ; ว่างหรือดึงไม่ได้ไม่ใช่หลักฐาน ; คีย์เดิมอยู่ในสถานะใดก็ไม่ได้ ; ไม่ขอ lock ไม่เขียน", async () => {
  const two = () => live(byId("2"));
  for (const [smt, why] of [
    [() => [], /SMT ไม่ส่งรายการใดมา/], [() => [two(), live(byId("1"))], /ยังพบรายการเดิมใน SMT/], [() => [two(), live(byId("1"), { pmntStts: "W", total: 0 })], /ยังพบรายการเดิมใน SMT/],
    [() => [live(byId("2"), { batchNo: "other" })], /เพียงรายการเดียว/], [() => [two(), two()], /เพียงรายการเดียว/], [() => [live(byId("2"), { pmntStts: "W" })], /สถานะโอนแล้ว/],
    [() => [live(byId("2"), { total: 999 })], /ยอดของรายการที่มาแทนไม่ตรงกับ SMT/],
  ]) {
    db.transfers = [];
    pair();
    db.smt = smt();
    log = [];
    await refuse(() => replace(), 409, why);
    assert.ok(!log.includes("LOCK"));
  }
  db.transfers = [];
  pair();
  Object.assign(byId("2"), { amount: "900.00" }); // การเงินแก้ยอดจนไม่ตรง SMT
  await refuse(() => replace(), 409, /ยอดของรายการที่มาแทนไม่ตรงกับ SMT/);
  const calls = [];
  globalThis.fetchSmt = async (...a) => { calls.push(a); throw new Error("SMT ตอบ HTTP 503"); };
  await refuse(() => replace(), 502, /ยังไม่ได้ยืนยัน: ดึงข้อมูล SMT ไม่สำเร็จ: SMT ตอบ HTTP 503/);
  assert.deepEqual(calls.map(([fy, , src_, complete]) => [fy, src_, complete]), [[2570, "UC", true]]); // ต้องขอแบบครบทุกแถว
});

test("ยืนยัน: แทนข้ามปีงบได้แต่ต้องดึงทั้งสองปีงบและไม่ว่าง ; ยอดต่างกันได้เมื่อ admin ส่งยอดที่เห็นทั้งคู่", async () => {
  transfer("1", uc("010201", { batch: "OLD", posting: "25690930" }), 1000, CANCELLED);
  transfer("2", uc("010201", { batch: "NEW", posting: "25691002" }), 900);
  db.smt = [live(byId("2"))];
  await refuse(() => replace(), 409, /SMT ไม่ส่งรายการใดมา/);
  db.smt.push(live(byId("1"), { batchNo: "อื่น" }));
  log = [];
  assert.equal((await replace()).status, 200);
  assert.deepEqual(log.filter((s) => s.startsWith("SMT")), ["SMT UC 2569", "SMT UC 2570"]);
});

test("ยืนยัน: แถวใดเปลี่ยน หรือมีคนดึงแล้วพบคีย์เดิมระหว่างรอ SMT = 409 ไม่เขียน ; ยืนยันพร้อมกันได้คนเดียว ; แถวเดียวแทนสองแถวไม่ได้ ; ไม่มีทางวนกลับ", async () => {
  const fetchSmt = globalThis.fetchSmt;
  for (const change of [
    () => (byId("1").cancelled_at = "c9"), () => (byId("1").smt_amount = "1.00"), () => (byId("2").amount = "1.00"), () => Object.assign(byId("2"), CANCELLED),
    () => (byId("1").smt_seen_at = 999), () => (byId("1").smt_key = "x"),
  ]) {
    db.transfers = [];
    pair();
    let after;
    globalThis.fetchSmt = async (...a) => { const rows = await fetchSmt(...a); change(); after = structuredClone(db.transfers); return rows; };
    const res = await replace();
    assert.deepEqual([res.status, db.transfers], [409, after], String(change));
    assert.match(res.error, /เปลี่ยนไปหรือมีคนดึงจาก SMT/);
  }
  globalThis.fetchSmt = fetchSmt;
  db.transfers = [];
  pair();
  transfer("3", uc("010201", { batch: "OLD2" }), 1000, { ...CANCELLED, created_at: 0 });
  const same = await Promise.all([replace(), replace()]);
  assert.deepEqual(same.map((r) => r.status).sort(), [200, 409]);
  await refuse(() => replace({ id: "3" }), 409, /มาแทนรายการอื่นแล้ว/);
  Object.assign(byId("2"), CANCELLED);
  await refuse(() => call(REPLACE.POST, { id: "2", replacement_id: "1", reason: "x", old_amount: 1000, new_amount: 1000 }), 409, /ถูกเลือกไม่นำมาลงบัญชี/);
  // สองแถวแย่งแถวที่มาแทนเดียวกันพร้อมกัน
  db.transfers = [];
  pair();
  transfer("3", uc("010201", { batch: "OLD2" }), 1000, { ...CANCELLED, created_at: 0 });
  const race = await Promise.all([replace(), replace({ id: "3" })]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
});

test("ยืนยันกับการดึง/นำกลับที่พบคีย์เดิมพร้อมกันทั้งสองลำดับ: ไม่เหลือการยืนยันที่ใช้ผล SMT เก่า", async () => {
  for (const other of [() => importSmt(), () => restore("1")])
    for (const first of ["replace", "other"]) {
      db.transfers = [];
      pair();
      const stale = db.smt, fresh = [...db.smt, live(byId("1"), { pmntStts: "W" })];
      const fetchSmt = globalThis.fetchSmt;
      const gates = {};
      // คำขอยืนยันได้ผลเก่า (complete = true) อีกคำขอได้ผลใหม่ ; แต่ละคำขอรอจนสั่งให้ทำต่อ
      globalThis.fetchSmt = async (fy, today, src_, complete) => {
        const who = complete ? "replace" : "other";
        await new Promise((go) => (gates[who] = [...(gates[who] ?? []), go]));
        return (complete ? stale : fresh).filter((r) => r.budgetSource === src_);
      };
      const runs = { replace: replace(), other: other() };
      while (!gates.replace?.length || !gates.other?.length) await new Promise(setImmediate);
      for (let i = 0; i < 5; i++) await new Promise(setImmediate);
      const second = first === "replace" ? "other" : "replace";
      gates[first].forEach((go) => go());
      const a = await runs[first];
      gates[second].forEach((go) => go());
      await runs[second];
      globalThis.fetchSmt = fetchSmt;
      assert.equal(a.status, first === "replace" || other.toString().includes("import") ? 200 : 409);
      assert.deepEqual(linkOf("1"), NO_LINK, `${first} ${other}`);
      assert.equal(byId("1").replace_history.length, first === "replace" ? 1 : 0);
      assert.equal(await DOCS["UC ผู้ป่วยใน"].gate(), 1);
    }
});

test("แทนต่อกันหลายครั้ง (A→B→C): นับเฉพาะเมื่อแถวสุดท้ายไม่ได้ใช้", async () => {
  const { gate } = DOCS["UC ผู้ป่วยใน"];
  pair();
  assert.equal((await replace()).status, 200);
  Object.assign(byId("2"), { ...CANCELLED, receipt_no: null, receipt_date: null });
  assert.equal(await gate(), 2);
  transfer("3", uc("010201", { batch: "NEW2", posting: "25691124" }), 1000);
  db.smt = [live(byId("3"))];
  assert.equal((await replace({ id: "2", replacement_id: "3" })).status, 200);
  assert.equal(await gate(), 0);
  Object.assign(byId("3"), CANCELLED);
  assert.equal(await gate(), 3);
});

test("ยืนยันได้เฉพาะแถวที่นำเข้าหลังพบรายการเดิมครั้งสุดท้าย: มีอยู่ก่อนหรือนำเข้าพร้อมกัน = ไม่ให้ยืนยัน ไม่ถาม SMT ; GET คืนเฉพาะแถวที่ยืนยันได้", async () => {
  const pick = async () => (await (await REPLACE.GET({ nextUrl: new URL("http://x?id=1") })).json()).map((r) => r.id);
  const why = /ไม่ได้ถูกนำเข้าหลังครั้งสุดท้ายที่ระบบพบรายการเดิม .*เงินอีกก้อน.*SMT อาจแสดงทั้งสองรายการชั่วคราว ให้หัวหน้าการเงินและทีมพัฒนาตรวจก่อน.*ห้ามตัดหนี้เอกสารนี้/;
  for (const [old, seen, rep, ok] of [
    [10, null, 9, false], [10, null, 10, false], [10, null, 11, true],
    [10, 20, 19, false], [10, 20, 20, false], [10, 20, 21, true],
  ]) {
    db.transfers = [];
    pair();
    Object.assign(byId("1"), { created_at: old, smt_seen_at: seen });
    byId("2").created_at = rep;
    assert.deepEqual(await pick(), ok ? ["2"] : []);
    log = [];
    if (ok) assert.equal((await replace()).status, 200);
    else {
      await refuse(() => replace(), 409, why);
      assert.ok(!log.some((s) => s.startsWith("SMT") || s === "LOCK"));
    }
  }
});

test("ตรวจเวลาซ้ำใต้ lock ; เปลี่ยนแถวที่มาแทนหลังตัดหนี้ และแทนต่อ (A→B→C) ใช้กติกาเดียวกัน ; ดึงแล้วพบรายการเดิมหลังนำเข้าแถวใหม่ ยืนยันแถวนั้นไม่ได้อีกแม้รายการเดิมหายไปแล้ว", async () => {
  const why = /ไม่ได้ถูกนำเข้าหลังครั้งสุดท้ายที่ระบบพบรายการเดิม/;
  pair();
  const fetchSmt = globalThis.fetchSmt;
  globalThis.fetchSmt = async (...a) => { const rows = await fetchSmt(...a); byId("1").created_at = 999; return rows; };
  await replace().then((r) => assert.deepEqual([r.status, /เปลี่ยนไป/.test(r.error)], [409, true]));
  globalThis.fetchSmt = fetchSmt;

  db.transfers = [];
  transfer("3", uc("010201", { batch: "BEFORE" }), 1000, R); // มีอยู่คู่กับรายการเดิม
  pair();
  db.smt.push(live(byId("3")));
  assert.equal((await replace()).status, 200);
  db.batches.push({ id: 8, stm_file_id: "7" });
  await refuse(() => replace({ replacement_id: "3", new_amount: 1000 }), 409, why);

  Object.assign(byId("2"), { ...CANCELLED, receipt_no: null, receipt_date: null });
  transfer("4", uc("010201", { batch: "OLDER" }), 1000, { created_at: byId("2").created_at });
  transfer("5", uc("010201", { batch: "C" }), 1000);
  db.smt = [live(byId("4")), live(byId("5"))];
  await refuse(() => replace({ id: "2", replacement_id: "4", new_amount: 1000 }), 409, why);
  assert.equal((await replace({ id: "2", replacement_id: "5", new_amount: 1000 })).status, 200);

  db.transfers = [];
  pair();
  db.smt.push(live(byId("1")));
  assert.equal((await importSmt()).status, 200);
  db.smt = [live(byId("2"))];
  await refuse(() => replace(), 409, why);
});

test("ยกเลิกการยืนยัน: แถวที่มาแทนไม่ตรงกับที่แสดง หรือยกเลิกไปแล้ว = 409 ; ยกเลิกพร้อมกับตัดหนี้ทั้งสองลำดับ ; รายการอื่นที่ไม่มีเงื่อนไขตัดหนี้ยกเลิกได้", async () => {
  for (const first of ["undo", "settle"]) {
    Object.assign(db, { transfers: [], batches: [] });
    pair();
    await replace();
    await refuse(() => undo({ replacement_id: "9" }), 409, /การยืนยันเปลี่ยนไปแล้ว/);
    const cut = () => globalThis.locked(async (tx) => { await tx("SELECT 1"); if ((await loadFile(tx, "7")).receipts[0].cancelled === 0) db.batches.push({ id: 9, stm_file_id: "7" }); });
    log = [];
    const a = first === "undo" ? undo() : cut();
    while (!log.includes("LOCK")) await new Promise(setImmediate);
    const [x, y] = await Promise.all([a, first === "undo" ? cut() : undo()]);
    assert.deepEqual([(first === "undo" ? x : y).status, db.batches.length], first === "undo" ? [200, 0] : [409, 1]);
  }
  Object.assign(db, { transfers: [], batches: [{ id: 99, stm_file_id: "7" }] });
  pair({ key: (o) => uc("010201", { ...o, ref: "OP REFER 1" }) });
  assert.equal((await replace()).status, 200);
  db.batches.push({ id: 100, stm_file_id: "7" });
  assert.equal((await undo()).status, 200);
  await refuse(undo, 409, /การยืนยันเปลี่ยนไปแล้ว/);
});

test("สิทธิและ body: ไม่ login 401, ไม่ใช่ admin 403 ทุก method ไม่แตะฐาน ; body ผิด 400 ; GET คืนเฉพาะรายการที่เลือกได้", async () => {
  pair();
  transfer("3", uc("010401"), 5);
  transfer("4", uc("010201", { batch: "C" }), 5, CANCELLED);
  const get = async (id = "1") => {
    const res = await REPLACE.GET({ nextUrl: new URL(`http://x?id=${id}`) });
    return { status: res.status, body: await res.json() };
  };
  assert.deepEqual((await get()).body.map((r) => [r.id, r.amount, r.smt_amount]), [["2", 1000, 1000]]);
  assert.equal((await get("x")).status, 400);
  for (const [user, status] of [[null, 401], [{ user: { name: "ก", role: "user" } }, 403], [{ user: { name: "ก" } }, 403]]) {
    globalThis.session = user;
    log = [];
    for (const run of [replace, undo, get]) assert.equal((await run()).status, status);
    assert.deepEqual(log, []);
  }
  globalThis.session = { user: { name: "ผู้ดูแล", role: "admin" } };
  for (const bad of [{ reason: " " }, { reason: "x".repeat(501) }, { id: "x" }, { replacement_id: 2 }, { old_amount: "1000" }, { new_amount: undefined }]) {
    log = [];
    assert.equal((await replace(bad)).status, 400, JSON.stringify(bad));
    assert.deepEqual(log, []);
  }
  for (const bad of [{ reason: "" }, { id: null }, { replacement_id: undefined }]) assert.equal((await undo(bad)).status, 400);
});

test("ก่อนรัน migration 1600: ยืนยัน/ยกเลิก/ดูรายการตอบ 503 บอกชื่อไฟล์ ; ดึง นำกลับ และเงื่อนไขตัดหนี้ใช้ได้ตามเดิม", async () => {
  pair();
  db.migrated[1600] = false;
  for (const run of [replace, undo]) await refuse(() => run(), 503, /202612011600_ar_transfer_replacement\.sql/);
  assert.equal((await REPLACE.GET({ nextUrl: new URL("http://x?id=1") })).status, 503);
  assert.equal(await DOCS["UC ผู้ป่วยใน"].gate(), 1);
  db.smt.push(live(byId("1")));
  assert.deepEqual([(await importSmt()).cleared, (await restore("1")).status], [[], 200]);
  assert.equal(byId("1").smt_seen_at, null);
});
