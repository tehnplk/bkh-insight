-- หน่วยงานจ่ายหนี้เรียกเก็บ (สิทธิ 16) แต่ลงเป็นยกเลิกหนี้ (การเงิน 24 ธ.ค. 2569): กลับรายการแถวยกเลิก แล้วลงรับชำระตามใบเสร็จวันที่ 15 ธ.ค. 2569
--   ใบลูกหนี้ 690002 (ใบเสร็จ 423/80) 1,561.00 บาท และ 690004 (ใบเสร็จ 423/81) 1,518.00 บาท ; เหมือนที่ planAgencyPaid ใน ar-sync/ledger.ts ลงเอง
--   เพิ่มแถวเท่านั้น ; ทำเฉพาะหนี้ที่มีแค่แถวตั้งหนี้กับแถวยกเลิกตรงตามนี้ และใบเสร็จยังไม่ถูกใช้ ไม่ตรง (รวมฐานเปล่าและรันซ้ำ) = ไม่ทำและ NOTICE
--   สองแถวลงวันเดียวกัน งวดปิดแล้ว trigger เลื่อนวันไปพร้อมกัน ยอดจึงยังสมดุล
DO $$
DECLARE
  d record;
  added int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('ar_ledger'));
  FOR d IN SELECT * FROM (VALUES
    ('690002', '690811092519', 1561.00, '423:80', DATE '2026-12-15'),
    ('690004', '690811092619', 1518.00, '423:81', DATE '2026-12-15')
  ) AS v(ref, vn, amount, rcpno, paid_on) LOOP
    IF (SELECT count(*) = 2
          AND count(*) FILTER (WHERE l.source = 'rcpt_debt' AND l.kind = 'set' AND l.ref = d.ref AND l.vn = d.vn AND l.pttype = '16'
                                 AND l.account_code = '1102050102.106' AND l.amount = d.amount) = 1
          AND count(*) FILTER (WHERE l.source = 'rcpt_debt' AND l.kind = 'cancel' AND l.ref = d.ref AND l.amount = -d.amount
                                 AND COALESCE(l.orig_entry_date, l.entry_date) = d.paid_on) = 1
        FROM ar_ledger l WHERE l.patient_type = 'OP' AND split_part(l.ref, ':', 1) = d.ref)
       AND NOT EXISTS (SELECT 1 FROM ar_ledger l WHERE l.rcpno = d.rcpno OR l.ref = 'PA-' || d.vn) THEN
      INSERT INTO ar_ledger (source, kind, ref, vn, an, patient_type, ref_date, entry_date, pttype, hipdata_code, hospmain, hospmain_chwpart, hospmain_type, account_code, amount, note, rcpno)
      SELECT x.source, x.kind, s.ref, s.vn, s.an, s.patient_type, s.ref_date, d.paid_on, s.pttype, s.hipdata_code, s.hospmain, s.hospmain_chwpart, s.hospmain_type, s.account_code, x.amount, x.note, x.rcpno
      FROM ar_ledger s
      CROSS JOIN (VALUES
        (1, 'rcpt_debt', 'reverse', d.amount, 'พบใบเสร็จของหน่วยงาน ลงเป็นรับชำระแทนยกเลิก', NULL),
        (2, 'arrears', 'settle', -d.amount, 'หน่วยงานชำระหนี้', d.rcpno)
      ) AS x(n, source, kind, amount, note, rcpno)
      WHERE s.source = 'rcpt_debt' AND s.kind = 'set' AND s.ref = d.ref
      ORDER BY x.n;
      GET DIAGNOSTICS added = ROW_COUNT;
      RAISE NOTICE 'ใบลูกหนี้ %: ลง % แถว', d.ref, added;
    ELSE
      RAISE NOTICE 'ใบลูกหนี้ %: รายการในสมุดไม่ตรงตามคาด ไม่ได้แก้', d.ref;
    END IF;
  END LOOP;
END $$;
