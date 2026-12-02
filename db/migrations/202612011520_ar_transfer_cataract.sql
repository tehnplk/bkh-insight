-- เงินต้อกระจก (DMIS) และ CR ของ UC ผู้ป่วยในที่ตัดหนี้รายตัวด้วย STM ต้องลงบัญชีลูกหนี้ที่ settles_by_stm เพื่อไม่ให้เข้าสมุดรายวันสองครั้ง
--   (การเงิน 1 ธ.ค. 2569: ไม่ว่า SMT ใช้รหัสใดให้ตัดลูกหนี้ ไม่ลงรายได้ซ้ำ ; ข้ามปีงบดูวันที่ของหนี้ ไม่ใช้ปีงบใน SMT)
--   ใช้เฉพาะผู้ป่วยใน: เงิน STM ของผู้ป่วยนอกส่วนใหญ่ไม่มีหนี้ให้ตัด ถ้าย้ายไปลูกหนี้ที่สมุดข้าม เงินจะหายจากสมุด
--   บัญชีบนเงินโอนบอกแค่ว่าตัดรายตัว การแบ่งจริง .217/.202 อยู่ตอนตัดหนี้ ; กติกาเดียวกับ bookAccount/rowMapping ใน src/app/api/fund/ar-transfer/transfer.ts
--   รันซ้ำได้ (เงื่อนไขบัญชีเดิม) และฐานเปล่าไม่มีแถวให้แก้ ; ไม่แตะ ar_ledger

-- *** ต้องให้ผู้ใช้อนุมัติก่อนรัน: migration นี้แทนที่การจับคู่ที่คนตั้งไว้ 4 รายการ (ข้อ 1 ต้อกระจก 2, ข้อ 2 P&P 2) ***

-- 1) mapping ฝั่ง IP ของต้อกระจก 2 กองทุน -> .202
--     UC|4301020105.228|010406: แถวฝั่ง IP ที่ตั้งเป็น 4301020105.228 ถูกทับเป็น .202 (OP/ALL คง .228 เพราะเป็น Palliative Care)
--     UC|1102050101.222|010402 (รหัสที่ SMT ใช้ตั้งแต่งวด 6908): แถว ALL ที่ตั้งเป็น .217 ไม่ถูกทับ แต่ผู้ป่วยในใช้แถวฝั่ง IP (.202) แทน
--   แถวฝั่ง IP ที่ตั้งเป็นบัญชีอื่นหรือไม่ใช้ไว้ หรือแถว ALL ไม่ใช่ค่าที่คาด = ไม่แก้กองทุนนั้น
--   แยกเป็นฝั่ง IP ไม่แก้ ALL เพราะแถว OP และแถว IP ที่มีคำต่อท้าย (เช่น _อุทธรณ์) ต้องใช้บัญชีเดิมของ ALL
INSERT INTO ar_transfer_fund_map (fund_key, side, fund_name, smt_account_name, account_code, updated_by)
SELECT fund_key, 'IP', fund_name, smt_account_name, '1102050101.202', 'migration'
FROM ar_transfer_fund_map
WHERE side = 'ALL' AND (fund_key, account_code) IN (('UC|4301020105.228|010406', '4301020105.228'), ('UC|1102050101.222|010402', '1102050101.217'))
ON CONFLICT (fund_key, side) DO UPDATE SET account_code = EXCLUDED.account_code, updated_by = EXCLUDED.updated_by, updated_at = now()
WHERE NOT ar_transfer_fund_map.ignore AND (ar_transfer_fund_map.account_code IS NULL
  OR (ar_transfer_fund_map.fund_key, ar_transfer_fund_map.account_code) IN (('UC|4301020105.228|010406', '4301020105.228'), ('UC|1102050101.222|010402', '1102050101.217')));

-- 2) เงิน PP fee schedule ลงรายได้ 4301020105.223 ไม่ใช้ตัดลูกหนี้ (การเงิน 1 ธ.ค. 2569): แถว OP (.216) และ IP (.217) ที่คนตั้งไว้ถูกทับ
--   ALL คงรายได้ 4301020105.217 (P&P เหมาจ่ายที่ไม่มีเลขงวด) ; แถว ar_transfer ของกองทุนนี้ไม่แตะ
--   การเงินยืนยัน 1 ธ.ค. 2569: PPFS งวดปีงบ 2569 ที่รับหลัง 1 ต.ค. 2569 ลง 3102010102.201 ; รายการ P&P ที่ไม่มีเลขงวดในชุด 3384Y ยังไม่ยืนยันว่าเป็น PPFS จึงคง .201
UPDATE ar_transfer_fund_map SET account_code = '4301020105.223', updated_by = 'migration', updated_at = now()
WHERE fund_key = 'UC|4301020105.217|160301' AND NOT ignore AND (side, account_code) IN (('OP', '1102050101.216'), ('IP', '1102050101.217'));

-- 3) แถวเดิม: งวด IP เปล่าๆ ตั้งแต่ 6810 (เดือนเริ่มสมุดลูกหนี้) ที่ mapping (ฝั่ง IP ไม่ตั้ง = ALL เหมือน findMapping) เป็นบัญชีที่ตัดรายตัว
--   (ก) ต้อกระจก IP ที่ลงรายได้ .228 ไว้ ทั้งรับแล้วและรอออกใบเสร็จ  (ข) แถวที่กฎงบปีก่อนย้ายไป 3102010102.201
--   ไม่แตะ OP, แถวที่มีคำต่อท้าย และกองทุน P&P (160301)
--   ไม่แตะแถวที่การเงินแก้ ยกเลิก หรือใบเสร็จอยู่ในงวดที่ปิดแล้ว (ar_open_from() NULL = ยังไม่เคยปิดงวด)
UPDATE ar_transfer t SET account_code = a.code
FROM ar_account a
WHERE a.settles_by_stm
  AND a.code = (SELECT m.account_code FROM ar_transfer_fund_map m
    WHERE m.fund_key = t.fund_key AND (m.side = 'ALL' OR (m.side = 'IP' AND (m.account_code IS NOT NULL OR m.ignore)))
    ORDER BY m.side = 'ALL' LIMIT 1)
  AND t.source = 'smt' AND split_part(t.smt_key, '|', 1) = 'UC' AND t.cancelled_at IS NULL AND t.updated_by IS NULL
  AND t.ref_doc_no ~ '^\d{2}(0[1-9]|1[0-2])_IP_\d{2}$' AND left(t.ref_doc_no, 4) >= '6810'
  AND right(split_part(t.smt_key, '|', 5), 6) <> '160301'
  AND (t.account_code = '3102010102.201' OR (t.account_code = '4301020105.228' AND t.fund_key = 'UC|4301020105.228|010406'))
  AND (t.receipt_date < ar_open_from()) IS NOT TRUE;

-- 4) ขั้น C เงินเรียกคืนค่ารักษา UC IP (การเงิน 1 ธ.ค. 2569 ไม่เปิดหนี้): งวดอุทธรณ์ กองทุนฐาน IP ยอดติดลบ ที่ลง .202 (สมุดข้าม) หรือ 3102010102.201 ไว้
--   ปีงบของเลขงวดเท่ากับปีงบที่ลง (วันที่ใบเสร็จ ไม่มีใช้วันที่โอน) = 4301020105.231 ปีก่อน (รวมงวดก่อนเริ่มสมุด) = 3102010102.201 งวดของปีงบถัดไปไม่แตะ ; กติกาเดียวกับ isIpRecall/bookAccount
--   เงื่อนไขกันแถวที่แก้ ยกเลิก หรือใบเสร็จอยู่ในงวดที่ปิดเหมือนข้อ 3
UPDATE ar_transfer t SET account_code = x.account_code
FROM (
  SELECT r.id, CASE WHEN left(r.ref_doc_no, 4) < to_char(f.fy_start, 'YYMM') THEN '3102010102.201' ELSE '4301020105.231' END AS account_code
  FROM ar_transfer r
  CROSS JOIN LATERAL (SELECT date_trunc('year', COALESCE(r.receipt_date, r.transfer_date) + interval '3 months') - interval '3 months' + interval '543 years' AS fy_start) f
  WHERE r.source = 'smt' AND split_part(r.smt_key, '|', 1) = 'UC' AND r.cancelled_at IS NULL AND r.updated_by IS NULL
    AND right(split_part(r.smt_key, '|', 5), 6) = '010201' AND split_part(r.smt_key, '|', 6) = '1102050101.202' AND r.amount < 0
    AND r.ref_doc_no ~ '^\d{2}(0[1-9]|1[0-2])_IP_\d{2}_อุทธรณ์$' AND left(r.ref_doc_no, 4) < to_char(f.fy_start + interval '1 year', 'YYMM')
    AND r.account_code IN ('1102050101.202', '3102010102.201')
    AND (r.receipt_date < ar_open_from()) IS NOT TRUE
) x
WHERE t.id = x.id AND t.account_code <> x.account_code;
