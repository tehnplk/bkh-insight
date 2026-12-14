-- รอบส่งอัตโนมัติของ /opd/wait-board ตั้งจากหน้าเว็บ (แถวเดียว) ; ค่าเริ่มต้นปิด
--   rounds = [{"time":"06:00","target":"yesterday"|"today"}] ; skip = รหัสแผนกที่ไม่ส่ง (แยกจากที่ติ๊กในหน้า)
--   updated_at = เวลาที่คนบันทึกตั้งค่า ใช้กันเขียนทับและกันยิงรอบที่ผ่านไปแล้ว การเก็บ last_error จึงห้ามแก้คอลัมน์นี้
CREATE TABLE opd_wait_schedule (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  rounds jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(rounds) = 'array'),
  skip text[] NOT NULL DEFAULT '{}',
  skip_weekend boolean NOT NULL DEFAULT false,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  last_error_at timestamptz
);
INSERT INTO opd_wait_schedule DEFAULT VALUES;

-- รอบที่ส่ง เช่น "2026-12-15 06:00" (วันที่และเวลาไทยของรอบ) ; NULL = ส่งเอง ; UNIQUE = รอบละครั้งแม้มีหลาย process
ALTER TABLE opd_wait_send_log ADD COLUMN run_key text UNIQUE;
