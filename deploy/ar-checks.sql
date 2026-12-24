-- ตรวจสมุดลูกหนี้ มีแค่ SELECT/WITH อ่านเฉพาะฐาน insight (PostgreSQL) ทีมพัฒนารันทีละข้อด้วย db-cli
-- ผลมี VN หรือเลขที่ลูกหนี้ ห้ามส่งออกนอกทีม
-- (2)–(8) อ่านสมุดทั้งตารางหรือเกือบทั้งหมด ให้รัน EXPLAIN ก่อนทุกครั้ง ถ้า plan เปลี่ยนมากให้หยุดและถามทีมพัฒนา ฐานจริงไม่มี statement_timeout คำสั่งจึงรันต่อได้แม้ปิดโปรแกรมฝั่งผู้รันแล้ว
-- ห้ามรันใกล้เวลาสำรองข้อมูล 00:30 น. หรือรอบดึงยอด 01:00 น.
-- ไม่มีข้อใดแทนการเทียบทุกใบกับ HIS ก่อนตัด .216 หรือเหมาจ่าย .201 ยอดรวมต่อ VN ตรงกันไม่ได้แปลว่าแยกถูก
-- ถ้าพบแถว ให้ทำตามข้อนั้น ห้ามเพิ่มเงิน ปรับหนี้ หรือยืนยันเอกสารซ้ำก่อนตรวจ

-- (1) เงิน อปท. ที่รับแล้ว แต่ REP ไม่เหลือบรรทัดและไม่มีการตัดหนี้ของตัวเอง
-- รันเมื่อ: ก่อนตัดหนี้ครั้งแรก หลังนำเข้า REP อปท. ทุกครั้ง และก่อนปิดงวดหรือส่งออก GL ทุกครั้ง
-- พบแถว: หยุดตัดหนี้ ลงรับ และส่งออก REP นั้น แล้วถามทีมพัฒนา
-- ข้อนี้ไม่พบ REP ที่เสียไปแค่บางบรรทัด ต้องดูสถานะ "มีบรรทัดลงสมุดด้วย REP อื่น" (moved) และ "ยอดไม่ตรง" ในหน้าตัดลูกหนี้ด้วย
SELECT t.id, t.ref_doc_no, t.receipt_date, t.amount
FROM ar_transfer t JOIN ar_account a ON a.code = t.account_code AND a.settles_by_stm
WHERE t.source = 'smt' AND t.cancelled_at IS NULL AND t.receipt_date IS NOT NULL
  AND split_part(t.smt_key, '|', 1) = 'LGO'
  AND NOT EXISTS (SELECT 1 FROM rep_row r WHERE r.rep_no = t.ref_doc_no AND r.scheme = 'LGO')
  AND NOT EXISTS (SELECT 1 FROM ar_settle_batch b JOIN ar_ledger l ON l.settle_batch_id = b.id AND l.kind = 'settle'
                  WHERE b.rep_no = t.ref_doc_no AND b.rep_scheme = 'LGO');

-- (2) ตัดหนี้แล้ว แต่ไม่มียอดที่ควรได้ (level = ref หรือ family คือหนี้หลักรวมหนี้ย่อย) และ ref ที่ตัดแล้วซึ่งคงเหลือติดลบ (level = ref)
-- รันเมื่อ: ก่อน release ก่อนตัดหนี้ครั้งแรก และก่อนปิดงวดทุกครั้ง
-- พบแถว: หยุดและให้การเงินตรวจ อาจเป็นความเสียหายก่อนแก้ R1 (ระบบติ๊กปิดยอดของใบที่ถูกยกเลิกให้)
--   แต่การปรับด้วยมือ หรือหนี้ที่ย้ายยอดไป ref อื่น ก็ดูเหมือนกัน ห้ามยืนยันเอกสารซ้ำหรือปรับหนี้ก่อนตรวจ
-- ref ที่คงเหลือติดลบอาจเป็นรับเกินจริงที่ยังไม่ปิด ไม่ได้ผิดเสมอ แต่ต้องอยู่ในรายชื่อที่การเงินตัดสินแล้ว
-- ข้อนี้ยังไม่ได้พิสูจน์ว่าพบครบทุกราย ห้ามใช้ข้อนี้อย่างเดียว ต้องใช้คู่กับรายชื่อของผู้รับผิดชอบ
-- แยกยอดติดลบที่รอคำตัดสินของการเงินกับยอด 0 ที่อาจปิดผิด แล้วเทียบแต่ละรายการกับครั้งก่อน (เก็บเองนอกระบบ ในที่ที่จำกัดสิทธิ์)
--   รายที่ยังไม่มีคำตัดสิน = ปิดงวดไม่ได้
WITH r AS (
  SELECT s.patient_type, s.source, s.ref, split_part(s.ref, ':', 1) AS fam, b.settled, b.owed, b.balance, b.last_entry
  FROM ar_ledger s
  CROSS JOIN LATERAL (SELECT COALESCE(bool_or(x.source <> s.source AND x.kind IN ('settle', 'diff')), false) AS settled,
      COALESCE(SUM(x.amount) FILTER (WHERE x.source = s.source OR x.kind NOT IN ('settle', 'diff')), 0) AS owed,
      SUM(x.amount) AS balance, max(x.entry_date) AS last_entry
    FROM ar_ledger x WHERE x.patient_type = s.patient_type AND x.ref = s.ref AND x.source IN (s.source, 'stm', 'manual', 'fwf', 'capitation', 'arrears')) b
  WHERE s.kind = 'set' AND s.source IN ('rcpt_debt', 'ipt')),
f AS (SELECT patient_type, source, fam, bool_or(settled) AS any_settled, sum(owed) AS owed, sum(balance) AS balance, max(last_entry) AS last_entry
  FROM r GROUP BY 1, 2, 3)
SELECT 'ref' AS level, patient_type, source, ref AS key, owed, balance, last_entry FROM r WHERE settled AND (COALESCE(owed, 0) <= 0 OR balance < 0)
UNION ALL
SELECT 'family', patient_type, source, fam, owed, balance, last_entry FROM f WHERE any_settled AND COALESCE(owed, 0) <= 0
ORDER BY 1, 2, 3, 7 DESC, 4;

-- (3) VN ที่มีหนี้ :CR ยอดบวกเกินหนึ่งใบ
-- รันเมื่อ: หลังสร้างสมุดใหม่ และก่อน release หรือตัด UC OP .216 ทุกครั้ง
-- พบแถว: หยุดทั้งเอกสารที่มี VN นั้น (เลือกตัดบาง VN ไม่ได้) แล้วเทียบทุกใบของ VN กับ HIS ก่อน ไม่ได้แปลว่าผิดเสมอ
--   เพราะเมื่อใบแรกรับ CR เต็มแล้ว ส่วนที่เหลือจะไปใบถัดไป
-- ไม่พบการแยกผิดแบบอื่น หลังสร้างสมุดใหม่จึงยังต้องเทียบทุก VN ที่มี CR และมีหลายใบกับ HIS
SELECT vn, count(*) AS cr_refs, SUM(bal) AS cr_total
FROM (SELECT ref, max(vn) AS vn, SUM(amount) FILTER (WHERE source = 'rcpt_debt' AND kind <> 'diff') AS bal
      FROM ar_ledger WHERE patient_type = 'OP' AND ref LIKE '%:CR' GROUP BY ref) x
WHERE bal > 0 GROUP BY vn HAVING count(*) > 1;

-- (4) ครอบครัวหนี้ที่ตัดแล้วและมีแถวที่ไม่มีบัญชี
-- รันเมื่อ: ก่อนตัดหนี้ครั้งแรก หลังคำนวณบัญชีใหม่ทุกครั้ง และก่อนปิดงวดทุกครั้ง
-- พบแถว: ให้การเงินตรวจครอบครัวนั้น ห้ามเติมบัญชีและห้ามปิดงวด การคำนวณบัญชีใหม่ไม่เติมบัญชีให้
SELECT patient_type, split_part(ref, ':', 1) AS family,
       count(*) FILTER (WHERE account_code IS NULL) AS rows_without_account,
       max(entry_date) AS last_entry
FROM ar_ledger
GROUP BY 1, 2
HAVING bool_or(account_code IS NULL)
   AND bool_or(kind IN ('settle', 'diff') AND source <> CASE patient_type WHEN 'OP' THEN 'rcpt_debt' ELSE 'ipt' END)
ORDER BY 1, 2;

-- (5) หนี้ .201 ที่ยังมียอดทุกใบ ใน VN ที่มีครอบครัว OP ใดก็ตามที่ตัดหรือปรับด้วยมือแล้ว (touched)
-- รันเมื่อ: ก่อนตัดเหมาจ่าย .201 ทุกครั้ง หลัง backfill ทุกเดือนที่ยังเปิดในช่วงที่จะตัด
-- ก่อนรัน: แทน $1 ด้วยวันแรกของปีงบ และ $2 ด้วยวันสุดท้ายของเดือนที่จะตัด ใส่วันที่ใน '...'
-- พบแถวไม่ได้แปลว่าแยกผิด และไม่พบแถวไม่ได้แปลว่าตัดได้ ยังต้องตรวจหนี้ .201 ที่มียอดทุกรายและครอบครัว touched ทุกราย
--   own_touched = 'no' คือครอบครัวอื่นใน VN เดียวกันตัดหรือปรับด้วยมือแล้ว
-- VN ที่พบ: เทียบทุกใบของ VN กับ HIS รวมใบที่คงเหลือ 0 ไม่ใช่เฉพาะแถวที่พบ ห้ามยืนยัน .201 จนกว่าจะตรวจครบทุก VN
-- ครอบครัว touched ที่แถวตั้งหนี้ไม่มี VN เชื่อมกับใบอื่นไม่ได้ ข้อนี้จึงหาไม่พบ ต้องตรวจว่ามีหรือไม่อีกครั้งหลังสร้างสมุดใหม่
-- ใบที่ HIS ไม่ส่งแล้วจะไม่พบในข้อนี้ จนกว่าใบนั้นจะถูกปรับหรือตัด
-- เหตุที่ต้องดู EXPLAIN: query ค้น index ราวหนึ่งครั้งต่อ VN ที่ touched ยิ่ง VN ที่ touched มาก plan อาจเปลี่ยน
WITH fam AS (
  SELECT split_part(ref, ':', 1) AS family,
         bool_or(source <> 'rcpt_debt') AS touched,
         bool_or(source <> 'rcpt_debt' AND kind IN ('settle', 'diff')) AS settled,
         COALESCE(sum(amount) FILTER (WHERE ref LIKE '%:CR'), 0) AS cr_balance
  FROM ar_ledger WHERE patient_type = 'OP' GROUP BY 1
),
fam_vn AS (
  SELECT DISTINCT vn, split_part(ref, ':', 1) AS family
  FROM ar_ledger WHERE patient_type = 'OP' AND kind = 'set' AND source = 'rcpt_debt' AND vn IS NOT NULL
),
visit AS (
  SELECT v.vn, count(*) AS debts
  FROM fam_vn v JOIN fam f ON f.family = v.family
  GROUP BY v.vn HAVING bool_or(f.touched)
),
bal AS (
  SELECT ref, SUM(amount) AS balance FROM ar_ledger
  WHERE patient_type = 'OP' AND source IN ('rcpt_debt', 'stm', 'manual', 'fwf', 'capitation') GROUP BY ref
)
SELECT s.ref, s.vn, s.ref_date::text AS ref_date, b.balance, f.cr_balance,
       CASE WHEN f.touched THEN 'yes' ELSE 'no' END AS own_touched,
       CASE WHEN f.settled THEN 'yes' ELSE 'no' END AS own_settled,
       v.debts - 1 AS other_op_debts
FROM ar_ledger s
JOIN visit v ON v.vn = s.vn
JOIN bal b ON b.ref = s.ref
JOIN fam f ON f.family = split_part(s.ref, ':', 1)
WHERE s.patient_type = 'OP' AND s.kind = 'set' AND s.source = 'rcpt_debt'
  AND s.account_code = '1102050101.201'
  AND s.ref_date BETWEEN $1::date AND $2::date
  AND b.balance > 0
ORDER BY s.ref_date, s.ref;

-- (6) โครงสร้างสมุด: ทุก ref มีแถว set หนึ่งแถว source ตรงประเภท ครอบครัวมีหนี้หลัก
--   OP: แถว set ทุก ref ของครอบครัวมี VN 12 หลักเดียวกัน ; IP: แถว set มี an เท่าหนี้หลัก
-- รันเมื่อ: หลังสร้างสมุดใหม่ ก่อนตัดหนี้ครั้งแรก และหลัง migration หรือ SQL ใดๆ ที่เปลี่ยน ar_ledger
-- ต้องได้ 0 แถว พบแถว: ห้ามตัดหนี้ แล้วให้ทีมพัฒนาตรวจครอบครัวนั้น
-- ข้อนี้หาหนี้ที่ HIS ย้ายไป VN อื่นไม่พบ จึงต้องเทียบ debt_id กับ VN กับ HIS ก่อนตัดเอกสาร OP ทุกครั้ง
-- ค้างชำระของผู้ป่วย (source arrears, ref PA-…) ไม่ใช่ครอบครัวหนี้ rcpt_debt/ipt จึงไม่ตรวจในข้อนี้
WITH r AS (
  SELECT patient_type, ref, split_part(ref, ':', 1) AS fam,
         count(*) FILTER (WHERE kind = 'set') AS sets,
         bool_or(kind = 'set' AND source <> CASE patient_type WHEN 'OP' THEN 'rcpt_debt' ELSE 'ipt' END) AS wrong_source,
         min(vn) FILTER (WHERE kind = 'set') AS vn_min, max(vn) FILTER (WHERE kind = 'set') AS vn_max,
         bool_or(kind = 'set' AND (vn IS NULL OR vn !~ '^[0-9]{12}$')) AS vn_bad,
         bool_or(kind = 'set' AND an IS DISTINCT FROM split_part(ref, ':', 1)) AS an_bad
  FROM ar_ledger WHERE source <> 'arrears' GROUP BY 1, 2)
SELECT patient_type, fam FROM r GROUP BY 1, 2
HAVING bool_or(sets <> 1) OR bool_or(wrong_source) OR NOT bool_or(ref = fam)
    OR (patient_type = 'OP' AND (bool_or(vn_min <> vn_max) OR count(DISTINCT vn_min) <> 1 OR bool_or(vn_bad)))
    OR (patient_type = 'IP' AND bool_or(an_bad));

-- (7) ร่องรอยของค่าเริ่มต้นปิดส่วนต่างแบบเดิม: ชุดตัดหนี้ STM ที่ลง diff ทั้งบวกและลบในรายเดียวกัน
-- รันเมื่อ: ก่อน release และก่อนตัดหนี้ครั้งแรก
-- พบแถว: ห้ามยืนยันเอกสารนั้นซ้ำ ให้การเงินตรวจรายนั้น ; ผู้ป่วยในอาจเกิดจากผู้ใช้ติ๊กปิดเองก็ได้ ไม่ได้ผิดเสมอ
SELECT settle_batch_id, patient_type, COALESCE(vn, an) AS case_no,
       SUM(amount) FILTER (WHERE amount > 0) AS diff_plus, SUM(amount) FILTER (WHERE amount < 0) AS diff_minus
FROM ar_ledger WHERE source = 'stm' AND kind = 'diff'
GROUP BY 1, 2, 3 HAVING bool_or(amount > 0) AND bool_or(amount < 0);

-- (8) แถวตัดหนี้ด้วย STM ที่บัญชีไม่ใช่ของสิทธิของไฟล์ STM (บัญชีต่อสิทธิตรงกับ STM_ACCOUNTS ใน src/app/api/fund/ar-settle/settle.ts แก้ที่นั่นต้องแก้ที่นี่ด้วย)
-- ก่อน 3 ธ.ค. 2569 การตัดด้วย STM ไม่ดูสิทธิของไฟล์ ไฟล์ OFC จึงอาจตัดหนี้ UC (.202 ฯลฯ) ของ VN/AN เดียวกัน ; รถไฟตัดได้เฉพาะหนี้ hipdata SRT ใน .108/.109
-- รันเมื่อ: ก่อน release ก่อนตัดหนี้ครั้งแรก และก่อนปิดงวดทุกครั้ง
-- พบแถว: หยุดและให้การเงินตรวจรายนั้น ห้ามยืนยันเอกสารนั้นซ้ำหรือปรับหนี้ก่อนตรวจ
SELECT l.id, l.settle_batch_id, l.patient_type, l.ref, l.kind, l.account_code, l.hipdata_code, f.scheme, f.doc_no, l.amount
FROM ar_ledger l JOIN stm_row r ON r.id = l.stm_row_id JOIN stm_file f ON f.id = r.stm_file_id
WHERE l.source = 'stm' AND NOT COALESCE(CASE f.scheme
    WHEN 'UCS' THEN l.account_code <> ALL (ARRAY['1102050101.401', '1102050101.402', '1102050102.803', '1102050102.804', '1102050102.110', '1102050102.111',
                                                  '1102050102.108', '1102050102.109', '1102050102.801', '1102050102.802'])
    WHEN 'OFC' THEN l.account_code IN ('1102050101.401', '1102050101.402')
    WHEN 'BKK' THEN l.account_code IN ('1102050102.803', '1102050102.804')
    WHEN 'BMT' THEN l.account_code IN ('1102050102.110', '1102050102.111')
    WHEN 'SRT' THEN l.account_code IN ('1102050102.108', '1102050102.109') AND l.hipdata_code = 'SRT'
  END, false)
ORDER BY f.doc_no, l.ref, l.kind;

-- (9) ไฟล์ STM แบบ OFC (csmbs) ที่สิทธิไม่ตรงกับเลขท้ายเลขที่เอกสาร (หลักแรก 0 OFC, 1 กทม., 2 ขสมก., 3 รถไฟ ; docScheme ใน stm-import/stm.ts) หรือ REP ในไฟล์
-- รันเมื่อ: หลังนำเข้า STM แบบ OFC และก่อนตัดหนี้ด้วยไฟล์เหล่านั้น ; หลัง migration 202612031330 ต้องได้ 0 แถว
-- พบแถว: ห้ามตัดหนี้ด้วยไฟล์นั้น แจ้งทีมพัฒนา (ไฟล์ที่นำเข้าก่อน 3 ธ.ค. 2569 โดยไม่มี REP ถูกเดาเป็น OFC)
WITH f AS (
  SELECT f.id, f.doc_no, f.scheme,
    CASE substring(f.doc_no from '^\d{5}_(?:OP|IP)\d{6}_(\d)\d$') WHEN '0' THEN 'OFC' WHEN '1' THEN 'BKK' WHEN '2' THEN 'BMT' WHEN '3' THEN 'SRT' END AS doc_scheme,
    (SELECT array_agg(DISTINCT r.scheme ORDER BY r.scheme) FROM stm_summary s JOIN rep_row r ON r.rep_no = s.rep_no AND r.scheme <> 'UCS'
     WHERE s.stm_file_id = f.id) AS rep_schemes
  FROM stm_file f WHERE f.layout = 'csmbs')
SELECT id, doc_no, scheme, doc_scheme, rep_schemes FROM f
WHERE (doc_scheme IS NOT NULL AND doc_scheme <> scheme) OR (rep_schemes IS NOT NULL AND rep_schemes <> ARRAY[scheme])
ORDER BY doc_no;
