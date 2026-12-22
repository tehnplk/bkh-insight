-- ส่งเวลารอคอยเข้าส่วนกลางอัตโนมัติทุกวัน (/opd/wait-moph) ตั้งจากหน้าเว็บ แถวเดียว ค่าเริ่มต้นปิด
--   paused_until = พักถึงวันนี้ (รวมวันนี้) วันถัดไปทำงานต่อเอง
--   first_enabled_on = วันไทยที่เปิดครั้งแรก ปิดแล้วเปิดใหม่ไม่เปลี่ยน ; ไม่ส่งวันก่อนหน้านี้ที่ไม่เคยส่ง
--   last_run = ผลของรอบล่าสุด (type Run ใน schedule.ts) ใช้ทำต่อหลัง restart ด้วย
--   complete_dates = วันรับบริการที่ตรวจหลังจบวันแล้วว่ายืนยันรับครบ ["YYYY-MM-DD"]
--   การเก็บผลห้ามแก้ updated_at ซึ่งเป็นเวลาที่คนบันทึกตั้งค่า
CREATE TABLE opd_wait_moph_schedule (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  send_time text NOT NULL DEFAULT '23:50' CHECK (send_time ~ '^((0[6-9]|1[0-9]|2[0-2]):[0-5][0-9]|23:([0-4][0-9]|50))$'),
  paused_until date,
  first_enabled_on date,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_run jsonb,
  complete_dates jsonb NOT NULL DEFAULT '[]',
  CHECK (NOT enabled OR first_enabled_on IS NOT NULL)
);
INSERT INTO opd_wait_moph_schedule DEFAULT VALUES;
