-- ประวัติส่งออก GL ของทุกสมุดอยู่ตาราง gl_receipt_export เดียวกัน กันนำเข้าซ้ำเหมือนสมุดเงินรับ (การเงินตอบ 4 ธ.ค. 2569 ข้อ 2 และ 4)
--   manual  = รับเงินที่บันทึกเองในสมุดลูกหนี้ (สมุดเงินรับ, key = เลขที่ใบเสร็จ)
--   sales   = สมุดขาย OP+IP ใบละวัน ; general = สมุดทั่วไปใบละวัน (key = วันที่ YYYY-MM-DD)
--   smt_batch ของทั้งสามชนิดเป็น NULL (CHECK เดิม: เฉพาะ receipt มี smt_batch) ; unique (kind, key) ที่ยังไม่ยกเลิกใช้ตามเดิม
ALTER TABLE gl_receipt_export DROP CONSTRAINT gl_receipt_export_kind_check;
ALTER TABLE gl_receipt_export ADD CONSTRAINT gl_receipt_export_kind_check CHECK (kind IN ('receipt', 'diff', 'manual', 'sales', 'general'));
ALTER TABLE gl_receipt_export ADD CONSTRAINT gl_receipt_export_day_key_check CHECK (kind NOT IN ('sales', 'general') OR key ~ '^\d{4}-\d{2}-\d{2}$');
