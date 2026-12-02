-- ประวัติส่งออกสมุดเงินรับเข้าโปรแกรม GL (/fund/ar-ledger) กันนำเข้าซ้ำ เพราะ TB1 ของโปรแกรม GL ต่อท้ายใบที่เปิดอยู่โดยไม่ตรวจซ้ำ
--   kind receipt = หนึ่งใบเสร็จ (key = เลขที่ใบเสร็จที่ตัดช่องว่างหัวท้าย) ; diff = ไฟล์ปิดส่วนต่าง (key = วันที่ YYYY-MM-DD)
--   smt_batch (เฉพาะ receipt) = ชุดโอนของ SMT "YYYY-MM-DD|batchNo" จาก ar_transfer.smt_key ซึ่งไม่เปลี่ยนเมื่อแก้วันที่โอนหรือใบเสร็จ
--     เงินชุดเดียวจึงมี record ที่ยังไม่ยกเลิกได้ใบเดียว แม้ยกเลิกการรับแล้วลงรับใหม่ด้วยเลขที่ใบเสร็จอื่นหรือเดือนอื่น
--   hash = sha256 ของบรรทัดบัญชี code|dr|cr (สตางค์ เรียงคงที่) ไม่ใช่ของไฟล์ xlsx ; lines = [{ code, dr, cr }] (บาท) ไม่มีข้อมูลผู้ป่วย ใช้บอกว่ายอดบัญชีใดเปลี่ยน
--   confirmed_* = เจ้าหน้าที่ยืนยันว่านำเข้า GL แล้ว ; void_* = ยกเลิก record (ต้องมีเหตุผล) แล้วส่งออกใหม่ได้ ; ไม่มีการลบแถว
CREATE TABLE gl_receipt_export (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('receipt', 'diff')),
  key text NOT NULL CHECK (key <> '' AND key = btrim(key)),
  smt_batch text CHECK (smt_batch ~ '^\d{4}-\d{2}-\d{2}\|.+$'),
  doc_date date NOT NULL CHECK (doc_date >= DATE '2026-10-01'),
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND lines <> '[]'::jsonb),
  dr numeric(14,2) NOT NULL CHECK (dr > 0),
  cr numeric(14,2) NOT NULL,
  file_name text NOT NULL CHECK (file_name <> ''),
  exported_by text NOT NULL CHECK (btrim(exported_by) <> ''),
  exported_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by text,
  confirmed_at timestamptz,
  void_by text,
  void_at timestamptz,
  void_reason text,
  CHECK (dr = cr),
  CHECK ((kind = 'receipt') = (smt_batch IS NOT NULL)),
  CHECK (kind <> 'diff' OR key ~ '^\d{4}-\d{2}-\d{2}$'),
  CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL) AND btrim(COALESCE(confirmed_by, '-')) <> ''),
  CHECK ((void_at IS NULL) = (void_by IS NULL) AND (void_at IS NULL) = (void_reason IS NULL)
    AND btrim(COALESCE(void_by, '-')) <> '' AND btrim(COALESCE(void_reason, '-')) <> '')
);
-- ใบเดียวกันมี record ที่ยังไม่ยกเลิกได้แถวเดียว (ด่านสุดท้ายถ้า LOCK TABLE ของ route ถูกข้าม)
CREATE UNIQUE INDEX gl_receipt_export_active_uq ON gl_receipt_export (kind, key) WHERE void_at IS NULL;
CREATE UNIQUE INDEX gl_receipt_export_smt_batch_uq ON gl_receipt_export (smt_batch) WHERE void_at IS NULL AND smt_batch IS NOT NULL;
CREATE INDEX gl_receipt_export_date_idx ON gl_receipt_export (doc_date);

CREATE FUNCTION gl_receipt_export_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'gl_receipt_export: ห้ามลบประวัติส่งออก GL ให้ยกเลิก (void) พร้อมเหตุผล';
END $$;
CREATE TRIGGER gl_receipt_export_no_delete BEFORE DELETE ON gl_receipt_export
  FOR EACH ROW EXECUTE FUNCTION gl_receipt_export_no_delete();
