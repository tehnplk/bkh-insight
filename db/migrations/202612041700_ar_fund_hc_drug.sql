-- HC_DRUG: การเงินและงานประกัน 4 ธ.ค. 2569 แยกยา HC_DRUG ออกจากลูกหนี้ UC OP ใน CUP (.201) ไป .216 ตอนตั้งหนี้ตามราคา HOSxP (ส่วนต่างลง .258/.260)
--   ar-sync รวมทุกกติกาที่ account_op = .216 เข้าหนี้ "<debt_id>:CR" (loadCr) จึงเปลี่ยนกติกา HC เดิม (1460542, 1580002) เป็น HC_DRUG
--   icodes = clopidogrel 1460542 + ยาสมุนไพรใน HOSxP (ทุกสถานะ) ที่อยู่ในรายการ HERB_FS 32 กลุ่ม 47 รายการ (แนวทาง สปสช. ปีงบ 2569 หน้า 294–296, H000101–H003201)
--     ไม่รวม: 1580002 Streptokinase (ไม่ใช่ HC_DRUG), ยาแก้ไอมะขามป้อม 1570010/1900611/1650071 (ผู้ใช้เลือก: REP ไม่จ่าย), ยาสมุนไพรนอก 32 กลุ่ม (HERB_GB)
--     ยาใหม่ใน HOSxP ที่อยู่ใน 32 กลุ่มต้องเพิ่ม icode เอง ; icode ไม่ซ้ำกับ INST/CARREF/LENS (กติกาเหล่านั้นเป็น nondrugitems)
--   rep_sub_funds: REP ผู้ป่วยนอกจ่ายยาเหล่านี้ในคอลัมน์ DRUG ซึ่งปน AE_DRUG/opioid/walk-in จึงนับว่าจ่ายเฉพาะแถวที่ sub_fund มี HERB_FS หรือ CLOPIDOGREL_DRUG(-D1)
ALTER TABLE ar_fund_rule ADD COLUMN rep_sub_funds text[] NOT NULL DEFAULT '{}';

UPDATE ar_fund_rule SET code = 'HC_DRUG' WHERE code = 'HC';
-- ฐานที่ลบกติกา HC ไปแล้ว (ฐานเปล่ามี HC จาก 202611141000 เสมอ)
INSERT INTO ar_fund_rule (code, name) VALUES ('HC_DRUG', 'HC_DRUG') ON CONFLICT (code) DO NOTHING;

UPDATE ar_fund_rule SET name = 'ยาสมุนไพร/Clopidogrel (HC_DRUG)', hipdata_codes = '{UCS}', pttypes = '{}', match_mode = 'items',
  incomes = '{}', icd10 = '{}', adp_types = '{}', exclude_icodes = '{}', required_icodes = '{}',
  icodes = '{1460542,1470519,1900259,1900610,1510079,1560003,1900267,1570005,1650057,1650051,1900273,1650020,1650005,1640014,1650012,1900253,1480803,1460291,1460292,1900255,1470011,1900252,1900156,1510011,1900257,1900264,1630011,1900260,1630021,1650063,1900256,1470505,1510082,1900613,1650041,1640017,1640019,1650069,1640021,1900609,1630017,1650073}',
  rep_keys = '{DRUG}', rep_sub_funds = '{HERB_FS,CLOPIDOGREL_DRUG,CLOPIDOGREL_DRUG-D1}',
  account_op = '1102050101.216', account_ip = NULL, updated_by = 'migration', updated_at = now()
WHERE code = 'HC_DRUG';
