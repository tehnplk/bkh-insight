-- 1) ลูกหนี้ค้างชำระของผู้ป่วย (แบบโปรแกรม Claim) ตั้งด้วยงานดึงยอด ar-sync: source 'arrears'
--    ref = 'PA-<vn>' (OP, บัญชี 1102050102.106) / 'PA-<an>' (IP, 1102050102.107) ; set/adjust = ยอดที่ผู้ป่วยต้องจ่าย − ใบเสร็จถึงวันของหนี้
--    settle = ใบเสร็จที่ออกหลังวันของหนี้ (ติดลบ, Dr เงินฝาก) และกลับรายการใบที่ยกเลิกภายหลัง (บวก) หนึ่งแถวต่อทิศต่อ rcpno
--    ไม่ใช่ source ของ rcpt_debt/ipt จึงไม่ถูก recompute, ตัดด้วย STM/REP, เหมาจ่าย หรือเงินรับล่วงหน้า ; ไม่ UPDATE แถวเดิม จึงไม่แตะงวดปิด
ALTER TABLE ar_ledger DROP CONSTRAINT ar_ledger_source_check;
ALTER TABLE ar_ledger ADD CONSTRAINT ar_ledger_source_check CHECK (source IN ('rcpt_debt', 'ipt', 'stm', 'manual', 'fwf', 'capitation', 'arrears'));
ALTER TABLE ar_ledger ADD CONSTRAINT ar_ledger_arrears_kind_check CHECK (source <> 'arrears' OR kind IN ('set', 'adjust', 'settle'));
-- rcpno = rcpt_print.rcpno ("เล่ม:เลขที่") ของ HOSxP มีเฉพาะรับชำระค้างชำระ และต้องมีทุกแถวรับชำระ
ALTER TABLE ar_ledger ADD COLUMN rcpno text;
ALTER TABLE ar_ledger ADD CONSTRAINT ar_ledger_rcpno_source_check CHECK ((rcpno IS NOT NULL) = (source = 'arrears' AND kind = 'settle'));
-- ใบเสร็จหนึ่งใบรับชำระได้ครั้งเดียวและกลับรายการได้ครั้งเดียว (รันซ้ำ/สลับเดือนไม่ลงซ้ำ)
CREATE UNIQUE INDEX ar_ledger_rcpno_uq ON ar_ledger (rcpno, (amount > 0)) WHERE rcpno IS NOT NULL;

-- 2) สิทธิที่ผู้ป่วยจ่ายเอง (กลุ่ม SELF รวม 09 และ 47) ไม่ตั้งลูกหนี้จากใบลูกหนี้ HOSxP (rcpt_debt) และหนี้ IP (ipt) (ผู้ใช้ตัดสิน 3 ธ.ค. 2569)
--    เพราะเงินก้อนนั้นคือค้างชำระของผู้ป่วยที่ตั้งด้วยข้อ 1 (.106/.107) อยู่แล้ว ลงทั้งสองจะนับซ้ำ (Claim ก.ย. สิทธิ 09 ลง .106 เท่าสูตรค้างชำระ ไม่ลงใบลูกหนี้)
--    คงกติกาบัญชีของกลุ่มไว้ (ไม่ให้เกิดแถว account_code NULL) ; แถวที่ลงแล้วกลับรายการด้วย "ยืนยันปรับสมุดลูกหนี้" (ครอบครัวที่ตัดแล้วคงไว้)
UPDATE ar_right SET books_ar = false WHERE code = 'SELF';
-- 16 เรียกเก็บค่ารักษา (บ้านสองแคว) และ 44 เรียกเก็บสวนน้ำบางระกำ เป็นการเรียกเก็บหน่วยงาน ไม่ใช่ผู้ป่วยจ่ายเอง: ยังตั้งจากใบลูกหนี้/หนี้ IP ที่ .106/.107 ตามเดิม
--    จึงแยกเป็นกลุ่มสิทธิของตัวเอง (books_ar = true) กติกาบัญชีเหมือน SELF
INSERT INTO ar_right (code, name, main_hcode, books_ar) VALUES ('SELF_AGENCY', 'เรียกเก็บหน่วยงาน (บัญชีค้างชำระ)', NULL, true);
INSERT INTO ar_account_rule (right_code, patient_type, loc, account_code, cap, debt_pct, updated_by) VALUES
  ('SELF_AGENCY', 'OP', 'any', '1102050102.106', NULL, NULL, 'migration'),
  ('SELF_AGENCY', 'IP', 'any', '1102050102.107', NULL, NULL, 'migration');
INSERT INTO ar_right_pttype (pttype, right_code, updated_by) VALUES ('16', 'SELF_AGENCY', 'migration'), ('44', 'SELF_AGENCY', 'migration')
ON CONFLICT (pttype) DO UPDATE SET right_code = EXCLUDED.right_code, updated_by = EXCLUDED.updated_by, updated_at = now();
