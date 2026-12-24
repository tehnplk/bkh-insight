// รัน: node --test src/app/api/fund/ar-gl/receipt.test.mjs
// glReceipts ใช้ journalLines จริง ; ส่วน route เรียก POST/GET/PATCH จริงกับ session, SMT และฐานจำลอง (ไม่ต่อฐานข้อมูล ไม่ยิง SMT) แล้วเปิด zip/xlsx ในหน่วยความจำ
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import ExcelJS from "exceljs";
import JSZip from "jszip";

const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const STUBS = {
  "server-only": stub(""),
  "@/auth": stub("export const auth = async () => globalThis.session;"),
  "@/lib/db": stub("export const hisQuery = null; export const insightQuery = (...a) => globalThis.db.query(...a); export const insightTransaction = (fn) => globalThis.db.transaction(fn);"),
  "../../ar-transfer/smt": stub('export const SMT_SOURCES = ["UC", "LGO"]; export const fetchSmt = (...a) => globalThis.fetchSmt(...a); export const smtErrorText = (e) => "ดึงไม่สำเร็จ: " + e.message;'),
};
const src = new URL("../../../../", import.meta.url);
// ไฟล์ .ts import กันแบบไม่มีนามสกุลและใช้ "@/" (ตามที่ Next/TS ต้องการ) จึงแปลงให้
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return STUBS[spec];
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { exportKey, glReceipts, missingExports, receiptLines, smtCheck, smtYears } = await import("./receipt.ts");
const { actionError, glHash, lineChanges, parseHistoryAction } = await import("./receipt/history.ts");
const { POST } = await import("./receipt/route.ts");
const { GET: historyGET, PATCH } = await import("./receipt/history/route.ts");
const { POST: bookPOST } = await import("./route.ts");

const BANK = "1101030102.10105", MAIN = "1102050101.202", CR = "1102050101.217", OTHER_201 = "3102010102.201", PRIOR_DIFF = "3102010102.102";
const ACCOUNTS = {
  [MAIN]: { revenue_code: "4301020105.202", diff_under_code: "4301020105.231", diff_over_code: "4301020105.232" },
  [CR]: { revenue_code: "4301020105.245", diff_under_code: "4301020105.251", diff_over_code: "4301020105.252" },
  "1102050102.801": { revenue_code: "4301020104.801", diff_under_code: "4301020104.803", diff_over_code: "4301020104.804" },
};
const STM = [...Object.keys(ACCOUNTS), "1102050101.216"];
const RECEIPT = { receipt_date: "2026-11-24", receipt_no: "40485/70" };
const be = (iso) => `${+iso.slice(0, 4) + 543}${iso.slice(5, 7)}${iso.slice(8)}`;

/** แถว ar_transfer (ค่าเริ่มต้น UC งวด 6910_IP_04 ชุด 0238) */
const tr = (amount, o = {}) => {
  const { source = "UC", batch = "0238", transfer_date = "2026-11-23", ref_doc_no = "6910_IP_04", mou = "70010201", moph = "x", account_code = MAIN, ...rest } = o;
  return {
    source: "smt", smt_key: [source, be(transfer_date), batch, ref_doc_no ?? "", mou, moph].join("|"),
    transfer_date, ref_doc_no, account_code, account_name: null, settles_by_stm: STM.includes(account_code), ...RECEIPT, amount, ...rest,
  };
};
const income = (amount, o = {}) => tr(amount, { account_code: "4301020105.214", ref_doc_no: null, ...o });
const manual = (amount, o = {}) => ({ ...income(amount, o), source: "manual", smt_key: null });
/** ชุดตัดหนี้ของ 6910_IP_04 */
const cut = (id, o = {}) => ({ id, ...RECEIPT, smt_batch: "2026-11-23|0238", rep_no: null, rep_scheme: null, deduction: "0.00", period_month: "2026-10-01", patient_type: "IP", run_no: 4, ...o });
const rep = (id, rep_no, o = {}) => cut(id, { smt_batch: null, rep_no, rep_scheme: "LGO", period_month: null, patient_type: null, run_no: null, ...o });
/** แถวรวมของ ar_ledger ในชุด */
const row = (batch_id, kind, account_code, amount, o = {}) => ({
  batch_id, kind, source: "stm", account_code, account_name: null, entry_date: RECEIPT.receipt_date, prior_year: false,
  lens: false, old_debt: false, old_cash: false, loose: false, debt_batches: kind === "diff" ? [batch_id] : [], n: 1, amount, ...ACCOUNTS[account_code], ...o,
});
/** แถว SMT สดที่ตรงกับเงินโอนในระบบ */
const smtRows = (transfers) => transfers.filter((t) => t.smt_key).map((t) => ({ postingDate: be(t.transfer_date), batchNo: ` ${t.smt_key.split("|")[2]} `, total: Number(t.amount), pmntStts: "P" }));
const smtOf = (transfers) => smtCheck([2569, 2570, 2571].flatMap((fy) => ["UC", "LGO"].map((source) => ({ fy, source, rows: fy === 2570 && source === "UC" ? smtRows(transfers) : [] }))));
const run = (transfers, batches = [], ledger = [], { month = "2026-11", smt = smtOf(transfers), history = [], manual = [] } = {}) => glReceipts(month, { transfers, batches, ledger, manual, smt, history });
const pick = (v) => v.lines.map((l) => [l.code, l.dr, l.cr]);
/** ใบที่ปล่อยต้องสมดุล ไม่มีบรรทัด 0/ติดลบ/สองฝั่ง และเงินฝากบรรทัดเดียวเท่าเงินเข้า */
function released(v, state = "new") {
  assert.deepEqual([v.reasons, v.state], [[], state]);
  assert.equal(v.dr, v.cr);
  assert.ok(v.lines.every((l) => l.dr >= 0 && l.cr >= 0 && (l.dr === 0) !== (l.cr === 0)));
  assert.deepEqual(v.lines.filter((l) => l.code === BANK).map((l) => [l.dr, l.cr]), v.type === "close" ? [] : [[v.money, 0]]);
  return v;
}
function held(v, ...patterns) {
  assert.equal(v.state, "held");
  for (const p of patterns) assert.ok(v.reasons.some((r) => p.test(r)), `${p} ไม่อยู่ใน ${JSON.stringify(v.reasons)}`);
  assert.equal(v.reasons.length, patterns.length, JSON.stringify(v.reasons));
}
/** record ในประวัติของใบ v */
const exported = (v, o = {}) => ({
  id: "1", ...exportKey(v), smt_batch: v.smt_batch, doc_date: v.date, hash: v.hash, lines: v.lines, exported_by: "ก", exported_at: "2026-11-25 09:00", confirmed_by: null, confirmed_at: null, ...o,
});
const CONFIRMED = { confirmed_by: "ข", confirmed_at: "2026-11-26 10:30" };

// ---------- บัญชีและยอด ----------

const cataract = (o = {}) => [row("1", "settle", CR, "-2800.00", o), row("1", "settle", MAIN, "-7000.00"), row("1", "diff", MAIN, "-8712.00")];

test("ต้อกระจก (ตัวเลขหลังการเงินยืนยันข้อ 14): เงิน 9,800 ปิด .202 15,712 และ .217 2,800 ส่วนขาด .231 8,712", () => {
  const [v, ...more] = run([tr("9800.00")], [cut("1")], cataract());
  released(v);
  assert.equal(more.length, 0);
  assert.deepEqual(pick(v), [[BANK, 9800, 0], [MAIN, 0, 15712], [CR, 0, 2800], ["4301020105.231", 8712, 0]]);
  assert.deepEqual(
    [v.type, v.date, v.no, v.transfers, v.docs, v.money, v.settled, v.labor, v.diff, v.dr, v.file],
    ["receipt", "2026-11-24", "40485/70", [["2026-11-23", "0238"]], ["6910_IP_04"], 9800, 9800, 0, 8712, 18512, "gl-receipt-2026-11-24-40485-70.xlsx"],
  );
});

test("L1/G5 (การเงินตอบข้อ 2, 13, 14 วันที่ 2 ธ.ค. 2569): หนี้เลนส์ปีงบ 2570 ปล่อย ; หนี้ UC IP ก่อน 1 ต.ค. 2569 (รวมเลนส์) และหนี้ที่รับเงินบางส่วนก่อน 1 ต.ค. ไม่ปล่อย การเงินคีย์เอง แต่ยังมียอดให้ดู", () => {
  released(run([tr("9800.00")], [cut("1")], cataract({ lens: true }))[0]);
  const [lens] = run([tr("9800.00")], [cut("1")], cataract({ lens: true, old_debt: true }));
  held(lens, /หนี้ UC ผู้ป่วยในก่อน 1 ต\.ค\. 2569 .*\.202.*: 2,800\.00 บาท \(การเงินคีย์ใน GL เอง\)/);
  assert.equal(lens.dr, 18512);
  assert.ok(lens.reasons.every((r) => !/รอการเงินตอบข้อ (2|13|14)\b/.test(r)));
  for (const kind of ["settle", "diff"]) {
    const ledger = [row("1", "settle", MAIN, "-100"), row("1", "diff", MAIN, "-5")].map((g) => (g.kind === kind ? { ...g, old_debt: true } : g));
    held(run([tr("100")], [cut("1")], ledger)[0], /หนี้ UC ผู้ป่วยในก่อน 1 ต\.ค\. 2569 .*: (100|5)\.00 บาท \(การเงินคีย์ใน GL เอง\)/);
  }
  held(run([tr("9800.00")], [cut("1")], cataract({ old_cash: true }))[0], /รับเงินบางส่วนก่อน 1 ต.ค. 2569.*3102010102\.102.*: 2,800\.00 บาท \(การเงินคีย์ใน GL เอง\)/);
});

test("ชุดโอนเดียวหลายไฟล์: รวมต่อบัญชีต่อฝั่ง เงินรับกับรายการหักไม่หักกลบ และ Dr/Cr ของลูกหนี้เดียวกันแยกบรรทัด", () => {
  const [v] = run(
    [
      tr("5000.00"), tr("3000.10", { ref_doc_no: "6911_IP_01" }), tr("100", { ref_doc_no: "6911_IP_01", account_code: CR }),
      income("1000.55"), income("2.45", { ref_doc_no: "x" }), income("-200.00", { ref_doc_no: "OP REFER" }),
    ],
    [cut("1"), cut("2", { period_month: "2026-11-01", run_no: 1 })],
    [row("1", "settle", MAIN, "-5000"), row("1", "diff", MAIN, "300"), row("2", "settle", MAIN, "-3000.10"), row("2", "settle", CR, "-100"), row("2", "diff", MAIN, "-50", { prior_year: true })],
  );
  released(v);
  assert.deepEqual(pick(v), [
    [BANK, 8903.1, 0],
    [MAIN, 0, 8050.1], [CR, 0, 100],
    ["4301020105.214", 0, 1003], ["4301020105.232", 0, 300],
    [MAIN, 300, 0], [OTHER_201, 50, 0], ["4301020105.214", 200, 0], // หนี้ UC ปีงบก่อน (การเงิน 3 ธ.ค. 2569 ข้อ 9)
  ]);
  assert.deepEqual([v.transfers, v.diff], [[["2026-11-23", "0238"]], -250]);
});

test("ส่วนปรับลดค่าแรง: ก่อนหัก 6,121,061.38 หัก 1,118,527 เงินฝากบรรทัดเดียว 5,002,534.38", () => {
  const [v] = run([tr("5002534.38")], [cut("1", { deduction: "1118527.00" }), cut("2", { deduction: "0.00" })], [row("1", "settle", MAIN, "-6000000"), row("2", "settle", MAIN, "-121061.38")]);
  released(v);
  assert.deepEqual(pick(v), [[BANK, 5002534.38, 0], [MAIN, 0, 6121061.38], ["4301020105.265", 1118527, 0]]);
  assert.deepEqual([v.settled, v.labor], [6121061.38, 1118527]);
});

test("ข้อ 10: ส่วนขาด .217 ลง 4301020105.251 ปล่อยได้", () => {
  const [v] = run([tr("100", { account_code: CR })], [cut("1")], [row("1", "settle", CR, "-100"), row("1", "diff", CR, "-30")]);
  assert.deepEqual(pick(released(v)), [[BANK, 100, 0], [CR, 0, 130], ["4301020105.251", 30, 0]]);
});

test("ยังตัดไม่ครบ มีเงินเพิ่มหลังตัด ตัดเกิน หรือขาดกับเกินคนละงวด = ไม่ปล่อยพร้อมยอด", () => {
  const settle = [row("1", "settle", MAIN, "-9800")];
  held(run([tr("10000.01")], [cut("1")], settle)[0], /เงินเข้า 10,000\.01 บาท ลงเงินฝากได้ 9,800\.00 บาท ยอดยังไม่ตัดหนี้ 200\.01 บาท \(6910_IP_04 ชุดโอน 23 พ\.ย\. 2569 0238 200\.01 บาท\)/);
  held(run([tr("9800")])[0], /ยอดยังไม่ตัดหนี้ 9,800\.00 บาท/, /ไม่มียอดที่ลงบัญชีได้/);
  // เงินเพิ่มที่ลงรับใบเดียวกันแล้ว กับที่ยังรอออกใบเสร็จ
  held(run([tr("9800"), tr("50", { mou: "70010401", account_code: CR })], [cut("1")], settle)[0], /ยอดยังไม่ตัดหนี้ 50\.00 บาท/);
  held(run([tr("9800"), tr("50", { mou: "70010401", receipt_date: null, receipt_no: null })], [cut("1")], settle)[0], /ชุดโอน 23 พ\.ย\. 2569 0238 มีเงินอีก 50\.00 บาท ที่รอออกใบเสร็จหรืออยู่ใบเสร็จอื่น/);
  held(run([tr("9700")], [cut("1")], settle)[0], /ยอดยังไม่ตัดหนี้ −100\.00 บาท/);
  // ยอดรวมตรงกันแต่คนละงวด
  const [v] = run([tr("9900"), tr("100", { ref_doc_no: "6910_IP_05" })], [cut("1"), cut("2", { run_no: 5 })], [...settle, row("2", "settle", MAIN, "-200")]);
  held(v, /ยอดยังไม่ตัดหนี้ 0\.00 บาท \(6910_IP_04 .* 100\.00 บาท, 6910_IP_05 .* −100\.00 บาท\)/);
});

// ---------- G2: เทียบ SMT สด ----------

test("G2: ยอดชุดโอนต้องเท่า SMT สดทุกแถวสถานะ P ของทุกแหล่ง รวมกองทุนที่ไม่ได้นำเข้า", () => {
  const transfers = [income("100.10"), income("5", { mou: "70010102", receipt_date: null, receipt_no: null })];
  const year = (uc, lgo = { rows: [] }) => ({ smt: smtCheck([{ fy: 2570, source: "UC", ...uc }, { fy: 2570, source: "LGO", ...lgo }]) });
  const one = [transfers[0]], rows = smtRows(one);
  released(run(one, [], [], year({ rows }))[0]);
  // สองแหล่งในชุดเดียว และแถวรอโอนไม่นับ
  released(run([income("60.10"), income("40", { source: "LGO" })], [], [], year({ rows: smtRows([income("60.10")]) }, { rows: [...smtRows([income("40")]), { ...rows[0], total: 9, pmntStts: "W" }] }))[0]);
  held(run(one, [], [], year({ rows: [...rows, { ...rows[0], total: 7.25 }] }))[0], /ชุดโอน 23 พ\.ย\. 2569 0238 ใน SMT 107\.35 บาท ไม่เท่ากับในระบบ 100\.10 บาท/);
  // ยอดในระบบนับแถวที่รอออกใบเสร็จด้วย (ใบยังไม่ปล่อยเพราะชุดโอนไม่ครบใบ แต่ SMT ตรง)
  held(run(transfers, [], [], year({ rows: smtRows(transfers) }))[0], /มีเงินอีก 5\.00 บาท/);
  held(run(one, [], [], year({ rows: [] }))[0], /ไม่พบชุดโอน 23 พ\.ย\. 2569 0238 ใน SMT/);
  held(run(one, [], [], year({ rows }, { error: "หมดเวลารอ" }))[0], /ยังเทียบยอดกับ SMT ไม่ได้ \(LGO หมดเวลารอ\)/);
  held(run(one, [], [], { smt: smtCheck([]) })[0], /ยังเทียบยอดกับ SMT ไม่ได้ \(ยังไม่ได้ดึงข้อมูลปีงบนี้/);
});

test("G2: ดึงไม่ได้ปีเดียวไม่กันใบของปีงบอื่น ; smtYears ครอบปีงบของวันโอนทุกใบที่ต้องตรวจ รวมใบเดือนอื่นที่ไฟล์ปิดส่วนต่างเกี่ยวข้อง", () => {
  const old = income("10", { batch: "0001", transfer_date: "2026-09-30", receipt_no: "40485/1" }), recent = income("20");
  const smt = smtCheck([{ fy: 2569, source: "UC", error: "ล่ม" }, { fy: 2569, source: "LGO" }, { fy: 2570, source: "UC", rows: smtRows([recent]) }, { fy: 2570, source: "LGO" }]);
  const vs = run([old, recent], [], [], { smt });
  held(vs[0], /ชุดโอน 30 ก\.ย\. 2569 0001 ยังเทียบยอดกับ SMT ไม่ได้ \(UC ล่ม\)/);
  released(vs[1]);
  const data = { transfers: [old, recent], batches: [], ledger: [], manual: [], history: [] };
  assert.deepEqual([smtYears("2026-11", data), smtYears("2026-12", data)], [[2569, 2570], []]);
  const close = { ...data, transfers: [tr("100", { transfer_date: "2026-09-30" })], batches: [cut("1", { smt_batch: "2026-09-30|0238" })], ledger: [row("1", "diff", MAIN, "-1", { entry_date: "2026-12-01" })] };
  assert.deepEqual(smtYears("2026-12", close), [2569]);
});

// ---------- G3, G6, G7, G9 และกฎรอการเงิน ----------

test("กฎรอการเงิน: OP .216, OP 3102010102.201, PPFS มี/ไม่มีงวด, .201 อื่น, แถวเพิ่มเอง, ไม่มีเลขใบเสร็จ, บัญชีใช้ไม่ได้", () => {
  const PPFS = { mou: "69160301", account_code: OTHER_201 };
  const open = [/ยอดยังไม่ตัดหนี้/, /ไม่มียอดที่ลงบัญชีได้/];
  const one = (amount, o) => run([tr(amount, o)])[0];
  held(one("500", { ref_doc_no: "6910_OP_01", account_code: "1102050101.216" }), ...open, /ผู้ป่วยนอก.*: 500\.00 บาท \(รอการเงินตอบข้อ 3, 8\)/);
  held(one("500", { ref_doc_no: "6909_OP_01", mou: "69010406", account_code: OTHER_201 }), /ข้อ 3, 8/, /500\.00 บาท \(รอการเงินตอบข้อ 7\)/);
  for (const ref_doc_no of ["6810_OP_01", "6812_IP_02", "6901_OP_03", "6909_IP_08"])
    assert.deepEqual(pick(released(one("500", { ...PPFS, ref_doc_no }))), [[BANK, 500, 0], [OTHER_201, 0, 500]]);
  for (const ref_doc_no of [null, "DDSA 1"]) held(one("500", { ...PPFS, ref_doc_no }), /ข้อ 7/);
  for (const ref_doc_no of ["6809_OP_01", "6908_OP_01_อุทธรณ์", "6910_OP_01"]) held(one("500", { ...PPFS, ref_doc_no }), /ข้อ 3, 8/, /ข้อ 7/);
  for (const ref_doc_no of ["6809_IP_01", "6910_IP_01", "6813_IP_01", "6900_IP_01", "6908_IP_01_อุทธรณ์"]) held(one("500", { ...PPFS, ref_doc_no }), /ข้อ 11/, /ข้อ 7/);
  held(one("500", { ...PPFS, source: "LGO", ref_doc_no: "6908_IP_01" }), /ข้อ 7/);
  held(one("500", { ref_doc_no: "OP REFER 1", mou: "69010501", account_code: OTHER_201 }), /ข้อ 7/);
  // P&P เหมาจ่าย (รายได้ ไม่ใช่ .201) และรายได้ของผู้ป่วยนอกปล่อยได้
  released(income("500", {}) && run([income("500", { mou: "70160301", account_code: "4301020105.217" })])[0]);
  released(one("500", { mou: "70160301", ref_doc_no: "6910_OP_01", account_code: "4301020105.223" }));
  held(run([manual("500")])[0], /เพิ่มเอง.* 500\.00 บาท ไม่รู้บัญชีเงินฝาก/);
  held(one("500", { source: "SSS", account_code: "4301020105.214" }), /ไม่ใช่เงินโอน UC\/อปท\./);
  held(run([income("500", { receipt_no: null })])[0], /ไม่มีเลขที่ใบเสร็จ/);
  held(run([income("500", { account_code: "2103010103.101" })])[0], /ไม่ใช่หมวดที่ส่ง GL ได้: 2103010103\.101 500\.00 บาท/);
  held(run([tr("10")], [cut("1")], [row("1", "settle", MAIN, "-10"), row("1", "diff", MAIN, "-5", { diff_under_code: null })])[0], /บัญชียังไม่กำหนด.*ส่วนต่างค่ารักษาที่สูงกว่าข้อตกลง 5\.00 บาท/);
});

test("G3/ข้อ 11: เงิน UC IP ปล่อยเฉพาะลูกหนี้งวดเปล่าๆ ที่ตัดครบ, P&P ที่ยืนยันแล้ว และเงินเรียกคืนทุกกองทุนที่บัญชีถูกปี", () => {
  // เงินเรียกคืนติดลบจึงมีเงินอื่นในชุดโอนเดียวกันให้ยอดสุทธิเป็นบวก
  const two = (amount, o) => run([income("50000"), tr(amount, o)])[0];
  const base = { moph: MAIN, mou: "70010201" };
  const recall = { ...base, ref_doc_no: "6910_IP_07_อุทธรณ์", account_code: "4301020105.231" };
  assert.deepEqual(pick(released(two("-20529.31", recall))), [[BANK, 29470.69, 0], ["4301020105.214", 0, 50000], ["4301020105.231", 20529.31, 0]]);
  // ข้ามปี: งวด 6907 รับใบเสร็จปีงบ 2570 ไม่ใช้งบปีของ SMT
  assert.deepEqual(pick(released(two("-20529.31", { ...recall, ref_doc_no: "6907_IP_07_อุทธรณ์", account_code: OTHER_201 }))).at(-1), [OTHER_201, 20529.31, 0]);
  // บัญชีผิดปี, ยอดบวก, กองทุนอื่น, งวดเปล่าๆ, งวดก่อนเริ่มสมุดที่ลง .231
  held(two("-10", { ...recall, account_code: OTHER_201 }), /ข้อ 11/, /ข้อ 7/);
  held(two("-10", { ...recall, ref_doc_no: "6907_IP_07_อุทธรณ์" }), /ข้อ 11/);
  held(two("10", recall), /ข้อ 11/);
  // เงินเรียกคืนกองทุนอื่น (DMIS/เลนส์ .222, รายได้ .228) ลง .231 เหมือน .202 (ข้อ 12 วันที่ 3 ธ.ค. 2569)
  for (const o of [{ mou: "70010402", moph: "1102050101.222" }, { mou: "70010406", moph: "4301020105.228" }])
    assert.deepEqual(pick(released(two("-10", { ...recall, ...o }))).at(-1), ["4301020105.231", 10, 0]);
  // งวดเปล่าๆ ยอดติดลบใน .231 = เงินที่มาหลังตัดหนี้ครบ ลงตามกฎเงินเรียกคืน (lateAccount, ข้อ 13)
  assert.deepEqual(pick(released(two("-10", { ...recall, ref_doc_no: "6910_IP_07" }))).at(-1), ["4301020105.231", 10, 0]);
  held(two("-10", { ...recall, mou: "69010201", ref_doc_no: "6809_IP_01_อุทธรณ์" }), /ข้อ 11/);
  // .228 ทุกกรณี และ DMIS อุทธรณ์ที่ลงลูกหนี้
  for (const [amount, ref_doc_no] of [["500", "6910_IP_01_อุทธรณ์"], ["500", "6910_IP_04"], ["-500", "6910_IP_04"]])
    held(two(amount, { mou: "70010406", moph: "4301020105.228", ref_doc_no, account_code: "4301020105.228" }), /ยังไม่ยืนยันวิธีลงบัญชี.*(−|)500\.00 บาท \(รอการเงินตอบข้อ 11\)/);
  held(two("9800", { ref_doc_no: "6910_IP_01_อุทธรณ์" }), /ยอดยังไม่ตัดหนี้ 9,800\.00 บาท/, /ข้อ 11/);
  // P&P ฝั่ง IP
  const pp = { mou: "70160301", account_code: "4301020105.223" };
  released(two("5", { ...pp, ref_doc_no: "6910_IP_04" }));
  for (const ref_doc_no of ["6910_IP_04_อุทธรณ์", "6909_IP_08"]) held(two("5", { ...pp, ref_doc_no }), /ข้อ 11/);
  held(two("-5", { ...pp, ref_doc_no: "6910_IP_04_อุทธรณ์" }), /ข้อ 11/); // เงินเรียกคืน P&P ไม่ใช่ isIpRecall ยังรอการเงิน
  held(two("5", { ...pp, mou: "70010402", ref_doc_no: "6910_IP_04" }), /ข้อ 11/);
});

test("ข้อ 9.1/13: เงิน UC IP ที่ไม่มีหนี้ให้ตัด (lateAccount) ปล่อยเมื่อบัญชีตรงกับปีงบของเลขงวด ; บัญชีอื่น ผู้ป่วยนอกใน .201 และ P&P ยังพัก", () => {
  const two = (amount, o) => run([income("50000"), tr(amount, { moph: MAIN, ...o })])[0];
  // ปีงบเดียวกัน: Dr เงินฝาก / Cr .232 ; ข้ามปีงบ: Cr 3102010102.201
  for (const ref_doc_no of ["6910_IP_04", "6910_IP_07_อุทธรณ์"]) {
    assert.deepEqual(pick(released(two("300", { ref_doc_no, account_code: "4301020105.232" }))), [[BANK, 50300, 0], ["4301020105.214", 0, 50000], ["4301020105.232", 0, 300]]);
    held(two("300", { ref_doc_no, account_code: OTHER_201 }), /ข้อ 11/, /ข้อ 7/);
  }
  for (const ref_doc_no of ["6907_IP_02", "6907_IP_07_อุทธรณ์"]) {
    assert.deepEqual(pick(released(two("300", { ref_doc_no, account_code: OTHER_201 }))), [[BANK, 50300, 0], [OTHER_201, 0, 300], ["4301020105.214", 0, 50000]]);
    held(two("300", { ref_doc_no, account_code: "4301020105.232" }), /ข้อ 11/);
  }
  held(two("300", { ref_doc_no: "6910_OP_04", account_code: OTHER_201 }), /ข้อ 3, 8/, /ข้อ 7/); // ผู้ป่วยนอกไม่ใช่กติกานี้
  held(two("300", { ref_doc_no: "6910_IP_04", account_code: "4301020105.232", moph: "x" }), /ข้อ 11/); // mophId ไม่ใช่ลูกหนี้/รายได้ UC
  held(two("300", { ref_doc_no: "6910_IP_04_อุทธรณ์", mou: "70160301", account_code: "4301020105.232" }), /ข้อ 11/); // P&P
});

test("G6: เลขที่ใบเสร็จเดียวกันคนละวัน (คนละเดือน, เว้นวรรคหัวท้าย, ในชุดตัดหนี้) ไม่ปล่อยทุกใบ", () => {
  const transfers = [income("100"), income("200", { batch: "0240", receipt_date: "2026-12-01", receipt_no: " 40485/70 " }), income("300", { batch: "0250", receipt_no: "40485/71" })];
  const [a, ok] = run(transfers);
  held(a, /เลขที่ใบเสร็จนี้มีหลายวันที่: 24 พ\.ย\. 2569, 1 ธ\.ค\. 2569/);
  released(ok);
  held(run(transfers, [], [], { month: "2026-12" })[0], /หลายวันที่/);
  assert.equal(run([income("1", { receipt_no: " 40485/70 " })])[0].no, "40485/70");
});

test("G7/G9: ใบเสร็จเดียวหลายชุดโอน และเงินเข้าสุทธิไม่มากกว่า 0 ไม่ปล่อย ; บรรทัดเงินฝากติดลบอยู่ฝั่ง Cr", () => {
  held(run([income("100"), income("50", { batch: "0240" })])[0], /หลายชุดโอน: ชุดโอน 23 พ\.ย\. 2569 0238, ชุดโอน 23 พ\.ย\. 2569 0240/);
  const [neg] = run([income("100", { ref_doc_no: "a" }), income("-250.25", { ref_doc_no: "b" })]);
  held(neg, /เงินเข้าสุทธิ −150\.25 บาท ไม่มากกว่า 0/);
  assert.deepEqual(pick(neg), [[BANK, 0, 150.25], ["4301020105.214", 0, 100], ["4301020105.214", 250.25, 0]]);
  held(run([income("100", { ref_doc_no: "a" }), income("-100", { ref_doc_no: "b" })])[0], /เงินเข้าสุทธิ 0\.00 บาท ไม่มากกว่า 0/);
});

// ---------- อปท. ----------

const LGO = { source: "LGO", batch: "3477", ref_doc_no: "690100077", mou: "70086001", account_code: "1102050102.801" };

test("อปท.: REP ใบเดียวรวมส่วนต่างปีก่อน .102 ปล่อยได้แม้เป็นหนี้เก่า ; old_cash ไม่ปล่อย ; REP เดียวหลายใบเสร็จไม่ปล่อยทั้งสองใบแม้คนละเดือน", () => {
  const ledger = [row("1", "settle", LGO.account_code, "-900"), row("1", "diff", LGO.account_code, "-100", { prior_year: true }), row("1", "diff", LGO.account_code, "-20")];
  const transfers = [tr("950", LGO), tr("-50", { ...LGO, mou: "69086001" })];
  const [v] = run(transfers, [rep("1", "690100077")], ledger);
  released(v);
  assert.deepEqual(pick(v), [[BANK, 900, 0], [LGO.account_code, 0, 1020], [PRIOR_DIFF, 100, 0], ["4301020104.803", 20, 0]]);
  held(run(transfers, [rep("1", "690100077")], ledger.map((g) => ({ ...g, old_cash: true })))[0], /รับเงินบางส่วนก่อน/);

  // ตัดด้วยใบล่าสุด (ธ.ค.) ใบ พ.ย. มีแต่เงิน ; คนละชุดโอน
  const later = { receipt_date: "2026-12-01", receipt_no: "40485/80" };
  const two = [[tr("400", LGO), tr("500", { ...LGO, batch: "3500", transfer_date: "2026-11-28", ...later })], [rep("1", "690100077", later)], [row("1", "settle", LGO.account_code, "-900", { entry_date: "2026-12-01" })]];
  held(run(...two)[0], /REP 690100077 มีเงินอีก 500\.00 บาท/, /ชุดตัดหนี้ #1 ใช้ใบเสร็จไม่ตรงกับเงินโอน/, /ยอดยังไม่ตัดหนี้ 400\.00 บาท \(REP 690100077 400\.00 บาท\)/, /ไม่มียอดที่ลงบัญชีได้/);
  held(run(...two, { month: "2026-12" })[0], /REP 690100077 มีเงินอีก 400\.00 บาท/, /ยอดยังไม่ตัดหนี้ −400\.00 บาท/);
});

// ---------- G4: ส่วนต่าง ----------

test("diff: วันเดียวกับใบเสร็จอยู่ในใบเสร็จ นอกนั้นอยู่ไฟล์ปิดส่วนต่างของวันที่แถว ข้ามเดือนไม่ตกหล่นไม่ซ้ำ", () => {
  const transfers = [tr("100")];
  const batches = [cut("1"), cut("2")]; // ชุด 2 = ปิดส่วนต่างอย่างเดียว
  const ledger = [
    row("1", "settle", MAIN, "-100"), row("1", "diff", MAIN, "-1"), row("2", "diff", MAIN, "-2"),
    row("1", "diff", MAIN, "-4", { entry_date: "2026-11-28" }), row("2", "diff", MAIN, "8", { entry_date: "2026-11-28" }),
    row("1", "diff", MAIN, "-16", { entry_date: "2026-12-01", prior_year: true }),
  ];
  const [nov, dec, oct] = ["2026-11", "2026-12", "2026-10"].map((month) => run(transfers, batches, ledger, { month }));
  assert.deepEqual([nov, dec, oct].map((vs) => vs.map((v) => [v.type, v.date, v.file])), [
    [["receipt", "2026-11-24", "gl-receipt-2026-11-24-40485-70.xlsx"], ["close", "2026-11-28", "gl-close-diff-2026-11-28.xlsx"]],
    [["close", "2026-12-01", "gl-close-diff-2026-12-01.xlsx"]],
    [],
  ]);
  for (const v of [...nov, ...dec]) released(v);
  assert.deepEqual(pick(nov[0]), [[BANK, 100, 0], [MAIN, 0, 103], ["4301020105.231", 3, 0]]);
  assert.deepEqual(pick(nov[1]), [[MAIN, 0, 4], ["4301020105.232", 0, 8], [MAIN, 8, 0], ["4301020105.231", 4, 0]]);
  assert.deepEqual(pick(dec[0]), [[MAIN, 0, 16], [OTHER_201, 16, 0]]);
  assert.equal([...nov, ...dec].reduce((s, v) => s + v.diff, 0), 1 + 2 + 4 - 8 + 16);
});

test("G4: ไฟล์ปิดส่วนต่างรอใบเสร็จทุกใบของหนี้และของเอกสารเดียวกันผ่าน รวมใบเดือนก่อน/เดือนหลัง ใบที่ยังไม่ออก และที่ไม่รู้ว่าเกี่ยวกับใบใด", () => {
  const B = { batch: "0300", transfer_date: "2026-11-30", receipt_date: "2026-12-01", receipt_no: "40485/90" };
  const diff = (o = {}) => row("1", "diff", MAIN, "-5", { entry_date: "2026-12-02", debt_batches: ["1", "2"], ...o });
  const settle1 = row("1", "settle", MAIN, "-100"), settle2 = row("2", "settle", MAIN, "-50", { entry_date: "2026-12-01" });
  const cut2 = cut("2", { smt_batch: "2026-11-30|0300", receipt_date: B.receipt_date, receipt_no: B.receipt_no });
  const transfers = [tr("100"), tr("50", { ...B, mou: "70010401" })];
  const close = (t, b, l, o = {}) => run(t, b, l, { month: "2026-12", ...o }).find((v) => v.type === "close");
  released(close(transfers, [cut("1"), cut2], [settle1, settle2, diff()]));
  // ใบเดือนก่อนยังตัดไม่ครบ
  held(close([tr("101"), transfers[1]], [cut("1"), cut2], [settle1, settle2, diff()]), /ต้องรอใบเสร็จที่เกี่ยวข้องผ่านก่อน: 40485\/70 \(24 พ\.ย\. 2569\)$/);
  // ใบเดือนก่อนเทียบ SMT ไม่ได้
  held(close(transfers, [cut("1"), cut2], [settle1, settle2, diff()], { smt: smtOf([transfers[1]]) }), /40485\/70/);
  // เอกสารเดียวกันมีเงินใบอื่นที่ยังไม่ตัด (หนี้นี้ไม่เกี่ยว) และเงินที่รอออกใบเสร็จ
  held(close(transfers, [cut("1")], [settle1, diff({ debt_batches: ["1"] })]), /40485\/90 \(1 ธ\.ค\. 2569\)/);
  held(close([transfers[0], { ...transfers[1], receipt_date: null, receipt_no: null }], [cut("1")], [settle1, diff({ debt_batches: ["1"] })]), /ผ่านก่อน: เงินที่รอออกใบเสร็จ/);
  // ใบเสร็จก่อนเริ่มหลักใหม่, หนี้ที่มีการตัดไม่ผูกใบเสร็จ, ชุดที่ไม่รู้จัก
  const sep = cut("3", { smt_batch: "2026-09-15|3271", receipt_date: "2026-09-16", receipt_no: null });
  held(close([transfers[0]], [cut("1"), sep], [settle1, diff({ debt_batches: ["1", "3"] })]), /ไม่มีเลขที่ \(16 ก\.ย\. 2569\)/);
  held(close([transfers[0]], [cut("1")], [settle1, diff({ debt_batches: ["1"], loose: true })]), /ไม่รู้ว่าเกี่ยวกับใบเสร็จใด/);
  held(close([transfers[0]], [cut("1")], [settle1, diff({ debt_batches: ["1", "99"] })]), /ไม่รู้ว่าเกี่ยวกับใบเสร็จใด/);
  // อปท.: REP เดียวกัน
  const lgo = [[tr("10", LGO)], [rep("1", "690100077")], [row("1", "settle", LGO.account_code, "-9"), row("1", "diff", LGO.account_code, "-1", { entry_date: "2026-12-02" })]];
  held(close(...lgo), /40485\/70/);
});

test("G4: ส่วนต่างที่อยู่ในใบเสร็จเองรอใบอื่นของหนี้เดียวกันด้วย (ตัดลำดับไหนก็ไม่ลงส่วนขาดก่อนรับเงินครบ) แต่ใบที่ไม่มีส่วนต่างไม่ติด", () => {
  const B = { batch: "0300", transfer_date: "2026-11-27", receipt_date: "2026-11-28", receipt_no: "40485/90" };
  const cut2 = cut("2", { smt_batch: "2026-11-27|0300", receipt_date: B.receipt_date, receipt_no: B.receipt_no });
  const ledger = [row("1", "settle", MAIN, "-100"), row("2", "settle", MAIN, "-50", { entry_date: B.receipt_date }), row("2", "diff", MAIN, "-5", { entry_date: B.receipt_date, debt_batches: ["1", "2"] })];
  for (const v of run([tr("100"), tr("50", B)], [cut("1"), cut2], ledger)) released(v);
  const [a, b] = run([tr("101"), tr("50", B)], [cut("1"), cut2], ledger);
  held(a, /ยอดยังไม่ตัดหนี้ 1\.00 บาท/);
  held(b, /ต้องรอใบเสร็จที่เกี่ยวข้องผ่านก่อน: 40485\/70/);
  const [c, d] = run([tr("100"), tr("51", B)], [cut("1"), cut2], ledger);
  released(c);
  held(d, /ยอดยังไม่ตัดหนี้ 1\.00 บาท/);
});

test("ไฟล์ปิดส่วนต่างใช้กฎหนี้เก่า เลนส์ และบัญชีที่ยังไม่กำหนด ; ส่วนขาด/ส่วนเกิน .217 ปล่อยได้", () => {
  const close = (account, amount, o) => run([tr("100")], [cut("1")], [row("1", "settle", MAIN, "-100"), row("1", "diff", account, amount, { entry_date: "2026-12-01", ...o })], { month: "2026-12" })[0];
  held(close(CR, "-50", { prior_year: true, lens: true, old_debt: true }), /ก่อน 1 ต\.ค\. 2569 .*การเงินคีย์ใน GL เอง/);
  released(close(CR, "-50", { lens: true }));
  held(close(MAIN, "-50", { diff_under_code: null }), /บัญชียังไม่กำหนด/);
  for (const amount of ["-50", "50"]) released(close(CR, amount));
  released(close(CR, "-50", { prior_year: true }));
});

// ---------- อื่นๆ ----------

test("วันที่ถูกเลื่อน ใบเสร็จของชุดไม่ตรงเงินโอน ไม่พบเงินโอน และหลายเหตุผลพร้อมกัน", () => {
  const shifted = run([tr("100")], [cut("1")], [row("1", "settle", MAIN, "-100", { entry_date: "2026-12-01" })]);
  held(shifted[0], /ลงวันที่ 1 ธ\.ค\. 2569 ไม่ตรงวันที่ใบเสร็จ/);
  assert.equal(shifted[0].dr, 100);

  const other = { receipt_date: "2026-11-25", receipt_no: "40485/71" };
  const [a, b] = run([tr("100")], [cut("1", other)], [row("1", "settle", MAIN, "-100", { entry_date: other.receipt_date })]);
  held(a, /ชุดตัดหนี้ #1 ใช้ใบเสร็จไม่ตรง/, /ยอดยังไม่ตัดหนี้ 100\.00 บาท/, /ไม่มียอดที่ลงบัญชีได้/);
  held(b, /ไม่พบเงินโอนของใบเสร็จนี้/, /มีเงินอีก 100\.00 บาท/, /ยอดยังไม่ตัดหนี้ −100\.00 บาท/);

  const [many] = run(
    [tr("9800", { receipt_no: null }), tr("30", { ref_doc_no: "6910_OP_01", account_code: "1102050101.216", receipt_no: null }), manual("5", { receipt_no: null })],
    [cut("1", { receipt_no: null })], [...cataract({ lens: true }), row("1", "diff", MAIN, "-1", { old_debt: true })],
  );
  held(many, /ไม่มีเลขที่ใบเสร็จ/, /เพิ่มเอง/, /ยอดยังไม่ตัดหนี้ 30\.00 บาท/, /ข้อ 3, 8/, /ก่อน 1 ต\.ค\. 2569/);
});

test("รหัสผ่าน glCode (.203 → .20301) และบัญชีเดียวกันรวมหลังแปลง", () => {
  const g = (account_code) => ({ account_code, account_name: null, kind: "transfer", revenue_code: null, diff_under_code: null, diff_over_code: null, n: 1, amount: -10 });
  assert.deepEqual(pick(receiptLines("2026-11-24", [g("1102050101.203"), g("1102050101.20301")])), [[BANK, 20, 0], ["1102050101.20301", 0, 20]]);
});

test("ชื่อไฟล์ปลอดภัยและไม่ทับกัน แม้ใบหนึ่งไม่ปล่อย ; เรียงเลขที่แบบตัวเลข", () => {
  const nos = ["40485/60", "40485-60", "40485/9", "../x\\y:*", "A/1", "a/1", "ก.1/2"];
  const vs = run(nos.map((receipt_no, i) => income("1", { batch: `B${i}`, receipt_no, ...(receipt_no === "40485-60" ? { account_code: OTHER_201 } : {}) })));
  const file = Object.fromEntries(vs.map((v) => [v.no, v.file]));
  assert.equal(new Set(vs.map((v) => v.file.toLowerCase())).size, nos.length);
  for (const f of Object.values(file)) assert.match(f, /^gl-receipt-2026-11-24-[\p{L}\p{M}\p{N}_.-]+\.xlsx$/u);
  assert.deepEqual([file["40485/60"], file["40485-60"]].sort(), ["gl-receipt-2026-11-24-40485-60.xlsx", "gl-receipt-2026-11-24-40485-60_2.xlsx"]);
  assert.equal(file["ก.1/2"], "gl-receipt-2026-11-24-ก.1-2.xlsx");
  assert.ok(vs.findIndex((v) => v.no === "40485/9") < vs.findIndex((v) => v.no === "40485/60"));
});

test("SQL: prior_year ข้อความเดียวกับสมุดรายวัน", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const expr = /COALESCE\(l\.kind = 'diff' AND [^\n]*? AS prior_year/;
  assert.equal(expr.exec(read("./receipt/sql.ts"))[0], expr.exec(read("../ar-journal/route.ts"))[0]);
});

// ---------- ประวัติ (pure) ----------

test("hash ขึ้นกับบัญชีและยอดเท่านั้น ไม่ขึ้นกับชื่อหรือลำดับ ; lineChanges บอกยอดเก่า → ใหม่ต่อบัญชี", () => {
  const a = { code: "1", name: "ก", dr: 0.1 + 0.2, cr: 0 }, b = { code: "2", name: "ข", dr: 0, cr: 0.3 };
  assert.equal(glHash([a, b]), glHash([{ ...b, name: "ค" }, { ...a, dr: 0.3 }]));
  assert.match(glHash([a]), /^[0-9a-f]{64}$/);
  for (const other of [[a], [{ ...a, dr: 0.31 }, b], [{ ...a, code: "3" }, b], [{ ...a, dr: 0, cr: 0.3 }, b]]) assert.notEqual(glHash([a, b]), glHash(other));
  assert.equal(lineChanges([a, b], [{ ...a, dr: 5 }, { code: "4", dr: 1, cr: 0 }]), "1 Dr 0.30 → 5.00, 2 Cr 0.30 → 0.00, 4 Dr 0.00 → 1.00");
  assert.equal(lineChanges([a, b], [b, a]), "");
});

test("ประวัติ: ยอดเดิมโหลดซ้ำได้ ยืนยันแล้วไม่มีไฟล์ เปลี่ยนก่อน/หลังยืนยันไม่ปล่อยพร้อมยอดต่อบัญชี ย้ายวันที่ถือว่าเปลี่ยน", () => {
  const before = [income("100")], after = [income("120")];
  const [v] = run(before);
  released(v);
  released(run(before, [], [], { history: [exported(v)] })[0], "again");
  const done = exported(v, CONFIRMED);
  released(run(before, [], [], { history: [done] })[0], "imported");
  held(run(after, [], [], { history: [exported(v)] })[0],
    /เปลี่ยนจากที่ส่งออกเมื่อ 25 พ\.ย\. 2569 09:00 น\. โดย ก \(1101030102\.10105 Dr 100\.00 → 120\.00, 4301020105\.214 Cr 100\.00 → 120\.00\) ถ้ายังไม่นำเข้า GL ให้ยกเลิกประวัติแล้วส่งออกใหม่/);
  held(run(after, [], [], { history: [done] })[0], /เปลี่ยนหลังนำเข้า GL แล้ว \(.*100\.00 → 120\.00\) ให้การเงินทำใบปรับใน GL เอง ระบบไม่สร้างไฟล์ใหม่/);
  // เลขที่เดิมแต่ย้ายวันที่ ; ใบเดิมในเดือนเก่าอยู่ใน missingExports
  const moved = run([income("100", { receipt_date: "2026-12-01" })], [], [], { month: "2026-12", history: [exported(v)] });
  held(moved[0], /วันที่ 24 พ\.ย\. 2569 → 1 ธ\.ค\. 2569/);
  assert.deepEqual([missingExports("2026-11", [], [done]), missingExports("2026-12", moved, [done]), missingExports("2026-11", [v], [done])], [[done], [], []]);
  // record ของไฟล์ปิดส่วนต่างไม่ชนกับใบเสร็จ
  released(run(before, [], [], { history: [exported(v, { kind: "diff" })] })[0]);
  // นำเข้าแล้วแต่ตรวจพบปัญหาภายหลัง: ยังเป็น imported (ไม่มีไฟล์) และบอกเหตุผล
  const [late] = run(before, [], [], { history: [done], smt: smtCheck([]) });
  assert.deepEqual([late.state, late.reasons.length], ["imported", 1]);
});

test("ประวัติ: ใบเสร็จที่เปลี่ยนหลังส่งออกทำให้ไฟล์ปิดส่วนต่างที่เกี่ยวข้องไม่ปล่อย", () => {
  const args = [[tr("100")], [cut("1")], [row("1", "settle", MAIN, "-100"), row("1", "diff", MAIN, "-5", { entry_date: "2026-12-01" })]];
  const [v] = run(...args);
  released(run(...args, { month: "2026-12", history: [exported(v, CONFIRMED)] })[0]);
  held(run(...args, { month: "2026-12", history: [exported(v, { ...CONFIRMED, hash: "x", lines: [] })] })[0], /40485\/70/);
});

test("N1: เงินชุดเดิมที่เปลี่ยนเลขที่ใบเสร็จไม่ปล่อย ทั้งก่อน/หลังยืนยัน เดือนเดียวกันหรือข้ามเดือน ; ยกเลิกประวัติแล้วส่งออกได้", () => {
  const [v] = run([income("100")]);
  assert.equal(v.smt_batch, "2026-11-23|0238");
  for (const o of [{ receipt_no: "40485/71" }, { receipt_no: "40485/71", receipt_date: "2026-12-01" }]) {
    const month = (o.receipt_date ?? RECEIPT.receipt_date).slice(0, 7), again = [income("100", o)];
    held(run(again, [], [], { month, history: [exported(v)] })[0],
      /^ชุดโอน 23 พ\.ย\. 2569 0238 ส่งออกไปแล้วในใบเสร็จ 40485\/70 วันที่ 24 พ\.ย\. 2569 .* ถ้าค้นใน GL แล้วไม่พบใบเดิม ให้ยกเลิกประวัติของใบเดิมแล้วส่งออกใหม่/);
    held(run(again, [], [], { month, history: [exported(v, CONFIRMED)] })[0], /ใบเสร็จ 40485\/70 .* และนำเข้า GL แล้ว ให้การเงินแก้ใน GL เอง ระบบไม่สร้างไฟล์ใหม่$/);
    released(run(again, [], [], { month })[0]); // ยกเลิกแล้ว = ไม่อยู่ในประวัติที่ใช้
  }
  // อปท. ใช้ชุดโอนแบบเดียวกัน
  const lgo = (o) => run([tr("10", { ...LGO, ...o })], [rep("1", "690100077", o)], [row("1", "settle", LGO.account_code, "-10")]);
  const [l] = lgo({});
  assert.equal(released(l).smt_batch, "2026-11-23|3477");
  held(glReceipts("2026-11", {
    transfers: [tr("10", { ...LGO, receipt_no: "40485/71" })], batches: [rep("1", "690100077", { receipt_no: "40485/71" })], ledger: [row("1", "settle", LGO.account_code, "-10")],
    smt: smtOf([tr("10", LGO)]), history: [exported(l, CONFIRMED)], manual: [],
  })[0], /ชุดโอน 23 พ\.ย\. 2569 3477 ส่งออกไปแล้วในใบเสร็จ 40485\/70/);
  // เลขที่เดิม วันเดิม ยอดเท่าเดิม แต่เป็นเงินคนละชุด = เปลี่ยน ไม่ใช่นำเข้าแล้ว
  held(run([income("100", { batch: "0300" })], [], [], { history: [exported(v, CONFIRMED)] })[0], /เปลี่ยนหลังนำเข้า GL แล้ว \(ชุดโอน 23 พ\.ย\. 2569 0238 → ชุดโอน 23 พ\.ย\. 2569 0300\)/);
});

test("N1: แก้วันที่โอนหลังส่งออก (smt_key ไม่เปลี่ยน) ไม่ปล่อย และยังจับได้เมื่อแก้ทั้งวันที่โอนและเลขที่ใบเสร็จ แม้วันใหม่ตรงกับชุดโอนจริงอื่น", () => {
  const real = income("100");
  const [v] = run([real]);
  const move = (o = {}) => ({ ...real, transfer_date: "2026-11-22", ...o });
  const smt = smtOf([real, income("100", { transfer_date: "2026-11-22" })]); // 22 พ.ย. มีชุด 0238 ยอดเท่ากันใน SMT
  const edited = /วันที่โอนไม่ตรงกับ SMT: ชุดโอน 23 พ\.ย\. 2569 0238 แก้เป็น 22 พ\.ย\. 2569/;
  held(run([move()], [], [], { smt })[0], edited);
  held(run([move()], [], [], { smt, history: [exported(v)] })[0], edited);
  const done = run([move()], [], [], { smt, history: [exported(v, CONFIRMED)] })[0];
  assert.deepEqual([done.state, edited.test(done.reasons[0])], ["imported", true]);
  for (const o of [{}, CONFIRMED]) {
    const [both] = run([move({ receipt_no: "40485/99", receipt_date: "2026-12-01" })], [], [], { month: "2026-12", smt, history: [exported(v, o)] });
    assert.equal(both.smt_batch, "2026-11-23|0238");
    held(both, /ส่งออกไปแล้วในใบเสร็จ 40485\/70/, edited);
  }
});

test("parseHistoryAction และสิทธิ์ยกเลิก", () => {
  for (const bad of [null, {}, { action: "x", ids: ["1"] }, { action: "confirm", ids: [] }, { action: "confirm", ids: "1" }, { action: "confirm", ids: [1] }, { action: "confirm", ids: ["1", "1"] },
    { action: "confirm", ids: ["1;"] }, { action: "confirm", ids: ["0"] }, { action: "confirm", ids: Array.from({ length: 201 }, (_, i) => `${i + 1}`) },
    { action: "void", ids: ["1"] }, { action: "void", ids: ["1"], reason: "  " }, { action: "void", ids: ["1"], reason: "ก".repeat(501) }])
    assert.ok("error" in parseHistoryAction(bad), JSON.stringify(bad)?.slice(0, 80));
  assert.equal(parseHistoryAction({ action: "confirm", ids: Array.from({ length: 200 }, (_, i) => `${i + 1}`) }).ids.length, 200);
  assert.deepEqual(parseHistoryAction({ action: "void", ids: ["9"], reason: " ผิด ", reversed: "yes" }), { action: "void", ids: ["9"], reason: "ผิด", notInGl: false, reversed: false });
  assert.deepEqual(parseHistoryAction({ action: "void", ids: ["9"], reason: "ผิด", not_in_gl: true, reversed: true }), { action: "void", ids: ["9"], reason: "ผิด", notInGl: true, reversed: true });
  const st = (o = {}) => [{ id: "1", key: "k", confirmed: false, voided: false, ...o }];
  const conf = { action: "confirm", ids: ["1"] }, undo = { action: "void", ids: ["1"], reason: "ผิด", notInGl: false, reversed: false };
  const both = { ...undo, ids: ["1", "2"] }, mixed = [...st(), { id: "2", key: "m", confirmed: true, voided: false }];
  assert.deepEqual([
    actionError(conf, st(), false), actionError({ ...undo, notInGl: true }, st(), false), actionError({ ...undo, reversed: true }, st({ confirmed: true }), true),
    actionError({ ...both, notInGl: true, reversed: true }, mixed, true),
  ], [null, null, null, null]);
  assert.deepEqual([
    [conf, [], true], [conf, st({ voided: true }), true], [conf, st({ confirmed: true }), true], [undo, st({ voided: true }), true],
    [{ ...undo, reversed: true }, st({ confirmed: true }), false], [{ ...undo, notInGl: true }, st({ confirmed: true }), true],
    [{ ...undo, reversed: true }, st(), true], [{ ...both, reversed: true }, mixed, true], [{ ...both, notInGl: true }, mixed, true],
  ].map((a) => actionError(...a).status), [404, 409, 409, 409, 403, 409, 409, 409, 409]);
  assert.match(actionError(undo, st(), true).error, /ต้องค้นใน GL และยืนยันว่าไม่พบใบนี้ก่อนยกเลิก: k/);
});

test("property: สุ่มเงินโอน การตัด SMT และการยืนยัน/ยกเลิก ไม่ปล่อยเงินเกินหรือซ้ำ", () => {
  let seed = 20261201;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let files = 0, blocked = 0;
  for (let round = 0; round < 40; round++) {
    const state = { transfers: [], batches: [], ledger: [], history: [] };
    /** ไฟล์ที่นำเข้า GL จริง (จำลองคนที่นำเข้าแล้วยืนยันทุกครั้ง) key -> hash */
    const imported = new Map(), importedBanks = new Set();
    for (let step = 0; step < 14; step++) {
      const i = rnd(5), receipt = { receipt_date: `2026-11-1${rnd(8) ? i : 9}`, receipt_no: `R/${rnd(10) ? i : 0}` }, batch = `B${i}`;
      const op = rnd(8);
      if (op <= 2) state.transfers.push(rnd(2) ? tr(100 + rnd(3), { batch, ...receipt, ref_doc_no: "6910_IP_04", mou: `7001020${step % 10}` }) : income(rnd(6) ? 50 : -500, { batch, ...receipt, mou: `70010${100 + step}` }));
      else if (op <= 5) {
        const open = state.transfers.filter((t) => t.smt_key.split("|")[2] === batch && t.settles_by_stm).reduce((s, t) => s + t.amount, 0)
          + state.ledger.filter((g) => g.smt === batch && g.kind === "settle").reduce((s, g) => s + g.amount, 0);
        if (open > 0) {
          const id = `${state.batches.length + 1}`, t = state.transfers.find((x) => x.smt_key.split("|")[2] === batch);
          state.batches.push(cut(id, { smt_batch: `2026-11-23|${batch}`, receipt_date: t.receipt_date, receipt_no: t.receipt_no }));
          state.ledger.push(row(id, "settle", MAIN, -(open - (rnd(5) ? 0 : 1)), { entry_date: t.receipt_date, smt: batch }));
          if (rnd(2)) state.ledger.push(row(id, "diff", MAIN, -7, { entry_date: rnd(2) ? t.receipt_date : "2026-11-25", smt: batch }));
        }
      } else if (op === 6 && state.history.length) {
        const h = state.history[rnd(state.history.length)];
        if (!h.confirmed_at && imported.get(`${h.kind}|${h.key}`) !== h.hash) state.history.splice(state.history.indexOf(h), 1);
      }
      else if (op === 7) {
        // ยกเลิกรับแล้วลงรับใหม่ทั้งชุดด้วยเลขที่อื่น (บางครั้งแก้วันที่โอนด้วย)
        const no = `N/${rnd(6)}`, transfer_date = rnd(3) ? "2026-11-23" : "2026-11-22";
        for (const t of state.transfers) if (t.smt_key.split("|")[2] === batch) Object.assign(t, { receipt_no: no, transfer_date });
        for (const b of state.batches) if (b.smt_batch.endsWith(`|${batch}`)) b.receipt_no = no;
      }
      // SMT มีเงินเพิ่มที่ยังไม่ได้นำเข้าบางครั้ง
      const extra = rnd(6) ? [] : [income(1, { batch: `B${rnd(5)}` })];
      const vs = run(state.transfers, state.batches, state.ledger, { history: state.history, smt: smtOf([...state.transfers, ...extra]) });
      const out = vs.filter((v) => v.state === "new" || v.state === "again");
      blocked += vs.length - out.length;
      const banks = out.flatMap((v) => v.transfers.map((t) => t.join("|")));
      assert.equal(new Set(banks).size, banks.length, "ชุดโอนเดียวอยู่สองไฟล์");
      assert.equal(new Set(out.map((v) => JSON.stringify(exportKey(v)))).size, out.length);
      for (const v of out) {
        files++;
        released(v, v.state);
        const { kind, key } = exportKey(v);
        assert.ok(!imported.has(`${kind}|${key}`), "นำเข้าแล้วแต่ยังปล่อยไฟล์");
        if (v.type === "receipt") {
          const [[date, b]] = v.transfers;
          assert.equal(v.smt_batch, `${date}|${b}`);
          assert.ok(!importedBanks.has(v.smt_batch), "เงินชุดเดิมออกไฟล์ซ้ำหลังเปลี่ยนเลขที่ใบเสร็จ");
          const total = [...state.transfers, ...extra].filter((t) => t.transfer_date === date && t.smt_key.split("|")[2] === b).reduce((s, t) => s + t.amount, 0);
          assert.equal(v.money, total, "เงินฝากในไฟล์ไม่เท่าเงินที่ SMT โอนทั้งชุด");
        }
        if (v.diff) assert.ok(state.ledger.filter((g) => g.kind === "diff" && g.entry_date === v.date).every((g) => v.type === "receipt" || vs.some((x) => x.type === "receipt" && x.date === state.batches.find((y) => y.id === g.batch_id).receipt_date && !x.reasons.length)));
        const active = state.history.filter((h) => h.kind === kind && h.key === key);
        if (v.state === "new") {
          assert.equal(active.length, 0);
          assert.ok(!v.smt_batch || !state.history.some((h) => h.smt_batch === v.smt_batch)); // unique (smt_batch)
          state.history.push(exported(v, { id: `${step}` }));
        } else assert.deepEqual(active.map((h) => h.hash), [v.hash]);
      }
      // นำเข้า GL และยืนยันบางใบ
      for (const h of state.history) {
        if (h.confirmed_at || rnd(3)) continue;
        Object.assign(h, CONFIRMED);
        imported.set(`${h.kind}|${h.key}`, h.hash);
        if (h.smt_batch) importedBanks.add(h.smt_batch);
      }
    }
  }
  assert.ok(files > 50 && blocked > 200, `${files} ${blocked}`); // ต้องได้ลองทั้งสองทาง
});

// ---------- route ----------

/**
 * ฐานจำลองแบบ REPEATABLE READ: snapshot ของประวัติเริ่มที่คำสั่งแรกที่ไม่ใช่ SET/LOCK, LOCK TABLE รอคิว, เขียนแล้วเห็นเมื่อ COMMIT, throw = ROLLBACK
 * INSERT ตรวจ unique (kind, key) และ (smt_batch) กับข้อมูลที่ commit แล้วจริง
 */
function fakeDb({ transfers = [], batches = [], ledger = [], manual = [], unlinked = [], history = [], books = [], receipts = [] } = {}) {
  const tick = () => new Promise((r) => setImmediate(r));
  let queue = Promise.resolve();
  const db = {
    history, log: [], now: "2026-11-25 09:00", fail: null,
    async query(sql, params) {
      db.log.push([sql, params]);
      if (db.fail) throw db.fail;
      return db.history.filter((h) => h.doc_date >= params[0] && h.doc_date <= params[1]);
    },
    async transaction(fn) {
      let snapshot, release;
      const writes = [];
      const tx = async (sql, params = []) => {
        db.log.push([sql, params]);
        await tick();
        if (sql.startsWith("SET ")) return assert.equal(snapshot, undefined), [];
        if (db.fail?.sql.test(sql)) throw db.fail.error;
        if (sql.startsWith("LOCK TABLE gl_receipt_export")) {
          const before = queue;
          queue = new Promise((r) => (release = r));
          await before;
          return [];
        }
        snapshot ??= structuredClone(db.history);
        if (sql.startsWith("INSERT")) {
          assert.ok(release, "เขียนโดยไม่ถือ lock");
          const rows = JSON.parse(params[0]);
          db.beforeInsert?.();
          assert.ok(rows.every((r) => (r.kind === "receipt") === !!r.smt_batch)); // CHECK
          if (rows.some((r) => db.history.some((h) => !h.void_at && ((h.kind === r.kind && h.key === r.key) || (r.smt_batch && h.smt_batch === r.smt_batch))))) throw Object.assign(new Error("duplicate key"), { code: "23505" });
          writes.push(() => db.history.push(...rows.map((r, i) => ({ id: `${db.history.length + i + 1}`, ...r, exported_by: params[1], exported_at: db.now, confirmed_by: null, confirmed_at: null, void_by: null, void_at: null, void_reason: null }))));
          return [];
        }
        if (sql.startsWith("UPDATE")) {
          assert.ok(release, "เขียนโดยไม่ถือ lock");
          const [ids, by, reason, force] = params;
          const hit = snapshot.filter((h) => ids.includes(h.id) && !h.void_at && (!h.confirmed_at || force));
          const set = sql.includes("void_by = $2") ? { void_by: by, void_at: db.now, void_reason: reason } : { confirmed_by: by, confirmed_at: db.now };
          writes.push(() => hit.forEach((h) => Object.assign(db.history.find((x) => x.id === h.id), set)));
          return hit;
        }
        if (sql.includes("id = ANY")) return snapshot.filter((h) => params[0].includes(h.id)).map((h) => ({ id: h.id, key: h.key, confirmed: !!h.confirmed_at, voided: !!h.void_at }));
        if (sql.includes("FROM gl_receipt_export")) return snapshot.filter((h) => !h.void_at);
        if (sql.includes("FROM ar_transfer")) return transfers;
        if (sql.includes("l.source = 'manual'")) return manual;
        if (sql.includes("FROM fwf_card_release")) return books;
        if (sql.startsWith("SELECT rcpno, entry_date::text")) return receipts;
        if (sql.includes("JOIN stm_file f ON f.id = b.stm_file_id\nWHERE b.smt_batch IS NULL")) return unlinked;
        return sql.includes("JOIN ar_ledger") ? ledger : batches;
      };
      try {
        const result = await fn(tx);
        writes.forEach((w) => w());
        if (writes.length) db.afterCommit?.();
        return result;
      } finally {
        release?.();
      }
    },
  };
  globalThis.db = db;
  globalThis.fetchSmt = async (fy, today, source) => {
    db.log.push([`SMT ${fy} ${source}`]);
    return fy === 2570 && source === "UC" ? smtRows(transfers) : [];
  };
  return db;
}
const login = (name = "การเงิน", role = "user") => (globalThis.session = { user: { name, role } });
beforeEach(() => login());
const call = (handler, body) => handler(new Request("http://x/", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const post = (month = "2026-11") => call(POST, { month });
const filesOf = async (res) => Object.values((await JSZip.loadAsync(await res.arrayBuffer())).files).filter((f) => !f.dir).map((f) => f.name).sort();
const counts = (res) => ["X-Gl-New", "X-Gl-Again", "X-Gl-Held"].map((h) => res.headers.get(h)).join();
async function open(zip, name) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await zip.file(name).async("arraybuffer"));
  return wb.worksheets[0].getSheetValues().slice(1).map((r) => r.slice(1));
}
async function summaryOf(res) {
  const [head, ...rows] = await open(await JSZip.loadAsync(await res.arrayBuffer()), "summary.xlsx");
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const FILE = "gl-receipt-2026-11-24-40485-70.xlsx", NEW = `new/${FILE}`, AGAIN = `already-exported/${FILE}`;

test("POST: ต้อง login, เดือนก่อน ต.ค. 2569/รูปแบบผิดตอบ 400, ไม่มีข้อมูลตอบ 404 ; ไม่มี GET ที่เขียนประวัติ", async () => {
  const db = fakeDb();
  globalThis.session = null;
  assert.equal((await post()).status, 401);
  login("  ");
  assert.equal((await post()).status, 400);
  login();
  for (const m of ["2026-09", "2025-10", "2025-09", "2026-13", "2999-01", "x", "", null, 202611]) assert.equal((await post(m)).status, 400, m);
  assert.equal((await call(POST, "{")).status, 400);
  assert.match((await (await post("2026-09")).json()).error, /ตั้งแต่ใบเสร็จ 1 ต\.ค\. 2569 เพราะ/);
  assert.equal(db.log.length, 0);
  assert.equal((await post("2026-10")).status, 404);
  assert.ok(!db.log.some(([sql]) => sql.startsWith("SMT"))); // ไม่มีใบ = ไม่ยิง SMT
  const route = await import("./receipt/route.ts");
  assert.deepEqual(Object.keys(route), ["POST"]);
});

test("POST: ก่อนรัน migration 1510 หรือ 1530 ตอบ 503 บอกชื่อไฟล์ถูก", async () => {
  for (const [sql, code, message, file] of [
    [/smt_batch/, "42703", "column b.smt_batch does not exist", /202612011510/],
    [/gl_receipt_export/, "42P01", 'relation "gl_receipt_export" does not exist', /202612011530/],
  ]) {
    fakeDb().fail = { sql, error: Object.assign(new Error(message), { code }) };
    const res = await post();
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, file);
  }
  fakeDb().fail = Object.assign(new Error('relation "gl_receipt_export" does not exist'), { code: "42P01" });
  assert.equal((await historyGET({ nextUrl: new URL("http://x/?month=2026-11") })).status, 503);
  fakeDb().fail = { sql: /./, error: new Error("ฐานล่ม") };
  await assert.rejects(post(), /ฐานล่ม/);
});

test("POST: ลำดับ snapshot อ่านอย่างเดียว → SMT นอก transaction → REPEATABLE READ → lock ก่อน SELECT แรก → บันทึก", async () => {
  const db = fakeDb({ transfers: [income("100")] });
  const depth = db.transaction;
  let inside = 0;
  db.transaction = async (fn) => {
    inside++;
    try {
      return await depth(fn);
    } finally {
      inside--;
    }
  };
  const smt = globalThis.fetchSmt;
  globalThis.fetchSmt = (...a) => (assert.equal(inside, 0), smt(...a));
  assert.equal((await post()).status, 200);
  const log = db.log.map(([sql]) => (/^(SET|LOCK|INSERT|SMT)/.test(sql) ? sql.split(" (")[0] : "SELECT")).filter((s, i, all) => s !== "SELECT" || all[i - 1] !== "SELECT");
  assert.deepEqual(log, [
    "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", "SET LOCAL statement_timeout = '60s'", "SELECT", "SMT 2570 UC", "SMT 2570 LGO",
    "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ", "SET LOCAL statement_timeout = '60s'", "SET LOCAL lock_timeout = '15s'", "LOCK TABLE gl_receipt_export IN SHARE ROW EXCLUSIVE MODE", "SELECT", "INSERT INTO gl_receipt_export",
  ]);
  assert.deepEqual(db.log.find(([sql]) => sql.includes("JOIN ar_ledger l ON"))[1], ["2026-10-01"]);
  assert.deepEqual(db.log.find(([sql]) => sql.includes("b.smt_batch IS NULL"))[1], ["2026-11-01", "2026-11-30"]);
});

test("POST: zip มีเฉพาะใบที่ปล่อย หัวคอลัมน์ตรง TB1 ยอดเป็นตัวเลข summary ครบ (G8, เวลา SMT) และประวัติมีแต่บัญชี/ยอด", async () => {
  const blocked = income("12.34", { batch: "0300", receipt_no: "40485/71", account_code: OTHER_201 });
  const unlinked = [["1", "BMT", "OP"], ["2", "UCS", "IP"], ["3", "UCS", "OP"]].map(([id, scheme, patient_type]) => ({ id, scheme, patient_type, doc_no: `D${id}`, receipt_date: "2026-11-09", receipt_no: null, settled: "10.50", diff: "-2.00" }));
  const db = fakeDb({ transfers: [tr("9800.00"), blocked], batches: [cut("1")], ledger: cataract(), unlinked });
  const res = await post();
  assert.deepEqual(["Content-Disposition", "Content-Type"].map((h) => res.headers.get(h)), ['attachment; filename="gl-receipt-2026-11.zip"', "application/zip"]);
  assert.equal(counts(res), "1,0,1");
  const copy = res.clone();
  const zip = await JSZip.loadAsync(await res.arrayBuffer());
  assert.deepEqual(Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name).sort(), [NEW, "summary.xlsx"]);
  assert.deepEqual(await open(zip, NEW), [
    ["AccCode1", "AccName1", "Dr1", "Cr1"],
    [BANK, "เงินฝากธนาคาร", 9800, 0],
    [MAIN, "ลูกหนี้ไม่ระบุบัญชี", 0, 15712],
    [CR, "ลูกหนี้ไม่ระบุบัญชี", 0, 2800],
    ["4301020105.231", "ส่วนต่างค่ารักษาที่สูงกว่าข้อตกลง", 8712, 0],
  ]);
  assert.deepEqual((await open(zip, "summary.xlsx"))[1], [
    "รับเงินโอน", "24 พ.ย. 2569", "2026-11-24", "40485/70", "23 พ.ย. 2569 0238", "6910_IP_04", "1 เงินรับ", "4 เงินบำรุง", "รับเงินโอนค่าบริการทางการแพทย์ - สปสช.",
    9800, 9800, 0, 8712, 4, 18512, 18512, NEW, "ไฟล์ใหม่ พร้อมนำเข้า",
  ]);
  const cells = await summaryOf(copy);
  assert.match(cells[1]["สถานะ"], /^ไม่ปล่อย: .*ข้อ 7/);
  assert.deepEqual([cells[1]["เงินเข้า (บาท)"], cells[1]["ไฟล์"] || ""], [12.34, ""]);
  assert.deepEqual(cells.slice(2, 6).map((c) => [c["ประเภท"], c["เงินเข้า (บาท)"], c["Dr รวม (บาท)"]]), [["รวมไฟล์ใหม่ 1 ใบ", 9800, 18512], ["รวมเคยส่งออก ยังไม่ยืนยัน 0 ใบ", 0, 0], ["รวมนำเข้าแล้ว 0 ใบ", 0, 0], ["รวมไม่ปล่อย 1 ใบ", 12.34, 12.34]]);
  assert.deepEqual(cells.slice(6, 9).map((c) => [c["ประเภท"], c["ยอดตัดหนี้ (บาท)"], c["ส่วนต่างสุทธิ ขาด + เกิน − (บาท)"], c["งวด/REP"], c["สถานะ"].slice(0, 22)]), [
    ["ตัดหนี้ BMT OP", 10.5, -2, "D1", "นอกขอบเขตไฟล์นี้ (ไม่ม"], ["ตัดหนี้ UC IP แบบเดิม", 10.5, -2, "D2", "ยังไม่รองรับการส่งออก "], ["ตัดหนี้ UC OP", 10.5, -2, "D3", "ยังไม่รองรับการส่งออก "],
  ]);
  assert.equal(cells[8]["สถานะ"], "ยังไม่รองรับการส่งออก (ชุดตัดหนี้ไม่ผูกใบเสร็จของเงินโอน (smt_batch) จึงจับคู่กับเงินโอนไม่ได้)");
  assert.match(cells[9]["ประเภท"], /^เทียบยอดชุดโอนกับ SMT สด ณ \d+ \S+ \d{4} \d\d:\d\d น\.$/);

  assert.equal(db.history.length, 1);
  const { lines, hash, ...h } = db.history[0];
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(lines, [[BANK, 9800, 0], [MAIN, 0, 15712], [CR, 0, 2800], ["4301020105.231", 8712, 0]].map(([code, dr, cr]) => ({ code, dr, cr })));
  assert.deepEqual([h.kind, h.key, h.smt_batch, h.doc_date, h.dr, h.cr, h.file_name, h.exported_by], ["receipt", "40485/70", "2026-11-23|0238", "2026-11-24", 18512, 18512, FILE, "การเงิน"]);
});

test("POST: SMT ล่มไม่ทำให้ทั้งหน้าล้ม ได้ zip ที่มีแต่ summary และไม่บันทึกประวัติ ; เดือนที่มีแต่ชุด UC OP ก็ได้ summary", async () => {
  const db = fakeDb({ transfers: [income("100")] });
  const smt = globalThis.fetchSmt;
  globalThis.fetchSmt = (fy, today, source) => (source === "LGO" ? Promise.reject(new Error("SMT ตอบ HTTP 502")) : smt(fy, today, source));
  const res = await post();
  assert.equal(res.status, 200);
  assert.deepEqual(await filesOf(res.clone()), ["summary.xlsx"]);
  assert.match((await summaryOf(res))[0]["สถานะ"], /ยังเทียบยอดกับ SMT ไม่ได้ \(LGO ดึงไม่สำเร็จ: SMT ตอบ HTTP 502\)/);
  assert.equal(db.history.length, 0);
  fakeDb({ unlinked: [{ id: "3", scheme: "UCS", patient_type: "OP", doc_no: "D", receipt_date: "2026-11-09", receipt_no: "1", settled: "1", diff: "0" }] });
  assert.deepEqual(await filesOf(await post()), ["summary.xlsx"]);
});

test("ประวัติครบวงจร: ครั้งแรก → โหลดซ้ำ → ยืนยัน → ไม่มีไฟล์ → admin ยกเลิก → ส่งออกใหม่ ; เปลี่ยนยอดแล้วไม่ปล่อย", async () => {
  const transfers = [income("100")];
  const db = fakeDb({ transfers });
  const patch = async (body) => {
    const res = await call(PATCH, body);
    return [res.status, await res.json()];
  };
  assert.deepEqual(await filesOf(await post()), [NEW, "summary.xlsx"]);
  login("คนที่สอง");
  const again = await post();
  assert.equal(counts(again), "0,1,0");
  const cells = await summaryOf(again.clone());
  assert.deepEqual([cells[0]["ไฟล์"], cells[1]["ประเภท"], cells[2]["ประเภท"]], [AGAIN, "รวมไฟล์ใหม่ 0 ใบ", "รวมเคยส่งออก ยังไม่ยืนยัน 1 ใบ"]);
  assert.match(cells[0]["สถานะ"], /ค้นเลขที่ใบเสร็จใน GL ว่ายังไม่มีก่อนใช้ไฟล์นี้$/);
  assert.match((await summaryOf(again.clone()))[0]["สถานะ"], /^เคยส่งออกเมื่อ 25 พ\.ย\. 2569 09:00 น\. โดย การเงิน/);
  assert.deepEqual(await filesOf(again), [AGAIN, "summary.xlsx"]);
  assert.equal(db.history.length, 1);

  // เปลี่ยนก่อนยืนยัน: ไม่ปล่อย ; ยกเลิกแล้วส่งออกใหม่ได้ ประวัติเดิมยังอยู่
  transfers[0].amount = "150";
  assert.match((await summaryOf(await post()))[0]["สถานะ"], /^ไม่ปล่อย: ข้อมูลเปลี่ยนจากที่ส่งออก.*100\.00 → 150\.00/);
  assert.equal(db.history.length, 1);
  assert.equal((await patch({ action: "void", ids: ["1"], reason: " " }))[0], 400);
  for (const not_in_gl of [undefined, false, "true", 1]) assert.equal((await patch({ action: "void", ids: ["1"], reason: "ยอดเปลี่ยน", not_in_gl, reversed: true }))[0], 409);
  assert.equal(db.history[0].void_at, null);
  assert.deepEqual(await patch({ action: "void", ids: ["1"], reason: " ยอดเปลี่ยน ", not_in_gl: true }), [200, { updated: 1 }]);
  assert.deepEqual([db.history[0].void_by, db.history[0].void_reason], ["คนที่สอง", "ยอดเปลี่ยน"]);
  assert.deepEqual(await filesOf(await post()), [NEW, "summary.xlsx"]);
  assert.deepEqual(db.history.map((h) => [h.id, h.dr, !!h.void_at]), [["1", 100, true], ["2", 150, false]]);

  // ยืนยัน: ทั้งชุดหรือไม่ทำเลย
  assert.equal((await patch({ action: "confirm", ids: ["2", "1"] }))[0], 409);
  assert.equal((await patch({ action: "confirm", ids: ["2", "99"] }))[0], 404);
  assert.equal(db.history[1].confirmed_at, null);
  assert.deepEqual(await patch({ action: "confirm", ids: ["2"] }), [200, { updated: 1 }]);
  assert.equal((await patch({ action: "confirm", ids: ["2"] }))[0], 409);
  const done = await post();
  assert.match((await summaryOf(done.clone()))[0]["สถานะ"], /^นำเข้าแล้ว ยืนยันเมื่อ .* โดย คนที่สอง$/);
  assert.deepEqual([counts(done), await filesOf(done)], ["0,0,0", ["summary.xlsx"]]);
  transfers[0].amount = "160";
  const changed = await post();
  assert.match((await summaryOf(changed.clone()))[0]["สถานะ"], /^ไม่ปล่อย: ข้อมูลเปลี่ยนหลังนำเข้า GL แล้ว.*150\.00 → 160\.00.*ทำใบปรับใน GL เอง/);
  assert.deepEqual(await filesOf(changed), ["summary.xlsx"]);

  // ยืนยันแล้ว: ผู้ใช้ทั่วไปยกเลิกไม่ได้ ; admin ต้องระบุว่าลบ/กลับใบใน GL แล้ว
  const undo = { action: "void", ids: ["2"], reason: "กลับใบแล้ว" };
  assert.equal((await patch({ ...undo, reversed: true }))[0], 403);
  login("แอดมิน", "admin");
  const [status, body] = await patch(undo);
  assert.equal(status, 409);
  assert.match(body.error, /ต้องลบหรือกลับใบสำคัญใน GL ก่อนยกเลิก: 40485\/70/);
  assert.equal((await patch({ ...undo, reversed: true }))[0], 200);
  assert.deepEqual(await filesOf(await post()), [NEW, "summary.xlsx"]);
  assert.deepEqual(db.history.map((h) => [h.dr, !!h.void_at]), [[100, true], [150, true], [160, false]]);

  const list = await (await historyGET({ nextUrl: new URL("http://x/?month=2026-11") })).json();
  assert.deepEqual([list.admin, list.rows.map((r) => [r.key, r.money, r.dr])], [true, [["40485/70", 100, 100], ["40485/70", 150, 150], ["40485/70", 160, 160]]]);
  assert.ok(list.rows.every((r) => !("lines" in r)));
  assert.equal((await historyGET({ nextUrl: new URL("http://x/?month=bad") })).status, 400);
  globalThis.session = null;
  assert.deepEqual([(await historyGET({ nextUrl: new URL("http://x/?month=2026-11") })).status, (await call(PATCH, undo)).status], [401, 401]);
});

test("ประวัติที่ไม่มีใบแล้วแสดงใน summary", async () => {
  fakeDb({ history: [exported(run([income("5")])[0], { ...CONFIRMED, void_at: null })] });
  const [row1] = await summaryOf(await post());
  assert.deepEqual([row1["เลขที่ใบเสร็จ (RefID1 ของบรรทัดเงินฝาก)"], /ไม่พบใบนี้ในงวดแล้ว ยืนยันนำเข้าแล้ว ให้การเงินตรวจ/.test(row1["สถานะ"])], ["40485/70", true]);
});

test("สองคนส่งออกพร้อมกัน: บันทึกครั้งเดียว คนที่รอ lock เห็นประวัติของคนแรกและได้ไฟล์เดิม", async () => {
  const db = fakeDb({ transfers: [income("100")] });
  const [a, b] = await Promise.all([post(), post()]);
  assert.deepEqual([a.status, b.status, db.history.length], [200, 200, 1]);
  assert.deepEqual([a, b].map(counts).sort(), ["0,1,0", "1,0,0"]);
  assert.deepEqual((await Promise.all([a, b].map(summaryOf))).map((s) => s[0]["ไฟล์"]).sort(), [AGAIN, NEW]);
  // ยืนยันพร้อมกันสองคน: สำเร็จคนเดียว
  const res = await Promise.all([1, 2].map(() => call(PATCH, { action: "confirm", ids: ["1"] })));
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409]);
});

test("N1: สองคนส่งออกพร้อมกันโดยเลขที่ใบเสร็จถูกเปลี่ยนระหว่างรอ lock คนที่สองไม่ได้ไฟล์ ; unique (smt_batch) ชนตอน INSERT ตอบ 409 และ ROLLBACK ทั้งชุด", async () => {
  const transfers = [income("100"), income("200", { batch: "0300", receipt_no: "40485/90" })];
  const db = fakeDb({ transfers });
  db.afterCommit = () => {
    transfers[0].receipt_no = "40485/71";
    db.afterCommit = null;
  };
  const [a, b] = await Promise.all([post(), post()]);
  assert.deepEqual([a, b].map(counts).sort(), ["0,1,1", "2,0,0"]);
  const second = [a, b].find((r) => counts(r) === "0,1,1");
  assert.deepEqual(await filesOf(second.clone()), ["already-exported/gl-receipt-2026-11-24-40485-90.xlsx", "summary.xlsx"]);
  const cells = await summaryOf(second);
  assert.match(cells[0]["สถานะ"], /^ไม่ปล่อย: ชุดโอน 23 พ\.ย\. 2569 0238 ส่งออกไปแล้วในใบเสร็จ 40485\/70/);
  assert.ok(cells.some((c) => c["เลขที่ใบเสร็จ (RefID1 ของบรรทัดเงินฝาก)"] === "40485/70" && /ไม่พบใบนี้ในงวดแล้ว/.test(c["สถานะ"])));
  assert.deepEqual(db.history.map((h) => [h.key, h.smt_batch]), [["40485/70", "2026-11-23|0238"], ["40485/90", "2026-11-23|0300"]]);
  // ยกเลิกใบเดิมหลังค้น GL แล้วส่งออกด้วยเลขที่ใหม่ได้
  assert.equal((await call(PATCH, { action: "void", ids: ["1"], reason: "เปลี่ยนเลข", not_in_gl: true })).status, 200);
  assert.equal(counts(await post()), "1,1,0");
  assert.deepEqual(db.history.map((h) => [h.key, !!h.void_at]), [["40485/70", true], ["40485/90", false], ["40485/71", false]]);

  // มี record ชุดโอนเดียวกันคนละเลขที่ถูกเขียนหลัง snapshot (ไม่ผ่าน lock)
  const raced = fakeDb({ transfers: [income("100"), income("200", { batch: "0300", receipt_no: "40485/90" })] });
  raced.beforeInsert = () => raced.history.push({ id: "9", kind: "receipt", key: "40485/55", smt_batch: "2026-11-23|0238", void_at: null });
  assert.equal((await post()).status, 409);
  assert.deepEqual(raced.history.map((h) => h.key), ["40485/55"]);
});

test("รอ lock เกินเวลาหรือ unique ชน ตอบ 409 ; query เกิน statement_timeout ตอบ 503 และไม่มีประวัติเพิ่ม ; สร้าง zip ไม่สำเร็จไม่ทิ้งประวัติ", async () => {
  const transfers = [income("100"), income("200", { batch: "0300", receipt_no: "40485/71" })];
  const db = fakeDb({ transfers });
  for (const [sql, code] of [[/^INSERT/, "23505"], [/^LOCK/, "55P03"]]) {
    db.fail = { sql, error: Object.assign(new Error("x"), { code }) };
    assert.deepEqual([(await post()).status, db.history.length], [409, 0]);
  }
  assert.equal((await call(PATCH, { action: "confirm", ids: ["1"] })).status, 409);
  for (const sql of [/JOIN ar_ledger/, /^INSERT/]) {
    db.fail = { sql, error: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }) };
    const res = await post();
    assert.deepEqual([res.status, db.history.length], [503, 0]);
    assert.match((await res.json()).error, /นานเกิน 60 วินาที .*ยังไม่ได้บันทึกประวัติ ลองใหม่/);
  }
  db.fail = null;
  const { generateAsync } = JSZip.prototype;
  // เฉพาะ zip ก้อนสุดท้าย (exceljs ใช้ jszip ตัวเดียวกันสร้าง xlsx)
  JSZip.prototype.generateAsync = function (...args) {
    return this.file("summary.xlsx") ? Promise.reject(new Error("zip ล้ม")) : generateAsync.apply(this, args);
  };
  try {
    await assert.rejects(post(), /zip ล้ม/);
  } finally {
    JSZip.prototype.generateAsync = generateAsync;
  }
  assert.equal(db.history.length, 0);
  assert.equal((await filesOf(await post())).length, 3); // lock ถูกปล่อยแล้ว ส่งออกใหม่ได้ครบ
  assert.equal(db.history.length, 2);
});

test("สร้างไฟล์ค้าง: ครบ 30 วินาทีตอบ 503 ROLLBACK และปล่อย lock ให้คนที่รอส่งออกได้ ; งานเดิมที่จบทีหลังไม่บันทึกประวัติ", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); // ฐานจำลองและ jszip ใช้ setImmediate จึงเดินตามจริง
  const ticks = async (n, until = () => false) => {
    for (let i = 0; i < n && !until(); i++) await new Promise((r) => setImmediate(r));
  };
  const spin = async (until) => {
    await ticks(2000, until);
    assert.ok(until(), "รอนานเกินไป");
  };
  const db = fakeDb({ transfers: [income("100")] });
  const inserts = () => db.log.filter(([sql]) => sql.startsWith("INSERT")).length;
  const { generateAsync } = JSZip.prototype;
  const hung = [];
  // ค้างที่ zip ภายในของ exceljs เหมือนกรณีจริง
  JSZip.prototype.generateAsync = function (...args) {
    return new Promise((resolve) => hung.push(() => resolve(generateAsync.apply(this, args))));
  };
  let first, waiting;
  try {
    first = post();
    await spin(() => hung.length === 1);
    waiting = post();
    await spin(() => db.log.filter(([sql]) => sql.startsWith("LOCK")).length === 2);
  } finally {
    JSZip.prototype.generateAsync = generateAsync;
  }
  let done = 0;
  for (const p of [first, waiting]) p.then(() => done++);
  t.mock.timers.tick(29_999);
  await ticks(50);
  assert.deepEqual([done, db.history.length], [0, 0]); // ยังไม่ครบเวลา คนที่สองยังรอ lock

  t.mock.timers.tick(1);
  const res = await first;
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /ยังไม่ได้บันทึกประวัติ กดส่งออกใหม่/);
  assert.deepEqual([(await waiting).status, await filesOf(await waiting)], [200, [NEW, "summary.xlsx"]]);
  assert.deepEqual([db.history.length, inserts()], [1, 1]);

  // งานที่ค้างจบทีหลัง
  hung.forEach((finish) => finish());
  await ticks(300);
  assert.deepEqual([db.history.length, inserts()], [1, 1]);
  // จบปกติต้องล้างตัวจับเวลา และคนแรกส่งออกใหม่ได้ไฟล์เดิม
  t.mock.timers.tick(60_000);
  assert.deepEqual([await filesOf(await post()), db.history.length], [[AGAIN, "summary.xlsx"], 1]);
});

test("insightTransaction จริงกับ pool จำลอง: throw แล้ว ROLLBACK ก่อนคืน connection และไม่ COMMIT", async () => {
  const log = [];
  globalThis.__insightPool = { connect: async () => ({ query: async (sql) => (log.push(sql), { rows: [] }), release: () => log.push("release") }) };
  try {
    const { insightTransaction } = await import(new URL("lib/db.ts", src).href);
    await assert.rejects(insightTransaction(async (tx) => {
      await tx("LOCK");
      throw new Error("หมดเวลา");
    }), /หมดเวลา/);
  } finally {
    delete globalThis.__insightPool;
  }
  assert.deepEqual(log, ["BEGIN", "LOCK", "ROLLBACK", "release"]);
});

// ---------- สมุดขายและสมุดทั่วไป ----------

const bookPost = (month, book) => call(bookPOST, { month, book });
/** zip ของคำตอบ: ไฟล์ใบ (ไม่รวม summary) และแถวของ summary.xlsx */
async function unzip(res) {
  const zip = await JSZip.loadAsync(await res.arrayBuffer());
  const [head, ...rows] = await open(zip, "summary.xlsx");
  return { files: Object.keys(zip.files).filter((f) => !zip.files[f].dir && f !== "summary.xlsx").sort(), summary: rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]]))) };
}
const PA = { account_code: "1102050102.106", account_name: "ค้างชำระ OP", revenue_code: "4301020104.106", diff_under_code: null, diff_over_code: null };

test("สมุดขาย (ข้อ 1, 3): ไฟล์เดียวต่อวัน OP แล้ว IP, ค้างชำระ .106 อยู่ด้วย, หนี้ก่อน 1 ต.ค. 2569 อยู่ใน summary ; หัวคอลัมน์ TB1 ; กันงวดก่อน ต.ค. 2569", async () => {
  const g = (kind, amount, o = {}) => ({
    entry_date: "2026-11-05", patient_type: "OP", source: "rcpt_debt", account_code: "1102050101.203", account_name: "UC นอก CUP",
    revenue_code: "4301020105.203", diff_under_code: "4301020105.239", diff_over_code: null, prior_ref: false, kind, n: 1, amount, ...o,
  });
  const ip = { patient_type: "IP", source: "ipt", account_code: MAIN, account_name: "UC-IP", ...ACCOUNTS[MAIN] };
  const db = fakeDb({ books: [
    g("set", "1000.50"), g("diff", "-300.50"), g("set", "200", { ...PA, source: "arrears" }), g("settle", "-50", { ...PA, source: "arrears" }),
    g("set", "900", ip), g("reverse", "-100", { ...ip, prior_ref: true }),
    g("set", "5", { entry_date: "2026-11-06", account_code: null, account_name: null, revenue_code: null }),
  ] });
  const res = await bookPost("2026-11", "sales");
  assert.equal(res.headers.get("Content-Disposition"), 'attachment; filename="gl-sales-2026-11.zip"');
  assert.deepEqual([counts(res)], ["1,0,1"]);
  assert.deepEqual(db.log.find(([sql]) => sql.includes("FROM fwf_card_release"))[1], ["2026-11-01", "2026-11-30", "2026-10-01"]);
  const zip = await JSZip.loadAsync(await res.arrayBuffer());
  assert.deepEqual(Object.keys(zip.files).filter((f) => !zip.files[f].dir).sort(), ["new/gl-sales-2026-11-05.xlsx", "summary.xlsx"]);
  assert.deepEqual(await open(zip, "new/gl-sales-2026-11-05.xlsx"), [
    ["AccCode1", "AccName1", "Dr1", "Cr1"],
    ["1102050101.20301", "UC นอก CUP", 700, 0],
    ["1102050102.106", "ค้างชำระ OP", 200, 0],
    ["4301020104.106", "รายได้", 0, 200],
    ["4301020105.20301", "รายได้", 0, 1000.5],
    ["4301020105.239", "ส่วนต่างค่ารักษาที่สูงกว่าข้อตกลง", 300.5, 0],
    [MAIN, "UC-IP", 900, 0],
    ["4301020105.202", "รายได้", 0, 900],
  ]);
  const [, ok, bad] = await open(zip, "summary.xlsx");
  assert.deepEqual(ok.slice(0, 9), ["5 พ.ย. 2569", "2026-11-05", "3 ขาย", "4 เงินบำรุง", "บันทึกบัญชีลูกหนี้ค่ารักษาพยาบาลประจำวัน", 7, 2100.5, 2100.5, "new/gl-sales-2026-11-05.xlsx"]);
  assert.match(ok.at(-2), /^ไฟล์ใหม่ พร้อมนำเข้า · มีรายการหนี้ก่อน 1 ต.ค. 2569/);
  assert.equal(ok.at(-1), `${MAIN} Cr 100.00, 4301020105.202 Dr 100.00`);
  assert.match(bad.at(-2), /^ไม่ปล่อย: ยังไม่กำหนดบัญชี/);
  assert.deepEqual(db.history.map((h) => [h.kind, h.key, h.smt_batch, h.dr, h.file_name]), [["sales", "2026-11-05", null, 2100.5, "gl-sales-2026-11-05.xlsx"]]);

  for (const [m, b] of [["2026-09", "sales"], ["2026-11", "op"], ["2026-11", "receipt"], ["2026-11", undefined]]) assert.equal((await bookPost(m, b)).status, 400, `${m} ${b}`);
  globalThis.session = null;
  assert.equal((await bookPost("2026-11", "sales")).status, 401);
});

test("สมุดขายครบวงจร (ข้อ 4): ครั้งแรก → โหลดซ้ำ already-exported → ยืนยัน → ไม่มีไฟล์ → ยอดเปลี่ยนไม่ปล่อย → ยกเลิกประวัติ → ไฟล์ใหม่", async () => {
  const set = (amount) => ({ entry_date: "2026-11-05", patient_type: "OP", source: "rcpt_debt", ...g201, prior_ref: false, kind: "set", n: 1, amount });
  const g201 = { account_code: "1102050101.201", account_name: "UC-OP", revenue_code: "4301020105.201", diff_under_code: null, diff_over_code: null };
  const db = fakeDb({ books: [set("100")] });
  const run = async (expectCounts) => {
    const res = await bookPost("2026-11", "sales");
    assert.equal(counts(res), expectCounts);
    return unzip(res);
  };
  assert.deepEqual((await run("1,0,0")).files, ["new/gl-sales-2026-11-05.xlsx"]);
  assert.deepEqual((await run("0,1,0")).files, ["already-exported/gl-sales-2026-11-05.xlsx"]);
  assert.equal(db.history.length, 1);
  // ประวัติของสมุดขายไม่ทำให้สมุดเงินรับเห็นเป็นใบที่หาย
  assert.equal((await post("2026-11")).status, 404);
  assert.equal((await call(PATCH, { action: "confirm", ids: ["1"] })).status, 200);
  const done = await run("0,0,0");
  assert.deepEqual(done.files, []);
  assert.match(done.summary[0]["สถานะ"], /^นำเข้าแล้ว/);
  // ยอดเปลี่ยนก่อนยืนยัน: ไม่ปล่อย ยกเลิกประวัติแล้วได้ไฟล์ใหม่
  Object.assign(db.history[0], { confirmed_by: null, confirmed_at: null });
  const changed = fakeDb({ books: [set("120")], history: db.history });
  const held = await run("0,0,1");
  assert.deepEqual(held.files, []);
  assert.match(held.summary[0]["สถานะ"], /ข้อมูลเปลี่ยนจากที่ส่งออก.*Dr 100\.00 → 120\.00/);
  assert.equal((await call(PATCH, { action: "void", ids: ["1"], reason: "ยอดเปลี่ยน", not_in_gl: true })).status, 200);
  assert.deepEqual((await run("1,0,0")).files, ["new/gl-sales-2026-11-05.xlsx"]);
  assert.deepEqual(changed.history.map((h) => [h.id, h.dr, !!h.void_at]), [["1", 100, true], ["2", 120, false]]);
});

test("สมุดทั่วไป (ข้อ 2, 5): เหมาจ่าย + ปรับปรุงด้วยมือ ใบละวัน ; โอนคงเหลือบัตรต่างด้าวที่ชนิดบัตรยังไม่กำหนดสัดส่วน OP ใบวันนั้นไม่ปล่อย ; รับเงินที่บันทึกเองไม่อยู่สมุดนี้", async () => {
  const UC = { patient_type: "OP", account_code: "1102050101.201", account_name: "UC-OP", revenue_code: "4301020105.201", diff_under_code: null, diff_over_code: null, prior_ref: false, n: 1 };
  fakeDb({ books: [
    { ...UC, entry_date: "2026-11-30", kind: "settle", source: "capitation", clear_code: "4301020105.214", clear_short_code: "4301020105.229", amount: "-500" },
    { ...UC, entry_date: "2026-11-20", kind: "adjust", source: "manual", amount: "-30" },
    { ...UC, entry_date: "2026-11-20", kind: "settle", source: "manual", amount: "-40" },
    { entry_date: "2026-11-30", patient_type: "", account_code: null, account_name: null, kind: "release", source: "fwf", revenue_code: null, diff_under_code: null, diff_over_code: null, prior_ref: false, n: 1, amount: "700" },
  ] });
  const res = await bookPost("2026-11", "general");
  assert.equal(res.headers.get("Content-Disposition"), 'attachment; filename="gl-general-2026-11.zip"');
  const zip = await JSZip.loadAsync(await res.clone().arrayBuffer());
  assert.deepEqual((await open(zip, "new/gl-general-2026-11-20.xlsx")).slice(1), [["1102050101.201", "UC-OP", 0, 30], ["4301020105.201", "รายได้", 30, 0]]);
  const { files, summary: rows } = await unzip(res);
  assert.deepEqual(files, ["new/gl-general-2026-11-20.xlsx"]);
  assert.deepEqual(rows.map((r) => [r["วันที่บัญชี"], r["สมุด"], r["คำอธิบายหัวใบ"]]), [["2026-11-20", "5 ทั่วไป", "ปรับปรุงบัญชีลูกหนี้ตามนโยบายบัญชีสิ้นเดือน"], ["2026-11-30", "5 ทั่วไป", "ปรับปรุงบัญชีลูกหนี้ตามนโยบายบัญชีสิ้นเดือน"]]);
  assert.match(rows[1]["สถานะ"], /^ไม่ปล่อย: ยังไม่กำหนดบัญชี.*ยังไม่กำหนดสัดส่วน OP/);
});

test("กลับรายการค้างชำระ: ใบเดียววันสิ้นเดือน + receipts.xlsx ไม่มีชื่อ/HN ; เตือนห้ามนำเข้าซ้ำ ; โหลดซ้ำไม่บันทึกซ้ำ ; เดือนที่ยังไม่จบและก่อน ต.ค. 2569 = 400", async () => {
  const { todayIso } = await import("../../../../lib/thai-date.ts");
  const settle = (entry_date, amount, o = {}) => ({ ...PA, entry_date, patient_type: "OP", source: "arrears", kind: "settle", prior_ref: true, n: 1, amount, ...o });
  const rc = (rcpno, entry_date, amount, o = {}) => ({ rcpno, entry_date, patient_type: "OP", vn: "690811092519", an: null, ref: "PA-690811092519", account_code: PA.account_code, amount, ...o });
  const db = fakeDb({
    books: [settle("2026-11-03", "-500"), settle("2026-11-20", "-1561"), settle("2026-11-21", "500")],
    receipts: [rc("422:10", "2026-11-03", "500.00"), rc("423:80", "2026-11-20", "1561.00", { ref: "690002" }), rc("422:10", "2026-11-21", "-500.00")],
  });
  const res = await bookPost("2026-11", "arrears");
  assert.deepEqual([counts(res), res.headers.get("Content-Disposition")], ["1,0,0", 'attachment; filename="gl-arrears-2026-11.zip"']);
  const zip = await JSZip.loadAsync(await res.clone().arrayBuffer());
  assert.deepEqual((await open(zip, "new/gl-arrears-2026-11-30.xlsx")).slice(1), [["1102050102.106", "ค้างชำระ OP", 0, 1561], ["4301020104.106", "รายได้", 1561, 0]]);
  assert.deepEqual(await open(zip, "receipts.xlsx"), [
    ["ใบเสร็จ (เล่ม/เลขที่)", "วันที่ลงบัญชี", "ประเภท", "OP/IP", "VN/AN", "บัญชีลูกหนี้", "รับชำระ (บาท)", "หมายเหตุ"],
    ["422/10", "3 พ.ย. 2569", "ค้างชำระของผู้ป่วย", "OP", "690811092519", PA.account_code, 500, ""],
    ["423/80", "20 พ.ย. 2569", "เรียกเก็บหน่วยงาน", "OP", "690811092519", PA.account_code, 1561, ""],
    ["422/10", "21 พ.ย. 2569", "ค้างชำระของผู้ป่วย", "OP", "690811092519", PA.account_code, -500, "ยกเลิกใบเสร็จ"],
  ]);
  const { files, summary } = await unzip(res);
  assert.deepEqual(files, ["new/gl-arrears-2026-11-30.xlsx", "receipts.xlsx"]);
  assert.deepEqual([summary.length, summary[0]["สมุด"], summary[0]["ประเภทเงิน"], summary[0]["วันที่บัญชี"]], [1, "5 ทั่วไป", "4 เงินบำรุง", "2026-11-30"]);
  assert.match(summary[0]["สถานะ"], /ห้ามนำเข้าไฟล์กลับรายการค้างชำระซ้ำ/);
  assert.equal(counts(await bookPost("2026-11", "arrears")), "0,1,0");
  assert.deepEqual(db.history.map((h) => [h.kind, h.key, h.smt_batch, h.dr]), [["arrears", "2026-11-30", null, 1561]]);
  for (const m of [todayIso().slice(0, 7), "2026-09"]) assert.equal((await bookPost(m, "arrears")).status, 400, m);
});

test("การเงินตอบข้อ 12 (2 ธ.ค. 2569): ไฟล์ปิดส่วนต่างที่ไม่มีเงินเข้าลงสมุดทั่วไป (5) ใบรับเงินโอนลงสมุดเงินรับ (1)", async () => {
  const { summaryRows } = await import("./receipt/summary.ts");
  const ledger = [row("1", "settle", MAIN, "-100"), row("1", "diff", MAIN, "-50", { entry_date: "2026-12-01" })];
  const vouchers = [...run([tr("100")], [cut("1")], ledger), ...run([tr("100")], [cut("1")], ledger, { month: "2026-12" })];
  const rows = summaryRows(vouchers, [], [], "2026-12-02 09:00");
  assert.deepEqual(rows.filter((r) => r.book).map((r) => [r.type, r.book]), [["รับเงินโอน", "1 เงินรับ"], ["ปิดส่วนต่าง", "5 ทั่วไป"]]);
});

test("การเงินตอบข้อ 15 (2 ธ.ค. 2569): ชุดโอนเดียวที่มีทั้ง UC และ อปท. (เช่น ชุด 1526) ใช้ใบเสร็จเดียวและส่งออกเป็นไฟล์เดียว ; การตรวจอื่นของชุดยังใช้", () => {
  const uc = tr("9800.00"), lgo = tr("1000", { ...LGO, batch: "0238" });
  const smt = (rows = [uc, lgo]) => smtCheck(["UC", "LGO"].map((source) => ({ fy: 2570, source, rows: smtRows(rows.filter((r) => r.smt_key.startsWith(source))) })));
  const ledger = [...cataract(), row("2", "settle", LGO.account_code, "-1000")];
  const [v] = run([uc, lgo], [cut("1"), rep("2", "690100077")], ledger, { smt: smt() });
  released(v);
  assert.deepEqual([v.transfers, v.money, v.smt_batch], [[["2026-11-23", "0238"]], 10800, "2026-11-23|0238"]);
  // แหล่งหนึ่งอยู่ใบเสร็จอื่น ยอด SMT ไม่ตรง หรือยอดตัดหนี้ของ อปท. ขาด ยังไม่ปล่อย
  held(run([uc, { ...lgo, receipt_no: "40485/71" }], [cut("1"), rep("2", "690100077")], ledger, { smt: smt() })[0], /ชุดโอน .* มีเงินอีก 1,000\.00 บาท/, /REP 690100077 มีเงินอีก/, /ยอดยังไม่ตัดหนี้ −1,000\.00 บาท/);
  held(run([uc, lgo], [cut("1"), rep("2", "690100077")], ledger, { smt: smt([uc]) })[0], /ใน SMT 9,800\.00 บาท ไม่เท่ากับในระบบ 10,800\.00 บาท/);
  held(run([uc, lgo], [cut("1"), rep("2", "690100077")], [...cataract(), row("2", "settle", LGO.account_code, "-900")], { smt: smt() })[0], /ยอดยังไม่ตัดหนี้ 100\.00 บาท/);
});

// ---------- รับเงินที่บันทึกเอง (การเงินตอบ 4 ธ.ค. 2569 ข้อ 2) ----------

const PRB = { account_code: "1102050102.602", account_name: "พรบ. OP", revenue_code: "4301020104.602", diff_under_code: "4301020104.604", diff_over_code: null };
const paid = (kind, amount, o = {}) => ({ ...row("", kind, PRB.account_code, amount, { source: "manual", debt_batches: [], entry_date: "2026-11-10", receipt_no: "R1/70", ...PRB, ...o }) });

test("รับเงินที่บันทึกเอง: ใบละเลขที่ใบเสร็จในสมุดเงินรับ ; บัญชีเงินฝากยังไม่กำหนด = ไม่ปล่อย ; ไม่มีเลขที่ เลขซ้ำคนละวัน และหนี้ที่รับบางส่วนก่อน 1 ต.ค. 2569 ไม่ปล่อย", () => {
  const [v] = run([], [], [], { manual: [paid("settle", "-500"), paid("diff", "-50")] });
  assert.deepEqual([v.type, v.date, v.no, v.money, v.file], ["manual", "2026-11-10", "R1/70", 500, "gl-manual-receipt-2026-11-10-R1-70.xlsx"]);
  assert.deepEqual(exportKey(v), { kind: "manual", key: "R1/70" });
  assert.deepEqual(pick(v), [["", 500, 0], [PRB.account_code, 0, 550], [PRB.diff_under_code, 50, 0]]);
  held(v, /บัญชียังไม่กำหนด.*เงินฝากธนาคารของรับเงินที่บันทึกเอง \(รอการเงินกำหนดรหัส\) 500\.00 บาท/);
  // กำหนดบัญชีเงินฝากแล้ว บรรทัดเดียวกับใบเสร็จเงินโอน
  assert.deepEqual(receiptLines("2026-11-10", [paid("settle", "-500")], { code: "1101010101.101", name: "เงินสด" }).lines.map((l) => [l.code, l.dr, l.cr]), [["1101010101.101", 500, 0], [PRB.account_code, 0, 500]]);

  const many = run([], [], [], { manual: [paid("settle", "-1", { receipt_no: null }), paid("settle", "-2", { receipt_no: "R2/70" }), paid("settle", "-3", { receipt_no: "R2/70", entry_date: "2026-12-01" }), paid("settle", "-4", { receipt_no: "R3/70", old_cash: true })] });
  assert.deepEqual(many.map((x) => [x.date, x.no]), [["2026-11-10", null], ["2026-11-10", "R2/70"], ["2026-11-10", "R3/70"]]);
  held(many[0], /ไม่มีเลขที่ใบเสร็จ/, /บัญชียังไม่กำหนด/);
  held(many[1], /เลขที่ใบเสร็จนี้มีหลายวันที่: 10 พ\.ย\. 2569, 1 ธ\.ค\. 2569/, /บัญชียังไม่กำหนด/);
  held(many[2], /บัญชียังไม่กำหนด/, /รับเงินบางส่วนก่อน 1 ต\.ค\. 2569.*การเงินคีย์ใน GL เอง/);
});

test("POST สมุดเงินรับ: อ่านรับเงินที่บันทึกเองตั้งแต่ 1 ต.ค. 2569 ; เดือนที่มีแต่รายการนี้ได้ summary ประเภท รับเงิน (บันทึกเอง) สมุด 1", async () => {
  const db = fakeDb({ manual: [paid("settle", "-500")] });
  const res = await post();
  assert.equal(counts(res), "0,0,1");
  assert.deepEqual(db.log.find(([sql]) => sql.includes("l.source = 'manual'"))[1], ["2026-10-01"]);
  const [r] = await summaryOf(res);
  assert.deepEqual([r["ประเภท"], r["สมุด"], r["เลขที่ใบเสร็จ (RefID1 ของบรรทัดเงินฝาก)"], r["คำอธิบายหัวใบ"], r["เงินเข้า (บาท)"]], ["รับเงิน (บันทึกเอง)", "1 เงินรับ", "R1/70", "รับชำระลูกหนี้ค่ารักษาพยาบาล", 500]);
  assert.equal(db.history.length, 0);
});
