// รัน: node --test src/app/api/fund/ar-settle/fingerprint.test.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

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
const { settleFingerprint } = await import("./fingerprint.ts");
const { cutOf } = await import("./settle.ts");

const line = (id, an, paid, o = {}) => ({ id, patient_type: "IP", rep_no: "R", tran_id: `T${id}`, hn: "1", vn: null, an, paid_total: paid, done: false, ...o });
const debt = (ref, an, balance, o = {}) => ({
  source: "ipt", ref, vn: null, an, patient_type: "IP", ref_date: "2026-10-01", pttype: "1", hipdata_code: "OFC", hospmain: "1", hospmain_chwpart: "1",
  account_code: "1102050101.402", settles_by_stm: true, balance, owed: balance, manual: "0", settled: false, touched: false, ...o,
});
const make = () => ({
  file: { id: "7", scheme: "OFC", patient_type: "IP" },
  lines: [line("1", "A", "300.00"), line("2", "B", "700.00"), line("3", "C", "0.00")],
  debts: [debt("A", "A", "500.00"), debt("B", "B", "400.00"), debt("B2", "B", "100.00"), debt("C", "C", "50.00")],
  labor: 0, open_from: null,
});
const of = (change = () => {}) => {
  const x = make();
  change(x);
  return settleFingerprint(x);
};

test("เหมือนเดิมเมื่อลำดับหรือรูปแบบตัวเลขเปลี่ยน และเมื่อค่าที่ไม่มีผลเปลี่ยน", () => {
  assert.match(of(), /^[0-9a-f]{64}$/);
  for (const same of [(x) => x.lines.reverse(), (x) => x.debts.reverse(), (x) => (x.debts[0].balance = 500), (x) => (x.debts[0].touched = true), (x) => (x.file.net_total = "9")])
    assert.equal(of(same), of(), String(same));
});

test("ต่างเมื่อสิ่งที่เห็นหรือที่จะลงสมุดเปลี่ยน แม้ยอดรวมเท่าเดิม", () => {
  const all = [
    (x) => (x.lines[0].paid_total = "301.00"), (x) => (x.lines[0].hn = "2"), (x) => (x.lines[0].an = "Z"), (x) => (x.lines[0].id = "9"), (x) => (x.lines[0].done = true), (x) => x.lines.push(line("4", "D", "0")),
    (x) => ([x.lines[0].paid_total, x.lines[1].paid_total] = ["310.00", "690.00"]),
    (x) => ([x.debts[1].balance, x.debts[2].balance] = ["300.00", "200.00"]), // คงเหลือรวมของราย B เท่าเดิม
    (x) => (x.debts[3].balance = "51.00"), (x) => (x.debts[1].owed = "-500.00"), (x) => (x.debts[0].settles_by_stm = false), (x) => Object.assign(x.debts[0], { balance: "0", manual: "-500", settled: true, touched: true }),
    ...["ref", "account_code", "ref_date", "pttype", "hipdata_code", "hospmain", "hospmain_chwpart"].map((k) => (x) => (x.debts[0][k] = "9")),
    (x) => (x.file.id = "8"), (x) => (x.file.scheme = "BMT"), (x) => (x.labor = 1), (x) => (x.open_from = "2026-12-01"),
    (x) => (x.gate = { status: "ready", transfer_total: 1000, rep_total: 1000, cancelled: 0, receipt: { receipt_no: "1", receipt_date: "2026-11-20", receipts: 1 } }),
  ];
  const seen = all.map((c) => of(c));
  seen.forEach((h, i) => assert.notEqual(h, of(), String(all[i])));
  assert.equal(new Set(seen).size, seen.length);
});

test("ใบเสร็จของเงินโอน: เลขที่ วันที่ (รวมของใบอื่นที่กำหนดวันปิดส่วนต่าง) กองทุน ยอด และสถานะมีผล", () => {
  const gate = (o) => (x) => (x.gate = { status: "ready", transfer_total: 1000, rep_total: 1000, cancelled: 0, receipt: { receipt_no: "1", receipt_date: "2026-11-20", receipts: 1, ...o } });
  assert.equal(new Set([of(gate()), of(gate({ receipt_no: "2" })), of(gate({ receipt_no: null })), of(gate({ receipt_date: "2026-11-21" })), of(gate({ receipts: 2 }))]).size, 5);
  const part = (keys, receipt_date, o = {}) => ({ smt_batch: `2026-11-18|${keys}`, keys, amount: 1000, stm_amount: 1000, deduction: 0, receipt: { receipt_no: "1", receipt_date }, status: "ready", cancelled: 0, ...o });
  const uc = (change = () => {}, other = "2026-11-25") => {
    const x = { ip: part(["IP"], "2026-11-20"), ae: part(["AE"], other) };
    change(x);
    const l = line("1", "A", "1100.00", { section: "normal", fund_amounts: { IP: 1000, AE: 100 }, done_keys: ["AE"], settled: "100.00", has_rep: true });
    return settleFingerprint({
      file: { id: "7", scheme: "UCS", patient_type: "IP" }, lines: [l], debts: [debt("A", "A", "800.00", { account_code: "1102050101.202", owed: "900.00", settled: true, touched: true })],
      cut: cutOf([x.ip, x.ae], x.ip), receipt: x.ip, labor: 0, open_from: null,
    });
  };
  const different = [uc(), uc(undefined, "2026-11-30"), uc((x) => (x.ip.amount = 999)), uc((x) => (x.ip.receipt.receipt_no = "2")), uc((x) => (x.ip.deduction = 5)), uc((x) => (x.ip.keys = ["IP", "HC_DRUG"])), uc((x) => (x.ip.status = "cancelled"))];
  assert.equal(new Set(different).size, different.length);
});

test("OP: สถานะยกเลิก/กลับรายการเพราะ admit ของหนี้ที่ยอดที่ควรได้เป็น 0 เปลี่ยนว่าปิดได้ไหม จึงเปลี่ยนลายนิ้วมือ", () => {
  const op = (zero) => settleFingerprint({
    file: { id: "8", scheme: "UCS", patient_type: "OP" }, labor: 0, open_from: null,
    lines: [{ ...line("1", null, "1000.00"), patient_type: "OP", vn: "V" }],
    debts: [debt("3", null, "0", { source: "rcpt_debt", vn: "V", patient_type: "OP", account_code: "1102050101.216", owed: "0", ...zero }), debt("1", null, "900.00", { source: "rcpt_debt", vn: "V", patient_type: "OP", account_code: "1102050101.216" })],
  });
  assert.notEqual(op({ admit_reversed: true }), op({}));
  assert.notEqual(op({ admit_reversed: true }), op({ admit_reversed: true, cancelled: true }));
  assert.equal(op({}), op({ cancelled: true })); // ล็อกอยู่แล้วทั้งคู่ ผลเหมือนกัน
});
