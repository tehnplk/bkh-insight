// รัน: node --test src/app/api/fund/ar-sync/arrears.test.mjs
// ลูกหนี้ค้างชำระของผู้ป่วย (planArrears) ข้อมูลสมมติทั้งหมด
import assert from "node:assert/strict";
import test from "node:test";
import { ARREARS_ACCOUNT, ARREARS_HELD_ADVICE, HELD_ADVICE, HOLD_LABEL, arrearsOwed, arrearsSummary, caseOutcome, familyKey, heldRefLabel, isArrearsRef, isSubRef, planArrears } from "./ledger.ts";

const TODAY = "2026-12-03";
const VN = "690901000001", AN = "690000123";
const op = (o = {}) => ({ patient_type: "OP", id: VN, ref_date: "2026-09-10", pttype: "10", paid_money: "500.00", rcpt_before: "100.00", ...o });
const ip = (o = {}) => ({ patient_type: "IP", id: AN, ref_date: "2026-09-20", pttype: "10", paid_money: "3000.00", rcpt_before: "1000.00", finance_lock: "N", ...o });
const rcpt = (rcpno, bill_date, total_amount, o = {}) => ({ ref: VN, rcpno, bill_date, total_amount, side: "OP", ...o });
/** แถวที่ลงแล้ว (จาก entries) ในรูปที่ PA_ROWS_SQL คืน */
const rowsOf = (entries) => entries.map(({ kind, ref, vn, an, patient_type, ref_date, pttype, account_code, amount, rcpno, entry_date }) => ({ kind, ref, vn, an, patient_type, ref_date, pttype, account_code, amount, rcpno, entry_date }));
const brief = (es) => es.map((e) => [e.kind, e.ref, e.amount, e.entry_date, e.rcpno]);

test("ยอดตั้ง = paid_money − ใบเสร็จถึงวันของหนี้ ; ไม่ตั้ง 89, admit, ก่อนวันเริ่มสมุด, IP ที่ไม่เข้า ipdDue", () => {
  assert.equal(arrearsOwed(op()), 40000);
  assert.equal(arrearsOwed(op({ rcpt_before: "600" })), 0);
  assert.equal(arrearsOwed(op({ pttype: "89" })), 0);
  assert.equal(arrearsOwed(op({ admitted: 1 })), 0);
  assert.equal(arrearsOwed(op({ admitted: 0 })), 40000);
  assert.equal(arrearsOwed(op({ ref_date: "2025-09-30" })), 0);
  assert.equal(arrearsOwed(ip()), 200000); // ก่อน IPD_LOCK_FROM ไม่ต้องล็อก
  assert.equal(arrearsOwed(ip({ ref_date: "2026-10-05" })), 0);
  assert.equal(arrearsOwed(ip({ ref_date: "2026-10-05", finance_lock: "Y" })), 200000);
  assert.equal(arrearsOwed(ip({ ref_date: null })), 0);
});

test("ตั้งหนี้ลงวันของหนี้ บัญชี .106/.107 ref PA- ที่ไม่เป็นหนี้ย่อย ; รันซ้ำไม่ลง", () => {
  const es = planArrears({ his: [op(), ip()], rows: [] }, TODAY);
  assert.deepEqual(es.map((e) => [e.source, e.kind, e.ref, e.vn, e.an, e.account_code, e.amount, e.entry_date, e.ref_date]), [
    ["arrears", "set", `PA-${VN}`, VN, null, ARREARS_ACCOUNT.OP, "400.00", "2026-09-10", "2026-09-10"],
    ["arrears", "set", `PA-${AN}`, null, AN, ARREARS_ACCOUNT.IP, "2000.00", "2026-09-20", "2026-09-20"],
  ]);
  assert.equal(isSubRef(es[0].ref), false);
  assert.notEqual(familyKey(es[0]), familyKey({ patient_type: "OP", ref: `PA-${"690901000002"}` }));
  assert.deepEqual(planArrears({ his: [op(), ip()], rows: rowsOf(es) }, TODAY), []);
});

test("ใบเสร็จหลังวันของหนี้ = รับชำระลงวันที่ใบเสร็จ หลายงวด ; วันเดียวกัน/ไม่มีหนี้/ยอด 0 ข้าม ; ตั้งพร้อมใบเสร็จในรอบเดียว", () => {
  const receipts = [rcpt("1:1", "2026-09-10", "100"), rcpt("1:2", "2026-09-15", "150"), rcpt("1:3", "2026-10-02", "250"), rcpt("1:4", "2026-10-03", "0"),
    rcpt("9:9", "2026-10-02", "50", { ref: "690901999999" })];
  const es = planArrears({ his: [op()], rows: [], receipts }, TODAY);
  assert.deepEqual(brief(es), [
    ["set", `PA-${VN}`, "400.00", "2026-09-10", null],
    ["settle", `PA-${VN}`, "-150.00", "2026-09-15", "1:2"],
    ["settle", `PA-${VN}`, "-250.00", "2026-10-02", "1:3"],
  ]);
  assert.deepEqual(planArrears({ his: [op()], rows: rowsOf(es), receipts }, TODAY), []);
  // ใบเสร็จที่มาก่อนตั้งหนี้ (ไม่มีหนี้ในสมุด) ไม่สร้างหนี้
  assert.deepEqual(planArrears({ his: [], rows: [], receipts }, TODAY), []);
});

test("ใบเสร็จที่ยกเลิกภายหลัง = กลับรายการเท่ายอดที่ลงไว้ ครั้งเดียว ; ดึงรายราย (whole) ใบที่หายจาก OK = ยกเลิก ลงวันนี้", () => {
  const first = planArrears({ his: [op()], rows: [], receipts: [rcpt("1:2", "2026-09-15", "150"), rcpt("1:3", "2026-10-02", "250")] }, TODAY);
  const rows = rowsOf(first);
  const voided = planArrears({ his: [], rows, aborts: [{ rcpno: "1:2", abort_date: "2026-10-20" }, { rcpno: "7:7", abort_date: "2026-10-20" }] }, TODAY);
  assert.deepEqual(brief(voided), [["settle", `PA-${VN}`, "150.00", "2026-10-20", "1:2"]]);
  assert.deepEqual(planArrears({ his: [], rows: [...rows, ...rowsOf(voided)], aborts: [{ rcpno: "1:2", abort_date: "2026-10-20" }] }, TODAY), []);
  const whole = planArrears({ his: [op()], rows, receipts: [rcpt("1:3", "2026-10-02", "250")], whole: new Set([`PA-${VN}`]) }, TODAY);
  assert.deepEqual(brief(whole), [["settle", `PA-${VN}`, "150.00", TODAY, "1:2"]]);
  // ใบที่ยกเลิกแล้วไม่กลับมารับซ้ำ
  assert.deepEqual(planArrears({ his: [op()], rows: [...rows, ...rowsOf(whole)], receipts: [rcpt("1:2", "2026-09-15", "150"), rcpt("1:3", "2026-10-02", "250")] }, TODAY), []);
});

test("ยอดใน HOSxP เปลี่ยน = ปรับตาม (ลดเป็น 0 ได้) ; ลดหนี้ที่รับชำระแล้วจนติดลบ = พัก ; หนี้ในช่วงที่ HOSxP ไม่คืน = ปรับเป็น 0", () => {
  const set = rowsOf(planArrears({ his: [op()], rows: [] }, TODAY)); // 400
  assert.deepEqual(brief(planArrears({ his: [op({ paid_money: "700" })], rows: set }, TODAY)), [["adjust", `PA-${VN}`, "200.00", TODAY, null]]);
  assert.deepEqual(brief(planArrears({ his: [op({ pttype: "58", paid_money: "100" })], rows: set }, TODAY)), [["adjust", `PA-${VN}`, "-400.00", TODAY, null]]);
  const window = { patient_type: "OP", from: "2026-09-01", to: "2026-09-30" };
  assert.deepEqual(brief(planArrears({ his: [], rows: set, window }, TODAY)), [["adjust", `PA-${VN}`, "-400.00", TODAY, null]]);
  assert.deepEqual(planArrears({ his: [], rows: set, window: { ...window, patient_type: "IP" } }, TODAY), []);

  const paid = [...set, ...rowsOf(planArrears({ his: [], rows: set, receipts: [rcpt("1:2", "2026-09-15", "200")] }, TODAY))]; // คงเหลือ 200
  const held = new Map();
  assert.deepEqual(planArrears({ his: [op({ paid_money: "200" })], rows: paid }, TODAY, held), []); // 400 → 100: คงเหลือ −100
  assert.deepEqual([...held.values()], [{ patient_type: "OP", ref: `PA-${VN}`, reason: "arrears_negative" }]);
  assert.deepEqual(brief(planArrears({ his: [op({ paid_money: "350" })], rows: paid }, TODAY)), [["adjust", `PA-${VN}`, "-150.00", TODAY, null]]);
  // รับชำระในรอบเดียวกันนับด้วย
  const held2 = new Map();
  const es = planArrears({ his: [op({ paid_money: "300" })], rows: set, receipts: [rcpt("1:2", "2026-09-15", "300")] }, TODAY, held2);
  assert.deepEqual(brief(es), [["settle", `PA-${VN}`, "-300.00", "2026-09-15", "1:2"]]);
  assert.equal(held2.size, 1);
});

test("วันของหนี้ใน HOSxP เลื่อนช้าลงหลังตั้งหนี้: ใบเสร็จที่ลงรับชำระแล้วไม่ถูกหักซ้ำใน rcpt_before (คงเหลือ 1,500)", () => {
  // paid 3,000 ใบก่อนจำหน่าย 1,000 → ตั้ง 2,000 ; ใบ 500 วัน D+5 ; วันจำหน่ายเปลี่ยนเป็น D+6 (rcpt_before รวมใบ 500 แล้ว)
  const set = rowsOf(planArrears({ his: [ip()], rows: [] }, TODAY));
  const paid = [...set, ...rowsOf(planArrears({ his: [], rows: set, receipts: [{ ref: AN, rcpno: "5:1", bill_date: "2026-09-25", total_amount: "500", side: "IP" }] }, TODAY))];
  const moved = ip({ ref_date: "2026-09-26", rcpt_before: "1500.00" });
  assert.deepEqual(planArrears({ his: [moved], rows: paid }, TODAY), []);
  assert.equal(paid.reduce((n, r) => n + Number(r.amount), 0), 1500);
  // ใบที่ยกเลิกแล้วไม่บวกกลับ ; ใบเพิ่มที่อยู่ใน rcpt_before แต่ไม่เคยลงรับชำระ = ลดยอดตามปกติ
  const voided = [...paid, ...rowsOf(planArrears({ his: [], rows: paid, aborts: [{ rcpno: "5:1", abort_date: "2026-09-27" }] }, TODAY))];
  assert.deepEqual(brief(planArrears({ his: [ip({ ref_date: "2026-09-26", rcpt_before: "1000.00" })], rows: voided }, TODAY)), []);
  assert.deepEqual(brief(planArrears({ his: [ip({ ref_date: "2026-09-26", rcpt_before: "1700.00" })], rows: paid }, TODAY)), [["adjust", `PA-${AN}`, "-200.00", TODAY, null]]);
});

test("ป้าย ตัวนับ และข้อความดึงใหม่ของค้างชำระ: แสดง VN/AN จริง, พักไม่บอกว่าตัดหรือปรับด้วยมือ, รายที่มีแต่ค้างชำระไม่อ้างผลเทียบหนี้สิทธิ", () => {
  assert.deepEqual([isArrearsRef(`PA-${VN}`), isArrearsRef("12345"), isArrearsRef(`${AN}:CR`)], [true, false, false]);
  assert.deepEqual([heldRefLabel({ patient_type: "IP", ref: `PA-${AN}` }), heldRefLabel({ patient_type: "OP", ref: `PA-${VN}` }), heldRefLabel({ patient_type: "IP", ref: AN })],
    [`AN ${AN} (ค้างชำระ)`, `VN ${VN} (ค้างชำระ)`, `AN ${AN}`]);
  assert.equal(arrearsSummary({ opd_set: 3 }, String), "");
  assert.equal(arrearsSummary({ arrears_set: 2, arrears_receipt: 5, arrears_receipt_void: 1 }, String), " · ค้างชำระ ตั้ง 2 รับชำระ 5 กลับรายการ 1");
  assert.ok(HELD_ADVICE.includes(ARREARS_HELD_ADVICE) && !/ตัดหรือปรับด้วยมือ/.test(HOLD_LABEL.arrears_negative));

  const base = { entries: 0, held: [], changed: false, matched: 0, by_rule: 0, manual: false, no_account: false, counts: {}, debts: 0, booked: 0, balance: 0 };
  const claims = /ตรงกับ HOSxP|ไม่ต้องลงรายการ|ลงสมุดแล้ว/;
  const only = caseOutcome({ ...base, entries: 2, arrears: { entries: 2, booked: 400, balance: 250 } }, (n) => n.toFixed(2));
  assert.deepEqual(only, { warn: false, text: "ค้างชำระของผู้ป่วย ลงสมุดเพิ่ม 2 รายการ ยอดตั้ง 400.00 บาท คงเหลือ 250.00 บาท" });
  const held = caseOutcome({ ...base, held: ["arrears_negative"], arrears: { entries: 0, booked: 400, balance: 50 } }, String);
  assert.ok(held.warn && held.text.includes(HOLD_LABEL.arrears_negative) && !/ตัดหรือปรับด้วยมือแล้ว/.test(held.text) && !claims.test(held.text), held.text);
  // มีทั้งหนี้สิทธิและค้างชำระ: ยอดหนี้สิทธิแยกจากค้างชำระ และนับรายการแยกกัน
  const both = caseOutcome({ ...base, entries: 3, matched: 1, debts: 1, booked: 500, balance: 500, arrears: { entries: 1, booked: 100, balance: 100 } }, String);
  assert.equal(both.text, "ลงสมุดเพิ่ม 2 รายการ · ลงสมุดแล้ว 500 บาท · ค้างชำระของผู้ป่วย ลงสมุดเพิ่ม 1 รายการ ยอดตั้ง 100 บาท คงเหลือ 100 บาท");
});
