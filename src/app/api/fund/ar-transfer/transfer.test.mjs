// รัน: node --test src/app/api/fund/ar-transfer/transfer.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LEDGER_START } from "../ar-sync/ledger.ts";
import { LATE_ACCOUNT, PRIOR_YEAR_ACCOUNT, RECALL_ACCOUNT, appealOnReceipt, budgetYear, findMapping, fundDetail, fundKey, isIpAppeal, isIpRecall, lateAccount, keyBudgetYear, keyQuery, mapKey, parseReceiptAction, parseReceiptFields, parseTransferInput, parseTransferPatch, pendingBatches, pendingInto, planImport, receiptAccount, receiptBatches, receiveAccount, restoreAmount, rowSide, sameOriginal, sameReceipt, settleRef, smtIso, smtKey, summarize, unsettledIp } from "./transfer.ts";

const row = (extra = {}) => ({
  budgetSource: "UC", postingDate: "25691009", batchNo: "Y004", refDocNo: "OP จัดสรรพลางก่อนร้อยละ 25", mouGrpCode: "70010101",
  mophId: "4301020105.214", mophDesc: "รายได้กองทุน  UC -OP แบบเหมาจ่าย", fundDescr: "กองทุนผู้ป่วยนอก",
  efundDesc: "งบบริการผู้ป่วยนอกจ่ายแบบเหมาจ่ายต่อผู้มีสิทธิ", total: 7224700, pmntStts: "P", ...extra,
});
const MAP = () => new Map([
  [mapKey("UC|4301020105.214|010101", "ALL"), { account_code: "4301020105.214", ignore: false }],
  [mapKey("UC|4301020105.223|160301", "ALL"), { account_code: null, ignore: true }],
]);

/** บัญชีที่ settles_by_stm และวันเริ่มสมุดลูกหนี้ (route ส่งจาก loadDebtorRule) */
const RULE = { accounts: new Set(["1102050101.202", "1102050101.216", "1102050101.217", "1102050102.801", "1102050102.802"]), ledgerStart: LEDGER_START };

test("fundKey ไม่รวมปีของ mouGrpCode และแยก mophId ; mophId ว่าง (' ') เป็นช่องว่าง", () => {
  assert.equal(fundKey(row()), "UC|4301020105.214|010101");
  assert.equal(fundKey(row({ mouGrpCode: "69010101" })), "UC|4301020105.214|010101");
  assert.equal(fundKey(row({ mophId: " " })), "UC||010101");
  assert.equal(smtKey(row()), "UC|25691009|Y004|OP จัดสรรพลางก่อนร้อยละ 25|70010101|4301020105.214");
});

test("planImport: ใหม่, เหมือนเดิม, SMT เปลี่ยน, การเงินแก้/ยกเลิก, รอโอน, ยอด 0, ยังไม่จับคู่, ไม่ใช้", () => {
  const a = row(), b = row({ batchNo: "3891", refDocNo: "OP REFER6909", total: -27931.75, postingDate: "25691116" });
  const c = row({ batchNo: "C1" }), d = row({ batchNo: "D1" }), e = row({ batchNo: "E1" });
  const existing = new Map([
    [smtKey(c), { amount: "7224700.00", account_code: "4301020105.214", edited: false, cancelled: false }],
    [smtKey(d), { amount: "1.00", account_code: "4301020105.214", edited: false, cancelled: false }],
    [smtKey(e), { amount: "1.00", account_code: "4301020105.214", edited: true, cancelled: false }],
  ]);
  const rows = [
    a, b, c, d, e,
    row({ batchNo: "W1", pmntStts: "W" }),
    row({ batchNo: "Z1", total: 0 }),
    row({ batchNo: "U1", mophId: "4301020105.228", mouGrpCode: "69011801", efundDesc: "งบค่าบริการเพิ่มเติม", total: 100.1 }),
    row({ batchNo: "U2", mophId: "4301020105.228", mouGrpCode: "69011801", efundDesc: "งบค่าบริการเพิ่มเติม", total: 0.2 }),
    row({ batchNo: "I1", mophId: "4301020105.223", mouGrpCode: "69160301" }),
  ];
  const p = planImport(rows, MAP(), existing, RULE);
  assert.deepEqual(p.counts, { new: 2, updated: 1, unchanged: 1, kept: 1, unmapped: 2, ignored: 1, pending: 1 });
  assert.deepEqual(p.inserts.map((r) => [r.transfer_date, r.amount, r.account_code]), [["2026-10-09", 7224700, "4301020105.214"], ["2026-11-16", -27931.75, "4301020105.214"]]);
  assert.deepEqual(p.updates, [{ smt_key: smtKey(d), account_code: "4301020105.214", amount: 7224700 }]);
  assert.deepEqual(p.newFunds, [{ fund_key: "UC|4301020105.228|011801", side: "ALL", fund_name: "งบค่าบริการเพิ่มเติม", smt_account_name: "รายได้กองทุน  UC -OP แบบเหมาจ่าย" }]);
  assert.deepEqual(p.unmapped, [{ fund_key: "UC|4301020105.228|011801", fund_name: "งบค่าบริการเพิ่มเติม", n: 2, total: 100.3 }]);
});

test("planImport: แถวที่ลงรับแล้วหรือยกเลิกไม่ทับ (kept) ; แถวใหม่ในชุดที่รับแล้วเข้ามาเป็นรอออกใบเสร็จ (insert ปกติ)", () => {
  const got = (extra) => ({ amount: 1, account_code: "4301020105.214", edited: false, cancelled: false, ...extra });
  const p = planImport(
    [row(), row({ batchNo: "E1" }), row({ batchNo: "R1" })],
    MAP(),
    new Map([[smtKey(row({ batchNo: "E1" })), got({ cancelled: true })], [smtKey(row({ batchNo: "R1" })), got({ received: true })]]),
    RULE,
  );
  assert.deepEqual([p.counts.kept, p.counts.new, p.updates.length], [2, 1, 0]);
  assert.equal(p.inserts[0].smt_key, smtKey(row()));
});

test("planImport: แถวที่ยกเลิกไม่ถูกเพิ่มซ้ำหรือคืนสถานะ ; นำกลับมาแล้วอัปเดตแถวเดิมตาม smt_key เดียว", () => {
  const r = row(), old = { amount: "1.00", account_code: "4301020105.214", edited: false };
  const run = (extra) => planImport([r], MAP(), new Map([[smtKey(r), { ...old, ...extra }]]), RULE);
  const cancelled = run({ cancelled: true });
  assert.deepEqual([cancelled.inserts, cancelled.updates, cancelled.counts.kept], [[], [], 1]);
  const restored = run({ cancelled: false, received: false });
  assert.deepEqual([restored.inserts, restored.updates.map((u) => u.smt_key)], [[], [smtKey(r)]]);
  assert.equal(run({ cancelled: false, edited: true }).counts.kept, 1);
});

test("planImport: งบปีก่อนวันโอนลง 3102010102.201 ; จัดสรรพลางก่อนต้นปีงบไม่ย้าย ; แถวเดิมที่ยังไม่แก้ย้ายบัญชีเมื่อนำเข้าใหม่", () => {
  const MAP2 = new Map([...MAP(), [mapKey("UC|4301020105.217|160301", "ALL"), { account_code: "4301020105.217", ignore: false }], [mapKey("UC||010101", "ALL"), { account_code: "4301020105.214", ignore: false }]]);
  const alloc = row({ postingDate: "25681008", mophId: " ", mouGrpCode: "69010101", refDocNo: "จัดสรร OP ไปพลางก่อน" }); // 8 ต.ค. 2568 ปีงบ 2569 งบ 69
  const refer = row({ postingDate: "25691116", batchNo: "R1", mouGrpCode: "69010101", refDocNo: "OP REFER6909", total: -27931.75 }); // ปีงบ 2570 งบ 69
  const pp = row({ postingDate: "25681020", batchNo: "P1", mophId: "4301020105.217", mouGrpCode: "68160301", refDocNo: "6808_OP_02", total: 14650 });
  const sept = row({ postingDate: "25690930", batchNo: "S1", mouGrpCode: "69010101" }); // 30 ก.ย. ยังปีงบ 2569
  const edited = row({ postingDate: "25691120", batchNo: "E1", mouGrpCode: "69010101" });
  const existing = new Map([
    [smtKey(refer), { amount: "-27931.75", account_code: "4301020105.214", edited: false, cancelled: false }],
    [smtKey(edited), { amount: "7224700", account_code: "4301020105.214", edited: true, cancelled: false }],
  ]);
  const p = planImport([alloc, refer, pp, sept, edited], MAP2, existing, RULE);
  assert.deepEqual(p.inserts.map((r) => [r.ref_doc_no, r.account_code]), [
    ["จัดสรร OP ไปพลางก่อน", "4301020105.214"], ["6808_OP_02", PRIOR_YEAR_ACCOUNT.code], ["OP จัดสรรพลางก่อนร้อยละ 25", "4301020105.214"],
  ]);
  assert.deepEqual(p.updates, [{ smt_key: smtKey(refer), account_code: "3102010102.201", amount: -27931.75 }]);
  assert.deepEqual([p.counts.kept, p.counts.updated, p.counts.new], [1, 1, 3]);
  assert.deepEqual([budgetYear("70160301"), budgetYear(" 69010101 "), budgetYear("6901"), keyBudgetYear(smtKey(pp)), keyBudgetYear(null)], [2570, 2569, null, 2568, null]);
});

test("rowSide/findMapping: ฝั่งจากเลขงวดต้น refDocNo ; OP/IP ที่ยังไม่ตั้งใช้ตาม ALL", () => {
  assert.deepEqual(
    ["6909_IP_02", "6909_OP_01_อุทธรณ์", "6905_IP_01(ยกเลิก Rerun)", "OP REFER6909", "DDSA6923070023", "งบIPเติมตามเกณฑ์", null].map((refDocNo) => rowSide({ refDocNo })),
    ["IP", "OP", "IP", null, null, null, null],
  );
  const fk = "UC|1102050101.216/222|010406";
  const all = { account_code: "1102050101.216", ignore: false }, ip = { account_code: "1102050101.217", ignore: false };
  const m = new Map([[mapKey(fk, "ALL"), all], [mapKey(fk, "IP"), ip], [mapKey(fk, "OP"), { account_code: null, ignore: false }]]);
  assert.deepEqual([findMapping(m, fk, "IP"), findMapping(m, fk, "OP"), findMapping(m, fk, null), findMapping(m, "x", "IP")], [ip, all, all, undefined]);
});

test("planImport: แยกบัญชี OP/IP ; กองทุนที่มีทั้ง OP และ IP ได้แถว mapping ว่างของ OP/IP (มีแล้วไม่เพิ่ม) ; ฝั่งที่ไม่ใช้", () => {
  const fk = "UC|1102050101.216/222|010406";
  const cr = (extra) => row({ mophId: "1102050101.216/222", mouGrpCode: "70010406", efundDesc: "บริการกรณีเฉพาะ", mophDesc: "ลูกหนี้ CR", total: 10, ...extra });
  const rows = [cr({ batchNo: "O1", refDocNo: "6909_OP_02" }), cr({ batchNo: "I1", refDocNo: "6909_IP_02" }), cr({ batchNo: "N1", refDocNo: "DDSA7001100001" })];
  const p = planImport(rows, new Map([[mapKey(fk, "ALL"), { account_code: "1102050101.216", ignore: false }]]), new Map(), RULE);
  assert.deepEqual(p.inserts.map((r) => [r.ref_doc_no, r.account_code]), [["6909_OP_02", "1102050101.216"], ["6909_IP_02", "1102050101.216"], ["DDSA7001100001", "1102050101.216"]]);
  assert.deepEqual(p.newFunds.map((f) => [f.fund_key, f.side, f.fund_name]), [[fk, "OP", "บริการกรณีเฉพาะ"], [fk, "IP", "บริการกรณีเฉพาะ"]]);
  const split = new Map([
    [mapKey(fk, "ALL"), { account_code: null, ignore: false }],
    [mapKey(fk, "OP"), { account_code: "1102050101.216", ignore: false }],
    [mapKey(fk, "IP"), { account_code: null, ignore: true }],
  ]);
  const q = planImport(rows, split, new Map([[smtKey(rows[0]), { amount: 10, account_code: "1102050101.222", edited: false, cancelled: false }]]), RULE);
  assert.deepEqual(q.updates, [{ smt_key: smtKey(rows[0]), account_code: "1102050101.216", amount: 10 }]);
  assert.deepEqual([q.counts.ignored, q.counts.unmapped, q.newFunds.length, q.unmapped[0].n], [1, 1, 0, 1]);
  // มีแต่ฝั่ง OP ไม่สร้างแถวแยก
  assert.deepEqual(planImport([rows[0], rows[2]], new Map(), new Map(), RULE).newFunds.map((f) => f.side), ["ALL"]);
});

test("summarize: ต่อบัญชีต่อเดือนของวันที่ใบเสร็จ รอออกใบเสร็จแยก pending .214/.217 ขึ้นก่อน", () => {
  const s = summarize([
    { account_code: "4301020105.228", receipt_date: "2026-10-01", amount: "10.10" },
    { account_code: "4301020105.214", receipt_date: "2026-10-09", amount: "0.10" },
    { account_code: "4301020105.214", receipt_date: "2026-10-20", amount: "0.20" },
    { account_code: "4301020105.214", receipt_date: "2026-11-16", amount: "-5" },
    { account_code: "4301020105.214", receipt_date: null, amount: "999.99" },
    { account_code: "4301020105.214", receipt_date: null, amount: "0.01" },
  ]);
  assert.deepEqual(s, [
    { account_code: "4301020105.214", months: { "2026-10": 0.3, "2026-11": -5 }, total: -4.7, pending: 1000 },
    { account_code: "4301020105.217", months: {}, total: 0, pending: 0 },
    { account_code: "4301020105.228", months: { "2026-10": 10.1 }, total: 10.1, pending: 0 },
  ]);
});

test("pendingBatches: ชุด SMT = (วันที่โอน, batch) ; manual แยกรายแถว ; ยอดรวมเป็นสตางค์ ; ใบเสร็จที่รับไปแล้วของชุด", () => {
  const l = (id, extra) => ({ id, source: "smt", transfer_date: "2026-11-23", batch: "0233", ref_doc_no: null, fund_name: null, account_code: "4301020105.214", amount: "0.10", batch_receipt_no: null, ...extra });
  const b = pendingBatches([
    l("1"), l("2", { amount: "0.20", batch_receipt_no: "40485/60" }), l("3", { batch: "0238" }),
    l("4", { source: "manual", batch: null, transfer_date: "2026-11-01" }), l("5", { source: "manual", batch: null, transfer_date: "2026-11-01" }),
  ]);
  assert.deepEqual(b.map((x) => [x.key, x.n, x.amount, x.batch_receipt_no]), [
    ["id:4", 1, 0.1, null], ["id:5", 1, 0.1, null], ["2026-11-23|0233", 2, 0.3, "40485/60"], ["2026-11-23|0238", 1, 0.1, null],
  ]);
  assert.deepEqual(b[2].lines.map((x) => [x.id, x.amount]), [["1", 0.1], ["2", 0.2]]);
});

test("receiptAccount: งบปีก่อนปีงบของวันที่ใบเสร็จย้ายไป 3102010102.201 ; แก้แล้ว/manual/ปีเดียวกันไม่ย้าย", () => {
  const k = (mou) => `UC|25690930|S1|x|${mou}|4301020105.214`;
  const r = (extra) => ({ smt_key: k("69010101"), account_code: "4301020105.214", edited: false, ...extra });
  assert.equal(receiptAccount(r(), "2026-09-30", RULE), "4301020105.214");
  assert.equal(receiptAccount(r(), "2026-10-01", RULE), PRIOR_YEAR_ACCOUNT.code);
  assert.equal(receiptAccount(r({ edited: true }), "2026-10-01", RULE), "4301020105.214");
  assert.equal(receiptAccount(r({ smt_key: null }), "2026-10-01", RULE), "4301020105.214");
  assert.equal(receiptAccount(r({ smt_key: k("70010101") }), "2026-10-01", RULE), "4301020105.214");
});

test("parseReceiptAction: ลงรับชุด/รายแถว, ยกเลิกการรับต้องมีเหตุผล", () => {
  const F = "2025-10-01", T = "2026-11-27";
  const ok = { action: "receive", transfer_date: "2026-11-23", batch: " 0233 ", receipt_no: " 40485/60 ", receipt_date: "2026-11-24", n: 3, amount: -1.5 };
  const seen = { n: 3, amount: -1.5 };
  assert.deepEqual(parseReceiptAction(ok, F, T), { action: "receive", target: { transfer_date: "2026-11-23", batch: "0233" }, seen, receipt_no: "40485/60", receipt_date: "2026-11-24" });
  assert.deepEqual(parseReceiptAction({ action: "receive", id: 7, receipt_no: "1/1", receipt_date: "2026-11-27", ...seen }, F, T), { action: "receive", target: { id: "7" }, seen, receipt_no: "1/1", receipt_date: "2026-11-27" });
  for (const bad of [
    { ...ok, receipt_no: " " }, { ...ok, receipt_no: "x".repeat(31) }, { ...ok, receipt_date: "2026-11-28" }, { ...ok, receipt_date: "2026-11-22" },
    { ...ok, receipt_date: "2026-02-30" }, { ...ok, receipt_date: "2026-13-40" }, { ...ok, transfer_date: "2026-13-40" },
    { ...ok, n: undefined }, { ...ok, n: 0 }, { ...ok, n: "3" }, { ...ok, amount: undefined }, { ...ok, amount: "1" }, { ...ok, id: 7, n: undefined }, { ...ok, batch: "" }, { ...ok, transfer_date: "x" }, { ...ok, id: "1;" }, { ...ok, action: "x" },
    { action: "unreceive", id: 1, reason: " " }, { action: "unreceive", reason: "x" },
  ]) assert.ok("error" in parseReceiptAction(bad, F, T), JSON.stringify(bad));
  for (const old of [{ n: undefined }, { amount: undefined }]) assert.match(parseReceiptAction({ ...ok, ...old }, F, T).error, /ไม่ได้ส่งจำนวนรายการและยอดที่แสดง โหลดหน้าใหม่/);
  assert.deepEqual(parseReceiptAction({ action: "unreceive", id: "9", reason: " ผิดชุด " }, F, T), { action: "unreceive", id: "9", reason: "ผิดชุด" });
  const target = { scheme: "UC", transfer_date: "2026-11-27", batch: "3384Y", receipt_no: "40485/60", receipt_date: "2026-12-01", n: 37, amount: -1.25 };
  const all = { action: "unreceive", ...target, reason: " วันที่ผิด " };
  assert.deepEqual(parseReceiptAction(all, F, T), { action: "unreceive", target, reason: "วันที่ผิด" });
  assert.deepEqual(parseReceiptAction({ ...all, receipt_no: null }, F, T).target, { ...target, receipt_no: null });
  assert.deepEqual(parseReceiptAction({ ...all, id: 9 }, F, T), { action: "unreceive", id: "9", reason: "วันที่ผิด" }); // มี id = รายแถวเสมอ
  const { receipt_no, ...noReceiptNo } = all;
  assert.equal(receipt_no, "40485/60");
  for (const bad of [
    noReceiptNo, { ...all, receipt_no: "" }, { ...all, receipt_no: 1 }, { ...all, receipt_no: "x".repeat(31) }, { ...all, reason: " " }, { ...all, reason: "x".repeat(501) },
    { ...all, scheme: undefined }, { ...all, scheme: "uc" }, { ...all, transfer_date: "2026-02-30" }, { ...all, transfer_date: "2026-13-40" }, { ...all, receipt_date: "2026-00-10" }, { ...all, batch: " " }, { ...all, batch: "x".repeat(51) }, { ...all, batch: 1 },
    { ...all, receipt_date: null }, { ...all, receipt_date: "x" }, { ...all, n: 0 }, { ...all, n: "37" }, { ...all, n: 1.5 }, { ...all, amount: "1" }, { ...all, amount: null },
  ]) assert.ok("error" in parseReceiptAction(bad, F, T), JSON.stringify(bad));
  assert.deepEqual(parseReceiptFields({ receipt_no: "40485/60", receipt_date: "2026-10-01" }, F, T), { receipt_no: "40485/60", receipt_date: "2026-10-01" });
});

test("parseTransferInput/parseTransferPatch", () => {
  const ok = { transfer_date: "2026-11-01", account_code: " 4301020105.214 ", amount: 0.29, note: " x " };
  assert.deepEqual(parseTransferInput(ok, "2025-10-01", "2026-11-25"), { transfer_date: "2026-11-01", account_code: "4301020105.214", amount: 0.29, note: "x" });
  for (const bad of [
    { ...ok, transfer_date: "2026-11-26" }, { ...ok, transfer_date: "2025-09-30" }, { ...ok, transfer_date: "2026-02-30" }, { ...ok, transfer_date: "2026-13-40" }, { ...ok, transfer_date: "2026-00-00" },
    { ...ok, account_code: "4301020105.21" }, { ...ok, amount: 0 }, { ...ok, amount: 1.005 }, { ...ok, amount: "5" }, { ...ok, note: "x".repeat(501) },
  ]) assert.ok("error" in parseTransferInput(bad, "2025-10-01", "2026-11-25"), JSON.stringify(bad));
  assert.equal(parseTransferInput({ ...ok, amount: -17891.5 }, "2025-10-01", "2026-11-25").amount, -17891.5);
  assert.deepEqual(parseTransferPatch({ id: 3, action: "cancel", reason: " ซ้ำ " }, "2025-10-01", "2026-11-25"), { id: "3", action: "cancel", reason: "ซ้ำ" });
  assert.deepEqual(parseTransferPatch({ id: 3, action: "restore", reason: " ยกเลิกผิด " }, "2025-10-01", "2026-11-25"), { id: "3", action: "restore", reason: "ยกเลิกผิด" });
  for (const action of ["cancel", "restore"])
    for (const reason of [undefined, " ", "x".repeat(501)]) assert.ok("error" in parseTransferPatch({ id: 3, action, reason }, "2025-10-01", "2026-11-25"));
  const original = { transfer_date: "2026-11-01", account_code: "4301020105.214", amount: -5, note: null, receipt_no: null, receipt_date: null };
  const patch = (extra) => parseTransferPatch({ id: "3", action: "edit", ...ok, original, ...extra }, "2025-10-01", "2026-11-25");
  assert.deepEqual(patch(), { id: "3", action: "edit", transfer_date: "2026-11-01", account_code: "4301020105.214", amount: 0.29, note: "x", original });
  for (const bad of [
    undefined, null, "x", {}, { ...original, transfer_date: "2026-13-40" }, { ...original, account_code: "x" }, { ...original, amount: "5" }, { ...original, amount: NaN }, { ...original, note: undefined },
    { ...original, receipt_no: undefined }, { ...original, receipt_no: 1 }, { ...original, receipt_date: undefined }, { ...original, receipt_date: "2026-02-30" },
  ]) assert.match(patch({ original: bad }).error, /ไม่ได้ส่งค่าเดิม.*โหลดหน้าใหม่/, JSON.stringify(bad));
  for (const [cur, same] of [
    [{}, true], [{ amount: "-5.00", note: "" }, true], [{ transfer_date: "2026-11-02" }, false], [{ account_code: "4301020105.217" }, false], [{ amount: "-5.01" }, false], [{ note: "y" }, false],
    [{ receipt_no: "1/1" }, false], [{ receipt_date: "2026-11-02" }, false],
  ]) assert.equal(sameOriginal({ ...original, ...cur }, original), same, JSON.stringify(cur));
  assert.ok("error" in parseTransferPatch({ id: "x", action: "edit", ...ok }, "2025-10-01", "2026-11-25"));
});

test("fundDetail: กรองตาม fund_key, เรียงวันโอน, ยอดไม่นับรอโอน, แยกงบปี, ธงงบปีก่อน", () => {
  const rows = [
    row({ batchNo: "B2", postingDate: "25691116", mouGrpCode: "69010101", refDocNo: "OP REFER6909", total: -27931.75 }),
    row({ batchNo: "B1", total: 100.1, amount: 110.1, wait: 10, debt: 0, fundGroupDescr: "กองทุนค่าบริการทางการแพทย์", countRecord: 3 }),
    row({ batchNo: "B3", total: 0.2 }),
    row({ batchNo: "W1", total: 50, pmntStts: "W" }),
    row({ batchNo: "X1", mophId: "4301020105.217" }),
  ];
  const d = fundDetail(rows, "UC|4301020105.214|010101", MAP(), RULE);
  assert.deepEqual(d.lines.map((l) => l.batch_no), ["B1", "B3", "W1", "B2"]);
  assert.equal(d.n, 3);
  assert.equal(d.total, -27831.45);
  assert.equal(d.pending, 1);
  assert.equal(d.pending_total, 50);
  assert.deepEqual(d.years, [{ budget_year: 2569, n: 1, total: -27931.75 }, { budget_year: 2570, n: 2, total: 100.3 }]);
  assert.equal(d.lines[3].prior_year, true);
  assert.equal(d.lines[0].prior_year, false);
  assert.deepEqual([d.lines[0].amount, d.lines[0].wait, d.lines[0].group, d.lines[0].count, d.lines[0].date], [110.1, 10, "กองทุนค่าบริการทางการแพทย์", 3, "2026-10-09"]);
  assert.equal(d.lines[2].status, "รอโอน");
  assert.equal(d.lines[1].amount, 0.2); // ไม่มี amount ใช้ total
  assert.deepEqual(d.sides, []); // ไม่มีแถว OP/IP
});

test("fundDetail: ยอดโอนแล้วแยก OP/IP/ไม่ระบุ ไม่นับรอโอน", () => {
  const d = fundDetail([
    row({ batchNo: "O1", refDocNo: "6909_OP_02", total: 10.1 }), row({ batchNo: "O2", refDocNo: "6910_OP_01", total: 0.2 }),
    row({ batchNo: "I1", refDocNo: "6909_IP_02", total: 5, pmntStts: "W" }), row({ batchNo: "N1", total: 1 }),
  ], "UC|4301020105.214|010101", MAP(), RULE);
  assert.deepEqual(d.sides, [{ side: "OP", n: 2, total: 10.3 }, { side: null, n: 1, total: 1 }]);
  assert.equal(d.lines.find((l) => l.batch_no === "I1").side, "IP");
});

test("LGO: ฝั่งจาก patient_type ของ REP (refDocNo 9 หลัก) ; งบปีก่อนไม่ย้ายไปบัญชีปีก่อน ; แถวหักติดลบนำเข้าตามเดิม ; ไม่พบ REP = mapping ALL", () => {
  const lgo = (extra) => row({
    budgetSource: "LGO", postingDate: "25690925", batchNo: "3477", refDocNo: "690100077", mouGrpCode: "68086001",
    mophId: "1102050102.801/802", mophDesc: "ลูกหนี้ค่ารักษา - เบิกจ่ายตรง อปท. OP/IP", efundDesc: "กรณีจ่ายตรงหน่วยบริการ", total: 53873.81, ...extra,
  });
  const fk = "LGO|1102050102.801/802|086001";
  const map = new Map([
    [mapKey(fk, "ALL"), { account_code: null, ignore: false }],
    [mapKey(fk, "OP"), { account_code: "1102050102.801", ignore: false }],
    [mapKey(fk, "IP"), { account_code: "1102050102.802", ignore: false }],
  ]);
  const sides = new Map([["690100077", "IP"], ["681200022", "OP"]]);
  const rows = [lgo(), lgo({ refDocNo: "681200022", batchNo: "9", total: -50 }), lgo({ refDocNo: "690999999", batchNo: "8" })];
  const p = planImport(rows, map, new Map(), RULE, sides);
  assert.deepEqual(p.inserts.map((x) => [x.ref_doc_no, x.account_code, x.amount]), [["690100077", "1102050102.802", 53873.81], ["681200022", "1102050102.801", -50]]);
  assert.deepEqual([p.counts.new, p.counts.unmapped], [2, 1]);
  assert.equal(receiptAccount({ smt_key: smtKey(lgo()), account_code: "1102050102.802", edited: false }, "2026-10-01", RULE), "1102050102.802");
  assert.equal(fundDetail(rows, fk, map, RULE).lines.some((l) => l.prior_year), false);
});

test("UC IP ที่ตัดรายตัว: งวดเปล่าตั้งแต่ 6810 คงบัญชีลูกหนี้แม้งบปี SMT เก่า ; ก่อน 6810 ลง 3102010102.201 ; OP/มีคำต่อท้าย/ไม่มีงวดใช้กฎงบปีก่อนเดิม", () => {
  const P = PRIOR_YEAR_ACCOUNT.code;
  const DMIS = { mophId: "4301020105.228", mouGrpCode: "69010406" };
  const map = new Map([
    [mapKey("UC|4301020105.228|010406", "ALL"), { account_code: "4301020105.228", ignore: false }],
    [mapKey("UC|4301020105.228|010406", "OP"), { account_code: null, ignore: false }],
    [mapKey("UC|4301020105.228|010406", "IP"), { account_code: "1102050101.202", ignore: false }],
    [mapKey("UC|1102050101.222|010401", "ALL"), { account_code: "1102050101.217", ignore: false }],
    [mapKey("UC|1102050101.222|010402", "ALL"), { account_code: "1102050101.217", ignore: false }],
    [mapKey("UC|1102050101.222|010402", "IP"), { account_code: "1102050101.202", ignore: false }],
    [mapKey("UC|1102050101.202|010201", "ALL"), { account_code: "1102050101.202", ignore: false }],
    [mapKey("UC|1102050101.222|010403", "ALL"), { account_code: "1102050101.217", ignore: false }],
    [mapKey("UC|1102050101.222|010403", "OP"), { account_code: "1102050101.216", ignore: false }],
    [mapKey("UC|4301020105.214|010101", "ALL"), { account_code: "4301020105.214", ignore: false }],
  ]);
  const y69 = { postingDate: "25690820" }, y70 = { postingDate: "25691127" }; // วันโอนในปีงบ 2569 / 2570
  const cr = (n) => ({ mophId: "1102050101.222", mouGrpCode: `6901040${n}` });
  const ip = { mophId: "1102050101.202", mouGrpCode: "69010201" };
  const cases = [
    // [refDocNo, ค่าแถว SMT, บัญชีตอนนำเข้า, บัญชีตอนลงรับใบเสร็จปีงบ 2570]
    ["6907_IP_01", { ...DMIS, ...y69 }, "1102050101.202", "1102050101.202"], // ต้อกระจก
    ["6907_OP_01", { ...DMIS, ...y69 }, "4301020105.228", P], // Palliative Care ใช้ ALL และกฎเดิม
    ["6908_IP_02", { ...cr(1), ...y70 }, "1102050101.217", "1102050101.217"],
    ["6908_IP_02", { ...cr(2), ...y70 }, "1102050101.202", "1102050101.202"],
    ["6908_IP_02", { ...cr(3), ...y70 }, "1102050101.217", "1102050101.217"],
    ["6908_OP_02", { ...cr(3), ...y70 }, P, P], // OP ใช้กฎเดิมแม้จับคู่ลูกหนี้
    ["6908_OP_02", { ...cr(3), ...y69 }, "1102050101.216", P],
    ["6809_OP_01", { ...cr(3), postingDate: "25681120" }, "1102050101.216", P],
    ["6810_IP_01", { ...DMIS, ...y70 }, "1102050101.202", "1102050101.202"], // เดือนแรกของสมุด
    ["6809_IP_02", { ...DMIS, postingDate: "25681120" }, P, P], // งบปี SMT = ปีที่โอน แต่ไม่มีหนี้ในสมุด
    // ต้อกระจกที่มีคำต่อท้ายใช้ mapping ALL: 010406 ลง .228 ส่วน 010402 คง .217 (สมุดข้ามอยู่แล้วก่อนแยกฝั่ง IP)
    ["6809_IP_03_อุทธรณ์", { ...DMIS, postingDate: "25681120" }, "4301020105.228", P],
    ["6910_IP_01_อุทธรณ์", { ...cr(2), ...y70, mouGrpCode: "70010402" }, "1102050101.217", "1102050101.217"],
    ["6908_IP_02_อุทธรณ์", { ...cr(2), ...y70 }, P, P],
    // คำต่อท้ายของกองทุนอื่น = กฎเดิม
    ["6907_IP_07_อุทธรณ์", { ...ip, ...y69, total: 20529.31 }, "1102050101.202", P],
    ["6907_IP_07_อุทธรณ์", { ...DMIS, ...y70, total: -20529.31 }, P, P],
    ["6910_IP_01_อุทธรณ์", { ...DMIS, ...y70, mouGrpCode: "70010406" }, "4301020105.228", "4301020105.228"],
    ["6905_IP_01(ยกเลิก Rerun)", { ...DMIS, ...y70 }, P, P],
    ["6913_IP_01", { ...DMIS, ...y70 }, P, P], // เดือน 13 ไม่ใช่งวด
    ["DDSA6923070023", { ...cr(2), ...y70 }, P, P],
    ["6908_OP_11", { ...DMIS, ...y70, total: -390750 }, P, P], // บัญชีที่จับคู่ (OP) ไม่ใช่ลูกหนี้ที่ตัดรายตัว
    ["6908_OP_02", { ...y70, mouGrpCode: "69010101" }, P, P],
  ];
  cases.forEach(([refDocNo, extra, imported, received], i) => {
    const r = row({ refDocNo, batchNo: `B${i}`, total: 100, ...extra });
    const p = planImport([r], new Map(map), new Map(), RULE);
    assert.equal(p.inserts[0].account_code, imported, `นำเข้า ${refDocNo}`);
    const got = receiptAccount({ smt_key: smtKey(r), amount: r.total, account_code: imported, edited: false }, "2026-12-01", RULE);
    assert.equal(got, received, `ลงรับ ${refDocNo}`);
    // ลงรับจริง: ค้างที่ .201 ก็ได้ผลเดียวกัน และรับใหม่ในปีงบของวันโอนได้บัญชีเดียวกับตอนนำเข้า
    const receive = (account_code, date) => receiveAccount({ smt_key: smtKey(r), amount: r.total, account_code, edited: false }, date, RULE, map);
    for (const start of [imported, P, "4301020105.999"]) assert.equal(receive(start, "2026-12-01"), received, `ลงรับจาก ${start} ${refDocNo}`);
    for (const start of [received, P, "4301020105.999"]) assert.equal(receive(start, smtIso(r.postingDate)), imported, `รับใหม่จาก ${start} ${refDocNo}`);
    assert.equal(fundDetail([r], fundKey(r), map, RULE).lines[0].prior_year, imported === P, `ป้าย ${refDocNo}`);
  });
  // ลงรับแถวก่อน 6810 ที่นำเข้าไว้เป็นลูกหนี้ตามกฎเดิม ; แถวที่แก้แล้วไม่ย้าย
  const old = { smt_key: smtKey(row({ refDocNo: "6809_IP_02", ...DMIS })), account_code: "1102050101.202" };
  assert.equal(receiptAccount({ ...old, edited: false }, "2026-09-30", RULE), P);
  assert.equal(receiptAccount({ ...old, edited: true }, "2026-09-30", RULE), "1102050101.202");
});

test("UC ที่ตัดรายตัว: แถวรอออกใบเสร็จที่กฎเดิมย้ายไป 3102010102.201 กลับเป็นลูกหนี้เมื่อนำเข้าใหม่ ; แก้/รับแล้วไม่ทับ", () => {
  const r = (batchNo) => row({ refDocNo: "6908_IP_02", mophId: "1102050101.222", mouGrpCode: "69010402", postingDate: "25691127", batchNo, total: 100 });
  const old = (extra) => ({ amount: "100.00", account_code: PRIOR_YEAR_ACCOUNT.code, edited: false, cancelled: false, received: false, ...extra });
  const p = planImport(
    [r("A"), r("B"), r("C")],
    new Map([[mapKey("UC|1102050101.222|010402", "ALL"), { account_code: "1102050101.202", ignore: false }]]),
    new Map([[smtKey(r("A")), old()], [smtKey(r("B")), old({ edited: true })], [smtKey(r("C")), old({ received: true })]]),
    RULE,
  );
  assert.deepEqual(p.updates, [{ smt_key: smtKey(r("A")), account_code: "1102050101.202", amount: 100 }]);
  assert.deepEqual([p.counts.kept, p.counts.new], [2, 0]);
});

test("P&P (160301): ปีเดียวกันลงรายได้ .223 แม้ mapping ยังเป็นลูกหนี้ ; งบปีก่อนลง 3102010102.201 ทั้งนำเข้าซ้ำและลงรับ ; ALL ไม่มีงวด .217 ; กองทุนอื่นในชุดเดียวกันคงลูกหนี้", () => {
  const P = PRIOR_YEAR_ACCOUNT.code;
  const pp = (extra) => row({ batchNo: "3384Y", postingDate: "25691127", mophId: "4301020105.217", mouGrpCode: "69160301", total: 49115, refDocNo: "6908_OP_02", ...extra });
  const cr = pp({ mophId: "1102050101.222", mouGrpCode: "69010403", total: 100, refDocNo: "6908_IP_02" });
  const map = new Map([
    [mapKey("UC|4301020105.217|160301", "ALL"), { account_code: "4301020105.217", ignore: false }],
    [mapKey("UC|4301020105.217|160301", "OP"), { account_code: "1102050101.216", ignore: false }],
    [mapKey("UC|4301020105.217|160301", "IP"), { account_code: "1102050101.217", ignore: false }],
    [mapKey("UC|1102050101.222|010403", "ALL"), { account_code: "1102050101.216", ignore: false }],
  ]);
  const held = [pp(), pp({ refDocNo: "6908_OP_06", total: 68700 }), pp({ refDocNo: "6909_OP_01", total: 33705 })];
  const old = new Map([...held, cr].map((r) => [smtKey(r), { amount: r.total, account_code: P, edited: false, cancelled: false }]));
  const p = planImport([...held, cr], map, old, RULE);
  assert.deepEqual(p.updates, [{ smt_key: smtKey(cr), account_code: "1102050101.216", amount: 100 }]);
  assert.equal(p.counts.unchanged, 3);
  for (const account_code of [P, "1102050101.216"])
    assert.equal(receiptAccount({ smt_key: smtKey(held[0]), account_code, edited: false }, "2026-12-01", RULE), P);
  assert.equal(receiptAccount({ smt_key: smtKey(cr), account_code: "1102050101.216", edited: false }, "2026-12-01", RULE), "1102050101.216");
  assert.equal(fundDetail(held, fundKey(held[0]), map, RULE).lines.every((l) => l.prior_year), true);
  // mapping หลัง migration 1520 (.223) และที่ยังเป็นลูกหนี้ (ก่อนรัน หรือมีคนตั้งกลับ) ได้ผลเท่ากัน
  const fixed = new Map([...map, ...["OP", "IP"].map((s) => [mapKey("UC|4301020105.217|160301", s), { account_code: "4301020105.223", ignore: false }])]);
  const y70 = { mouGrpCode: "70160301" };
  for (const m of [map, fixed])
    for (const [r, want] of [
      [pp({ ...y70, refDocNo: "6910_OP_01" }), "4301020105.223"], [pp({ ...y70, refDocNo: "6910_IP_01" }), "4301020105.223"],
      [pp({ ...y70, refDocNo: "6910_OP_01_อุทธรณ์" }), "4301020105.223"],
      [pp({ refDocNo: "6809_IP_01", postingDate: "25681120" }), "4301020105.223"], // ก่อน 6810 ไม่ใช่ลูกหนี้ จึงใช้กฎเดิม
      [pp(), P], [pp({ refDocNo: "6908_IP_02" }), P],
      [pp({ ...y70, refDocNo: "จัดสรร PP ไปพลางก่อน" }), "4301020105.217"],
    ]) {
      const account = planImport([r], m, new Map(), RULE).inserts[0].account_code;
      assert.equal(account, want, r.refDocNo);
      assert.equal(RULE.accounts.has(account), false); // สมุดรายวันไม่ข้าม
      assert.equal(fundDetail([r], fundKey(r), m, RULE).lines[0].prior_year, want === P);
    }
  // แถวที่นำเข้าไว้เป็นลูกหนี้ก่อนแก้ ลงรับแล้วเป็นรายได้
  assert.equal(receiptAccount({ smt_key: smtKey(pp(y70)), account_code: "1102050101.216", edited: false }, "2026-12-01", RULE), "4301020105.223");
});

test("migration 1520: เงื่อนไขงวด/กองทุนของ UPDATE ตรงกับแถวที่ bookAccount คงลูกหนี้แม้งบปีก่อน", () => {
  const sql = readFileSync(new URL("../../../../../db/migrations/202612011520_ar_transfer_cataract.sql", import.meta.url), "utf8");
  const pick = (re) => sql.match(re)[1];
  const period = new RegExp(pick(/ref_doc_no ~ '([^']+)'/));
  const from = pick(/left\(t\.ref_doc_no, 4\) >= '(\d{4})'/);
  const held = pick(/right\(split_part\(t\.smt_key, '\|', 5\), 6\) <> '(\d{6})'/);
  for (const refDocNo of ["6810_IP_01", "6908_IP_02", "6908_OP_06", "6909_IP_08", "6809_IP_02", "6907_IP_07_อุทธรณ์", "6905_IP_01(ยกเลิก Rerun)", "6913_IP_01", "6908_IP_021", "OP REFER6909"])
    for (const fund of ["010402", "160301"]) {
      const r = row({ refDocNo, mophId: "1102050101.222", mouGrpCode: `68${fund}`, postingDate: "25691127" }); // งบปีก่อนเสมอ
      const map = new Map([[mapKey(fundKey(r), "ALL"), { account_code: "1102050101.202", ignore: false }]]);
      const keeps = planImport([r], map, new Map(), RULE).inserts[0].account_code === "1102050101.202";
      assert.equal(period.test(refDocNo) && refDocNo.slice(0, 4) >= from && fund !== held, keeps, `${refDocNo} ${fund}`);
    }
});

test("settleRef/sameReceipt: UC จับด้วยชุดโอน อปท. จับด้วย REP + scheme เพิ่มเองไม่มี ; ใบเสร็จเดิมเทียบเลขที่และวันที่ (ไม่มีเลขที่ = วันที่)", () => {
  const r = { transfer_date: "2026-11-27", ref_doc_no: "690100077" };
  assert.deepEqual(settleRef({ ...r, smt_key: "UC|25691127|3384Y|6908_IP_02|69010402|1102050101.222" }), { smt_batch: "2026-11-27|3384Y", rep_no: null, rep_scheme: null });
  assert.deepEqual(settleRef({ ...r, smt_key: "LGO|25691127|3477|690100077|68086001|x" }), { smt_batch: null, rep_no: "690100077", rep_scheme: "LGO" });
  assert.deepEqual(settleRef({ ...r, smt_key: null }), { smt_batch: null, rep_no: null, rep_scheme: null });
  const b = { receipt_no: "40485/60", receipt_date: "2026-11-28" };
  assert.deepEqual(
    [[], [b], [{ ...b, receipt_no: "1/1" }], [{ ...b, receipt_date: "2026-11-27" }], [{ ...b, receipt_no: null }], [{ ...b, receipt_no: "1/1" }, b]].map((used) => sameReceipt(used, b)),
    [true, true, false, false, true, true],
  );
});

test("unsettledIp: แถว IP ที่ไม่ใช่งวดเปล่าๆ หรืองวดก่อนเริ่มสมุดตัดรายตัวไม่ได้ ; OP/REP อปท./ไม่มีงวดไม่เกี่ยว", () => {
  assert.deepEqual(
    ["6907_IP_07_อุทธรณ์", "6905_IP_01(ยกเลิก Rerun)", "6809_IP_02", "6810_IP_01", "6908_OP_11", "6908_OP_02_อุทธรณ์", "690100077", "DDSA6923070023", null].map((ref) => unsettledIp(ref, LEDGER_START)),
    [true, true, true, false, false, false, false, false, false],
  );
});

/** แถวเรียกคืนค่ารักษา UC IP ของจริงแบบย่อ */
const recallRow = (extra) => row({ refDocNo: "6907_IP_07_อุทธรณ์", mophId: "1102050101.202", mouGrpCode: "69010201", postingDate: "25690915", batchNo: "R1", total: -20529.31, ...extra });

test("isIpRecall: งวดอุทธรณ์ IP ยอดติดลบ ทุกกองทุนที่ mophId เป็นลูกหนี้/รายได้ UC (ข้อ 12 วันที่ 3 ธ.ค. 2569) ไม่ขึ้นกับ account_code", () => {
  const is = (extra) => {
    const r = recallRow(extra);
    return isIpRecall({ smt_key: smtKey(r), ref_doc_no: r.refDocNo, amount: r.total, account_code: "x" });
  };
  assert.equal(is(), true);
  assert.equal(isIpRecall({ smt_key: smtKey(recallRow()), ref_doc_no: "6907_IP_07_อุทธรณ์", amount: "-0.01" }), true); // ยอดจากฐานเป็น string
  // AE/INST/DMIS/เลนส์: กองทุนอื่นของ .202, .217, .222 และรายได้ .228
  for (const yes of [{ mouGrpCode: "69010401" }, { mouGrpCode: "69010402", mophId: "1102050101.222" }, { mophId: "4301020105.228", mouGrpCode: "69010406" }, { mophId: "1102050101.217", mouGrpCode: "69010403" }])
    assert.equal(is(yes), true, JSON.stringify(yes));
  for (const no of [
    { total: 20529.31 }, { total: 0 }, { refDocNo: "6907_IP_07" }, { refDocNo: "6907_OP_07_อุทธรณ์" }, { refDocNo: "6913_IP_07_อุทธรณ์" }, { refDocNo: "6907_IP_07_อุทธรณ์(D1)" },
    { mophId: "2103010103.101" }, { budgetSource: "LGO" }, { mophId: "4301020105.223", mouGrpCode: "69160301" }, { mophId: "4301020105.217", mouGrpCode: "70160301" },
  ]) assert.equal(is(no), false, JSON.stringify(no)); // P&P ยังรอการเงิน (กฎเดิม)
  assert.equal(isIpRecall({ smt_key: null, ref_doc_no: "6907_IP_07_อุทธรณ์", amount: -1 }), false); // เพิ่มเอง
});

test("เงินเรียกคืน UC IP: ปีงบของงวดเทียบวันโอน/วันที่ใบเสร็จ ไม่ใช้งบปีของ SMT ; ก.ย. ลง .231 ออกใบเสร็จ ต.ค. ย้ายเป็น .201 ; ก่อนเริ่มสมุดลง .201 ; งวดของปีงบถัดไปใช้กฎเดิม ; แก้เอง/รับแล้วไม่ทับ", () => {
  const P = PRIOR_YEAR_ACCOUNT.code, R = RECALL_ACCOUNT.code, AR = "1102050101.202";
  const map = new Map([[mapKey("UC|1102050101.202|010201", "ALL"), { account_code: AR, ignore: false }]]);
  const imported = (r) => planImport([r], map, new Map(), RULE).inserts[0].account_code;
  const received = (r, date, extra = {}) => receiptAccount({ smt_key: smtKey(r), amount: String(r.total), account_code: imported(r), edited: false, ...extra }, date, RULE);
  for (const mou of ["68010201", "69010201", "70010201"]) {
    const sep = recallRow({ mouGrpCode: mou, postingDate: "25690930" }), oct = recallRow({ mouGrpCode: mou, postingDate: "25691001" });
    assert.deepEqual([imported(sep), received(sep, "2026-09-30"), received(sep, "2026-10-01"), imported(oct), received(oct, "2026-10-01")], [R, R, P, P, P], mou);
    assert.deepEqual([sep, oct].map((r) => fundDetail([r], fundKey(r), map, RULE).lines[0].prior_year), [false, true]);
  }
  // ตัดสินจาก smt_key ไม่ใช่บัญชีปัจจุบัน: ยกเลิกการรับแล้วรับใหม่ หรือแถวที่นำเข้าไว้เป็น .202
  for (const account_code of [AR, R, P]) assert.equal(received(recallRow(), "2026-09-30", { account_code }), R);
  assert.equal(imported(recallRow({ refDocNo: "6810_IP_01_อุทธรณ์", postingDate: "25681101" })), R);
  for (const mouGrpCode of ["68010201", "69010201"]) {
    const old = recallRow({ refDocNo: "6809_IP_03_อุทธรณ์", postingDate: "25681101", mouGrpCode });
    assert.deepEqual([imported(old), received(old, "2025-11-05"), received(old, "2025-11-05", { account_code: AR })], [P, P, P]);
    assert.equal(fundDetail([old], fundKey(old), map, RULE).lines[0].prior_year, true);
  }
  // งวดของปีงบหลังวันที่ลง (ผิดปกติ) = กฎเดิม: งบปีก่อนลง .201 ไม่งั้นตามที่จับคู่
  assert.deepEqual(["69010201", "68010201"].map((mouGrpCode) => imported(recallRow({ refDocNo: "6910_IP_01_อุทธรณ์", mouGrpCode }))), [AR, P]);
  // แถวแก้เองคงบัญชี ; นำเข้าใหม่อัปเดตเฉพาะแถวรอออกใบเสร็จที่ยังไม่แก้
  assert.equal(received(recallRow(), "2026-10-01", { account_code: AR, edited: true }), AR);
  const rows = ["A", "B", "C", "D"].map((batchNo) => recallRow({ batchNo }));
  const states = [{}, { edited: true }, { received: true }, { cancelled: true }];
  const p = planImport(rows, map, new Map(rows.map((r, i) => [smtKey(r), { amount: "-20529.31", account_code: AR, edited: false, cancelled: false, ...states[i] }])), RULE);
  assert.deepEqual(p.updates, [{ smt_key: smtKey(rows[0]), account_code: R, amount: -20529.31 }]);
  assert.equal(p.counts.kept, 3);
});

test("lateAccount (ข้อ 9.1/13): งวดตรงตัวหรืออุทธรณ์ยอดบวก ; ปีงบของเลขงวดเทียบวันที่ใบเสร็จ ไม่ใช้งบปีของ SMT ; ติดลบใช้กฎเงินเรียกคืน", () => {
  const P = PRIOR_YEAR_ACCOUNT.code, R = RECALL_ACCOUNT.code, L = LATE_ACCOUNT.code;
  const late = (extra, date = "2026-12-01") => lateAccount({ smt_key: smtKey(recallRow(extra)), amount: recallRow(extra).total }, date);
  for (const mouGrpCode of ["69010201", "70010201"]) {
    assert.deepEqual(["6910_IP_01", "6910_IP_01_อุทธรณ์"].map((refDocNo) => late({ refDocNo, total: 500, mouGrpCode })), [L, L], mouGrpCode);
    assert.deepEqual(["6909_IP_03", "6909_IP_03_อุทธรณ์"].map((refDocNo) => late({ refDocNo, total: 500, mouGrpCode })), [P, P], mouGrpCode);
  }
  assert.equal(late({ refDocNo: "6909_IP_03", total: 500 }, "2026-09-30"), L); // ใบเสร็จปีงบเดียวกับงวด
  assert.deepEqual([late({ refDocNo: "6910_IP_01", total: -5 }), late({ refDocNo: "6909_IP_01", total: -5 })], [R, P]); // งวดตรงตัวติดลบ = กฎเงินเรียกคืน
  // อุทธรณ์ติดลบเป็นเงินเรียกคืน (isIpRecall) ไม่ใช่ lateAccount ; ไม่ใช่งวดผู้ป่วยใน, mophId อื่น, P&P, LGO, เพิ่มเอง = null
  for (const no of [{ total: -5 }, { refDocNo: "6910_OP_01", total: 5 }, { refDocNo: "6910_IP_01(ยกเลิก Rerun)", total: 5 }, { refDocNo: "OP REFER", total: 5 },
    { refDocNo: "6910_IP_01", mophId: "2103010103.101", total: 5 }, { refDocNo: "6910_IP_01", mouGrpCode: "70160301", total: 5 }, { refDocNo: "6910_IP_01", budgetSource: "LGO", total: 5 }])
    assert.equal(late(no), null, JSON.stringify(no));
  assert.equal(lateAccount({ smt_key: null, amount: 5 }, "2026-12-01"), null);
  assert.deepEqual([{ total: 5 }, { total: -5 }, { total: 5, refDocNo: "6910_IP_01" }, { total: 5, mouGrpCode: "70160301" }].map((x) => {
    const r = recallRow(x);
    return isIpAppeal({ smt_key: smtKey(r), ref_doc_no: r.refDocNo, amount: r.total });
  }), [true, false, false, false]);
  assert.deepEqual([["6907_IP_07_อุทธรณ์", 1], ["6907_IP_07_อุทธรณ์", -1], ["6907_IP_07", 1]].map(([ref, amount]) => appealOnReceipt(ref, amount)), [true, false, false]);
});

test("receiptAccount/receiveAccount late: ใช้ lateAccount แทนลูกหนี้ แม้แถวที่แก้แล้วหรือยังไม่จับคู่ ; แถวที่ไม่ใช่แบบนี้ใช้กฎเดิม", () => {
  const AR = "1102050101.202";
  const r = recallRow({ refDocNo: "6910_IP_01", total: 300, mouGrpCode: "70010201", postingDate: "25691120" });
  const base = { smt_key: smtKey(r), amount: r.total, account_code: AR, edited: false };
  const map = new Map([[mapKey("UC|1102050101.202|010201", "ALL"), { account_code: AR, ignore: false }]]);
  assert.deepEqual([false, true].map((late) => receiptAccount(base, "2026-12-01", RULE, late)), [AR, LATE_ACCOUNT.code]);
  assert.equal(receiptAccount({ ...base, edited: true }, "2026-12-01", RULE, true), LATE_ACCOUNT.code);
  assert.deepEqual([map, new Map()].map((m) => receiveAccount(base, "2026-12-01", RULE, m, true)), [LATE_ACCOUNT.code, LATE_ACCOUNT.code]);
  assert.equal(receiveAccount(base, "2026-12-01", RULE, new Map()), null); // ไม่ late ยังต้องจับคู่ก่อน
  const op = recallRow({ refDocNo: "6910_OP_01", total: 300, mouGrpCode: "70010201", postingDate: "25691120" });
  assert.equal(receiptAccount({ ...base, smt_key: smtKey(op) }, "2026-12-01", RULE, true), AR);
});

test("migration 1520 ขั้น C: ทุกแถวที่ย้ายเป็นเงินเรียกคืนตาม isIpRecall รวมงวดก่อนเริ่มสมุด (ไม่มีเดือนเริ่ม) ; isIpRecall กว้างกว่าตั้งแต่ 3 ธ.ค. 2569 (ทุกกองทุน)", () => {
  const sql = readFileSync(new URL("../../../../../db/migrations/202612011520_ar_transfer_cataract.sql", import.meta.url), "utf8").split("-- 4)")[1];
  const pick = (re) => sql.match(re)[1];
  const period = new RegExp(pick(/ref_doc_no ~ '([^']+)'/));
  const fund = pick(/5\), 6\) = '(\d{6})'/), moph = pick(/6\) = '(\d{10}\.\d{3})'/);
  assert.doesNotMatch(sql, /left\(r\.ref_doc_no, 4\) >=/);
  for (const refDocNo of ["6907_IP_07_อุทธรณ์", "6809_IP_03_อุทธรณ์", "6907_IP_07", "6913_IP_07_อุทธรณ์", "6907_OP_07_อุทธรณ์", "6907_IP_07_อุทธรณ์(D1)"])
    for (const f of ["010201", "010402"])
      for (const mophId of ["1102050101.202", "1102050101.222"])
        for (const total of [-1, 1]) {
          const r = recallRow({ refDocNo, mouGrpCode: `69${f}`, mophId, total });
          const migrated = period.test(refDocNo) && f === fund && mophId === moph && total < 0;
          assert.equal(isIpRecall({ smt_key: smtKey(r), ref_doc_no: refDocNo, amount: total }), period.test(refDocNo) && total < 0, smtKey(r));
          if (migrated) assert.ok(isIpRecall({ smt_key: smtKey(r), ref_doc_no: refDocNo, amount: total }), smtKey(r));
        }
});

test("receiptBatches: รวมตามแหล่งเงิน + ชุดโอน + ใบเสร็จ ไม่นับแถวรอออกใบเสร็จ ยกเลิก หรือเพิ่มเอง", () => {
  const r = (extra) => ({ smt_key: "UC|25691127|3384Y|6908_IP_02|69010402|x", transfer_date: "2026-11-27", receipt_no: "1/1", receipt_date: "2026-12-01", cancelled_at: null, amount: "0.10", ...extra });
  const rows = [
    r(), r({ amount: "0.20" }), r({ receipt_no: "1/2" }), r({ receipt_no: null }), r({ receipt_date: "2026-12-02" }), r({ transfer_date: "2026-11-28" }),
    r({ smt_key: "UC|25691127|0233|x|69010402|x" }), r({ smt_key: "LGO|25691127|3384Y|690100077|68086001|x" }),
    r({ receipt_no: null, receipt_date: null }), r({ cancelled_at: "2026-12-01" }), r({ smt_key: null }),
  ];
  const out = receiptBatches(rows);
  assert.deepEqual(rows.map((x) => (out.has(x) ? [out.get(x).scheme, out.get(x).n, out.get(x).amount] : null)), [
    ["UC", 2, 0.3], ["UC", 2, 0.3], ["UC", 1, 0.1], ["UC", 1, 0.1], ["UC", 1, 0.1], ["UC", 1, 0.1], ["UC", 1, 0.1], ["LGO", 1, 0.1], null, null, null,
  ]);
  assert.deepEqual(out.get(rows[0]), { scheme: "UC", transfer_date: "2026-11-27", batch: "3384Y", receipt_no: "1/1", receipt_date: "2026-12-01", n: 2, amount: 0.3 });
});

// ยกเลิกการรับ (รายแถวและทั้งชุด) ไม่เปลี่ยน account_code การรับใหม่จึงต้องไม่ขึ้นกับบัญชีของการรับครั้งก่อน
const REVENUE = "4301020105.214";
const revenueRow = row({ postingDate: "25690925", mouGrpCode: "69010101" }); // โอน ก.ย. 2569 งบ 2569
const receiveAgain = (r, start, ...dates) => dates.reduce((account_code, date) => receiveAccount({ smt_key: smtKey(r), amount: r.total, account_code, edited: false }, date, RULE,
  MAP().set(mapKey("UC|1102050101.202|010201", "ALL"), { account_code: "1102050101.202", ignore: false })), start);

test("ยกเลิกแล้วรับใหม่คนละปีงบ: ได้บัญชีของปีงบใบเสร็จใหม่ทั้งไปและกลับ ไม่ค้างที่ 3102010102.201 ; ดึงจาก SMT ได้ผลเดียวกัน", () => {
  const P = PRIOR_YEAR_ACCOUNT.code, R = RECALL_ACCOUNT.code, AR = "1102050101.202";
  assert.equal(receiveAgain(revenueRow, REVENUE, "2026-09-28", "2026-09-29"), REVENUE);
  assert.equal(receiveAgain(revenueRow, REVENUE, "2026-09-28", "2026-10-05"), P);
  assert.equal(receiveAgain(revenueRow, REVENUE, "2026-10-05", "2026-09-28"), REVENUE);
  assert.equal(receiveAgain(revenueRow, REVENUE, "2026-10-05", "2026-09-28", "2026-10-05"), P);
  assert.equal(receiveAgain(recallRow(), R, "2026-10-05", "2026-09-28"), R);
  assert.equal(receiveAgain(recallRow(), R, "2026-09-28", "2026-10-05"), P);
  const ip = row({ refDocNo: "6908_IP_02", mophId: AR, mouGrpCode: "69010201", postingDate: "25690925" });
  assert.equal(receiveAgain(ip, AR, "2026-10-05", "2026-09-28"), AR);
  const p = planImport([revenueRow], MAP(), new Map([[smtKey(revenueRow), { amount: revenueRow.total, account_code: P, edited: false, cancelled: false, received: false }]]), RULE);
  assert.deepEqual(p.updates.map((u) => u.account_code), [REVENUE]);
});

/** ลงรับแถวที่อยู่ 3102010102.201 ; m = [[fund_key, side, account_code, ignore?]] */
const receivePrior = (extra, date, m, r = {}) => {
  const smt = row(extra);
  const map = new Map(m.map(([key, side, account_code, ignore = false]) => [mapKey(key, side), { account_code, ignore }]));
  return receiveAccount({ smt_key: smtKey(smt), amount: smt.total, account_code: PRIOR_YEAR_ACCOUNT.code, edited: false, ...r }, date, RULE, map);
};

test("receiveAccount: แถวที่ควรอยู่ 3102010102.201 ยังอยู่ (OP งบปีก่อน, P&P, งวดก่อนเริ่มสมุด, เรียกคืนข้ามปี, จับคู่ .201 ไว้)", () => {
  const P = PRIOR_YEAR_ACCOUNT.code, AR = "1102050101.202", y70 = { postingDate: "25691120", batchNo: "3384Y" };
  const CR = ["UC|1102050101.222|010403", "ALL", "1102050101.216"], PP = ["UC|4301020105.217|160301", "OP", "1102050101.216"], IP = ["UC|1102050101.202|010201", "ALL", AR];
  const op = { ...y70, refDocNo: "6908_OP_02", mophId: "1102050101.222", mouGrpCode: "69010403" };
  const pp = { ...y70, refDocNo: "6908_OP_02", mophId: "4301020105.217", mouGrpCode: "69160301" };
  const ip = { mophId: AR, mouGrpCode: "69010201" };
  assert.equal(receivePrior(op, "2026-12-01", [CR]), P);
  assert.equal(receivePrior(pp, "2026-12-01", [PP]), P);
  assert.equal(receivePrior({ ...pp, mouGrpCode: "70160301" }, "2026-12-01", [PP]), "4301020105.223"); // งบปีเดียวกัน = รายได้ แม้จับคู่ลูกหนี้
  assert.equal(receivePrior({ ...ip, refDocNo: "6809_IP_02", postingDate: "25681120" }, "2025-12-01", [IP]), P);
  assert.equal(receivePrior({ ...y70, ...ip, refDocNo: "6908_IP_02" }, "2026-12-01", [IP]), AR); // ลูกหนี้ที่ตัดรายตัวไม่ค้างที่ .201
  const recall = { ...ip, refDocNo: "6907_IP_07_อุทธรณ์", postingDate: "25690915", total: -20529.31 };
  assert.deepEqual(["2026-10-05", "2026-09-28"].map((d) => receivePrior(recall, d, [IP])), [P, RECALL_ACCOUNT.code]);
  const prealloc = { mophId: "2103010103.101", mouGrpCode: "69010201", postingDate: "25681029", refDocNo: "จัดสรรล่วงหน้า 69(ระหว่างยกเลิก Rerun68)" };
  for (const date of ["2025-10-30", "2026-10-05"]) assert.equal(receivePrior(prealloc, date, [["UC|2103010103.101|010201", "ALL", P]]), P);
});

test("receiveAccount: ไม่มี mapping ที่ใช้ได้ ใช้ผลเมื่อทุกบัญชีให้ผลเดียวกัน ไม่งั้น null ไม่เดา", () => {
  const P = PRIOR_YEAR_ACCOUNT.code, AR = "1102050101.202", fk = "UC|1102050101.202|010201";
  const ip = (refDocNo, extra = {}) => ({ refDocNo, mophId: AR, mouGrpCode: "69010201", postingDate: "25690915", ...extra });
  // ไม่มีแถว, ยังไม่ตั้งบัญชี, ไม่ใช้, ไม่ใช้เฉพาะฝั่ง IP
  for (const m of [[], [[fk, "ALL", null]], [[fk, "ALL", null, true]], [[fk, "ALL", AR], [fk, "IP", null, true]]])
    for (const [smt, date, want] of [
      [ip("6907_IP_07_อุทธรณ์"), "2026-10-05", P], // งบปีก่อนที่ไม่ใช่งวดเปล่าๆ = .201 ทุกบัญชี
      [ip("6907_IP_07_อุทธรณ์"), "2026-09-28", null],
      [ip("6907_IP_07_อุทธรณ์", { total: -1 }), "2026-09-28", RECALL_ACCOUNT.code], // เรียกคืนไม่ขึ้นกับ mapping
      [ip("6809_IP_02", { mouGrpCode: "68010201", postingDate: "25681120" }), "2025-12-01", P],
      [ip("6809_IP_02", { postingDate: "25681120" }), "2025-12-01", null], // ลูกหนี้ = .201 แต่บัญชีอื่น = บัญชีนั้น
      [ip("6908_IP_02"), "2026-10-05", null], // ลูกหนี้ = คงลูกหนี้ แต่บัญชีอื่น = .201
      [ip("6908_IP_02"), "2026-09-28", null],
    ]) assert.equal(receivePrior(smt, date, m), want, JSON.stringify([smt, date, m]));
  const op = { refDocNo: "6908_OP_02", mophId: "x", mouGrpCode: "69160301", postingDate: "25691120" };
  assert.equal(receivePrior(op, "2026-12-01", []), P);
  assert.equal(receivePrior({ ...op, mouGrpCode: "70160301" }, "2026-12-01", []), null); // P&P: ลูกหนี้ = .223 แต่บัญชีอื่น = บัญชีนั้น
});

test("receiveAccount: แก้เอง, LGO และเพิ่มเองใช้บัญชีที่บันทึกไว้ ; แถว UC ที่ยังไม่แก้ใช้ mapping ปัจจุบันไม่ว่าบันทึกบัญชีใดไว้", () => {
  const P = PRIOR_YEAR_ACCOUNT.code;
  const m = [["UC|4301020105.214|010101", "ALL", REVENUE], ["LGO|4301020105.214|010101", "ALL", REVENUE]];
  const smt = { postingDate: "25690925", mouGrpCode: "69010101" };
  assert.equal(receivePrior(smt, "2026-09-28", m), REVENUE);
  for (const [extra, r] of [[smt, { edited: true }], [smt, { smt_key: null }], [{ ...smt, budgetSource: "LGO" }, {}]])
    for (const maps of [m, []]) assert.equal(receivePrior(extra, "2026-09-28", maps, r), P);
  for (const [maps, want] of [[m, [REVENUE, P]], [[], [null, P]]])
    assert.deepEqual(["2026-09-28", "2026-10-05"].map((d) => receivePrior(smt, d, maps, { account_code: "4301020105.222" })), want);
  // แถวต้อกระจก IP ที่ยกเลิกไว้ตั้งแต่ยังเป็น .228 (migration 1520 ข้ามแถวที่ยกเลิก) นำกลับมารับเป็นลูกหนี้ .202
  const dmis = { refDocNo: "6909_IP_02", mophId: "4301020105.228", mouGrpCode: "69010406", postingDate: "25691120" };
  const maps = [["UC|4301020105.228|010406", "ALL", "4301020105.228"], ["UC|4301020105.228|010406", "IP", "1102050101.202"]];
  assert.equal(receivePrior(dmis, "2026-12-01", maps, { account_code: "4301020105.228" }), "1102050101.202");
  assert.equal(receivePrior(dmis, "2026-12-01", maps, { account_code: "4301020105.228", edited: true }), "4301020105.228");
});

test("receiveAccount = planImport ทุกแบบของแถว UC เมื่อใบเสร็จอยู่ปีงบเดียวกับวันโอน ไม่ว่าบันทึกบัญชีใดไว้ ; planImport ไม่นำเข้า (ไม่จับคู่/ไม่ใช้) = ไม่เดา เว้นแต่ทุก mapping ให้ผลเดียวกัน", () => {
  const funds = [["1102050101.202", "010201"], ["4301020105.228", "010406"], ["1102050101.222", "010402"], ["1102050101.222", "010403"], ["4301020105.217", "160301"], ["4301020105.214", "010101"], [" ", "010101"]];
  const refs = ["6809_IP_02", "6908_IP_02", "7010_IP_01", "6908_IP_02_อุทธรณ์", "6908_IP_02(D1)", "6908_OP_02", "OP REFER6909", "a|b", null];
  const mappings = [null, [null, false], [null, true], ["1102050101.202"], ["1102050101.216"], ["4301020105.214"], [PRIOR_YEAR_ACCOUNT.code]];
  let same = 0, open = 0;
  for (const [mophId, fund] of funds) for (const refDocNo of refs) for (const by of ["68", "69", "70"]) for (const total of [100, -100]) for (const postingDate of ["25690915", "25691120"])
    for (const all of mappings) for (const sided of [null, ["1102050101.202"], [null, true]]) {
      const r = row({ mophId, mouGrpCode: by + fund, refDocNo, total, postingDate });
      const map = () => new Map([["ALL", all], ["IP", sided], ["OP", sided]].filter(([, x]) => x).map(([side, [account_code, ignore = false]]) => [mapKey(fundKey(r), side), { account_code, ignore }]));
      const [insert] = planImport([r], map(), new Map(), RULE).inserts;
      const key = { smt_key: smtKey(r), amount: r.total, edited: false };
      const got = new Set([PRIOR_YEAR_ACCOUNT.code, "1102050101.202", "4301020105.999"].map((account_code) => receiveAccount({ ...key, account_code }, smtIso(postingDate), RULE, map())));
      const label = JSON.stringify([r.refDocNo, r.mouGrpCode, mophId, total, postingDate, all, sided]);
      assert.equal(got.size, 1, label);
      const [account] = got;
      if (insert) {
        same++;
        assert.equal(account, insert.account_code, label);
      }
      else if (account === null) open++;
      else {
        // ไม่มี mapping แต่รับได้ ต้องเป็นผลเดียวของทุกบัญชีที่จับคู่ได้
        for (const code of [...RULE.accounts, "4301020105.214", "4301020105.217"])
          assert.equal(planImport([r], new Map(["ALL", "OP", "IP"].map((side) => [mapKey(fundKey(r), side), { account_code: code, ignore: false }])), new Map(), RULE).inserts[0].account_code, account, label);
      }
    }
  assert.ok(same > 1000 && open > 100);
});

test("keyQuery/restoreAmount: ถาม SMT ตามคีย์ไม่ใช่ transfer_date ; คีย์เดิมรายการเดียวและโอนแล้วคืนยอดปัจจุบัน (รวมยอดหรือเครื่องหมายเปลี่ยน) ; หาย ซ้ำ รอโอน หรือยอด 0 ไม่ให้นำกลับ", () => {
  assert.deepEqual(keyQuery(smtKey(row({ postingDate: "25690930" }))), { source: "UC", fy: 2569 });
  assert.deepEqual(keyQuery(smtKey(row({ budgetSource: "LGO", postingDate: "25691001", refDocNo: "a|b" }))), { source: "LGO", fy: 2570 });
  const r = row({ total: 4400.1, refDocNo: " a|b " });
  for (const total of [4400.1, 90, -90, 0.1 + 0.2]) assert.deepEqual(restoreAmount(smtKey(r), [row(), { ...r, total }]), { total: Math.round(total * 100) / 100 });
  for (const [smt, text] of [
    [[], /ไม่พบรายการเดิมใน SMT/], [[{ ...r, refDocNo: "a|b(ยกเลิก Rerun)" }], /ไม่พบรายการเดิมใน SMT/], [[{ ...r, budgetSource: "LGO" }], /ไม่พบรายการเดิม/],
    [[r, r], /ซ้ำ/], [[r, { ...r, pmntStts: "W" }], /ซ้ำ/], [[{ ...r, pmntStts: "W" }], /ยังไม่ใช่โอนแล้ว/], [[{ ...r, total: 0 }], /เป็น 0/], [[{ ...r, total: -0.001 }], /เป็น 0/],
  ]) {
    const { error } = restoreAmount(smtKey(r), smt);
    assert.match(error, /^ยังไม่ได้นำรายการกลับมา: /);
    assert.match(error, text);
  }
});

test("pendingInto: ใช้บัญชีตอนลงรับของแต่ละปีงบ ไม่ใช่บัญชีที่บันทึกไว้ ; ยังไม่แน่ชัดนับเฉพาะบัญชีที่ยังเป็นไปได้", () => {
  const dates = ["2026-12-01", "2027-10-01"], CAP = ["4301020105.214", "4301020105.217"];
  /** [smt, บัญชีที่บันทึก, แถว, mapping] -> ผลต่อบัญชี CAP: 1 = เข้าแน่, "?" = ยังไม่แน่ชัด, 0 = ไม่เกี่ยว */
  const check = (smt, stored, maps, extra = {}) => {
    const r = { smt_key: smtKey(row({ postingDate: "25691128", ...smt })), amount: "100.00", account_code: stored, edited: false, ...extra };
    const map = new Map(maps.map(([key, account_code, ignore = false, side = "ALL"]) => [mapKey(key, side), { account_code, ignore }]));
    return CAP.map((account) => pendingInto([r], account, dates, RULE, map).map((x) => (x.unknown ? "?" : 1))[0] ?? 0);
  };
  const F = "UC|4301020105.214|010101";
  assert.deepEqual(check({}, "4301020105.228", [[F, CAP[0]]]), [1, 0]); // บันทึก .228 แต่จะรับเป็น .214
  assert.deepEqual(check({}, CAP[0], [[F, "4301020105.228"]]), [0, 0]);
  assert.deepEqual(check({}, CAP[0], [[F, "4301020105.228"]], { edited: true }), [1, 0]);
  assert.deepEqual(check({}, CAP[1], [], { smt_key: null }), [0, 1]);
  assert.deepEqual(check({ budgetSource: "LGO" }, CAP[1], []), [0, 1]);
  for (const maps of [[], [[F, null]], [[F, null, true]]]) {
    assert.deepEqual(check({}, "4301020105.228", maps), ["?", "?"]); // จับคู่เป็นบัญชีใดก็ได้
    assert.deepEqual(check({ mouGrpCode: "69010101" }, CAP[0], maps), [0, 0]); // งบปีก่อน = .201 ทุกบัญชี
  }
  // null แต่เป็นได้แค่ลูกหนี้หรือ .201
  const ip = { refDocNo: "6908_IP_02", mophId: "1102050101.202", mouGrpCode: "69010201" };
  assert.equal(receiveAccount({ smt_key: smtKey(row({ postingDate: "25691128", ...ip })), amount: "1", account_code: "x", edited: false }, dates[0], RULE, new Map()), null);
  assert.deepEqual(check(ip, "1102050101.202", []), [0, 0]);
  assert.deepEqual(check({ ...ip, refDocNo: "6910_IP_02", mouGrpCode: "70010201" }, "1102050101.202", []), ["?", "?"]);
  // งบปี 2571 ที่รับในปีงบ 2570 หรือ 2571 ได้บัญชีเดียวกัน ส่วนงบ 2570 ที่รับในปีงบถัดไปเป็น .201 แต่ยังต้องกันเพราะรับปีนี้ได้
  for (const by of ["70", "71"]) assert.deepEqual(check({ mouGrpCode: `${by}010101` }, "4301020105.228", [[F, CAP[0]]]), [1, 0]);
});
