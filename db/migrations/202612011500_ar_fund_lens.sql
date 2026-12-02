-- แยกค่าเลนส์แก้วตาเทียมของ UC IP (.202) เป็นลูกหนี้ CR 1102050101.217 (ar-sync ลงเป็นหนี้ ref "<an>:LENS", IP_CR_SPLIT.parts ใน ar-sync/ledger.ts)
--   ผู้ใช้แจ้งคำตอบการเงิน 1 ธ.ค. 2569: UC IP ค่าเลนส์ตั้ง .217 (รายได้คู่ 4301020105.245) ที่เหลืออยู่ .202 ; รายการ INST อื่นยังไม่แยก (การเงินยังไม่ให้รายการ)
--   ไม่รวมกับค่าพาหนะ ("<an>:CR", กติกา CARREF) เพราะเงิน AE ต้องไม่ตัดเลนส์ และเลนส์ที่ REP ไม่จ่ายค้างไว้รออุทธรณ์
--   icodes = 3002187 (foldable), 3002188 (rigid) ห้ามซ้ำกับ CARREF ; {UCS} ครอบคลุมหนี้ .202 ทั้งหมดในสมุด (ตรวจกับฐานจริง 1 ธ.ค. 2569)
--   account_op ว่าง = ใช้เฉพาะผู้ป่วยใน (ruleSide) ไม่กระทบการแยก CR ของ OP (.216) ; กติกา INST ยังนับเลนส์อยู่เพื่อแสดงกองทุนย่อย แต่ ar-sync ไม่ใช้แยก IP
--   rep_keys = คอลัมน์ REP IP ที่จ่ายเลนส์ (ต้อกระจก = CATINST, DRG ตาอื่น = INST)
--   รันแล้ว ar-sync รอบถัดไปแยกหนี้ .202 ของ 120 วันล่าสุดที่ยังไม่มีแถวจาก source อื่นทันที ลงวันจำหน่าย
INSERT INTO ar_fund_rule (code, name, hipdata_codes, icodes, rep_keys, account_op, account_ip, match_mode, updated_by) VALUES (
  'LENS', 'เลนส์แก้วตาเทียม (CR)', '{UCS}',
  '{3002187,3002188}',
  '{"โรคเฉพาะ (DMIS) / CATINST","อวัยวะเทียม/อุปกรณ์บำบัดรักษา (INST) / INST"}',
  NULL, '1102050101.217', 'items', 'migration')
ON CONFLICT (code) DO NOTHING;
