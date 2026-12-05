-- ตัดหนี้ประกันสังคมรายเดือนแบบเหมาก้อน (/fund/ar-sss): รพ.พุทธชินราชโอนเดือนละก้อนต่อเดือนบริการพร้อมหนังสือจัดสรร (OP ยอด + จำนวนครั้ง, IP ΣAdjRW × อัตรา)
--   หนึ่งชุดต่อใบเสร็จ ; แถว ar_ledger source manual (settle = เงินที่ได้รับ Dr เงินฝาก / Cr ลูกหนี้, diff ปิดหนี้เป็น 0) อ้าง sss_batch_id
--   ได้รับมากกว่าคงเหลือ = diff บวก Cr diff_over_code จึงตั้ง diff_over_code ของ .301/.302 เป็นบัญชีเดียวกับส่วนต่างที่กันไว้ตอนตั้งหนี้ (กลับรายการบางส่วน ตามคู่มือบัญชี)
--   ไม่แตะแถวเดิมของ ar_ledger (ไม่ต้องกังวลงวดปิด)

CREATE TABLE ar_sss_batch (
  id bigserial PRIMARY KEY,
  month date NOT NULL CHECK (month = date_trunc('month', month)::date AND month >= DATE '2026-10-01'),  -- เดือนบริการ
  receipt_no text NOT NULL CHECK (btrim(receipt_no) <> ''),
  receipt_date date NOT NULL,
  transfer_date date NOT NULL,
  -- ตัวเลขในหนังสือจัดสรรที่ผู้ใช้กรอก
  op_amount numeric(14,2) NOT NULL CHECK (op_amount >= 0),
  letter_op_visits integer NOT NULL CHECK (letter_op_visits >= 0),
  ip_amount numeric(14,2) NOT NULL CHECK (ip_amount >= 0),
  letter_ip_cases integer NOT NULL CHECK (letter_ip_cases >= 0),
  letter_ip_adjrw numeric(12,4) NOT NULL CHECK (letter_ip_adjrw >= 0),
  ip_rate numeric(14,2) NOT NULL CHECK (ip_rate >= 0),
  counts jsonb NOT NULL DEFAULT '{}',   -- { op_n, ip_n, settle_amount, under, over, shifted }
  created_by text NOT NULL,
  created_user_id bigint REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- ใบเสร็จหนึ่งใบใช้ได้ชุดเดียว (กดยืนยันซ้ำไม่ลงซ้ำ)
CREATE UNIQUE INDEX ar_sss_batch_receipt_uq ON ar_sss_batch (receipt_no);
CREATE INDEX ar_sss_batch_month_idx ON ar_sss_batch (month);

ALTER TABLE ar_ledger ADD COLUMN sss_batch_id bigint REFERENCES ar_sss_batch;
ALTER TABLE ar_ledger ADD CONSTRAINT ar_ledger_sss_batch_source_check CHECK (sss_batch_id IS NULL OR (source = 'manual' AND kind IN ('settle', 'diff')));
CREATE UNIQUE INDEX ar_ledger_sss_once_uq ON ar_ledger (sss_batch_id, patient_type, ref, kind) WHERE sss_batch_id IS NOT NULL;

-- เติมเฉพาะที่ยัง NULL ไม่ทับค่าที่ admin ตั้งที่ /admin/ar-accounts ; ไม่มีแถว = ไม่ทำอะไร
UPDATE ar_account a SET diff_over_code = v.over
FROM (VALUES ('1102050101.301', '4301020106.315'), ('1102050101.302', '4301020106.317')) AS v(code, over)
WHERE a.code = v.code AND a.diff_over_code IS NULL;
