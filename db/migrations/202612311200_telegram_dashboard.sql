-- ภาพสรุปผู้รับบริการรายวันเข้ากลุ่ม Telegram (/admin/telegram) ; แยกจากสรุปอุบัติเหตุของ /opd/accident
--   ห้ามเก็บเนื้อข้อความ ภาพ token หรือ chat id

CREATE TABLE telegram_dashboard (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  -- 1–12 รอบ [{ "time": "HH:MM" เวลาไทย, "day": "today" | "yesterday" }] เวลาไม่ซ้ำกัน (แอปตรวจ)
  rounds jsonb NOT NULL DEFAULT '[{"time": "06:00", "day": "yesterday"}, {"time": "18:00", "day": "today"}]'
    CHECK (CASE WHEN jsonb_typeof(rounds) = 'array' THEN jsonb_array_length(rounds) BETWEEN 1 AND 12 ELSE false END),
  accident boolean NOT NULL DEFAULT true, -- แนบภาพอุบัติเหตุช่วงปีใหม่ เฉพาะในช่วงของ opd_accident_schedule
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now() -- รอบที่ถึงเวลาก่อนบันทึกครั้งล่าสุดไม่ส่ง
);
INSERT INTO telegram_dashboard DEFAULT VALUES;

-- หนึ่งแถวต่อรอบอัตโนมัติ (จองรอบด้วย INSERT ก่อนส่ง) หรือต่อการกดส่งเอง ; ค้างเป็น pending = process หยุดกลางทาง ไม่ลองซ้ำเพราะอาจส่งถึงแล้ว
CREATE TABLE telegram_dashboard_log (
  id bigserial PRIMARY KEY,
  slot timestamptz UNIQUE,                  -- เวลาของรอบ ; NULL = ส่งเอง
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  tries integer NOT NULL DEFAULT 1,
  retry_at timestamptz,                     -- NULL = ไม่ลองอีก
  http_status integer,                      -- failed + NULL = ไม่ได้รับคำตอบ หรือยังไม่ได้ส่ง
  message text,                             -- เหตุที่ไม่สำเร็จ ตัด token และ chat id แล้ว
  sent_by text NOT NULL,
  sent_user_id bigint REFERENCES users (id), -- NULL = super user หรือรอบอัตโนมัติ
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
