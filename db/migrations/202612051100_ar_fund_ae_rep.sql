-- AE/AE_DRUG (OPAE) ของลูกหนี้ UC OP ใน CUP: การเงิน 4 ธ.ค. 2569 ข้อ 4 แบบ ก. ย้ายจาก .201 ไป .216 (หนี้ "<debt_id>:CR") หลังนำเข้า REP
--   ยอด = REP ล่าสุดของ VN จ่าย rep_keys (repOnlyCents) ไม่ใช่รายการใน HOSxP เพราะแยกตอนตั้งหนี้ไม่ได้ ; ar-sync ใช้ CR_SPLIT.rep (AE, AE_DRUG) ในโค้ด
--   จึงไม่ต้องมีเงื่อนไข HOSxP (ruleReady = false: /admin/ar-funds เทียบฝั่ง REP อย่างเดียว คอลัมน์กองทุนย่อยของ /opd/admissions ไม่แสดง)
--   AE_DRUG: คอลัมน์ DRUG ของ REP ปนกองทุน จึงนับเฉพาะแถวที่ sub_fund เป็นยา OPAE และไม่มี sub_fund ของ HC_DRUG (แยกยอดไม่ได้ = ไม่ย้าย)
INSERT INTO ar_fund_rule (code, name, rep_keys, rep_sub_funds, account_op, account_ip, updated_by) VALUES
  ('AE', 'อุบัติเหตุฉุกเฉิน (AE)', '{"อุบัติเหตุฉุกเฉิน (AE) / OPAE (1.1*4*5)","อุบัติเหตุฉุกเฉิน (AE) / CARAE"}', '{}', '1102050101.216', NULL, 'migration'),
  ('AE_DRUG', 'ยาอุบัติเหตุฉุกเฉิน (AE_DRUG)', '{DRUG}', '{OPAE-DRUG,OPAE-DRUG_85,OPAE-DRUG-COVID-PAN}', '1102050101.216', NULL, 'migration')
ON CONFLICT (code) DO UPDATE SET rep_keys = EXCLUDED.rep_keys, rep_sub_funds = EXCLUDED.rep_sub_funds,
  account_op = EXCLUDED.account_op, account_ip = NULL, updated_by = 'migration', updated_at = now();
