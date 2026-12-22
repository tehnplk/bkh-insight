-- บันทึกการส่งเวลารอคอยราย visit เข้าส่วนกลางของกระทรวง (/opd/wait-moph) หนึ่งแถวต่อครั้งที่กดส่ง
--   INSERT เป็น pending ก่อนส่ง แล้ว UPDATE ทุกชุดที่ได้คำตอบ ; ค้างเป็น pending = กำลังส่ง หรือ process หยุดกลางทาง ไม่ทราบผล
--   ไม่เก็บข้อมูลที่ส่ง key หรือ token ; ข้อมูลผู้ป่วยมีแค่ VN
CREATE TABLE opd_wait_moph_send (
  id bigserial PRIMARY KEY,
  visit_date date NOT NULL,
  scope text NOT NULL CHECK (scope IN ('all', 'single')),
  vn text,                                  -- เฉพาะทดลองส่ง 1 visit
  visits_n integer NOT NULL,
  chunks_n integer NOT NULL,
  chunks_done integer NOT NULL DEFAULT 0,   -- ชุดที่ส่วนกลางตอบ HTTP 2xx
  accepted_n integer NOT NULL DEFAULT 0,
  rejected_n integer NOT NULL DEFAULT 0,    -- ที่เหลือจาก visits_n = ไม่มีผลราย VN
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'partial', 'rejected', 'unknown')),
  http_status integer,
  message text,                             -- เหตุที่ไม่ครบ (ปิดเลข 13 หลักและตัดความยาวแล้ว)
  sent_by text NOT NULL,
  sent_user_id bigint REFERENCES users (id), -- NULL = super user
  sent_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((scope = 'single') = (vn IS NOT NULL))
);
CREATE INDEX opd_wait_moph_send_date_idx ON opd_wait_moph_send (visit_date, id);

-- เฉพาะ VN ที่ส่วนกลางไม่ยืนยันว่ารับ
CREATE TABLE opd_wait_moph_send_row (
  send_id bigint NOT NULL REFERENCES opd_wait_moph_send (id) ON DELETE CASCADE,
  vn text NOT NULL,
  status text,                              -- ตามที่ส่วนกลางตอบ ; NULL = คำตอบไม่มีผลของ VN นี้
  message text,
  PRIMARY KEY (send_id, vn)
);
