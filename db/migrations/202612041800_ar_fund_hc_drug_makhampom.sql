-- HC_DRUG: เพิ่ม 1900611 มะขามป้อมน้ำแก้ไอ (รพ.บางกระทุ่ม) เพราะ REP จ่าย HERB_FS (Drug Catalog TTMT 9420887 สูตรตำรับที่ 2, ISED E)
-- ผู้ใช้สั่ง 4 ธ.ค. 2569: "ถ้าจ่ายต้องเอาเข้ามา"
-- 1570010 ยังไม่รวม: Drug Catalog ที่มีผลผูกกับ TTMT 9415240 (ไม่ระบุสูตรตำรับ, ISED N) REP จึงแทบไม่จ่าย ; แก้ catalog แล้วค่อยเพิ่มด้วย migration ใหม่
UPDATE ar_fund_rule SET icodes = array_append(icodes, '1900611'), updated_by = 'migration', updated_at = now()
WHERE code = 'HC_DRUG' AND NOT ('1900611' = ANY (icodes));
