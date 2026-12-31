-- ตั้งเวลาสรุปเข้ากลุ่ม Telegram เองได้ และแจ้งเตือนเมื่อส่งให้ สสจ. ไม่สำเร็จ (/opd/accident)
--   ค่าเริ่มต้น = 06:00 และ 18:00 เท่ากับที่ใช้อยู่ก่อนหน้า ; ไม่แตะ telegram_enabled

ALTER TABLE opd_accident_schedule
  -- เวลาไทย HH:MM คั่นด้วย comma 1–12 เวลา ; เมื่อมี telegram_every = เวลาเริ่มเวลาเดียว
  ADD COLUMN telegram_times text NOT NULL DEFAULT '06:00,18:00'
    CHECK (telegram_times ~ '^([01][0-9]|2[0-3]):[0-5][0-9](,([01][0-9]|2[0-3]):[0-5][0-9]){0,11}$'),
  -- ส่งทุกกี่ชั่วโมง ; NULL = ตามเวลาใน telegram_times
  ADD COLUMN telegram_every smallint CHECK (telegram_every IN (1, 2, 3, 4, 6, 8, 12)),
  -- รอบที่ถึงเวลาก่อนบันทึกครั้งล่าสุดไม่ส่ง ; epoch = ยังไม่เคยแก้
  ADD COLUMN telegram_updated_at timestamptz NOT NULL DEFAULT 'epoch',
  ADD CONSTRAINT opd_accident_schedule_telegram_first CHECK (telegram_every IS NULL OR length(telegram_times) = 5);

-- เหตุที่แจ้งเตือน แจ้งครั้งเดียวต่อเหตุ ; NULL = สรุปตามรอบหรือส่งเอง
--   "fail:<id ของรอบอัตโนมัติล่าสุดที่ไม่ล้ม>" หรือ "off:<id ของรอบอัตโนมัติล่าสุดตอนระบบปิดเอง>" (0 = ไม่มีรอบ)
ALTER TABLE opd_accident_telegram ADD COLUMN alert_key text UNIQUE;
