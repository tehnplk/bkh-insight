-- สรุป 7 วันอันตรายเข้ากลุ่ม Telegram วันละ 2 รอบ (/opd/accident)
--   ห้ามเก็บเนื้อข้อความ token หรือ chat id

ALTER TABLE opd_accident_schedule ADD COLUMN telegram_enabled boolean NOT NULL DEFAULT false;

-- หนึ่งแถวต่อรอบอัตโนมัติ (จองรอบด้วย INSERT ก่อนส่ง) หรือต่อการกดส่งเอง ; ค้างเป็น pending = process หยุดกลางทาง ไม่ลองซ้ำเพราะอาจส่งถึงแล้ว
CREATE TABLE opd_accident_telegram (
  id bigserial PRIMARY KEY,
  slot timestamptz UNIQUE,                  -- เวลาของรอบ (06:00/18:00 เวลาไทย) ; NULL = ส่งเอง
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
