-- ตัดลูกหนี้ UC ผู้ป่วยใน (STM UCS IP) ทีละใบเสร็จที่ /fund/ar-settle (การเงิน 1 ธ.ค. 2569: ลง GL และตัดลูกหนี้เมื่อเงินโอนมาและออกใบเสร็จแล้ว)
--   1 ชุดโอน SMT = 1 ใบเสร็จ ; แต่ละกองทุน (key ของ stm_row.fund_amounts: IP, DMIS, AE, HC_DRUG, INST) ของไฟล์อยู่ในชุดโอนเดียวทั้งก้อน
--   settle_key = กองทุนที่แถว settle นี้ตัด ; NULL = ตัดทั้งบรรทัด (แถวเดิมทั้งหมด, OP/OFC/BMT/REP และแถว diff) ไม่ UPDATE แถวเดิมจึงไม่แตะงวดที่ปิด
ALTER TABLE ar_ledger ADD COLUMN settle_key text;
ALTER TABLE ar_ledger ADD CONSTRAINT ar_ledger_settle_key_check
  CHECK (settle_key IS NULL OR (settle_key <> '' AND kind = 'settle' AND stm_row_id IS NOT NULL));
-- STM หนึ่งบรรทัดตัดแต่ละหนี้ได้ครั้งเดียวต่อกองทุน (แถวแบบเดิม = กองทุนว่าง จึงกันซ้ำเหมือนเดิม)
DROP INDEX ar_ledger_stm_once_uq;
CREATE UNIQUE INDEX ar_ledger_stm_once_uq ON ar_ledger (stm_row_id, ref, kind, (COALESCE(settle_key, ''))) WHERE stm_row_id IS NOT NULL;

-- smt_batch = ชุดโอนของใบเสร็จ "YYYY-MM-DD|batchNo" (วันที่โอน) ; NULL = ชุดแบบเดิม ; ใบเดียวกันมีได้หลายชุดตัดหนี้ (รายที่พักไว้ตัดภายหลัง)
-- settle_keys = กองทุนที่ชุดนี้ตัดจริง ('{}' = ปิดส่วนต่างอย่างเดียว)
-- deduction = ส่วนปรับลดค่าแรงของไฟล์ (stm_file.deduction) ที่ชุดนี้รับ: ชุดแรกของไฟล์ที่ตัดกองทุน IP รับทั้งยอด ชุดถัดไป 0 ; สมุดรายวันลง Dr 4301020105.265
ALTER TABLE ar_settle_batch
  ADD COLUMN smt_batch text,
  ADD COLUMN settle_keys text[],
  ADD COLUMN deduction numeric(14,2) NOT NULL DEFAULT 0 CHECK (deduction >= 0);
ALTER TABLE ar_settle_batch ADD CONSTRAINT ar_settle_batch_smt_check CHECK (
  (smt_batch IS NULL) = (settle_keys IS NULL)
  AND (smt_batch IS NULL OR (stm_file_id IS NOT NULL AND smt_batch ~ '^\d{4}-\d{2}-\d{2}\|.+$'))
  AND (deduction = 0 OR COALESCE('IP' = ANY (settle_keys), false))
);
CREATE UNIQUE INDEX ar_settle_batch_deduction_uq ON ar_settle_batch (stm_file_id) WHERE deduction > 0;

-- สมุดรายวัน/งบทดลองอ่านแถว settle ของชุดตัดหนี้ทุกครั้งที่เปิดหน้า (ส่วนใหญ่ของ ar_ledger ไม่มีชุด)
CREATE INDEX ar_ledger_settle_batch_idx ON ar_ledger (settle_batch_id) WHERE settle_batch_id IS NOT NULL;
