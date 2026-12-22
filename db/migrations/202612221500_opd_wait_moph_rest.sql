-- ส่งเวลารอคอยเฉพาะที่เหลือ (/opd/wait-moph): scope 'rest' = visit ที่ส่วนกลางยังไม่ยืนยันว่ารับ หรือข้อมูลเปลี่ยนจากที่ยืนยัน
ALTER TABLE opd_wait_moph_send
  DROP CONSTRAINT opd_wait_moph_send_scope_check,
  ADD CONSTRAINT opd_wait_moph_send_scope_check CHECK (scope IN ('all', 'single', 'rest'));
