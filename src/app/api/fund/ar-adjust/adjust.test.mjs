// รัน: node --test src/app/api/fund/ar-adjust/adjust.test.mjs (node >= 23.6 อ่าน .ts ได้เอง)
import assert from "node:assert/strict";
import test from "node:test";
import { diffError, overReduces, parseKind } from "./adjust.ts";

test("overReduces: ลดหนี้จนติดลบเท่านั้นที่ไม่ผ่าน", () => {
  assert.equal(overReduces("50.00", "-50.00"), false); // ลดเหลือ 0
  assert.equal(overReduces("0", "-50.00"), true); // ar-sync ยกเลิกไปแล้วระหว่างรออนุมัติ
  assert.equal(overReduces("50.00", "-50.01"), true);
  assert.equal(overReduces("0.3", -(0.1 + 0.2)), false); // เทียบเป็นสตางค์
  assert.equal(overReduces("0", "20.00"), false); // เพิ่มหนี้
  assert.equal(overReduces("-50.00", "50.00"), false); // ยอดติดลบอยู่แล้ว ขอเพิ่มกลับ
});

test("parseKind: ไม่ส่ง = adjust (แท็บเก่า) ; ค่าอื่นไม่รับ", () => {
  assert.equal(parseKind(undefined), "adjust");
  assert.equal(parseKind("adjust"), "adjust");
  assert.equal(parseKind("diff"), "diff");
  assert.equal(parseKind("settle"), null);
  assert.equal(parseKind(null), null);
});

test("diffError: ต้องมีบัญชี ไม่ใช่บัญชีตัดเหมาจ่าย และมีบัญชีคู่ในสมุดรายวัน", () => {
  assert.equal(diffError("1102050101.401", null, "3102010102.102"), null);
  assert.match(diffError(null, null, null), /ยังไม่ระบุบัญชี/);
  assert.match(diffError("1102050101.201", "4301020105.214", "4301020105.229"), /ตัดด้วยเหมาจ่ายสิ้นเดือน/);
  assert.match(diffError("1102050102.602", null, null), /ยังไม่กำหนดบัญชีส่วนต่าง/);
});
