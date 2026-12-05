-- แก้สิทธิของไฟล์ STM แบบ OFC (csmbs) ที่ route นำเข้าเคยเดาเป็น OFC เมื่อไม่มี REP ในไฟล์ (ผู้ใช้อนุมัติ 3 ธ.ค. 2569)
--   สิทธิจากเลขท้ายเลขที่เอกสาร <hcode>_(OP|IP)<yyyymm>_<NN> หลักแรกของ NN: 1 กทม. (BKK), 2 ขสมก. (BMT), 3 รถไฟ (SRT) ตาม docScheme ใน stm-import/stm.ts
--   (หลักฐาน: ไฟล์จริง กทม. _11, ขสมก. _21, รถไฟ _31 ; OFC ที่มี REP ยืนยันลงท้าย _01/_02)
-- เงื่อนไขแคบที่สุด: layout csmbs, ยังเป็น OFC, เลขที่เอกสารตรงรูปแบบและหลักแรก 1–3, ไม่มี REP OFC ในไฟล์ ; ไม่แตะ ar_ledger
-- หยุดทั้ง migration (ไม่แก้อะไร) ถ้าไฟล์ใดในชุดนี้ถูกใช้ตัดหนี้แล้ว (มีแถว ar_ledger อ้าง stm_row ของไฟล์) หรือมี REP สิทธิอื่นที่ไม่ตรงกับเลขท้าย
-- หลังรัน deploy/ar-checks.sql ข้อ (9) ต้องได้ 0 แถว ; ฐานเปล่า = ไม่มีแถวที่แก้
DO $$
BEGIN
  IF EXISTS (
    WITH c AS (
      SELECT f.id, CASE substring(f.doc_no from '_(\d)\d$') WHEN '1' THEN 'BKK' WHEN '2' THEN 'BMT' WHEN '3' THEN 'SRT' END AS doc_scheme
      FROM stm_file f
      WHERE f.layout = 'csmbs' AND f.scheme = 'OFC' AND f.doc_no ~ '^\d{5}_(OP|IP)\d{6}_[123]\d$'
        AND NOT EXISTS (SELECT 1 FROM stm_summary s JOIN rep_row r ON r.rep_no = s.rep_no AND r.scheme = 'OFC' WHERE s.stm_file_id = f.id))
    SELECT 1 FROM c
    WHERE EXISTS (SELECT 1 FROM stm_row sr JOIN ar_ledger l ON l.stm_row_id = sr.id WHERE sr.stm_file_id = c.id)
       OR EXISTS (SELECT 1 FROM stm_summary s JOIN rep_row r ON r.rep_no = s.rep_no AND r.scheme NOT IN ('UCS', 'OFC')
                  WHERE s.stm_file_id = c.id AND r.scheme <> c.doc_scheme)) THEN
    RAISE EXCEPTION 'มีไฟล์ STM ที่จะแก้สิทธิซึ่งถูกใช้ตัดหนี้แล้ว หรือมี REP สิทธิอื่นที่ไม่ตรงกับเลขท้ายเลขที่เอกสาร ไม่ได้แก้อะไร ให้ทีมพัฒนาตรวจไฟล์เหล่านี้ก่อน';
  END IF;
END $$;

UPDATE stm_file f SET scheme = CASE substring(f.doc_no from '_(\d)\d$') WHEN '1' THEN 'BKK' WHEN '2' THEN 'BMT' WHEN '3' THEN 'SRT' END
WHERE f.layout = 'csmbs' AND f.scheme = 'OFC' AND f.doc_no ~ '^\d{5}_(OP|IP)\d{6}_[123]\d$'
  AND NOT EXISTS (SELECT 1 FROM stm_summary s JOIN rep_row r ON r.rep_no = s.rep_no AND r.scheme = 'OFC' WHERE s.stm_file_id = f.id);
