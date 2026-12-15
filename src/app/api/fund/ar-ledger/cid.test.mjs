// รัน: node --test src/app/api/fund/ar-ledger/cid.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { cidQuery } from "./cid.ts";

test("เลขบัตร 13 หลัก ตัดขีดและช่องว่าง", () => {
  assert.equal(cidQuery("1234567890123"), "1234567890123");
  assert.equal(cidQuery("1-2345-67890-12-3"), "1234567890123");
  assert.equal(cidQuery(" 1 2345 67890 12 3 "), "1234567890123");
});

test("ไม่ใช่ 13 หลัก = ค้นแบบเดิม", () => {
  for (const q of ["", "690819000281", "690004317", "12345678901234", "123456789012a", "1.234567890123"]) assert.equal(cidQuery(q), null, q);
});
