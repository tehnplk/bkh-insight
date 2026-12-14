// SQL รายวันของ /opd/wait-board ไม่มี server-only เพราะหน้า import ไปแสดงในปุ่ม "ดู SQL" (ข้อความเดียวกับที่ route รัน) ; param เดียว = วันที่ ISO
// นิยามเวลา (ws, wd, wdr, rx_finish) ต้องตรงกับ MONTH_SQL ใน ../overview/sql.ts (test ตรวจ) ต่างสองข้อ:
// - ส่งยาถึงบ้าน (prscrpt_delivery) นับรอยา 0 นาทีตามสเปกจังหวัด
// - ER ไม่บันทึก OPD-SCREEN จึงใช้เวลาเริ่ม OPD-ER (มีตั้งแต่ 9 ธ.ค. 2569 ก่อนนั้นใช้ triage_datetime) เป็นทั้งเริ่มและจบคัดกรอง เพราะ OPD-ER มักจบหลังแพทย์เริ่มตรวจ
// กลุ่ม A/W, 1-4 ตามสเปกจังหวัด: A = ovstist 02 (มาตามนัด), ก่อน/หลัง 12:00 จาก vsttime, 3-4 = มี lab_head หรือ xray_report
export const DAY_SQL = `WITH d AS (SELECT CAST(? AS DATE) AS vd)
SELECT x.opd_code, COALESCE(sp.name, '') AS opd_name, x.grp,
  COUNT(*) AS patient_count,
  COUNT(IF(x.ws BETWEEN 0 AND 28800, 1, NULL)) AS ws_n,
  COALESCE(SUM(IF(x.ws BETWEEN 0 AND 28800, x.ws, NULL)), 0) AS ws_sum,
  COUNT(IF(x.wd BETWEEN 0 AND 28800, 1, NULL)) AS wd_n,
  COALESCE(SUM(IF(x.wd BETWEEN 0 AND 28800, x.wd, NULL)), 0) AS wd_sum,
  COUNT(IF(x.wdr BETWEEN 0 AND 28800, 1, NULL)) AS wdr_n,
  COALESCE(SUM(IF(x.wdr BETWEEN 0 AND 28800, x.wdr, NULL)), 0) AS wdr_sum
FROM (
  SELECT y.opd_code, y.grp,
    TIMESTAMPDIFF(SECOND, y.reg_end, y.scr_beg) AS ws,
    TIMESTAMPDIFF(SECOND, y.scr_end1, y.doc_beg) AS wd,
    IF(y.delivery = 1, 0, TIMESTAMPDIFF(SECOND, (SELECT MAX(t5.service_end_datetime) FROM ovst_service_time t5 WHERE t5.vn = y.vn AND t5.ovst_service_time_type_code = 'OPD-DOCTOR' AND t5.service_end_datetime <= y.rx_finish), y.rx_finish)) AS wdr
  FROM (
    SELECT o.vn, COALESCE(o.spclty, '') AS opd_code,
      CONCAT(IF(o.ovstist = '02', 'A', 'W'),
        IF(o.vsttime < '12:00:00', 1, 2) + IF(EXISTS (SELECT 1 FROM lab_head lh WHERE lh.vn = o.vn) OR EXISTS (SELECT 1 FROM xray_report xz WHERE xz.vn = o.vn), 2, 0)) AS grp,
      IF(EXISTS (SELECT 1 FROM prscrpt_delivery pd WHERE pd.vn = o.vn), 1, 0) AS delivery,
      s.reg_end, COALESCE(s.scr_beg0, s.er_beg, er.triage_datetime) AS scr_beg, COALESCE(s.scr_end0, s.er_beg, er.triage_datetime) AS scr_end1, s.doc_beg,
      IF(o.ovstost = '99' AND EXISTS (SELECT 1 FROM opitemrece i FORCE INDEX (ix_vn) WHERE i.vn = o.vn AND i.icode LIKE '1%'), r.rx_last, s.doc_end1) AS rx_finish
    FROM ovst o
    JOIN d ON o.vstdate = d.vd
    LEFT JOIN er_regist er ON er.vn = o.vn
    LEFT JOIN (
      SELECT t.vn,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-NEW-VISIT', t.service_end_datetime, NULL)) AS reg_end,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-SCREEN', t.service_begin_datetime, NULL)) AS scr_beg0,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-SCREEN', t.service_end_datetime, NULL)) AS scr_end0,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-ER', t.service_begin_datetime, NULL)) AS er_beg,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', t.service_begin_datetime, NULL)) AS doc_beg,
        MIN(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', t.service_end_datetime, NULL)) AS doc_end1
      FROM ovst_service_time t JOIN ovst o1 ON o1.vn = t.vn JOIN d d1 ON o1.vstdate = d1.vd
      WHERE o1.an IS NULL
      GROUP BY t.vn
    ) s ON s.vn = o.vn
    LEFT JOIN (
      SELECT q.vn, MAX(q.rx_dispenser_datetime) AS rx_last
      FROM rx_dispenser_detail q JOIN ovst o4 ON o4.vn = q.vn JOIN d d4 ON o4.vstdate = d4.vd
      WHERE o4.an IS NULL
      GROUP BY q.vn
    ) r ON r.vn = o.vn
    WHERE o.an IS NULL
  ) y
) x
LEFT JOIN spclty sp ON sp.spclty = x.opd_code
GROUP BY x.opd_code, sp.name, x.grp
ORDER BY x.opd_code, x.grp`;
