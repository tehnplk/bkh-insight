// รัน: node --test src/app/api/fund/ar-ledger/entries/debt-status.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { DEBT_STATUS_LABEL, DEBT_STATUS_SQL } from "./debt-status.ts";

test("ค่าที่ CASE คืนตรงกับป้ายทุกตัว (ตัวกรองและ Excel ใช้ป้ายชุดนี้)", () => {
  const out = [...DEBT_STATUS_SQL.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(out, Object.keys(DEBT_STATUS_LABEL).sort());
});
