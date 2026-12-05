-- ไฟล์ส่งเบิก สกส. (CHI) ของประกันสังคม: SSOP (ผู้ป่วยนอก) และ AIPN (ผู้ป่วยใน) จากหน้า /fdh/ssop และ /fdh/aipn
-- ใช้ claim_batch/claim_batch_item เดิม (ช่องทางใหม่) จึงนับเป็นหลักฐาน "ส่งออกแล้ว" และยืนยัน/ยกเลิกได้ที่ /fdh/claim-batch เหมือนช่องทางอื่น
ALTER TABLE claim_batch DROP CONSTRAINT claim_batch_channel_check;
ALTER TABLE claim_batch ADD CONSTRAINT claim_batch_channel_check
  CHECK (channel IN ('fdh', 'eclaim_txt', 'eclaim_dbf', 'ssop', 'aipn'));
ALTER TABLE claim_batch
  ADD COLUMN session_no int,      -- เลข session ในชื่อ zip และหัวไฟล์ (SSOP 1–9999, AIPN 10000–99999) ; ช่องทางอื่นเป็น NULL
  ADD COLUMN file_name text;      -- ชื่อ zip ที่ส่งออก

-- เลข session รันต่อเนื่องและวนกลับเมื่อครบตามสเปก ; nextval ไม่ย้อนเมื่อ transaction ล้ม เลขจึงข้ามได้ (สกส. ไม่บังคับให้ติดกัน)
CREATE SEQUENCE chi_ssop_session MINVALUE 1 MAXVALUE 9999 START 1 CYCLE;
CREATE SEQUENCE chi_aipn_session MINVALUE 10000 MAXVALUE 99999 START 10000 CYCLE;
