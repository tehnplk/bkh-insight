-- admin ยืนยันว่าเงินโอน SMT ที่เลือกไม่นำมาลงบัญชีถูกแทนด้วยแถวอื่นแล้ว (/fund/ar-transfer) เพราะคีย์เดิมหายจาก SMT นำกลับมาไม่ได้ และเงื่อนไขตัดหนี้จะกันงวด/REP นั้นตลอด
--   replacement_id = แถวที่มาแทน (หนึ่งแถวแทนได้แถวเดียว) ; replaced_* = ผู้ยืนยัน เวลา เหตุผล ; แถวที่ยืนยันยังยกเลิกอยู่ ไม่ลงบัญชี
--     เงื่อนไขตัดหนี้ไม่นับแถวนี้เฉพาะตอนที่แถวที่มาแทน (หรือแถวที่แทนต่อกันไป) ยังไม่ยกเลิก
--   replace_settle_mark = id ล่าสุดของ ar_settle_batch ตอนยืนยัน (ใต้ lock ของ ar_ledger ที่ทุกชุดตัดหนี้ใช้) ชุดที่ id มากกว่านี้ตัดหนี้หลังยืนยัน
--     ใช้เวลาแทนไม่ได้ เพราะ now() เป็นเวลาเริ่ม transaction ไม่ใช่เวลาที่ได้ lock
--   replace_history = การยืนยันที่ล้างหรือเปลี่ยนแล้ว เรียงเก่าไปใหม่ ต่อท้ายอย่างเดียว
--     [{ replacement_id, replaced_by, replaced_at, replace_reason, cleared_by, cleared_at, clear_reason }]
--   smt_seen_at = ครั้งล่าสุดที่พบคีย์นี้ใน SMT ขณะที่แถวยกเลิกอยู่ ; เปลี่ยนระหว่างที่ admin รอผล SMT = ผลนั้นอาจเก่า ยืนยันไม่ได้
ALTER TABLE ar_transfer
  ADD COLUMN replacement_id bigint REFERENCES ar_transfer (id),
  ADD COLUMN replaced_by text,
  ADD COLUMN replaced_at timestamptz,
  ADD COLUMN replace_reason text,
  ADD COLUMN replace_settle_mark bigint,
  ADD COLUMN replace_history jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(replace_history) = 'array'),
  ADD COLUMN smt_seen_at timestamptz;
ALTER TABLE ar_transfer ADD CONSTRAINT ar_transfer_replacement_check CHECK (
  (replacement_id IS NULL AND replaced_by IS NULL AND replaced_at IS NULL AND replace_reason IS NULL AND replace_settle_mark IS NULL)
  OR (replacement_id IS NOT NULL AND replacement_id <> id AND source = 'smt' AND cancelled_at IS NOT NULL
      AND replaced_at IS NOT NULL AND replace_settle_mark IS NOT NULL
      AND btrim(COALESCE(replaced_by, '')) <> '' AND btrim(COALESCE(replace_reason, '')) <> '')
);
CREATE UNIQUE INDEX ar_transfer_replacement_uq ON ar_transfer (replacement_id) WHERE replacement_id IS NOT NULL;
