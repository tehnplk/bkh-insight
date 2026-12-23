-- ผู้ประกันตนคนพิการ (pttype D1) ตั้งลูกหนี้ที่ 1102050101.307 (กลุ่ม SSI กติกา any มีอยู่แล้ว) แทน UC .201/.202/.216 (การเงินตอบ 23 ธ.ค. 2569)
--   hipdata_code ใน HOSxP ยังเป็น UCS แต่ สปสช. โอนเงินแยกทาง SMT แหล่ง DSS ไม่อยู่ในเงินโอน UC
--   ไม่ย้ายหนี้ที่ลงสมุดแล้ว: ผู้ดูแลกด "ดูผลก่อนปรับ" แล้ว "ยืนยันปรับสมุดลูกหนี้" ที่ /admin/ar-accounts ก่อนรอบดึงยอด 01:00 ถัดไปและก่อนตัดเหมาจ่าย .201
UPDATE ar_right_pttype SET right_code = 'SSI', updated_by = 'migration', updated_at = now() WHERE pttype = 'D1' AND right_code = 'UCS';

-- แถวตัดหนี้ที่ใช้ใบเสร็จผิดใบ: หนี้ D1 เลขที่ 689011 ตัด 300.00 ด้วยใบเสร็จเงิน UC 41163/048 (ชุด 26)
--   แต่เงิน D1 โอนแยกทาง DSS มากับใบ 41163/096 (เงินโอน UC = section normal + Hsub ทุกไฟล์ ไม่มี D1) การเงินให้แก้ 23 ธ.ค. 2569
--   ลงแถวกลับรายการไม่พอ เพราะครอบครัวหนี้ที่มีแถว settle ถือว่าตัดแล้วและไม่ย้ายบัญชี จึงเก็บสำเนาทั้งแถวแล้วเอาออกจากสมุด
--   ทุกเงื่อนไขต้องตรง ไม่งั้น (รวมฐานเปล่า) ไม่แก้อะไร ; งวดที่ปิดแล้ว trigger ของ ar_ledger ไม่ให้ลบ

SELECT pg_advisory_xact_lock(hashtext('ar_ledger'));

CREATE TABLE ar_ledger_void (
  id bigserial PRIMARY KEY,
  ledger_id bigint NOT NULL UNIQUE,
  ledger_row jsonb NOT NULL,
  batch_counts jsonb,                 -- counts ของชุดตัดหนี้ก่อนแก้
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  voided_by text NOT NULL,
  voided_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO ar_ledger_void (ledger_id, ledger_row, batch_counts, reason, voided_by)
SELECT l.id, to_jsonb(l), b.counts, 'เงิน D1 โอนทาง DSS ใบเสร็จ 41163/096 ไม่ใช่ 41163/048 (การเงินตอบ 23 ธ.ค. 2569)', 'migration'
FROM ar_ledger l JOIN ar_settle_batch b ON b.id = l.settle_batch_id
WHERE l.id = 331857 AND l.source = 'stm' AND l.kind = 'settle' AND l.patient_type = 'OP' AND l.ref = '689011:CR'
  AND l.amount = -300.00 AND l.settle_batch_id = 26 AND l.stm_row_id = 203148 AND b.receipt_no = '41163/048';

DELETE FROM ar_ledger l USING ar_ledger_void v WHERE v.ledger_id = l.id;

UPDATE ar_settle_batch b SET counts = b.counts || jsonb_build_object(
  'settle', (b.counts->>'settle')::int - 1,
  'settle_amount', (b.counts->>'settle_amount')::numeric - 300)
WHERE b.id = 26 AND EXISTS (SELECT 1 FROM ar_ledger_void WHERE ledger_id = 331857);
