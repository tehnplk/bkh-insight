-- ประวัติส่งออก GL ของใบกลับรายการค้างชำระสิ้นเดือน (kind arrears, key = วันสิ้นเดือน, smt_batch NULL) กันนำเข้าซ้ำแบบเดียวกับ sales/general
--   Dr รายได้ค่ารักษาชำระเงิน / Cr ลูกหนี้ค้างชำระ .106/.107 ของใบเสร็จทั้งเดือน (การเงิน 24 ธ.ค. 2569)
ALTER TABLE gl_receipt_export DROP CONSTRAINT gl_receipt_export_kind_check;
ALTER TABLE gl_receipt_export ADD CONSTRAINT gl_receipt_export_kind_check CHECK (kind IN ('receipt', 'diff', 'manual', 'sales', 'general', 'arrears'));
ALTER TABLE gl_receipt_export DROP CONSTRAINT gl_receipt_export_day_key_check;
ALTER TABLE gl_receipt_export ADD CONSTRAINT gl_receipt_export_day_key_check CHECK (kind NOT IN ('sales', 'general', 'arrears') OR key ~ '^\d{4}-\d{2}-\d{2}$');
