-- ส่งผู้บาดเจ็บจราจร 7 วันอันตรายให้ สสจ.พิษณุโลก (/opd/accident)
--   ห้ามเก็บชื่อ เลขบัตร อาการ (cc) ข้อมูลที่ส่ง หรือ token ; ข้อมูลผู้ป่วยมีแค่ VN กับวันรับบริการ

-- ตั้งส่งอัตโนมัติทุกชั่วโมง แถวเดียว ค่าเริ่มต้นปิด ; start_date/end_date = วันรับบริการของโครงการ
CREATE TABLE opd_accident_schedule (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  start_date date NOT NULL DEFAULT '2026-12-22' CHECK (start_date >= '2026-12-22'),
  end_date date,                            -- NULL = ส่งต่อจนปิดเอง
  off_reason text,                          -- เหตุที่ระบบปิดเอง (สสจ. ไม่รับ token หรือช่วงเกิน 31 วัน) ; NULL = ไม่ใช่
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
INSERT INTO opd_accident_schedule DEFAULT VALUES;

-- หนึ่งแถวต่อรอบ INSERT เป็น pending ก่อนอ่าน HOSxP ; ค้างเป็น pending = กำลังส่ง หรือ process หยุดกลางทาง
CREATE TABLE opd_accident_send (
  id bigserial PRIMARY KEY,
  auto boolean NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'stopped', 'error')), -- done = ทำครบทุกราย (บางรายอาจไม่สำเร็จ)
  total_n integer,                          -- ผู้บาดเจ็บในช่วงวันที่ ; NULL = ยังอ่าน HOSxP ไม่ได้
  sync_ok boolean,                          -- แจ้งจำนวน (sync-log) ; NULL = ไม่ได้แจ้ง
  message text,
  sent_by text NOT NULL,
  sent_user_id bigint REFERENCES users (id), -- NULL = super user หรือรอบอัตโนมัติ
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE opd_accident_send_row (
  send_id bigint NOT NULL REFERENCES opd_accident_send (id) ON DELETE CASCADE,
  vn text NOT NULL,
  visit_date date NOT NULL,
  result text NOT NULL CHECK (result IN ('sent', 'failed', 'skipped')),
  http_status integer,                      -- failed + NULL = ไม่ได้รับคำตอบ
  message text,                             -- ปิดข้อมูลผู้ป่วยและตัดความยาวแล้ว
  PRIMARY KEY (send_id, vn)
);
CREATE INDEX opd_accident_send_row_visit_idx ON opd_accident_send_row (visit_date, vn, send_id DESC);
