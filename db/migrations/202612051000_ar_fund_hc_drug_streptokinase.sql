-- HC_DRUG: เพิ่ม 1580002 Streptokinase inj. กลับเข้ามา เพราะงานประกันยืนยัน 5 ธ.ค. 2569 ว่าเบิกได้แบบเดียวกับ clopidogrel
-- ไม่เพิ่ม rep_sub_funds: ยังไม่มี REP ของ visit ผู้ป่วยนอกที่ใช้ยานี้ให้ดูชื่อ sub fund (ใช้ผู้ป่วยนอกล่าสุด พ.ย. 2566, ปีงบ 2569 = 0 visit)
--   ถ้ามีรายใหม่แล้ว /admin/ar-funds ขึ้น "REP ไม่จ่าย" ให้ดู sub_fund ของแถว REP นั้นแล้วเพิ่มด้วย migration ใหม่
UPDATE ar_fund_rule SET icodes = array_append(icodes, '1580002'), updated_by = 'migration', updated_at = now()
WHERE code = 'HC_DRUG' AND NOT ('1580002' = ANY (icodes));
