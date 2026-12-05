-- ลูกหนี้ กทม. (BKK, 1102050102.803 OP / .804 IP) และ ขสมก. (BMT, 1102050102.110 OP / .111 IP) ตัดรายตัวด้วย STM ที่ /fund/ar-settle (3 ธ.ค. 2569)
--   STM มาก่อน เงินโอน KTB ตามมาพร้อมหนังสือ การเงินเทียบแล้วออกใบเสร็จ = เอกสารอื่นที่กรอกวันที่/เลขที่ใบเสร็จเอง (แบบ OFC)
--   ไฟล์ STM ของ scheme ใดตัดได้เฉพาะบัญชีของ scheme นั้น (STM_ACCOUNTS ใน ar-settle/settle.ts) ; diff code ของ BMT ยังว่างรอการเงิน
--   ระหว่างนั้นปิดส่วนต่างของ BMT ไม่ได้ (closeBlock) แต่รับเงินได้
-- กติกาเดียวกับ /admin/ar-accounts: เปลี่ยน settles_by_stm ไม่ได้เมื่อบัญชีมีเงินโอนที่รับแล้วและไม่ยกเลิก หรือแถว ar_ledger source stm
--   และหยุดถ้ามีแถวบันทึกรับเงินเอง (manual settle) ของหนี้ที่ STM จะตัดได้ กันตัดซ้ำ
--   เพราะสมุดรายวันคำนวณสดจากค่านี้ (เงินโอนที่รับแล้วจะหายจากสมุด) ; พบ = หยุด migration ให้การเงินกับทีมตัดสิน ห้ามเลี่ยง
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM ar_transfer WHERE account_code IN ('1102050102.803', '1102050102.804', '1102050102.110', '1102050102.111')
               AND cancelled_at IS NULL AND receipt_date IS NOT NULL)
     OR EXISTS (SELECT 1 FROM ar_ledger WHERE account_code IN ('1102050102.803', '1102050102.804', '1102050102.110', '1102050102.111') AND source = 'stm')
     -- หนี้ที่เคยบันทึกรับเงินเองจะถูก STM ตัดซ้ำ: บัญชีที่เปิดในไฟล์นี้ และหนี้รถไฟใน .108/.109 ที่ STM ตัดได้ตั้งแต่ ar-settle รุ่นนี้ (STM_ACCOUNTS.SRT)
     OR EXISTS (SELECT 1 FROM ar_ledger l WHERE l.source = 'manual' AND l.kind = 'settle'
                  AND (l.account_code IN ('1102050102.803', '1102050102.804', '1102050102.110', '1102050102.111')
                       OR (l.account_code IN ('1102050102.108', '1102050102.109') AND l.hipdata_code = 'SRT'))) THEN
    RAISE EXCEPTION 'บัญชี กทม./ขสมก. มีเงินโอนที่รับแล้ว แถวตัดด้วย STM หรือแถวบันทึกรับเงินเองอยู่แล้ว (รวมหนี้รถไฟใน .108/.109) เปลี่ยน settles_by_stm ไม่ได้ ให้การเงินกับทีมตัดสินก่อน';
  END IF;
END $$;
UPDATE ar_account SET settles_by_stm = true
WHERE code IN ('1102050102.803', '1102050102.804', '1102050102.110', '1102050102.111') AND NOT settles_by_stm;
