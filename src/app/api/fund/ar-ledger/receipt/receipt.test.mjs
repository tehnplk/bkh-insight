// รัน: node --test src/app/api/fund/ar-ledger/receipt/receipt.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { MAX_RECEIPT_ITEMS, parseReceiptItems, planReceipt } from "./receipt.ts";

test("รับบางส่วน: ไม่ติ๊ก = คงเหลือเก็บไว้ ; ติ๊ก = diff ปิดเป็น 0", () => {
  assert.deepEqual(planReceipt(100000, 80000, false), { settle: -80000, diff: 0 });
  assert.deepEqual(planReceipt(100000, 80000, true), { settle: -80000, diff: -20000 });
  assert.deepEqual(planReceipt(100000, 100000, true), { settle: -100000, diff: 0 });
});

test("รับเกินคงเหลือ หรือไม่มีคงเหลือ = error", () => {
  assert.ok("error" in planReceipt(100000, 100001, false));
  assert.ok("error" in planReceipt(0, 100, false));
  assert.ok("error" in planReceipt(100, 0, false));
});

test("parseReceiptItems: ตรวจทุกราย ยอดสตางค์ไม่เพี้ยนแบบ float ห้ามซ้ำ ห้ามเกินเพดาน", () => {
  const item = (ref, amount = 100, extra) => ({ patient_type: "OP", ref, amount, close: false, ...extra });
  assert.deepEqual(parseReceiptItems([item(" 12 ", 0.29), item("12", 1.15, { patient_type: "IP", close: true })]), [
    { patient_type: "OP", ref: "12", amount: 0.29, close: false },
    { patient_type: "IP", ref: "12", amount: 1.15, close: true },
  ]);
  for (const raw of [undefined, [], {}, Array.from({ length: MAX_RECEIPT_ITEMS + 1 }, (_, i) => item(String(i + 1)))]) assert.ok("error" in parseReceiptItems(raw));
  for (const bad of [item("1", 1.155), item("1", 0), item("1", "x"), item("1:CR"), item("PA-1"), item("1", 1, { close: "1" }), item("1", 1, { patient_type: "XX" })])
    assert.ok("error" in parseReceiptItems([bad]), JSON.stringify(bad));
  const dup = parseReceiptItems([item("7"), item("7")]);
  assert.match(dup.error, /^OP 7: .*ซ้ำ/);
  assert.match(parseReceiptItems([item("7"), item("8", -1)]).error, /^OP 8: จำนวนเงิน/);
});
