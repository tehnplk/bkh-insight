-- บันทึกการส่งเวลารอคอย OPD รายวันให้ Digital Board ของจังหวัด (/opd/wait-board) หนึ่งแถวต่อครั้งที่ส่ง
--   INSERT เป็น pending ก่อนส่ง แล้ว UPDATE ผล ; ค้างเป็น pending = process หยุดกลางทาง ไม่ทราบผล
--   payload = ข้อมูลที่ส่งจริง เป็นยอดรวมต่อแผนก × กลุ่ม ไม่มีข้อมูลผู้ป่วย
CREATE TABLE opd_wait_send_log (
  id bigserial PRIMARY KEY,
  record_date date NOT NULL,
  hospcode text NOT NULL,
  rows_n integer NOT NULL,
  patients_n integer NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'rejected', 'unknown')),
  http_status integer,
  response text,                            -- คำตอบของจังหวัด (ตัดไม่เกิน 2,000 ตัวอักษร) หรือเหตุที่ไม่ทราบผล
  sent_by text NOT NULL,
  sent_user_id bigint REFERENCES users (id), -- NULL = super user
  sent_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX opd_wait_send_log_date_idx ON opd_wait_send_log (record_date, id);
