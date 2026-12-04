// รัน: node --test src/app/api/fund/ar-transfer/lock.test.mjs
// เรียก route จริงของการลงรับ/ยกเลิก/แก้ กับ tx จำลอง ตรวจว่าเงินโอนที่ใช้ตัดหนี้แล้วแก้ไม่ได้ (ไม่ต่อฐานข้อมูล)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import ts from "typescript";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub('export const auth = async () => ({ user: { name: "การเงิน" } });'),
  "@/lib/db": stub("export const insightQuery = (...a) => globalThis.fakeTx(...a); export const escapeLike = null, insightTransaction = null, hisQuery = null;"),
  "@/lib/xlsx": stub("export const xlsxResponse = null;"),
  "../ar-sync/sync": stub('export const locked = async (fn) => { globalThis.log.push(["LOCK"]); return fn(globalThis.fakeTx); };'),
};
STUBS["../../ar-sync/sync"] = STUBS["../ar-sync/sync"];
// ห้ามยิง SMT จริง
STUBS["./smt"] = STUBS["../smt"] = stub('export const SMT_SOURCES = ["UC", "LGO"]; export const fetchSmt = (...a) => globalThis.fetchSmt(...a); export const smtErrorText = (e) => `ดึงข้อมูล SMT ไม่สำเร็จ: ${e.message}`;');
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
  // node อ่าน parameter property ของ class ใน route ไม่ได้ จึงแปลงด้วย typescript
  load(url, ctx, next) {
    if (!url.endsWith(".ts")) return next(url, ctx);
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext };
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions }).outputText };
  },
});
const { POST } = await import("./receipt/route.ts");
const { PATCH, POST: ADD } = await import("./route.ts");
const { POST: IMPORT } = await import("./import/route.ts");
const { POST: CASH } = await import("../ar-ledger/receipt/route.ts");
const { POST: SETTLE } = await import("../ar-settle/route.ts");
const { loadAccounts, loadRows } = await import("./data.ts");

const UC = { id: "1", smt_key: "UC|25691127|3384Y|6908_IP_02|69010402|1102050101.222", ref_doc_no: "6908_IP_02", transfer_date: "2026-11-27", account_code: "1102050101.202", amount: "100.00", smt_amount: "100.00", receipt_no: null, receipt_date: "2026-11-28", edited: false, updated_by: null };
const LGO = { ...UC, smt_key: "LGO|25691127|3477|690100077|68086001|1102050102.801/802", ref_doc_no: "690100077", account_code: "1102050102.802" };
/** แถว SMT ของ smt_key (refDocNo ในเทสต์ไม่มี "|") */
const smtOf = (key, extra) => {
  const [budgetSource, postingDate, batchNo, refDocNo, mouGrpCode, mophId] = key.split("|");
  return { budgetSource, postingDate, batchNo, refDocNo, mouGrpCode, mophId, total: 100, pmntStts: "P", ...extra };
};
let db;
beforeEach(() => {
  db = {
    row: UC, batches: [], rows: [], pending: null, through: null, capitation: {}, smt: [smtOf(UC.smt_key), smtOf(LGO.smt_key)],
    maps: [{ fund_key: "UC|1102050101.222|010402", side: "IP", account_code: "1102050101.202", ignore: false }],
  };
  globalThis.log = [];
  globalThis.fetchSmt = async (...a) => (globalThis.log.push(["SMT", a]), db.smt.filter((r) => r.budgetSource === a[2]));
  globalThis.fakeTx = async (sql, params = []) => {
    globalThis.log.push([sql, params]);
    if (sql.includes("FROM ar_settle_batch")) {
      assert.match(sql, /to_jsonb\(b\)->>'smt_batch' = \$1::text OR \(b\.rep_no = \$2::text AND b\.rep_scheme = \$3::text\)/);
      const [batch, rep, scheme] = params;
      return db.batches.filter((b) => (batch !== null && b.smt_batch === batch) || (rep !== null && b.rep_no === rep && b.rep_scheme === scheme));
    }
    if (sql.includes("ar_period_close")) return [{ through: db.through }];
    // ชุดตัดเหมาจ่ายของ capLateAccounts ($1 บัญชี, $2 ต้นปีงบ, $3 วันที่ใบเสร็จ, $4 ส่วนต่าง)
    if (sql.includes("clear_short_code = $4")) return (db.cuts ?? []).filter((c) => params[0].includes(c.clear_code) && c.clear_short_code === params[3] && c.month >= params[1] && c.month <= params[2]);
    // เงินเหมาจ่ายที่ยังถอนได้ { บัญชี: { เดือนที่มีชุด: ยอด } } ; คำนวณจริงใน ar-capitation/route.test.mjs
    if (sql.includes("ar_capitation_batch")) {
      const [codes, date, fyStart] = params, end = `${+fyStart.slice(0, 4) + 1}${fyStart.slice(4, 7)}`;
      return codes.flatMap((account_code) => Object.entries(db.capitation[account_code] ?? {})
        .filter(([month]) => month >= date.slice(0, 7) && month < end).map(([month, left]) => ({ account_code, month, received: String(1000 + left), used: "1000" })));
    }
    if (sql.includes("FROM ar_account")) return [{ code: "1102050101.202", name: "", stm: true }];
    if (sql.includes("FROM ar_transfer_fund_map")) return db.maps;
    if (db.pending && /receipt_date IS NULL (ORDER BY id )?FOR UPDATE$/.test(sql)) return db.pending;
    if (sql.startsWith("INSERT INTO ar_transfer ")) return [{ id: "9" }];
    // ใบเสร็จหนึ่งใบของชุดโอน (RECEIVED_BATCH_SQL)
    if (sql.includes("IS NOT DISTINCT FROM")) {
      assert.match(sql, /source = 'smt' AND transfer_date = \$1 AND split_part\(smt_key, '\|', 3\) = \$2 AND split_part\(smt_key, '\|', 1\) = \$3\s+AND receipt_no IS NOT DISTINCT FROM \$4::text AND receipt_date = \$5 AND cancelled_at IS NULL ORDER BY id FOR UPDATE$/);
      return db.rows.filter((r) => {
        const [scheme, , batch] = r.smt_key.split("|");
        return [r.transfer_date, batch, scheme, r.receipt_no, r.receipt_date].every((v, i) => v === params[i]);
      });
    }
    return /^SELECT[\s\S]*FROM ar_transfer/.test(sql) ? [db.row] : [];
  };
});

const req = (body) => new Request("http://x", { method: "POST", body: JSON.stringify(body) });
/** ค่าที่ฟอร์มโหลดจากแถว */
const loaded = (r = db.row) => ({ transfer_date: r.transfer_date, account_code: r.account_code, amount: Number(r.amount), note: r.note ?? null, receipt_no: r.receipt_no, receipt_date: r.receipt_date });
const edit = (extra) => PATCH(req({ id: 1, action: "edit", transfer_date: "2026-11-27", account_code: db.row.account_code, amount: 100, note: null, original: loaded(), ...extra }));
const ways = {
  ยกเลิกการรับ: () => POST(req({ action: "unreceive", id: 1, reason: "ผิด" })),
  แก้ยอด: () => edit({ amount: 90 }),
  แก้บัญชี: () => edit({ account_code: "4301020105.228" }),
  แก้วันที่โอน: () => edit({ transfer_date: "2026-11-26" }),
};
const writes = () => globalThis.log.filter(([sql]) => sql.startsWith("UPDATE")).length;
const used = { receipt_no: "40485/60", receipt_date: "2026-11-28" };
const ucBatch = { ...used, smt_batch: "2026-11-27|3384Y" };
const repBatch = { ...used, rep_no: "690100077", rep_scheme: "LGO" };

for (const [name, run] of Object.entries(ways)) {
  test(`${name}: ชุดโอน UC หรือ REP ที่ตัดหนี้แล้วตอบ 409 ไม่เขียน ตรวจภายใต้ lock ; ยังไม่ตัดหรือคนละชุด/scheme ทำได้`, async () => {
    for (const [row, batch, text] of [[UC, ucBatch, "ชุดโอนวันที่ 27 พ.ย. 2569 ใช้ตัดลูกหนี้ไปแล้ว"], [LGO, repBatch, "เงินโอนของ REP 690100077 ใช้ตัดลูกหนี้ไปแล้ว"]]) {
      Object.assign(db, { row, batches: [batch] });
      globalThis.log = [];
      const res = await run();
      assert.equal(res.status, 409);
      const { error } = await res.json();
      assert.ok(error.includes(text) && error.includes("40485/60") && error.includes("28 พ.ย. 2569"), error);
      assert.equal(writes(), 0);
      const at = (s) => globalThis.log.findIndex(([sql]) => sql.includes(s));
      assert.ok(at("LOCK") < at("FOR UPDATE") && at("FOR UPDATE") < at("FROM ar_settle_batch"));
    }
    for (const [row, batches] of [[UC, []], [UC, [{ ...ucBatch, smt_batch: "2026-11-27|9999" }, repBatch]], [LGO, [ucBatch, { ...repBatch, rep_scheme: "BKK" }]]]) {
      Object.assign(db, { row, batches });
      globalThis.log = [];
      assert.equal((await run()).status, 200);
      assert.equal(writes(), 1);
    }
  });
}

test("แถวที่ตัดแล้วแก้หมายเหตุอย่างเดียวได้ ; แถวรอออกใบเสร็จของชุดที่ตัดแล้วแก้วันที่โอนไม่ได้ แต่แก้ยอดได้", async () => {
  db.batches = [ucBatch];
  assert.equal((await edit({ note: "x" })).status, 200);
  db.row = { ...UC, receipt_date: null };
  assert.equal((await edit({ amount: 90 })).status, 200);
  assert.equal((await edit({ transfer_date: "2026-11-26" })).status, 409);
});

test("แก้วันที่โอนเข้าชุดที่ใช้ตัดแล้วไม่ได้ทั้งแถวรับแล้วและรอออกใบเสร็จ ตรวจคีย์เดิมและคีย์ใหม่ใน lock เดียว ; ปลายทางคนละ batch ทำได้", async () => {
  for (const receipt_date of ["2026-11-28", null]) {
    db.row = { ...UC, transfer_date: "2026-11-26", receipt_date };
    db.batches = [ucBatch];
    globalThis.log = [];
    const res = await edit({ transfer_date: "2026-11-27" });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /ชุดโอนวันที่ 27 พ\.ย\. 2569 ใช้ตัดลูกหนี้ไปแล้ว/);
    assert.equal(writes(), 0);
    assert.equal(globalThis.log.filter(([sql]) => sql === "LOCK").length, 1);
    assert.deepEqual(globalThis.log.filter(([sql]) => sql.includes("FROM ar_settle_batch")).map(([, p]) => p[0]), ["2026-11-26|3384Y", "2026-11-27|3384Y"]);
    db.batches = [{ ...ucBatch, smt_batch: "2026-11-27|9999" }];
    assert.equal((await edit({ transfer_date: "2026-11-27" })).status, 200);
  }
});

test("loadAccounts: ชื่อจาก SMT ใช้กับบัญชีใน fund_key เท่านั้น ไม่ใช่บัญชีอื่นที่จับคู่ไว้", async () => {
  const f = (fund_key, smt_account_name, account_code) => ({ fund_key, smt_account_name, account_code });
  const out = await loadAccounts([f("UC|4301020105.217|160301", "P&P เหมาจ่าย", "4301020105.223"), f("UC|4301020105.228|010406", "รายได้อื่น", "4301020105.243"), f("UC|4301020105.223|160399", "PP fee schedule", null)]);
  const name = (code) => out.find((a) => a.code === code).name;
  assert.deepEqual(["4301020105.217", "4301020105.223", "4301020105.243"].map(name), ["P&P เหมาจ่าย", "PP fee schedule", ""]);
});

test("ลงรับแถวที่ค้างในชุด UC ที่ตัดแล้ว: ต้องใช้ใบเสร็จเดิม ; ยังไม่ตัดใช้ใบไหนก็ได้ ; REP อปท. รับคนละใบได้", async () => {
  const receive = (extra) => POST(req({ action: "receive", transfer_date: "2026-11-27", batch: "3384Y", n: 1, amount: 100, ...used, ...extra }));
  db.row = { ...UC, receipt_date: null };
  db.batches = [ucBatch];
  for (const other of [{ receipt_no: "40485/61" }, { receipt_date: "2026-11-29" }]) {
    const res = await receive(other);
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /ต้องลงรับด้วยใบเสร็จเดิม \(ใบเสร็จ 40485\/60 วันที่ 28 พ\.ย\. 2569\)/);
  }
  assert.equal(writes(), 0);
  assert.equal((await receive()).status, 200);
  db.batches = [];
  assert.equal((await receive({ receipt_no: "40485/61" })).status, 200);
  Object.assign(db, { row: { ...LGO, receipt_date: null }, batches: [repBatch] });
  assert.equal((await receive({ receipt_no: "40485/61" })).status, 200);
});

/* ---------- ยกเลิกการรับทั้งชุด ---------- */

const received = (id, extra) => ({ ...UC, id, receipt_no: "40485/60", ...extra });
const whole = { scheme: "UC", transfer_date: "2026-11-27", batch: "3384Y", receipt_no: "40485/60", receipt_date: "2026-11-28", n: 2, amount: 150.1 };
const unreceive = (extra) => POST(req({ action: "unreceive", ...whole, reason: " วันที่ผิด ", ...extra }));
const updates = () => globalThis.log.filter(([sql]) => sql.startsWith("UPDATE"));
const otherRows = [
  received("3", { receipt_no: "40485/61" }), received("4", { receipt_no: null }), received("5", { receipt_date: "2026-11-29" }), received("6", { transfer_date: "2026-11-26" }),
  received("7", { smt_key: UC.smt_key.replace("3384Y", "0233") }), received("8", { smt_key: LGO.smt_key.replace("3477", "3384Y") }),
];

test("ยกเลิกการรับทั้งชุด: เฉพาะแถวของใบเสร็จและแหล่งเงินนั้น บันทึกผู้ยกเลิก/เหตุผลทุกแถวในคำสั่งเดียว ภายใต้ lock ; ใบที่ไม่มีเลขที่ยกเลิกแยกได้", async () => {
  db.rows = [received("1"), received("2", { amount: "50.10" }), ...otherRows];
  const res = await unreceive();
  assert.deepEqual([res.status, await res.json()], [200, { n: 2 }]);
  const [[sql, params], ...more] = updates();
  assert.deepEqual([params, more], [[["1", "2"], "การเงิน", "วันที่ผิด"], []]);
  assert.match(sql, /receipt_no = NULL, receipt_date = NULL, received_by = NULL, received_at = NULL,\s+unreceived_by = \$2, unreceived_at = now\(\), unreceive_reason = \$3\s+WHERE id = ANY\(\$1::bigint\[\]\)/);
  assert.doesNotMatch(sql, /account_code/);
  const at = (s) => globalThis.log.findIndex(([x]) => x.includes(s));
  assert.ok(at("LOCK") < at("FOR UPDATE") && at("FOR UPDATE") < at("FROM ar_settle_batch") && at("FROM ar_settle_batch") < at("UPDATE ar_transfer"));
  for (const [extra, id] of [[{ receipt_no: null }, "4"], [{ scheme: "LGO" }, "8"]]) {
    globalThis.log = [];
    assert.deepEqual(await (await unreceive({ n: 1, amount: 100, ...extra })).json(), { n: 1 });
    assert.deepEqual(updates().map(([, p]) => p[0]), [[id]]);
  }
});

test("ยกเลิกการรับทั้งชุด: แถวเดียวที่ใช้ตัดหนี้/เหมาจ่ายแล้ว หรืองวดปิด กันทั้งชุด (409 ไม่เขียน)", async () => {
  const lgo = (id, rep) => received(id, { smt_key: LGO.smt_key.replace("690100077", rep), ref_doc_no: rep });
  const lgoBody = { scheme: "LGO", batch: "3477", amount: 200 };
  for (const [state, extra, text] of [
    [{ rows: [lgo("1", "690100078"), lgo("2", "690100077")], batches: [repBatch] }, lgoBody, /ไม่มีรายการใดเปลี่ยน: เงินโอนของ REP 690100077 ใช้ตัดลูกหนี้ไปแล้ว/],
    [{ batches: [ucBatch] }, {}, /ชุดโอนวันที่ 27 พ\.ย\. 2569 ใช้ตัดลูกหนี้ไปแล้ว/],
    [{ rows: [received("1"), received("2", { account_code: "4301020105.214", amount: "50.10" })], capitation: { "4301020105.214": { "2026-11": 50 } } }, {}, /ไม่มีรายการใดเปลี่ยน: เงินของบัญชี 4301020105\.214 ใช้ตัดหนี้เหมาจ่ายถึงเดือน พ\.ย\. 2569 ไปแล้ว ครั้งนี้จะลดยอดรับ 50\.10 บาท แต่ลดได้อีกไม่เกิน 50\.00 บาท/],
    [{ through: "2026-11" }, {}, /งวดถึงเดือน 2026-11 ปิดแล้ว/],
  ]) {
    Object.assign(db, { batches: [], through: null, capitation: {}, rows: [received("1"), received("2", { amount: "50.10" })] }, state);
    globalThis.log = [];
    const res = await unreceive(extra);
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, text);
    assert.equal(writes(), 0);
  }
});

test("ยกเลิกการรับทั้งชุด: ไม่พบ 404, จำนวน/ยอดไม่เท่าที่แสดง 409, ข้อมูลไม่ครบ 400 ไม่เขียนทุกกรณี", async () => {
  db.rows = otherRows;
  assert.equal((await unreceive()).status, 404);
  db.rows = [received("1"), received("2", { amount: "50.10" })];
  for (const extra of [{ n: 3 }, { amount: 150.11 }]) {
    const res = await unreceive(extra);
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /ตอนนี้มี 2 รายการ 150\.10 บาท ยังไม่ได้ยกเลิก/);
  }
  for (const extra of [{ receipt_no: undefined }, { scheme: undefined }, { reason: " " }]) assert.equal((await unreceive(extra)).status, 400);
  assert.equal(writes(), 0);
});

test("ยกเลิกการรับรายแถวเหมือนเดิม: แก้แถวเดียว คืน { n: 1 } ไม่พบ 404", async () => {
  const one = () => POST(req({ action: "unreceive", id: 1, reason: "ผิด" }));
  const res = await one();
  assert.deepEqual([res.status, await res.json()], [200, { n: 1 }]);
  assert.deepEqual(updates().map(([, p]) => p), [[["1"], "การเงิน", "ผิด"]]);
  const tx = globalThis.fakeTx;
  globalThis.fakeTx = async (sql, params) => (sql.includes("FOR UPDATE") ? [] : tx(sql, params));
  assert.equal((await one()).status, 404);
});

/* ---------- บัญชีตอนลงรับ ---------- */

const PRIOR = "3102010102.201";
const pendingRow = (id, extra) => ({
  ...UC, id, smt_key: "UC|25690925|Y1|OP x|69010101|4301020105.214", ref_doc_no: "OP x", transfer_date: "2026-09-25", receipt_date: null,
  account_code: PRIOR, fund_key: "UC|4301020105.214|010101", fund_name: "เหมาจ่าย OP", ...extra,
});
/** seen = จำนวนและยอดที่ผู้ใช้เห็น (ค่าเริ่มต้นตรงกับ db.pending) */
const receiveBoth = (date, seen) =>
  [{ transfer_date: "2026-09-25", batch: "Y1" }, { id: 1 }].map((target) => () =>
    POST(req({ action: "receive", ...target, n: db.pending.length, amount: db.pending.length * 100, ...seen, receipt_no: "1/1", receipt_date: date })));

test("ลงรับ: แถว UC ที่ค้าง .201 ใช้ mapping ปัจจุบันตามปีงบใบเสร็จ ทั้งชุดและรายแถว ; แก้เอง LGO และเพิ่มเองไม่เปลี่ยน ; อ่าน mapping หลัง lock", async () => {
  db.maps = [{ fund_key: "UC|4301020105.214|010101", side: "ALL", account_code: "4301020105.214", ignore: false }];
  db.pending = [
    pendingRow("1"), pendingRow("2", { edited: true }), pendingRow("3", { smt_key: "LGO|25690925|Y1|690100077|69010101|4301020105.214", ref_doc_no: "690100077" }),
    pendingRow("4", { smt_key: null, ref_doc_no: null, fund_key: null, fund_name: null }),
  ];
  for (const [date, want] of [["2026-09-28", "4301020105.214"], ["2026-10-05", PRIOR]])
    for (const run of receiveBoth(date)) {
      globalThis.log = [];
      assert.deepEqual(await (await run()).json(), { n: 4 });
      const [[, params], ...more] = updates();
      assert.deepEqual([JSON.parse(params[0]).map((x) => x.account_code), params.slice(1), more], [[want, PRIOR, PRIOR, PRIOR], ["1/1", date, "การเงิน"], []]);
      const at = (s) => globalThis.log.findIndex(([sql]) => sql.includes(s));
      assert.ok(at("LOCK") < at("FOR UPDATE") && at("FOR UPDATE") < at("ar_transfer_fund_map") && at("ar_transfer_fund_map") < at("UPDATE ar_transfer"));
      assert.ok(at("LOCK") < at("settles_by_stm") && at("settles_by_stm") < at("UPDATE ar_transfer"));
    }
});

test("ลงรับ: ไม่มี mapping ยังรับแถวที่เป็น .201 แน่นอนได้ ; ผลขึ้นกับ mapping ตอบ 409 บอกกองทุน (ไม่ซ้ำ) และไม่รับแถวใดเลย", async () => {
  const ip = { smt_key: "UC|25690925|Y1|6908_IP_02|69010201|1102050101.202", ref_doc_no: "6908_IP_02", fund_key: "UC|1102050101.202|010201", fund_name: null };
  for (const ignore of [null, false, true]) {
    db.maps = ignore === null ? [] : ["UC|4301020105.214|010101", ip.fund_key].map((fund_key) => ({ fund_key, side: "ALL", account_code: null, ignore }));
    db.pending = [pendingRow("1"), pendingRow("2", { account_code: "4301020105.214" })];
    for (const run of receiveBoth("2026-10-05")) {
      globalThis.log = [];
      assert.equal((await run()).status, 200);
      assert.deepEqual(JSON.parse(updates()[0][1][0]).map((x) => x.account_code), [PRIOR, PRIOR]);
    }
    db.pending = [pendingRow("1"), pendingRow("2"), pendingRow("3", ip), pendingRow("4", { account_code: "4301020105.214" })];
    for (const run of receiveBoth("2026-09-28")) {
      globalThis.log = [];
      const res = await run();
      assert.equal(res.status, 409);
      const { error } = await res.json();
      assert.match(error, /ยังไม่ได้ลงรับรายการใด .*กองทุน เหมาจ่าย OP UC\|4301020105\.214\|010101, ไม่มีชื่อ UC\|1102050101\.202\|010201 ฝั่ง IP แต่ยังไม่ได้จับคู่หรือตั้งเป็นไม่ใช้/);
      assert.equal(writes(), 0);
    }
  }
});

/* ---------- ไม่นำมาลงบัญชี และนำกลับมา ---------- */

/** ไม่นำมาลงบัญชีทำได้เมื่อคีย์ไม่อยู่ใน SMT แล้วเท่านั้น (ข้อ 15) จึงจำลองว่าคีย์หายระหว่างเรียก ; กรณีคีย์ยังอยู่ทดสอบแยก */
async function patch(action, reason = " ผิด ") {
  if (action !== "cancel") return PATCH(req({ id: 1, action, reason }));
  const smt = db.smt;
  db.smt = smt.filter((r) => [r.budgetSource, r.postingDate, r.batchNo, r.refDocNo, r.mouGrpCode, r.mophId].join("|") !== db.row?.smt_key);
  try {
    return await PATCH(req({ id: 1, action, reason }));
  } finally {
    db.smt = smt;
  }
}
const NO_RECEIPT = { receipt_no: null, receipt_date: null, received_by: null, received_at: null };
const ACTIVE = { cancelled_by: null, cancelled_at: null, cancel_reason: null };

/** แถวเดียวที่เปลี่ยนตาม SQL จริง: WHERE (IS NULL, = $n, IS NOT DISTINCT FROM $n), SET (NULL, now(), $n, CASE WHEN $n) และประวัติต่อท้าย object ที่สร้างจากค่าเดิม */
function statefulRow(extra) {
  db.row = { ...UC, ...NO_RECEIPT, ...ACTIVE, unreceived_by: null, unreceived_at: null, unreceive_reason: null, cancel_history: [], unreceive_history: [], updated_at: null, ...extra };
  const base = globalThis.fakeTx;
  let clock = 0;
  globalThis.fakeTx = async (sql, params = []) => {
    if (!/(UPDATE|FROM) ar_transfer\b/.test(sql)) return base(sql, params);
    globalThis.log.push([sql, params]);
    if (sql.includes("? 'smt_seen_at'")) return []; // ไฟล์นี้จำลองฐานก่อน migration 1600 ; หลังรันอยู่ใน guard.test.mjs
    const [set, where] = sql.split("WHERE");
    const hit = [...where.matchAll(/(cancelled_at|receipt_date) IS (NOT )?NULL/g)].every(([, c, not]) => (db.row[c] === null) === !not)
      && [...where.matchAll(/\b(id|cancelled_at|smt_key|smt_amount) (?:=|IS NOT DISTINCT FROM) \$(\d)/g)].every(([, c, n]) => db.row[c] === params[n - 1]);
    if (!hit) return [];
    // นิยามของ edited ตาม SQL ; CASE ที่จำลองอ่านค่าเดิม ส่วน RETURNING อ่านค่าใหม่
    const result = () => [{
      ...db.row, edited: sql.includes("COALESCE(amount <> smt_amount, false) AS edited") ? db.row.smt_amount !== null && Number(db.row.amount) !== Number(db.row.smt_amount) : db.row.updated_by !== null,
    }];
    if (!sql.startsWith("UPDATE")) return result();
    const old = db.row, now = `t${++clock}`;
    const value = (e) => {
      const [, yes, no] = /^CASE WHEN updated_by IS NULL OR amount = smt_amount THEN (.+) ELSE (.+) END$/.exec(e) ?? [];
      if (yes) return value(old.updated_by === null || (old.smt_amount !== null && Number(old.amount) === Number(old.smt_amount)) ? yes : no);
      const [, n, col] = /^COALESCE\(\$(\d)::numeric, (\w+)\)$/.exec(e) ?? [];
      if (n) return params[n - 1] === null ? old[col] : Number(params[n - 1]).toFixed(2);
      return e === "NULL" ? null : e === "now()" ? now : e[0] === "$" ? params[e[1] - 1] : old[e];
    };
    const COALESCE = String.raw`COALESCE\(\$\d::numeric, \w+\)`, AMOUNT = String.raw`CASE WHEN updated_by IS NULL OR amount = smt_amount THEN ${COALESCE} ELSE \w+ END|${COALESCE}`;
    db.row = { ...old, ...Object.fromEntries([...set.matchAll(/(\w+) = (NULL|now\(\)|\$\d)/g)].map(([, c, e]) => [c, value(e)])) };
    for (const [, c, e] of set.matchAll(new RegExp(String.raw`(\w+) = (${AMOUNT})`, "g"))) db.row[c] = value(e);
    for (const [, c, flag, e] of set.matchAll(/(\w+) = CASE WHEN \$(\d)::boolean THEN (now\(\)|\$\d)(?:::text)? ELSE \1 END/g))
      if (params[flag - 1]) db.row[c] = value(e);
    const VALUE = String.raw`${AMOUNT}|now\(\)|\$\d(?:::text)?|\w+`;
    const objects = [...set.matchAll(new RegExp(String.raw`jsonb_build_object\(((?:\s*'\w+', (?:${VALUE}),?)+)\)`, "g"))]
      .map(([, pairs]) => Object.fromEntries([...pairs.matchAll(new RegExp(String.raw`'(\w+)', (${VALUE})`, "g"))].map(([, k, e]) => [k, value(e)])));
    if (/unreceive_history = unreceive_history\s+\|\|/.test(set)) {
      // [ใช้ค้นในประวัติ, ครั้งล่าสุดก่อนมีประวัติ, ครั้งนี้]
      assert.match(set, /CASE WHEN unreceived_at IS NULL OR unreceive_history @> jsonb_build_array\(jsonb_build_object\('unreceived_at', unreceived_at\)\) THEN '\[\]'::jsonb\s+ELSE jsonb_build_array\([\s\S]+\) END\s+\|\| jsonb_build_array\(/);
      assert.equal(objects.length, 3);
      const [probe, legacy, current] = objects;
      const known = old.unreceived_at === null || old.unreceive_history.some((h) => h.unreceived_at === probe.unreceived_at);
      db.row.unreceive_history = [...old.unreceive_history, ...(known ? [] : [legacy]), current];
    }
    if (/cancel_history = cancel_history \|\| jsonb_build_array\(jsonb_build_object\(/.test(set))
      db.row.cancel_history = [...old.cancel_history, ...objects];
    return result();
  };
}

test("ไม่นำมาลงบัญชี: แถวที่รับแล้วตอบ 409 ให้ยกเลิกการรับก่อน ไม่เขียน ; ยกเลิกการรับแล้วหรือรอออกใบเสร็จทำได้ ; ไม่มีเหตุผล 400", async () => {
  for (const source of [UC, LGO, { ...UC, smt_key: null, ref_doc_no: null }]) {
    db.row = null;
    statefulRow({ ...source, receipt_no: "1/1", receipt_date: "2026-11-28", received_by: "ก", received_at: "r1" });
    globalThis.log = [];
    const res = await patch("cancel");
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /ลงรับแล้ว ยกเลิกการรับก่อน/);
    assert.equal(writes(), 0);
    assert.equal((await ways.ยกเลิกการรับ()).status, 200);
    assert.equal((await patch("cancel")).status, 200);
    assert.deepEqual([db.row.cancelled_by, db.row.cancel_reason, db.row.receipt_date], ["การเงิน", "ผิด", null]);
    assert.equal((await patch("cancel")).status, 404);
  }
  statefulRow();
  globalThis.log = [];
  for (const action of ["cancel", "restore"]) assert.equal((await patch(action, " ")).status, 400);
  assert.equal(globalThis.log.length, 0);
});

test("ไม่นำมาลงบัญชี (ข้อ 15): คีย์ยังอยู่ใน SMT สถานะโอนแล้ว = 409 ต้องลงรับ ; SMT ล่ม = 502 ; ถาม SMT ก่อน lock ; รอโอน/คีย์หาย/เพิ่มเองยกเลิกได้", async () => {
  for (const source of [UC, LGO]) {
    statefulRow(source);
    globalThis.log = [];
    const res = await PATCH(req({ id: 1, action: "cancel", reason: "ผิด" }));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "ยังไม่ได้ยกเลิก: รายการนี้ยังอยู่ใน SMT แปลว่าเงินเข้าจริง ต้องลงรับ");
    assert.equal(writes(), 0);
    assert.deepEqual(globalThis.log.map(([sql]) => sql.split(" ")[0]), ["SELECT", "SMT"]); // ไม่ถือ lock ระหว่างรอ SMT
    assert.deepEqual(globalThis.log[1][1].filter((_, i) => i !== 1), [2570, source.smt_key.split("|")[0]]);
  }
  statefulRow();
  const fetchSmt = globalThis.fetchSmt;
  globalThis.fetchSmt = async () => { throw new Error("SMT ตอบ HTTP 503"); };
  const down = await PATCH(req({ id: 1, action: "cancel", reason: "ผิด" }));
  assert.deepEqual([down.status, (await down.json()).error], [502, "ยังไม่ได้ยกเลิก: ดึงข้อมูล SMT ไม่สำเร็จ: SMT ตอบ HTTP 503"]);
  assert.equal(db.row.cancelled_at, null);
  globalThis.fetchSmt = fetchSmt;
  db.smt = db.smt.map((r) => ({ ...r, pmntStts: "W" }));
  assert.equal((await PATCH(req({ id: 1, action: "cancel", reason: "ผิด" }))).status, 200);
  statefulRow({ smt_key: null, ref_doc_no: null });
  globalThis.log = [];
  assert.equal((await PATCH(req({ id: 1, action: "cancel", reason: "ผิด" }))).status, 200);
  assert.ok(!globalThis.log.some(([sql]) => sql === "SMT"));
});

test("เงินเหมาจ่ายติดลบ (ข้อ 14): ใบเสร็จในหรือหลังเดือนที่ตัดแล้วในปีงบเดียวกัน = .229 ; ก่อนเดือนที่ตัด ปีงบก่อน ยอดบวก หรือ pool ที่ส่วนต่างไม่ใช่ .229 = บัญชีเดิม", async () => {
  const C = "4301020105.214", L = "4301020105.229";
  const cut = (month, clear_short_code = L) => ({ clear_code: C, clear_short_code, month });
  for (const [amount, receipt_date, cuts, want] of [
    ["-50.00", "2026-11-28", [cut("2026-11-01")], L],
    ["-50.00", "2026-12-01", [cut("2026-10-01")], L],
    ["-50.00", "2026-10-31", [cut("2026-11-01")], C],
    ["-50.00", "2026-11-28", [cut("2026-09-01")], C],
    ["50.00", "2026-11-28", [cut("2026-11-01")], C],
    ["-50.00", "2026-11-28", [cut("2026-11-01", "4301020105.257")], C],
  ]) {
    db.cuts = cuts;
    db.pending = [{ id: "1", smt_key: null, ref_doc_no: null, fund_key: null, fund_name: null, account_code: C, amount, transfer_date: "2026-10-20", edited: false }];
    globalThis.log = [];
    const res = await POST(req({ action: "receive", id: 1, n: 1, amount: Number(amount), receipt_no: "1/1", receipt_date }));
    assert.equal(res.status, 200, `${amount} ${receipt_date}`);
    const [, params] = globalThis.log.find(([sql]) => sql.startsWith("UPDATE ar_transfer t SET receipt_no"));
    assert.deepEqual(JSON.parse(params[0]), [{ id: "1", account_code: want }], `${amount} ${receipt_date}`);
    const q = globalThis.log.find(([sql]) => sql.includes("clear_short_code = $4"));
    if (amount.startsWith("-")) assert.deepEqual(q[1], [[C], "2026-10-01", receipt_date, L]);
    else assert.equal(q, undefined); // ยอดบวกไม่ถาม
  }
  // เงิน OP ANYWHERE ติดลบ: pool แยก ไม่ไป .229 แม้มีชุดเหมาจ่ายที่ใช้ .229 แล้ว
  db.cuts = [cut("2026-11-01")];
  db.pending = [{ id: "1", smt_key: "UC|2026-10-20|1|OP ANYWHERE 6910|x|4301020105.214", ref_doc_no: "OP ANYWHERE 6910", fund_key: null, fund_name: null, account_code: C, amount: "-50.00", transfer_date: "2026-10-20", edited: true }];
  globalThis.log = [];
  assert.equal((await POST(req({ action: "receive", id: 1, n: 1, amount: -50, receipt_no: "1/1", receipt_date: "2026-11-28" }))).status, 200);
  const [, params] = globalThis.log.find(([sql]) => sql.startsWith("UPDATE ar_transfer t SET receipt_no"));
  assert.deepEqual(JSON.parse(params[0]), [{ id: "1", account_code: C }]);
});

test("นำกลับมา: จากรอออกใบเสร็จและจากแถวที่เคยรับแล้ว ล้างการยกเลิกและใบเสร็จทุกช่อง เก็บของเดิมครบ ไม่แตะคีย์/บัญชี/ยอด/ผู้แก้ ; lock ก่อนแถว", async () => {
  const cancelled = { cancelled_by: "ก", cancelled_at: "c1", cancel_reason: "วันที่ผิด" };
  const receipt = { receipt_no: "40485/60", receipt_date: "2026-11-28", received_by: "ข", received_at: "r1" };
  db.through = "2026-11"; // ใบเสร็จเดิมอยู่ในงวดที่ปิดแล้วก็นำกลับได้ เพราะแถวรอออกใบเสร็จไม่ลงบัญชี
  for (const r of [NO_RECEIPT, receipt]) {
    statefulRow({ ...cancelled, ...r, updated_by: null });
    const before = db.row;
    globalThis.log = [];
    assert.equal((await patch("restore", " ยกเลิกผิดปุ่ม ")).status, 200);
    const { restored_at, ...record } = db.row.cancel_history[0];
    assert.ok(restored_at);
    assert.deepEqual(record, { ...cancelled, ...r, restored_by: "การเงิน", restore_reason: "ยกเลิกผิดปุ่ม",
      amount: "100.00", smt_amount: "100.00", new_amount: "100.00", new_smt_amount: "100.00" });
    assert.deepEqual(db.row, { ...before, ...ACTIVE, ...NO_RECEIPT, cancel_history: db.row.cancel_history });
    assert.deepEqual(globalThis.log.map(([sql]) => sql.split(" ")[0]), ["SELECT", "SMT", "LOCK", "SELECT", "UPDATE"]); // ไม่ถือ lock ระหว่างรอ SMT
    assert.deepEqual(globalThis.log[1][1].filter((_, i) => i !== 1), [2570, "UC"]);
    assert.equal((await patch("restore")).status, 404); // ไม่ได้ยกเลิกอยู่
    assert.equal(db.row.cancel_history.length, 1);
  }
});

test("ยกเลิกและนำกลับซ้ำ: ประวัติครบทุกครั้งตามลำดับ ; แก้รายการและลงรับไม่ทับประวัติ", async () => {
  statefulRow({ transfer_date: "2026-11-27" });
  for (const n of [1, 2, 3]) {
    assert.equal((await patch("cancel", `ยกเลิก ${n}`)).status, 200);
    assert.equal((await patch("restore", `นำกลับ ${n}`)).status, 200);
    assert.equal((await edit({ note: `แก้ ${n}` })).status, 200);
  }
  assert.equal((await POST(req({ action: "receive", id: 1, n: 1, amount: 100, ...used }))).status, 200);
  assert.equal((await ways.ยกเลิกการรับ()).status, 200);
  const h = db.row.cancel_history;
  assert.deepEqual(h.map((x) => [x.cancel_reason, x.restore_reason]), [1, 2, 3].map((n) => [`ยกเลิก ${n}`, `นำกลับ ${n}`]));
  assert.ok(h.every((x) => x.cancelled_by === "การเงิน" && x.restored_by === "การเงิน" && x.cancelled_at && x.restored_at));
  assert.equal(new Set(h.flatMap((x) => [x.cancelled_at, x.restored_at])).size, 6);
});

test("นำกลับมาในชุดที่ใช้ตัดหนี้แล้วทำได้ แต่ต้องลงรับด้วยใบเสร็จเดิม ; งวดที่ปิดตรวจตอนลงรับ", async () => {
  statefulRow({ cancelled_by: "ก", cancelled_at: "c1", cancel_reason: "ผิด" });
  db.batches = [ucBatch];
  assert.equal((await patch("restore")).status, 200);
  const receive = (extra) => POST(req({ action: "receive", id: 1, n: 1, amount: 100, ...used, ...extra }));
  assert.equal((await receive({ receipt_no: "40485/61" })).status, 409);
  db.through = "2026-11";
  assert.equal((await receive()).status, 409);
  db.through = null;
  assert.equal((await receive()).status, 200);
  assert.equal(db.row.receipt_no, "40485/60");
});

test("ก่อนรัน migration 1540: นำกลับมาตอบ 503 บอกชื่อไฟล์ ; ยกเลิกได้ตามเดิม ; ตารางอ่าน cancel_history ผ่าน to_jsonb", async () => {
  statefulRow({ cancelled_by: "ก", cancelled_at: "c1", cancel_reason: "ผิด" });
  const tx = globalThis.fakeTx;
  globalThis.fakeTx = async (sql, params) => {
    if (/(?<!->')\bcancel_history = /.test(sql)) throw Object.assign(new Error('column "cancel_history" does not exist'), { code: "42703" });
    return tx(sql, params);
  };
  const res = await patch("restore");
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /202612011540_ar_transfer_restore\.sql/);
  db.row = { ...db.row, ...ACTIVE };
  assert.equal((await patch("cancel")).status, 200);
  globalThis.log = [];
  await loadRows(2570, []);
  assert.match(globalThis.log[0][0], /COALESCE\(to_jsonb\(t\)->'cancel_history', '\[\]'::jsonb\) AS cancel_history,\s+COALESCE\(to_jsonb\(t\)->'unreceive_history', '\[\]'::jsonb\) AS unreceive_history,\s+COALESCE\(to_jsonb\(t\)->'replace_history', [\s\S]+FROM ar_transfer t /);
});

test("ทุก route ที่บันทึกวันที่ใบเสร็จ: ไม่ส่ง, null, ว่าง หรือรูปแบบผิด ตอบ 400 เรื่องวันที่ ไม่แตะฐานข้อมูล", async () => {
  const no = { receipt_no: "40485/60" };
  const routes = {
    ลงรับทั้งชุด: [POST, { action: "receive", transfer_date: "2026-11-27", batch: "3384Y", ...no }],
    ลงรับรายแถว: [POST, { action: "receive", id: 1, ...no }],
    เพิ่มเองพร้อมใบเสร็จ: [ADD, { transfer_date: "2025-11-27", account_code: "4301020105.214", amount: 100, note: null, ...no }],
    "ตัดด้วย STM": [SETTLE, { stm_file_id: "7", ...no }],
    บันทึกรับเงิน: [CASH, { items: [{ patient_type: "OP", ref: "1", amount: 100, close: false }], ...no }],
  };
  for (const [name, [run, body]] of Object.entries(routes))
    for (const receipt_date of [undefined, null, "", " ", "26/11/2569", "2026-13-40", "2026-02-30"]) {
      globalThis.log = [];
      const res = await run(req({ ...body, receipt_date }));
      assert.equal(res.status, 400, name);
      assert.match((await res.json()).error, /^วันที่/, name);
      assert.deepEqual(globalThis.log, [], name);
    }
});

/* ---------- นำกลับมา: ตรวจกับ SMT ---------- */

const CANCELLED = { cancelled_by: "ก", cancelled_at: "c1", cancel_reason: "ผิด" };

test("นำกลับมา: SMT ไม่มีคีย์เดิม ซ้ำ รอโอน ยอดเป็น 0 หรือแหล่งเงินไม่รู้จัก 409 ; ถาม SMT ไม่ได้ 502 ; ไม่เขียน และขอ lock เฉพาะเมื่อยังพบคีย์ (markSeen)", async () => {
  const same = smtOf(UC.smt_key);
  for (const [smt, text, extra] of [
    [[], /ไม่พบรายการเดิมใน SMT/], [[smtOf(UC.smt_key, { refDocNo: "6908_IP_02(ยกเลิก Rerun)" })], /ไม่พบรายการเดิมใน SMT/], [[same, same], /ซ้ำ/],
    [[{ ...same, pmntStts: "W" }], /ยังไม่ใช่โอนแล้ว/], [[{ ...same, total: 0 }], /เป็น 0/],
    [[same], /ตรวจแหล่งเงิน/, { smt_key: UC.smt_key.replace("UC", "XX") }],
  ]) {
    statefulRow({ ...CANCELLED, ...extra });
    const before = db.row;
    db.smt = smt;
    globalThis.log = [];
    const res = await patch("restore");
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, text);
    const found = smt.some((r) => r.refDocNo === "6908_IP_02") && !extra;
    assert.deepEqual([writes(), globalThis.log.some(([s]) => s === "LOCK"), db.row], [0, found, before]);
  }
  statefulRow(CANCELLED);
  globalThis.fetchSmt = async () => { throw new Error("SMT ตอบ HTTP 503"); };
  globalThis.log = [];
  const res = await patch("restore");
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /ยังไม่ได้นำรายการกลับมา: .*HTTP 503/);
  assert.deepEqual([writes(), globalThis.log.some(([s]) => s === "LOCK")], [0, false]);
});

test("นำกลับมา: แถวที่การเงินแก้ก็นำกลับได้ ; LGO ถามแหล่ง LGO ; แก้วันที่โอนแล้วยังถามปีงบของคีย์ ; เพิ่มเองไม่ถาม SMT ; ไม่ได้ยกเลิก 404 ไม่ถาม SMT", async () => {
  for (const [extra, asked] of [
    [{ amount: "90.00", updated_by: "ก" }, [2570, "UC"]], [LGO, [2570, "LGO"]], [{ transfer_date: "2026-09-30" }, [2570, "UC"]],
    [{ smt_key: null, smt_amount: null, ref_doc_no: null }, null],
  ]) {
    statefulRow({ ...extra, ...CANCELLED, receipt_date: null });
    globalThis.log = [];
    assert.equal((await patch("restore")).status, 200);
    const call = globalThis.log.find(([s]) => s === "SMT");
    assert.deepEqual(call ? [call[1][0], call[1][2]] : null, asked);
    assert.equal(db.row.cancelled_at, null);
  }
  globalThis.log = [];
  assert.equal((await patch("restore")).status, 404);
  assert.deepEqual(globalThis.log.length, 1);
});

test("นำกลับมา: แถวเปลี่ยนระหว่างรอ SMT (นำกลับแล้ว, ยกเลิกใหม่, คีย์หรือยอด SMT เปลี่ยน) = 409 ไม่เปลี่ยนอะไร ; รวมแถวเพิ่มเอง", async () => {
  for (const change of [ACTIVE, { cancelled_at: "c2" }, { smt_key: LGO.smt_key }, { smt_amount: "90.00" }]) {
    statefulRow(CANCELLED);
    let after;
    globalThis.fetchSmt = async () => {
      after = db.row = { ...db.row, ...change };
      return [smtOf(UC.smt_key)];
    };
    const res = await patch("restore");
    assert.equal(res.status, 409, JSON.stringify(change));
    assert.match((await res.json()).error, /เปลี่ยนไประหว่างตรวจสอบ/);
    assert.equal(db.row, after);
  }
  statefulRow({ ...CANCELLED, smt_key: null, smt_amount: null });
  const tx = globalThis.fakeTx;
  globalThis.fakeTx = async (sql, params) => {
    const rows = await tx(sql, params);
    if (/^SELECT smt_key, amount, smt_amount, cancelled_at/.test(sql)) db.row = { ...db.row, cancelled_at: "c2" };
    return rows;
  };
  assert.equal((await patch("restore")).status, 409);
  assert.equal(db.row.cancelled_at, "c2");
});

/* ---------- ลงรับ: จำนวน/ยอดที่เห็น บัญชีปัจจุบัน และ pool เหมาจ่าย ---------- */

test("ลงรับ: จำนวนหรือยอดไม่เท่าที่แสดง (มีแถวเพิ่ม หาย หรือยอดเปลี่ยนก่อนล็อก) = 409 ไม่เขียน ทั้งชุดและรายแถว", async () => {
  db.maps = [{ fund_key: "UC|4301020105.214|010101", side: "ALL", account_code: "4301020105.214", ignore: false }];
  db.pending = [pendingRow("1"), pendingRow("2", { amount: "100.10" })];
  for (const seen of [{ n: 1, amount: 200.1 }, { n: 3, amount: 200.1 }, { n: 2, amount: 200 }, { n: 2, amount: 200.11 }])
    for (const run of receiveBoth("2026-09-28", seen)) {
      globalThis.log = [];
      const res = await run();
      assert.equal(res.status, 409);
      assert.match((await res.json()).error, /ตอนนี้มี 2 รายการ 200\.10 บาท ยังไม่ได้ลงรับ/);
      assert.equal(writes(), 0);
      const at = (s) => globalThis.log.findIndex(([sql]) => sql.includes(s));
      assert.ok(at("LOCK") >= 0 && at("LOCK") < at("FOR UPDATE"));
    }
  for (const run of receiveBoth("2026-09-28", { n: 2, amount: 200.1 })) assert.equal((await run()).status, 200);
  for (const seen of [{ n: undefined }, { amount: undefined }]) for (const run of receiveBoth("2026-09-28", seen)) assert.equal((await run()).status, 400);
});

test("ลงรับ: แถวที่ยกเลิกไว้ตอน mapping เก่า นำกลับมาแล้วรับด้วยบัญชีปัจจุบัน", async () => {
  statefulRow({ ...CANCELLED, account_code: "4301020105.228", fund_key: "UC|1102050101.222|010402" });
  assert.equal((await patch("restore")).status, 200);
  globalThis.log = [];
  assert.equal((await POST(req({ action: "receive", id: 1, n: 1, amount: 100, ...used }))).status, 200);
  assert.deepEqual(JSON.parse(updates()[0][1][0]), [{ id: "1", account_code: "1102050101.202" }]);
});

test("เพิ่มเงินเข้า pool เหมาจ่ายที่เดือนของใบเสร็จตัดแล้วได้: ลงรับ เพิ่มเองพร้อมใบเสร็จ และย้ายบัญชี ; แต่ลดหรือถอนเงินที่ใช้หมดแล้วไม่ได้ ; งวดปิดกันทั้งสองทาง", async () => {
  const CAP = "4301020105.214", add = (extra) => ADD(req({ transfer_date: "2026-11-20", account_code: CAP, amount: 100, note: null, receipt_no: "1/1", receipt_date: "2026-11-28", ...extra }));
  const manual = { ...UC, smt_key: null };
  db.capitation = { [CAP]: { "2026-11": 0 } };
  db.row = { ...manual, receipt_date: null, account_code: CAP };
  const receive = () => POST(req({ action: "receive", id: 1, n: 1, amount: 100, ...used }));
  const unreceiveRow = () => POST(req({ action: "unreceive", id: 1, reason: "ผิด" }));
  assert.deepEqual([(await receive()).status, (await add()).status], [200, 200]);
  db.row = manual; // .202 ที่ไม่เคยนับ ย้ายเข้า .214
  assert.equal((await edit({ account_code: CAP })).status, 200);
  db.row = { ...manual, account_code: CAP };
  for (const run of [() => edit({ account_code: "4301020105.217" }), () => edit({ amount: 90 }), () => edit({ amount: -10 }), unreceiveRow]) {
    globalThis.log = [];
    const res = await run();
    assert.deepEqual([res.status, writes()], [409, 0]);
    assert.match((await res.json()).error, /4301020105\.214 ใช้ตัดหนี้เหมาจ่ายถึงเดือน พ\.ย\. 2569 ไปแล้ว .*ลดได้อีกไม่เกิน 0\.00 บาท .*ถามหัวหน้าการเงิน/);
  }
  globalThis.log = [];
  assert.equal((await edit({ amount: 110 })).status, 200); // เพิ่มเงินไม่ต้องถามยอดที่เหลือ
  assert.ok(!globalThis.log.some(([sql]) => sql.includes("ar_capitation_batch")));
  Object.assign(db, { capitation: {}, through: "2026-11" });
  for (const run of [() => edit({ account_code: "4301020105.217" }), unreceiveRow, add]) {
    globalThis.log = [];
    const res = await run();
    assert.deepEqual([res.status, globalThis.log.filter(([sql]) => /^(INSERT|UPDATE)/.test(sql)).length], [409, 0]);
    assert.match((await res.json()).error, /งวดถึงเดือน 2026-11 ปิดแล้ว/);
  }
  db.row = { ...manual, receipt_date: null };
  assert.equal((await receive()).status, 409);
});

test("เพิ่มเอง: ตรวจงวดปิดและ INSERT ใน lock ; ไม่มีใบเสร็จทำได้แม้งวดปิด ; วันที่โอนว่างหรือผิด 400", async () => {
  const add = (extra) => ADD(req({ transfer_date: "2026-11-20", account_code: "4301020105.214", amount: 100, note: null, receipt_no: "", ...extra }));
  db.through = "2026-11";
  const res = await add();
  assert.deepEqual([res.status, await res.json()], [200, { id: "9" }]);
  assert.deepEqual(globalThis.log.map(([sql]) => sql.split(" ")[0]), ["LOCK", "SELECT", "INSERT"]); // SELECT = บัญชีที่ตัดรายตัว
  for (const transfer_date of ["", "2026-13-40", "2026-02-30"]) assert.equal((await add({ transfer_date })).status, 400);
});

/* ---------- ฟอร์มแก้ที่เปิดค้าง ---------- */

test("แก้: แถวเปลี่ยนหลังเปิดฟอร์ม (อีกคนแก้ หรือ SMT อัปเดต) = 409 stale ไม่เขียน แม้ตั้งใจแก้แค่หมายเหตุ ; โหลดใหม่แล้วแก้ได้ ; ไม่มีค่าเดิม = 400 ไม่แตะฐาน", async () => {
  for (const change of [{ amount: "90.00", smt_amount: "90.00" }, { account_code: "4301020105.228" }, { transfer_date: "2026-11-26" }, { note: "อีกคน" }]) {
    statefulRow(NO_RECEIPT);
    const original = loaded();
    db.row = { ...db.row, note: null, ...change };
    const after = db.row;
    globalThis.log = [];
    const res = await edit({ ...original, note: "ของฉัน", original });
    assert.deepEqual([res.status, writes(), db.row], [409, 0, after], JSON.stringify(change));
    const body = await res.json();
    assert.equal(body.stale, true);
    assert.match(body.error, /ยังไม่ได้บันทึก: รายการนี้เปลี่ยนไปหลังเปิดฟอร์ม/);
    const at = (s) => globalThis.log.findIndex(([sql]) => sql.includes(s));
    assert.ok(at("LOCK") >= 0 && at("LOCK") < at("FOR UPDATE"));
    // โหลดค่าใหม่แล้วแก้แค่หมายเหตุ: ยอดใหม่อยู่ครบ และไม่นับเป็นแก้
    assert.equal((await edit({ ...loaded(), note: "ของฉัน" })).status, 200);
    assert.deepEqual({ ...db.row, amount: Number(db.row.amount).toFixed(2), note: after.note }, after);
  }
  // สองคนเปิดพร้อมกัน: คนแรกบันทึกได้ คนที่สองไม่ทับ
  statefulRow();
  const original = loaded();
  assert.equal((await edit({ amount: 90, original })).status, 200);
  assert.equal((await edit({ account_code: "4301020105.228", original })).status, 409);
  assert.deepEqual([db.row.amount, db.row.account_code, db.row.updated_by], [90, UC.account_code, "การเงิน"]);
  globalThis.log = [];
  for (const bad of [undefined, null, { ...original, amount: "100" }, { ...original, receipt_no: undefined }, { ...original, receipt_date: undefined }]) {
    const res = await edit({ original: bad });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /โหลดหน้าใหม่/);
  }
  assert.equal(globalThis.log.length, 0);
  // 409 อื่นไม่ใช่ stale จึงแสดงในฟอร์มเดิม
  statefulRow(used);
  db.batches = [ucBatch];
  const locked = await (await edit({ amount: 90 })).json();
  assert.deepEqual([locked.stale, /ใช้ตัดลูกหนี้ไปแล้ว/.test(locked.error)], [undefined, true]);
});

test("แก้: ลงรับ ยกเลิกการรับ หรือเปลี่ยนใบเสร็จระหว่างเปิดฟอร์ม = 409 stale ไม่เขียน ; โหลดใหม่แล้วแก้ได้", async () => {
  const receive = (no) => POST(req({ action: "receive", id: 1, n: 1, amount: 100, ...used, receipt_no: no }));
  statefulRow({ ...NO_RECEIPT, note: null });
  const pending = loaded();
  assert.equal((await receive("1/1")).status, 200);
  const first = loaded();
  const stale = async (original) => {
    const before = db.row;
    globalThis.log = [];
    const res = await edit({ amount: 90, original });
    assert.deepEqual([res.status, (await res.json()).stale, writes(), db.row], [409, true, 0, before]);
  };
  await stale(pending);
  assert.equal((await ways.ยกเลิกการรับ()).status, 200);
  await stale(first);
  assert.equal((await receive("1/2")).status, 200);
  await stale(first); // วันที่เดิม คนละเลขที่
  await stale({ ...loaded(), receipt_date: "2026-11-27" });
  assert.equal((await edit({ amount: 90 })).status, 200);
  assert.equal(db.row.amount, 90);
});

/* ---------- แก้แค่หมายเหตุ ---------- */

test("แก้แค่หมายเหตุของแถว SMT ที่ยังไม่แก้: บันทึกหมายเหตุ แต่ไม่ตั้ง updated_by/updated_at ; แก้ยอด บัญชี หรือวันที่โอน และแถวเพิ่มเองหรือเคยแก้แล้ว บันทึกผู้แก้", async () => {
  for (const [row, change, marked] of [
    [{}, {}, false], [LGO, {}, false], [{}, { amount: 90 }, true], [{}, { account_code: "4301020105.228" }, true], [{}, { transfer_date: "2026-11-26" }, true],
    [{ smt_key: null, smt_amount: null }, {}, true], [{ updated_by: "เดิม", updated_at: "u1" }, {}, true],
  ]) {
    statefulRow({ ...row, receipt_date: null });
    const before = db.row;
    assert.equal((await edit({ note: "ตรวจแล้ว", ...change })).status, 200);
    assert.equal(db.row.note, "ตรวจแล้ว");
    assert.deepEqual([db.row.updated_by, db.row.updated_at !== before.updated_at], marked ? ["การเงิน", true] : [null, false], JSON.stringify([row, change]));
  }
});

/* ---------- ประวัติยกเลิกการรับ ---------- */

test("ยกเลิกการรับ: เก็บใบเสร็จและผู้ยกเลิกทุกครั้ง ; ครั้งล่าสุดก่อนมีประวัติใส่ครั้งเดียว ; ไม่ซ้ำกับประวัติการยกเลิกรายการ", async () => {
  const receive = (no, date) => POST(req({ action: "receive", id: 1, n: 1, amount: 100, receipt_no: no, receipt_date: date }));
  const unreceiveRow = (reason) => POST(req({ action: "unreceive", id: 1, reason }));
  for (const legacy of [null, { unreceived_by: "เดิม", unreceived_at: "u0", unreceive_reason: "ก่อนมีประวัติ" }]) {
    statefulRow(legacy ?? {});
    for (const [no, date] of [["1/1", "2026-11-27"], ["1/2", "2026-11-28"], ["1/3", "2026-11-29"]]) {
      assert.equal((await receive(no, date)).status, 200);
      assert.equal((await unreceiveRow(`ผิด ${no}`)).status, 200);
    }
    const h = db.row.unreceive_history;
    const mine = h.slice(legacy ? 1 : 0);
    if (legacy) assert.deepEqual(h[0], legacy);
    assert.deepEqual(mine.map((x) => [x.receipt_no, x.receipt_date, x.unreceive_reason]), [["1/1", "2026-11-27", "ผิด 1/1"], ["1/2", "2026-11-28", "ผิด 1/2"], ["1/3", "2026-11-29", "ผิด 1/3"]]);
    assert.ok(mine.every((x) => x.received_by === "การเงิน" && x.received_at && x.unreceived_by === "การเงิน" && x.unreceived_at));
    assert.equal(new Set(h.map((x) => x.unreceived_at)).size, legacy ? 4 : 3);
    assert.deepEqual([db.row.unreceived_at, db.row.unreceive_reason, db.row.receipt_no], [h.at(-1).unreceived_at, "ผิด 1/3", null]);
    // ยกเลิกรายการแล้วนำกลับ: ใบเสร็จอยู่ใน unreceive_history ที่เดียว
    assert.equal((await patch("cancel")).status, 200);
    assert.equal((await patch("restore")).status, 200);
    assert.deepEqual(db.row.unreceive_history, h);
    assert.deepEqual(db.row.cancel_history.map((x) => [x.receipt_no, x.receipt_date, x.received_by]), [[null, null, null]]);
  }
});

test("ก่อนรัน migration 1550: ยกเลิกการรับรายแถวและทั้งชุดตอบ 503 บอกชื่อไฟล์ ไม่เปลี่ยนแถว ; ลงรับได้ตามเดิม", async () => {
  statefulRow({ receipt_no: "40485/60", receipt_date: "2026-11-28", received_by: "ก", received_at: "r1" });
  const before = db.row, tx = globalThis.fakeTx;
  db.rows = [received("1"), received("2", { amount: "50.10" })];
  globalThis.fakeTx = async (sql, params) => {
    if (/\bunreceive_history = /.test(sql)) throw Object.assign(new Error('column "unreceive_history" does not exist'), { code: "42703" });
    return sql.includes("IS NOT DISTINCT FROM $4::text") ? db.rows : tx(sql, params);
  };
  for (const run of [() => unreceive(), ways.ยกเลิกการรับ]) {
    const res = await run();
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /202612011550_ar_transfer_unreceive_history\.sql/);
    assert.equal(db.row, before);
  }
  db.row = { ...db.row, ...NO_RECEIPT };
  assert.equal((await POST(req({ action: "receive", id: 1, n: 1, amount: 100, ...used }))).status, 200);
});

/* ---------- ลำดับ lock ของหลายแถว ---------- */

test("import และการลงรับ/ยกเลิกการรับทั้งชุดล็อกหลายแถวตาม id ; import ดึง SMT ครบทุกแหล่งก่อน แล้วถือ lock ของ ar_ledger ก่อนล็อกแถว วางแผน และเขียน ; SMT ล่มไม่ขอ lock", async () => {
  const a = smtOf(UC.smt_key), b = smtOf(UC.smt_key, { batchNo: "B2", total: 50 });
  db.smt = [a, b];
  const tx = globalThis.fakeTx;
  globalThis.fakeTx = async (sql, params) => {
    if (!sql.includes("AS cancelled,")) return tx(sql, params);
    globalThis.log.push([sql, params]);
    assert.match(sql, /FROM ar_transfer WHERE smt_key = ANY\(\$1\) ORDER BY id FOR UPDATE$/);
    return [{ smt_key: UC.smt_key, amount: "90.00", account_code: "1102050101.202", edited: false, cancelled: false, received: false }];
  };
  const request = new Request("http://x?fy=2570", { method: "POST" });
  request.nextUrl = new URL(request.url);
  const res = await IMPORT(request);
  assert.equal(res.status, 200);
  const { counts } = await res.json();
  assert.deepEqual([counts.updated, counts.new, counts.ignored], [1, 1, 0]);
  const calls = globalThis.log.map(([sql]) => sql);
  const at = (s) => calls.findIndex((sql) => sql.includes(s));
  assert.deepEqual([calls.filter((s) => s === "SMT").length, calls.filter((s) => s === "LOCK").length], [2, 1]);
  const lock = calls.indexOf("LOCK");
  assert.ok(calls.lastIndexOf("SMT") < lock && lock < at("FOR UPDATE") && at("FOR UPDATE") < at("INSERT INTO ar_transfer ") && at("FOR UPDATE") < at("UPDATE ar_transfer t"));
  assert.ok(lock < at("settles_by_stm") && at("settles_by_stm") < at("UPDATE ar_transfer t"));
  assert.ok(!calls.some((s) => s.includes("pg_advisory")));

  globalThis.log = [];
  const fetchSmt = globalThis.fetchSmt;
  globalThis.fetchSmt = async (...a) => { if (a[2] === "LGO") throw new Error("SMT ตอบ HTTP 503"); return fetchSmt(...a); };
  assert.equal((await IMPORT(request)).status, 502);
  assert.deepEqual(globalThis.log.filter(([s]) => s !== "SMT"), []);
  globalThis.fetchSmt = fetchSmt;

  globalThis.fakeTx = tx;
  globalThis.log = [];
  db.pending = [pendingRow("1", { edited: true })];
  for (const run of receiveBoth("2026-10-05")) assert.equal((await run()).status, 200);
  db.rows = [received("1"), received("2", { amount: "50.10" })];
  assert.equal((await unreceive()).status, 200);
  const locks = globalThis.log.map(([sql]) => sql).filter((sql) => /FOR UPDATE$/.test(sql));
  assert.deepEqual(locks.map((sql) => [/ WHERE id = \$1 /.test(sql), / ORDER BY id FOR UPDATE$/.test(sql)]), [[false, true], [true, false], [false, true]]);
});

/* ---------- นำกลับมาเมื่อยอดใน SMT เปลี่ยน ---------- */

test("นำกลับมา: ยอดใน SMT เปลี่ยน (รวมเครื่องหมาย) แถวที่ไม่เคยแก้หรือแก้แค่บัญชีใช้ยอดใหม่ทั้งคู่ แถวที่แก้ยอดแล้วเปลี่ยนแค่ smt_amount ; ยอดเดิมและใหม่อยู่ในประวัติและคำตอบ ; เพิ่มเองไม่เปลี่ยน", async () => {
  for (const total of [90.5, -90.5])
    for (const [extra, amount] of [
      [{}, total.toFixed(2)], [{ account_code: "4301020105.228", updated_by: "ก", updated_at: "u1" }, total.toFixed(2)], [{ amount: "70.00", updated_by: "ก", updated_at: "u1" }, "70.00"],
    ]) {
      statefulRow({ ...CANCELLED, ...extra });
      const before = db.row, smt = total.toFixed(2);
      db.smt = [smtOf(UC.smt_key, { total })];
      const res = await patch("restore");
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        id: "1", old: { amount: Number(before.amount), smt_amount: 100 }, now: { amount: Number(amount), smt_amount: total }, edited: amount === "70.00", cleared: false,
      });
      assert.deepEqual([db.row.amount, db.row.smt_amount, db.row.cancelled_at, db.row.updated_by, db.row.updated_at, db.row.account_code], [amount, smt, null, before.updated_by, before.updated_at, before.account_code]);
      const h = db.row.cancel_history[0];
      assert.deepEqual([h.amount, h.smt_amount, h.new_amount, h.new_smt_amount, h.cancel_reason], [before.amount, "100.00", amount, smt, "ผิด"]);
    }
  for (const updated_by of [null, "ก"]) {
    statefulRow({ ...CANCELLED, smt_key: null, smt_amount: null, updated_by });
    assert.deepEqual(await (await patch("restore")).json(), { id: "1", old: { amount: 100, smt_amount: null }, now: { amount: 100, smt_amount: null }, edited: false, cleared: false });
    assert.deepEqual([db.row.amount, db.row.smt_amount], ["100.00", null]);
  }
  // SMT เปลี่ยนมาเท่ายอดที่แก้ไว้พอดี: ไม่มียอดที่ต่างจาก SMT ให้ตรวจแล้ว ; smt_amount เดิมเป็น NULL: ถือว่ายอดต่าง จึงคงยอดเดิม
  for (const [extra, total, edited] of [[{ amount: "70.00" }, 70, false], [{ amount: "70.00", smt_amount: null }, 90, true]]) {
    statefulRow({ ...CANCELLED, updated_by: "ก", ...extra });
    db.smt = [smtOf(UC.smt_key, { total })];
    const body = await (await patch("restore")).json();
    assert.deepEqual([body.now, body.edited], [{ amount: 70, smt_amount: total }, edited]);
  }
});

test("นำกลับมา: แถวเปลี่ยนระหว่างรอ SMT แม้ยอดใน SMT เปลี่ยนด้วย = 409 ไม่ใช้ยอดใหม่", async () => {
  statefulRow(CANCELLED);
  let after;
  globalThis.fetchSmt = async () => {
    after = db.row = { ...db.row, cancelled_at: "c2" };
    return [smtOf(UC.smt_key, { total: 90 })];
  };
  assert.equal((await patch("restore")).status, 409);
  assert.equal(db.row, after);
});
