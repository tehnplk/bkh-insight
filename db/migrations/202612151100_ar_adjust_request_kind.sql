-- ชนิดคำขอปรับปรุงลูกหนี้ (/fund/ar-ledger): adjust = ปรับหนี้ (ลง ar_ledger kind adjust, Dr/Cr รายได้คู่)
-- diff = ปิดเป็นส่วนต่างได้รับต่ำกว่า (ลง ar_ledger source manual kind diff) ลดหนี้เท่านั้น
-- แถวเดิมทั้งหมดเป็น adjust ; route ใช้ kind adjust ได้ก่อนรันไฟล์นี้ ส่วน diff ตอบ 503
ALTER TABLE ar_adjust_request ADD COLUMN kind text NOT NULL DEFAULT 'adjust' CHECK (kind IN ('adjust', 'diff'));
ALTER TABLE ar_adjust_request ADD CONSTRAINT ar_adjust_request_diff_reduces CHECK (kind <> 'diff' OR amount < 0);
