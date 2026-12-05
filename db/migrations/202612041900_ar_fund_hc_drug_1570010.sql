-- HC_DRUG: เพิ่ม 1570010 มะขามป้อมน้ำแก้ไอ และ 1650071 (อภัยภูเบศร, ปิดใช้) เพราะงานประกันยืนยัน 4 ธ.ค. 2569 ว่ายาแก้ไอผสมมะขามป้อมสูตรตำรับที่ 1, 2 (H000701, 84 บาท/course) เป็น HC_DRUG
-- 1570010 ยังได้ HERB_FS น้อยเพราะ Drug Catalog ที่มีผลผูก TTMT 9415240 (ไม่ระบุสูตรตำรับ, ISED N) ห้องยาต้องแก้ catalog เป็น TTMT ของสูตร 1/2 ; ระหว่างนั้นส่วนที่ REP ไม่จ่ายลงส่วนต่าง .258
UPDATE ar_fund_rule SET icodes = icodes || ARRAY(SELECT x FROM unnest(ARRAY['1570010', '1650071']) AS x WHERE NOT (x = ANY (icodes))),
  updated_by = 'migration', updated_at = now()
WHERE code = 'HC_DRUG';
