// รัน: node --test src/components/thai-date-picker/place.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CALENDAR_HEIGHT, verticalPlace } from "./place.ts";

// ความสูงจริงของปฏิทิน 4/5/6 สัปดาห์ (แถวละ 36px) ; 900 = สูงกว่าจอ (ขยายตัวอักษรมาก)
const HEIGHTS = [291, 327, 363, 900];
const btnAt = (top) => ({ top, bottom: top + 32 });

test("verticalPlace: ใต้ปุ่มถ้าพอ ไม่งั้นเหนือปุ่ม (ยึดขอบล่าง) ไม่งั้นชิดล่างจอ จอเตี้ยเลื่อนข้างใน", () => {
  const at = (top, viewport) => verticalPlace(btnAt(top), viewport, 368);
  assert.deepEqual(at(100, 900), { top: 136, maxHeight: 756 });
  assert.deepEqual(at(488, 900), { top: 524, maxHeight: 368 }); // พอดีใต้ปุ่ม
  assert.deepEqual(at(489, 900), { bottom: 415, maxHeight: 477 });
  assert.deepEqual(at(850, 900), { bottom: 54, maxHeight: 838 }); // ฟอร์มใบเสร็จล่างสุดของ modal
  assert.deepEqual(at(380, 600), { bottom: 224, maxHeight: 368 }); // พอดีเหนือปุ่ม
  assert.deepEqual(at(300, 600), { top: 224, maxHeight: 368 }); // ไม่พอทั้งสองด้าน
  assert.deepEqual(at(100, 300), { top: 8, maxHeight: 284 });
});

test("ทุกตำแหน่งปุ่ม ทุกความสูงจอ ทุกความยาวเดือน: อยู่ในจอทั้งก้อน และไม่ทับปุ่มเมื่ออยู่ใต้หรือเหนือปุ่มได้ ไม่ขึ้นกับเดือน", () => {
  for (let viewport = 200; viewport <= 1200; viewport += 50)
    for (let y = -100; y <= viewport + 100; y += 10) {
      const btn = btnAt(y);
      const p = verticalPlace(btn, viewport, CALENDAR_HEIGHT);
      const fits = (y >= 0 && viewport - 8 - (btn.bottom + 4) >= CALENDAR_HEIGHT) || (btn.bottom <= viewport && y - 4 - 8 >= CALENDAR_HEIGHT);
      for (const h of HEIGHTS) {
        const height = Math.min(h, p.maxHeight);
        const top = p.top ?? viewport - p.bottom - height;
        const label = JSON.stringify({ viewport, y, h, p });
        assert.ok(top >= 8 && top + height <= viewport - 8, label);
        if (h <= CALENDAR_HEIGHT && viewport >= CALENDAR_HEIGHT + 16) assert.equal(height, h, label); // ไม่ต้องเลื่อน
        if (fits) assert.ok(top >= btn.bottom + 4 || top + height <= btn.top - 4, label);
      }
    }
});

test("ThaiDatePicker และ ThaiDateStepper เป็นสำเนาเดียวกัน ต่างแค่ชื่อ", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(read("../thai-date-stepper/thai-date-stepper.tsx").replaceAll("ThaiDateStepper", "ThaiDatePicker"), read("./thai-date-picker.tsx"));
});
