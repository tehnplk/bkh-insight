// รัน: node --test src/app/api/fund/stm-import/stm.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
// ใช้ workbook สังเคราะห์ในหน่วยความจำ ไม่มีข้อมูลผู้ป่วยจริง
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { utils, write } from "xlsx";

// stm.ts import "../rep-import/rep" แบบไม่มีนามสกุล (ตามที่ Next/TS ต้องการ) node ESM หาไฟล์เองไม่ได้ จึงเติม .ts ให้
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const { amount, csmbsScheme, docScheme, parseHsub, parseStm, stmDateTime, StmUnsupportedError } = await import("./stm.ts");

const top = (doc) => [[null], ["ออกรายงานวันที่ 06/11/2569 เวลา 08:57"], [], ["โรงพยาบาล 11252 รพ.ทดสอบ"], [], [], [`เลขที่เอกสาร ${doc}`], [], []];

// ---------- UC ----------

function ucDetailHead() {
  const h1 = Array(43).fill(null);
  Object.assign(h1, {
    0: "REP", 1: "ลำดับที่", 2: "TRAN_ID", 3: "HN", 4: "AN", 5: "PID", 6: "ชื่อ - สกุล", 7: "วันเข้ารักษา", 8: "วันจำหน่าย", 9: "MAININSCL",
    10: "PROJCODE", 11: "เรียกเก็บ", 12: "กองทุน IP", 21: "พึงรับ", 37: "ยอดชดเชยทั้งสิ้น", 38: "VA", 39: "COVID", 40: "แหล่งข้อมูล", 41: "SEQ NO",
  });
  const h2 = Array(43).fill(null);
  Object.assign(h2, { 12: "พรบ.", 13: "AdjRW", 21: "OP", 22: "IP", 24: "HC", 26: "AE", 28: "INST", 29: "DMIS", 32: "Palliative care", 33: "DMISHD", 34: "PP", 35: "FS", 36: "OPBKK" });
  return [h1, h2, Array(43).fill(null)];
}

// paid เป็น number (เหมือนไฟล์จริง) ส่วนกองทุนเป็นข้อความมีจุลภาค
function ucRow(rep, no, tran, { paid, op = "0.00", hc = "0.00", covid = 0, seq = "", an = "" } = {}) {
  const r = Array(43).fill("0.00");
  Object.assign(r, {
    0: rep, 1: String(no), 2: tran, 3: "0000001", 4: an, 5: "0000000000001", 6: "ทดสอบ ทดสอบ", 7: "05/01/2026 08:30:00", 8: "",
    9: "UCS", 10: "", 11: "1,500.25", 13: ".7628", 21: op, 24: hc, 37: paid, 38: "", 39: covid, 40: "FDH", 41: seq,
  });
  return r;
}
const ucSum = (v) => Object.assign(Array(43).fill(null), { 36: "รวม", 37: v });

function ucBook({ summaryTotal = 13845.5 } = {}) {
  const doc = "11252_OPUCS256812_01";
  const detail = [
    ...top(doc), ["ข้อมูลปกติ"], [], ...ucDetailHead(),
    ucRow("681200051", 1, "726484616", { paid: 12345.5, op: "12,000.00", hc: "345.50", seq: "681127132212" }),
    ucRow("681200051", 2, "726484617", { paid: 0, seq: "HN0012345" }),
    ucSum(12345.5), [], [],
    ["ความหมายแต่ละคอลัมน์"],
    ["681200051", "9", "999999999"], // หลังคำอธิบายต้องไม่ถูกอ่านเป็นข้อมูล
  ];
  const appeal = [...top(doc), ["ข้อมูลอุทธรณ์"], [], ...ucDetailHead(), ucRow("681200099", 1, "726500001", { paid: 1000, op: "1,000.00" }), ucSum(1000)];
  const d1 = [
    ...top(doc), ["ข้อมูลปกติ (ผู้พิการ D1)"], [], ...ucDetailHead(), ucRow("681200070", 1, "726600001", { paid: 500, covid: 500 }), ucSum(500),
    [], ["ข้อมูลอุทธรณ์ (ผู้พิการ D1)"], [], ...ucDetailHead(), ucSum(0),
  ];

  const sh1 = Object.assign(Array(28).fill(null), { 0: "งวด", 1: "HCODE", 2: "REP NO.", 3: "ประเภท", 4: "ทั้งหมดที่ผ่าน", 5: "เรียกเก็บ", 6: "พรบ.", 7: "พึงรับ", 23: "พึงรับทั้งหมด", 24: "COVID", 25: "แหล่งข้อมูล" });
  const sh2 = Object.assign(Array(28).fill(null), { 7: "OP", 8: "IP", 10: "HC", 12: "AE", 14: "INST", 15: "DMIS", 22: "OPBKK" });
  const sRow = (rep, paid, op, covid = 0) => Object.assign(Array(28).fill("0.00"), { 0: "6812_OP_01", 1: "11252", 2: rep, 3: "ข้อมูลปกติ", 4: "2", 5: "3,000.50", 7: op, 23: paid, 24: covid, 25: "FDH" });
  const sTotal = (v) => Object.assign(Array(28).fill(null), { 22: "รวม", 23: v });
  const summary = [
    ...top(doc), ["ข้อมูลปกติ"], [], sh1, sh2, [], sRow("681200051", 12345.5, "12,000.00"), sTotal(12345.5), [],
    ["ข้อมูลอุทธรณ์"], [], sh1, sh2, [], sRow("681200099", 1000, "1,000.00"), sTotal(1000),
  ];
  const summaryD1 = [...top(doc), ["ข้อมูลปกติ (ผู้พิการ D1"], [], sh1, sh2, [], sRow("681200070", 500, "0.00", 500), sTotal(500), ["ข้อมูลอุทธรณ์ (ผู้พิการ D1)"], [], sh1, sh2, [], sTotal(0)];
  // แถวรวมของส่วนปกติแก้ได้เพื่อทดสอบการ reject
  summary[summary.findIndex((r) => r[22] === "รวม")][23] = summaryTotal - 1500;

  const rHead = ["ประเภท", "จำนวน REP ที่ส่ง", "จำนวนราย (ผ่าน A)", "ผลรวม ADJRW", "จ่ายชดเชย", "ยอดหักเงินเดือน สป.", "ยอดหักเงินเดือน adjrw paid*380"];
  const receivable = [
    ["ออกรายงานวันที่ 06/11/2569 เวลา 08:57"], [], ["โรงพยาบาล 11252 รพ.ทดสอบ"], [], [], [`เลขที่เอกสาร ${doc}`], [], [],
    ["ข้อมูลปกติ"], [], rHead, ["ผู้ป่วยนอก", "1", "2", "0.0000", 12345.5, 345.5, 0], [null, null, null, null, null, "รวม", 12000], [], [], [],
    ["ข้อมูลอุทธรณ์"], [], rHead, ["ผู้ป่วยนอก", "1", "1", "0.0000", 1000, 0, 0], [null, null, null, null, null, "รวม", 1000],
  ];
  const receivableD1 = [
    ["ออกรายงานวันที่ 06/11/2569 เวลา 08:57"], [], [], [], [], [`เลขที่เอกสาร ${doc}`], [], [],
    ["ข้อมูลปกติ (ผู้พิการ D1)"], [], rHead.slice(0, 5), ["ผู้ป่วยนอก", "1", "1", "0.0000", 500], [null, null, null, "รวม", 500],
    ["ข้อมูลอุทธรณ์ (ผู้พิการ D1)"], [], rHead.slice(0, 5), [null, null, null, "รวม", 0],
  ];

  const wb = utils.book_new();
  for (const [name, aoa] of [
    [" รายงานพึงรับ ", receivable], [" รายงานสรุป OP", summary], [" รายละเอียด(ข้อมูลปกติ) 1 OP", detail], [" รายละเอียด(ข้อมูลอุทธรณ์) OP", appeal],
    [" รายงานพึงรับ (ผู้พิการ D1) ", receivableD1], [" รายงานสรุป (ผู้พิการ D1) OP", summaryD1], [" รายละเอียด (ผู้พิการ D1) OP", d1],
  ]) utils.book_append_sheet(wb, utils.aoa_to_sheet(aoa), name);
  return write(wb, { type: "buffer", bookType: "xlsx" });
}

// STM อุทธรณ์อย่างเดียว (สปสช. เรียกคืน): ไม่มีชีตรายละเอียดข้อมูลปกติ ยอดติดลบ
function ucAppealOnlyBook() {
  const doc = "11252_IPUCS256907_07";
  const detail = [
    ...top(doc), ["ข้อมูลอุทธรณ์"], [], ...ucDetailHead(),
    ucRow("690700201", 1, "726700001", { paid: -1200.25, an: "690000123" }),
    ucRow("690700201", 2, "726700002", { paid: 200, an: "690000124" }),
    ucSum(-1000.25),
  ];
  const sh1 = Object.assign(Array(28).fill(null), { 0: "งวด", 1: "HCODE", 2: "REP NO.", 3: "ประเภท", 4: "ทั้งหมดที่ผ่าน", 5: "เรียกเก็บ", 6: "พรบ.", 7: "พึงรับ", 23: "พึงรับทั้งหมด", 24: "COVID", 25: "แหล่งข้อมูล" });
  const sh2 = Object.assign(Array(28).fill(null), { 7: "OP", 8: "IP", 10: "HC", 12: "AE", 14: "INST", 15: "DMIS", 22: "OPBKK" });
  const sRow = Object.assign(Array(28).fill("0.00"), { 0: "6907_IP_07", 1: "11252", 2: "690700201", 3: "ข้อมูลอุทธรณ์", 4: "2", 5: "3,000.50", 8: "-1,000.25", 23: -1000.25, 25: "NHSO" });
  const summary = [...top(doc), ["ข้อมูลปกติ"], [], sh1, sh2, [], Object.assign(Array(28).fill(null), { 22: "รวม", 23: 0 }), [],
    ["ข้อมูลอุทธรณ์"], [], sh1, sh2, [], sRow, Object.assign(Array(28).fill(null), { 22: "รวม", 23: -1000.25 })];
  const rHead = ["ประเภท", "จำนวน REP ที่ส่ง", "จำนวนราย (ผ่าน A)", "ผลรวม ADJRW", "จ่ายชดเชย", "ยอดหักเงินเดือน สป."];
  const receivable = [
    ["ออกรายงานวันที่ 10/09/2569 เวลา 10:00"], [], [], [], [], [`เลขที่เอกสาร ${doc}`], [], [],
    ["ข้อมูลปกติ"], [], rHead, [null, null, null, null, "รวม", 0],
    ["ข้อมูลอุทธรณ์"], [], rHead, ["ผู้ป่วยใน", "1", "2", "1.2000", -1000.25, 0], [null, null, null, null, "รวม", -1000.25],
  ];
  const wb = utils.book_new();
  for (const [name, aoa] of [[" รายงานพึงรับ ", receivable], [" รายงานสรุป IP", summary], [" รายละเอียด(ข้อมูลอุทธรณ์) IP", detail]]) {
    utils.book_append_sheet(wb, utils.aoa_to_sheet(aoa), name);
  }
  return write(wb, { type: "buffer", bookType: "xlsx" });
}

// ---------- OFC ----------

const ofcHead = [
  ["REP", "ลำดับที่", "HN", "AN", "PID", "ชื่อ - สกุล", "วันเข้ารักษา", "วันจำหน่าย", "PROJCODE", "AdjRW", "เรียกเก็บ", "พรบ.", "พึงรับ", null, null, null, null, null, null, "พึงรับทั้งหมด", "SEQ NO"],
  [null, null, null, null, null, null, null, null, null, null, null, null, "ค่าห้อง", "ค่าอวัยวะฯ", "ค่ายา", "ค่ารักษา", "ค่ารถ", "กรณีพักรอจำหน่าย", "ค่าบริการอื่นๆ", null, null],
];
const ofcRow = (rep, no, drug, care, seq) => [rep, String(no), "0000001", "-", "0000000000001", "ทดสอบ ทดสอบ", "17/11 /2025 13:52:00", "", "", "0.0000", drug + care + 50, 0, 0, 0, drug, care, 0, 0, 0, drug + care, seq];

function ofcBook({ rep2Paid = 700 } = {}) {
  const detail = [
    ["ออกรายงานวันที่ 06/11/2569 เวลา 09:28"], [], ["โรงพยาบาล 11252 รพ.ทดสอบ"], [], [], ["เลขที่เอกสาร 11252_OP202512_01"], [],
    ["REP NO : 681200002"], [], ...ofcHead, ofcRow("681200002", 1, 150.25, 50, "681117135211"), ofcRow("681200002", 2, 0, 250, "681114144931"),
    [], ["REP NO : 681200008"], [], ...ofcHead, ofcRow("681200008", 3, 0, 700, "681128122548"),
    [], [null, "หมายเหตุ", "PROJCODE : ", " : "],
  ];
  const summary = [
    ["งวด", "HCODE", "REP NO", "ข้อมูลปกติ", null, null, "เรียกเก็บ", "พรบ.", "พึงรับ", null, null, null, null, null, null, "จ่ายชดเชยทั้งสิ้น"],
    [null, null, null, "จำนวนราย"],
    [null, null, null, "ทั้งหมด", "ผ่าน", "ไม่ผ่าน", null, null, "ค่าห้อง", "ค่าอวัยวะฯ", "ค่ายา", "ค่ารักษา", "ค่ารถ", "กรณีพักรอจำหน่าย", "ค่าบริการอื่นๆ", null],
    ["-", "11252", "681200002", "2", "2", "0", 550.25, 0, 0, 0, 150.25, 300, 0, 0, 0, 450.25],
    ["-", "11252", "681200008", "1", "1", "0", 750, 0, 0, 0, 0, 700, 0, 0, 0, rep2Paid],
  ];
  const wb = utils.book_new();
  utils.book_append_sheet(wb, utils.aoa_to_sheet(detail), "พึงรับ");
  utils.book_append_sheet(wb, utils.aoa_to_sheet(summary), "สรุป(พึงรับ)");
  return write(wb, { type: "buffer", bookType: "xlsx" });
}

// ---------- tests ----------

test("amount reads comma text, leading-dot decimals and negatives; '-' and blank are null", () => {
  assert.equal(amount("12,345.00"), 12345);
  assert.equal(amount("-1,234.50"), -1234.5);
  assert.equal(amount(".7628"), 0.7628);
  assert.equal(amount("              1.0000"), 1);
  assert.equal(amount(2673.72), 2673.72);
  assert.equal(amount("-"), null);
  assert.equal(amount(""), null);
  assert.equal(amount("100%"), null);
  assert.equal(stmDateTime("17/11 /2025 13:52:00"), "2025-11-17 13:52:00");
  assert.equal(stmDateTime("22/11/2025 18:21:00"), "2025-11-22 18:21:00");
  assert.equal(stmDateTime(""), null);
});

test("UC: normal + appeal + D1 sections, totals checked, stops at the column notes", () => {
  const p = parseStm(ucBook());
  assert.deepEqual(
    [p.docNo, p.hcode, p.scheme, p.layout, p.patientType, p.periodMonth, p.runNo, p.printedAt],
    ["11252_OPUCS256812_01", "11252", "UCS", "uc", "OP", "2025-12-01", 1, "2026-11-06 08:57:00"],
  );
  assert.deepEqual([p.paidTotal, p.deduction, p.netTotal], [13845.5, 345.5, 13500]);
  assert.deepEqual(p.rows.map((r) => [r.section, r.tran_id]), [
    ["normal", "726484616"], ["normal", "726484617"], ["appeal", "726500001"], ["d1_normal", "726600001"],
  ]);
  const [a, b, , d1] = p.rows;
  assert.deepEqual([a.rep_no, a.line_no, a.seq_no, a.an, a.admit_at, a.discharge_at, a.main_inscl, a.source], ["681200051", 1, "681127132212", null, "2026-01-05 08:30:00", null, "UCS", "FDH"]);
  assert.deepEqual([a.claim_total, a.adjrw, a.paid_total], [1500.25, 0.7628, 12345.5]);
  assert.deepEqual(a.fund_amounts, { OP: 12000, HC: 345.5 });
  assert.equal(b.seq_no, "HN0012345");
  assert.deepEqual(b.fund_amounts, {});
  assert.deepEqual(d1.fund_amounts, { COVID: 500 });
  assert.equal(p.rows.some((r) => Object.values(r).includes("ทดสอบ ทดสอบ")), false);

  assert.deepEqual(p.summaries.map((s) => [s.section, s.rep_no, s.paid_total]), [["normal", "681200051", 12345.5], ["appeal", "681200099", 1000], ["d1_normal", "681200070", 500]]);
  const [s] = p.summaries;
  assert.deepEqual([s.period_label, s.passed, s.claim_total, s.source], ["6812_OP_01", 2, 3000.5, "FDH"]);
  assert.deepEqual(s.amounts, { OP: 12000 });
});

test("UC: appeal-only STM (recall) is read with negative totals", () => {
  const p = parseStm(ucAppealOnlyBook());
  assert.deepEqual([p.layout, p.scheme, p.docNo, p.patientType, p.periodMonth, p.runNo], ["uc", "UCS", "11252_IPUCS256907_07", "IP", "2026-07-01", 7]);
  assert.deepEqual(p.rows.map((r) => [r.section, r.paid_total, r.an]), [["appeal", -1200.25, "690000123"], ["appeal", 200, "690000124"]]);
  assert.deepEqual(p.summaries.map((s) => [s.section, s.rep_no, s.paid_total]), [["appeal", "690700201", -1000.25]]);
  assert.deepEqual([p.paidTotal, p.deduction, p.netTotal], [-1000.25, 0, -1000.25]);
});

test("UC: a total that disagrees between sheets rejects the file", () => {
  assert.throws(() => parseStm(ucBook({ summaryTotal: 13845.49 })), /ยอดรวมไม่ตรงกัน \(normal\)/);
});

test("OFC: REP blocks, odd date spacing, '-' AN, totals per REP", () => {
  const p = parseStm(ofcBook());
  assert.deepEqual([p.docNo, p.scheme, p.layout, p.patientType, p.periodMonth, p.runNo], ["11252_OP202512_01", "OFC", "csmbs", "OP", "2025-12-01", 1]);
  assert.deepEqual([p.paidTotal, p.deduction, p.netTotal], [1150.25, 0, 1150.25]);
  assert.deepEqual(p.rows.map((r) => [r.rep_no, r.line_no, r.paid_total]), [["681200002", 1, 200.25], ["681200002", 2, 250], ["681200008", 3, 700]]);
  const [r] = p.rows;
  assert.deepEqual([r.tran_id, r.an, r.admit_at, r.seq_no, r.main_inscl], [null, null, "2025-11-17 13:52:00", "681117135211", null]);
  assert.deepEqual(r.fund_amounts, { DRUG: 150.25, CARE: 50 });
  assert.deepEqual(p.summaries.map((s) => [s.rep_no, s.cases, s.passed, s.failed, s.paid_total]), [["681200002", 2, 2, 0, 450.25], ["681200008", 1, 1, 0, 700]]);
});

test("csmbs scheme: REP in the file wins, then the sent scheme, neither = reject (no OFC guess); conflicts reject", () => {
  assert.throws(() => csmbsScheme(null, []), /เลือกสิทธิของไฟล์/); // ไม่เดาเป็น OFC
  assert.equal(csmbsScheme("SRT", []), "SRT"); // รถไฟยังไม่มี REP
  assert.equal(csmbsScheme("BMT", []), "BMT"); // REP ของ BMT ยังไม่นำเข้า
  assert.equal(csmbsScheme(null, ["BMT"]), "BMT"); // นำเข้าด้วยมือ ไฟล์ BMT หน้าตาเหมือน OFC
  assert.equal(csmbsScheme("BMT", ["BMT"]), "BMT");
  assert.equal(csmbsScheme(null, ["BKK"]), "BKK");
  assert.throws(() => csmbsScheme("BMT", ["OFC"]), /REP ในไฟล์เป็นสิทธิ OFC ไม่ตรงกับ STM BMT/);
  assert.throws(() => csmbsScheme(null, ["BKK", "OFC"]), /หลายสิทธิ/);
  // เลขท้ายเลขที่เอกสาร: หลักฐานรองจาก REP มาก่อนค่าที่เลือก ; ขัดกันทุกคู่ = throw ; หลักแรก 4–9 หรือรูปแบบอื่น = ไม่รู้
  assert.deepEqual(["11252_OP202603_01", "11252_IP202603_02", "11252_OP202603_11", "11252_IP202611_21", "11252_OP202611_31", "11252_OP202611_41", "11252_OP202611_1", "x"].map(docScheme),
    ["OFC", "OFC", "BKK", "BMT", "SRT", null, null, null]);
  assert.equal(csmbsScheme(null, [], "11252_OP202611_31"), "SRT");
  assert.equal(csmbsScheme("SRT", [], "11252_OP202611_31"), "SRT");
  assert.equal(csmbsScheme(null, ["OFC"], "11252_OP202611_01"), "OFC");
  assert.equal(csmbsScheme("BKK", [], "11252_OP202611_41"), "BKK");
  assert.throws(() => csmbsScheme(null, [], "11252_OP202611_41"), /เลือกสิทธิของไฟล์/);
  assert.throws(() => csmbsScheme(null, ["OFC"], "11252_OP202611_21"), /REP ในไฟล์เป็นสิทธิ OFC ไม่ตรงกับเลขที่เอกสาร 11252_OP202611_21 ซึ่งเป็นของ BMT/);
  assert.throws(() => csmbsScheme("OFC", [], "11252_OP202611_31"), /เลขที่เอกสาร 11252_OP202611_31 เป็น STM ของ SRT ไม่ตรงกับ STM OFC ที่ระบุ/);
});

test("OFC: a REP whose detail and summary differ rejects the file", () => {
  assert.throws(() => parseStm(ofcBook({ rep2Paid: 699.99 })), /ยอดรวมไม่ตรงกัน \(REP 681200008\)/);
});

test("other workbooks are unsupported or unreadable", () => {
  const wb = utils.book_new();
  utils.book_append_sheet(wb, utils.aoa_to_sheet([["x"]]), "Detail");
  assert.throws(() => parseStm(write(wb, { type: "buffer", bookType: "xlsx" })), StmUnsupportedError);
  assert.throws(() => parseStm(new Uint8Array([1, 2, 3])), /อ่านไฟล์ไม่ได้|ไม่ใช่ไฟล์ STM/);
});

// ---------- Hsub (รายงานพึงจ่าย รพ.สต.) ----------

function hsubHead() {
  const h1 = Object.assign(Array(43).fill(null), {
    0: "REP", 1: "ลำดับที่", 2: "TRAN_ID", 3: "HN", 4: "AN", 5: "PID", 6: "ชื่อ-นามสกุล", 7: "วันเข้ารักษา", 8: "วันจำหน่าย", 9: "MAININSCL",
    10: "PROJCODE", 11: "หน่วยบริการ", 17: "เรียกเก็บ", 18: "กองทุน IP", 28: "จ่ายชดเชย", 42: "ยอดชดเชยทั้งสิ้น",
  });
  const h2 = Object.assign(Array(43).fill(null), {
    11: "HTYPE_HCODE", 12: "PROV_HCODE", 13: "HCODE", 14: "HTYPE_HCODE_PAID", 15: "PROV_HCODE_PAID", 16: "HCODE_PAID", 18: "พรบ.", 19: "AdjRW",
    27: "OP", 28: "IP", 30: "HC", 32: "AE", 34: "INST", 35: "DMIS", 38: "Palliative care", 39: "DMISHD", 40: "PP", 41: "FS",
  });
  const h3 = Object.assign(Array(43).fill(null), { 28: "ยอดชดเชยที่คำนวณได้", 29: "ยอดชดเชยที่จ่ายจริง", 30: "HC", 31: "DRUG", 32: "AE", 33: "DRUG" });
  return [h1, h2, h3];
}
// คอลัมน์ 31 = HC_DRUG, 33 = AE_DRUG, 40 = PP, 41 = FS
function hsubRow(rep, no, hcode, { drug = 0, ae = 0, pp = 0, fs = 0, paidBy = "11252" } = {}) {
  const r = Object.assign(Array(43).fill(0), {
    0: rep, 1: String(no), 2: String(800000000 + no), 3: "0000001", 4: null, 5: "0000000000001", 6: "ทดสอบ ทดสอบ", 7: "2026-08-05 09:43:00", 8: null,
    9: "UCS", 10: null, 11: "0010", 12: "6500", 13: hcode, 14: "0010", 15: "6500", 16: paidBy, 21: "100%",
  });
  Object.assign(r, { 31: drug, 33: ae, 40: pp, 41: fs, 42: drug + ae + pp + fs });
  return r;
}
const hsubTotal = (v) => Object.assign(Array(43).fill(null), { 42: v });

function hsubBook({ total = 190.25, paidBy, rep2 = "691000002" } = {}) {
  const aoa = [
    ["   รายงานพึงจ่าย รพสต. ออกรายงานวันที่ 26/11/2026 09:39:19"], [], [], [], ["ข้อมูลปกติ"], [], ...hsubHead(),
    hsubRow("691000001", 1, "07535", { drug: 60.25 }),
    hsubRow("691000001", 2, "07535", { pp: 60 }),
    hsubRow(rep2, 3, "07540", { fs: 50, ae: 20, paidBy }),
    hsubRow("691000001", 4, "07540", {}),
    ...(total === null ? [] : [hsubTotal(total)]), [], [],
    ["ข้อมูลอุทธรณ์"], [], ...hsubHead(), [], [],
  ];
  const wb = utils.book_new();
  utils.book_append_sheet(wb, utils.aoa_to_sheet(aoa), "รายงานพึงจ่าย");
  return write(wb, { type: "buffer", bookType: "xlsx" });
}

test("Hsub: totals per (section, รพ.สต., REP) and per fund, month from REP, no patient data", () => {
  const p = parseHsub(hsubBook());
  assert.deepEqual([p.hcodePaid, p.periodMonth, p.printedAt, p.cases, p.netTotal], ["11252", "2026-10-01", "2026-11-26 09:39:19", 4, 190.25]);
  assert.deepEqual(p.amounts, { HC_DRUG: 60.25, PP: 60, AE_DRUG: 20, FS: 50 });
  assert.deepEqual(p.summaries, [
    { section: "normal", hcode: "07535", rep_no: "691000001", cases: 2, amounts: { HC_DRUG: 60.25, PP: 60 }, net: 120.25 },
    { section: "normal", hcode: "07540", rep_no: "691000002", cases: 1, amounts: { AE_DRUG: 20, FS: 50 }, net: 70 },
    { section: "normal", hcode: "07540", rep_no: "691000001", cases: 1, amounts: {}, net: 0 },
  ]);
  assert.equal(JSON.stringify(p).includes("ทดสอบ"), false);
});

test("Hsub: raw e-Claim file has no total row, totals come from the rows", () => {
  const p = parseHsub(hsubBook({ total: null }));
  assert.deepEqual([p.cases, p.netTotal], [4, 190.25]);
  assert.deepEqual(p.amounts, { HC_DRUG: 60.25, PP: 60, AE_DRUG: 20, FS: 50 });
});

test("Hsub: rejects a wrong total row, mixed HCODE_PAID, a bad REP month and non-Hsub files", () => {
  assert.throws(() => parseHsub(hsubBook({ total: 190.24 })), /ยอดรวมไม่ตรงกัน \(normal\)/);
  assert.throws(() => parseHsub(hsubBook({ paidBy: "11253" })), /HCODE_PAID/);
  assert.throws(() => parseHsub(hsubBook({ rep2: "691300002" })), /ระบุเดือนไม่ได้/);
  // REP ค้างของเดือนก่อนในข้อมูลปกติ: เดือน = REP ล่าสุด (เหมือน STM 6910_OP_01 ที่มี REP 6909…)
  assert.equal(parseHsub(hsubBook({ rep2: "690900002" })).periodMonth, "2026-10-01");
  assert.throws(() => parseHsub(ucBook()), StmUnsupportedError);
});
