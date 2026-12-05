-- นำเงินโอนที่ยกเลิกแล้วกลับมาเป็นรอออกใบเสร็จ (/fund/ar-transfer)
--   cancelled_* เก็บได้แค่การยกเลิกปัจจุบัน และต้องเป็น NULL เมื่อนำกลับ ; note ใช้แทนไม่ได้ เพราะการแก้รายการเขียนทับทั้งช่อง
--   cancel_history = การยกเลิกที่นำกลับแล้ว เรียงเก่าไปใหม่ ต่อท้ายอย่างเดียว (ครั้งที่ยังยกเลิกอยู่ยังอยู่ใน cancelled_*)
--     [{ cancelled_by, cancelled_at, cancel_reason, receipt_no, receipt_date, received_by, received_at (ใบเสร็จที่ถูกล้างตอนนำกลับ), restored_by, restored_at, restore_reason }]
ALTER TABLE ar_transfer
  ADD COLUMN cancel_history jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(cancel_history) = 'array');
