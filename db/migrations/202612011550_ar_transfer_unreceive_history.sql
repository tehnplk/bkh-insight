-- ประวัติการยกเลิกการรับเงินโอนทุกครั้ง (/fund/ar-transfer) เพราะ unreceived_* เก็บแค่ครั้งล่าสุด และใบเสร็จเดิมถูกล้างตอนยกเลิกการรับ
--   เรียงเก่าไปใหม่ ต่อท้ายอย่างเดียว: [{ receipt_no, receipt_date, received_by, received_at, unreceived_by, unreceived_at, unreceive_reason }]
--   ครั้งล่าสุดก่อนมีคอลัมน์นี้ไม่มีข้อมูลใบเสร็จ จึงไม่เติมย้อนหลัง การยกเลิกการรับครั้งถัดไปจะคัดลอกจาก unreceived_* มาก่อนหนึ่งครั้ง (ไม่มี key receipt_*/received_*)
ALTER TABLE ar_transfer
  ADD COLUMN unreceive_history jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(unreceive_history) = 'array');
