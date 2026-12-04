// SQL ของไฟล์ส่งเบิก สกส. ประกันสังคม (SSOP ผู้ป่วยนอก / AIPN ผู้ป่วยใน) จาก HOSxP (his อ่านอย่างเดียว) รวมไว้ที่เดียว
// SQL ของ his ผ่าน prove-query แล้ว (3 ธ.ค. 2569) เปลี่ยน logic ต้อง prove ใหม่ ; ห้ามมี ? นอกจาก parameter
// opitemrece เป็น MyISAM: อ่านตาม key เท่านั้น (VN ด้วย ix_vn, AN ด้วย ix_an) ชุดละไม่เกิน CHUNK ค่า ส่ง VN/AN เป็นสตริงเสมอ
// สิทธิประกันสังคมแปลงเป็น pttype IN (...) ในโค้ดก่อน (SS_PTTYPES_SQL) ไม่ JOIN pttype เพื่อกรองตอนอ่าน opitemrece
import { ITEM_LINE, ITEM_RATE } from "../files/sql";

/** ค่าต่อ IN (...) ของรายการ/วินิจฉัย */
export const CHUNK = 1000;
const list = (col: string, n: number) => `${col} IN (${Array(n).fill("?").join(", ")})`;

/** [] → pttype ของประกันสังคม (SSS = 80, SSI ทุพพลภาพ = 86 ใน PayPlan) ; pttype ไม่กี่ร้อยแถว */
export const SS_PTTYPES_SQL = "SELECT pttype, hipdata_code FROM pttype WHERE hipdata_code IN ('SSS', 'SSI')";
/** [] → รหัสและชื่อหน่วยบริการ (HCODE/HNAME ของหัวไฟล์ และ authorID ของ AIPN) */
export const HOSPITAL_SQL = "SELECT hospitalcode, hospitalname FROM opdconfig LIMIT 1";

// ---- SSOP ----

/**
 * [start, end, ...pttype] → visit ประกันสังคมที่ไม่ admit ตามวันรับบริการ (ovst ix_vstdate) หนึ่งแถวต่อ VN
 * ovst/vn_stat/patient/visit_pttype/doctor/spclty ตาม PK ; ประเภทมา/กลับใช้ EXISTS (ไม่ JOIN referout/oapp ที่ทำแถวซ้ำ) ความหมายเดียวกับแฟ้ม OPD ของ FDH
 * license = เลขใบประกอบของแพทย์ visit (ovst.doctor) แล้วแพทย์ผู้วินิจฉัย (vn_stat.dx_doctor) ; end_dt = เวลาจบบริการล่าสุด (ovst_service_time ตาม ix_vn ; ptdepart เลิกใช้แล้ว ไม่มีแถวตั้งแต่ ก.พ. 2568)
 */
export const SSOP_VISITS_SQL = (nPttype: number) => `SELECT v.vn, v.hn, DATE_FORMAT(v.vstdate, '%Y-%m-%d') AS vstdate, DATE_FORMAT(v.vsttime, '%H:%i:%s') AS vsttime,
  v.pttype, t.hipdata_code AS inscl, pt.cid, CONCAT(COALESCE(pt.pname, ''), COALESCE(pt.fname, ''), ' ', COALESCE(pt.lname, '')) AS name,
  COALESCE(NULLIF(TRIM(vp.hospmain), ''), NULLIF(TRIM(vs.hospmain), '')) AS hmain, ROUND(COALESCE(vs.income, 0), 2) AS income,
  COALESCE(NULLIF(TRIM(d.licenseno), ''), (SELECT NULLIF(TRIM(d2.licenseno), '') FROM doctor d2 WHERE d2.code = vs.dx_doctor)) AS license,
  sp.nhso_code AS clinic,
  (SELECT DATE_FORMAT(MAX(st.service_end_datetime), '%Y-%m-%dT%H:%i:%s') FROM ovst_service_time st WHERE st.vn = v.vn) AS end_dt,
  CASE WHEN EXISTS (SELECT 1 FROM referin r WHERE r.vn = v.vn) THEN '3'
       WHEN EXISTS (SELECT 1 FROM oapp oa WHERE oa.hn = v.hn AND oa.nextdate = v.vstdate) THEN '2' ELSE '1' END AS typein,
  COALESCE(NULLIF(ost.export_code, '1'), CASE WHEN EXISTS (SELECT 1 FROM referout r WHERE r.vn = v.vn) THEN '3' END, '1') AS typeout
FROM ovst v
INNER JOIN vn_stat vs ON vs.vn = v.vn
INNER JOIN patient pt ON pt.hn = v.hn
LEFT JOIN pttype t ON t.pttype = v.pttype
LEFT JOIN visit_pttype vp ON vp.vn = v.vn AND vp.pttype = v.pttype
LEFT JOIN doctor d ON d.code = v.doctor
LEFT JOIN spclty sp ON sp.spclty = v.spclty
LEFT JOIN ovstost ost ON ost.ovstost = v.ovstost
WHERE v.vstdate BETWEEN ? AND ? AND ${list("v.pttype", nPttype)} AND (v.an IS NULL OR v.an = '')
ORDER BY v.vstdate, v.vn`;

// รายการค่าใช้จ่าย: ยอดแถว/ราคาต่อหน่วยสูตรเดียวกับแฟ้ม ADP/DRU ของ FDH (ITEM_LINE/ITEM_RATE ต้องมี inc ใน FROM)
// cat = หมวดค่ารักษา (income.drg_chrgitem_id 1–19 ; 3/4 = ยา) แปลงเป็น BillMuad/BillGrCS ในโค้ด (chi.ts) ; tmt = รหัสยา สกส. แล้ว TMT (ค่าเดียวกับ DIDSTD ของ e-Claim)
// std = รหัสกลางของรายการที่ไม่ใช่ยา (nondrugitems.nhso_adp_code แล้ว billcode) ห้ามใช้ของ s_drugitems ที่ค้าง ; ชื่อจาก s_drugitems
const ITEM_COLS = `op.icode, DATE_FORMAT(COALESCE(op.rxdate, op.vstdate), '%Y-%m-%d') AS svdate, inc.drg_chrgitem_id AS cat,
  (op.item_type = 'H' OR op.income = '04') AS home, CONCAT_WS(' ', s.name, NULLIF(TRIM(s.strength), '')) AS name,
  ROUND(op.qty, 2) AS qty, ${ITEM_RATE} AS up, ${ITEM_LINE} AS amount, op.paidst,
  COALESCE(NULLIF(TRIM(d.sks_drug_code), ''), NULLIF(TRIM(d.tmt_tp_code), ''), '') AS tmt,
  COALESCE(NULLIF(TRIM(nd.nhso_adp_code), ''), NULLIF(TRIM(nd.billcode), ''), '') AS std,
  d.units, CASE WHEN d.packqty > 0 THEN CONCAT(d.packqty, 'x', COALESCE(d.units, '')) END AS pack,
  du.code AS sig_code, NULLIF(TRIM(CONCAT_WS(' ', du.name1, du.name2, du.name3)), '') AS sig_text`;
const ITEM_JOINS = `LEFT JOIN income inc ON inc.income = op.income
LEFT JOIN s_drugitems s ON s.icode = op.icode
LEFT JOIN drugitems d ON d.icode = op.icode
LEFT JOIN nondrugitems nd ON nd.icode = op.icode
LEFT JOIN drugusage du ON du.drugusage = op.drugusage`;

/** [...vn] (สตริง ≤ CHUNK) → รายการผู้ป่วยนอกของ visit (ix_vn) ; ตัดแถวผู้ป่วยในและแถวที่ไม่มียอดและจำนวน */
export const SSOP_ITEMS_SQL = (n: number) => `SELECT op.vn AS ref, ${ITEM_COLS}
FROM opitemrece op FORCE INDEX (ix_vn)
${ITEM_JOINS}
WHERE ${list("op.vn", n)} AND (op.an IS NULL OR op.an = '') AND (op.qty <> 0 OR op.sum_price <> 0)
ORDER BY op.vn, COALESCE(op.rxdate, op.vstdate), op.icode`;

/** [...vn] → วินิจฉัย ICD-10 (ovstdiag เก็บหัตถการ ICD-9-CM ปน จึงเอาเฉพาะรหัสขึ้นต้นตัวอักษร เหมือนแฟ้ม ODX) */
export const SSOP_DX_SQL = (n: number) => `SELECT od.vn AS ref, REPLACE(od.icd10, '.', '') AS code, COALESCE(od.diagtype, '1') AS type, n.name,
  NULLIF(TRIM(doc.licenseno), '') AS license, DATE_FORMAT(od.vstdate, '%Y-%m-%d') AS date
FROM ovstdiag od
LEFT JOIN icd101 n ON n.code = od.icd10
LEFT JOIN doctor doc ON doc.code = od.doctor
WHERE ${list("od.vn", n)} AND od.icd10 REGEXP '^[A-Za-z]'
ORDER BY od.vn, od.diagtype, od.ovst_diag_id`;

// ---- AIPN ----

/**
 * [start, end, ...pttype] → admission ประกันสังคมตามวันจำหน่าย (ipt) หนึ่งแถวต่อ AN
 * สิทธิ/เลขอนุมัติจาก ipt_pttype (claim_code แล้ว auth_code แบบ PERMITNO ผู้ป่วยในของ OFC/LGO) ; สถานะ/ประเภทจำหน่ายรหัส สปสช. (แบบแฟ้ม IPD)
 * ward = sss_code แล้ว ward_export_code แล้ว ipt.ward (ที่ BKH สองช่องแรกว่างทั้งระบบ จึงได้ ipt.ward เช่น 01/02/04/16) ; leave = วันลากลับบ้าน (สูตรเดียวกับ C312) ; via_er/referred ใช้กำหนด AdmType/AdmSource
 */
export const AIPN_ADMITS_SQL = (nPttype: number) => `SELECT a.an, a.hn, a.vn, a.pttype, t.hipdata_code AS inscl, pt.cid,
  COALESCE(pt.pname, '') AS title, COALESCE(pt.fname, '') AS fname, COALESCE(pt.lname, '') AS lname,
  DATE_FORMAT(pt.birthday, '%Y-%m-%d') AS dob, pt.sex, pt.marrystatus AS marriage, pt.chwpart AS changwat, pt.amppart AS amphur, pt.nationality AS nation,
  DATE_FORMAT(a.regdate, '%Y-%m-%d') AS regdate, DATE_FORMAT(a.regtime, '%H:%i:%s') AS regtime,
  DATE_FORMAT(a.dchdate, '%Y-%m-%d') AS dchdate, DATE_FORMAT(a.dchtime, '%H:%i:%s') AS dchtime,
  s.nhso_dchstts AS dischs, dt.nhso_dchtype AS discht, a.bw, COALESCE(NULLIF(TRIM(w.sss_code), ''), NULLIF(TRIM(w.ward_export_code), ''), a.ward) AS ward,
  sp.nhso_code AS dept, ROUND(COALESCE(ans.income, 0), 2) AS income,
  (SELECT COALESCE(SUM(DATEDIFF(hl.reg_date, hl.dch_date)), 0) FROM ipt_home_leave hl WHERE hl.an = a.an) AS leave_days,
  COALESCE(NULLIF(TRIM(ap.claim_code), ''), NULLIF(TRIM(ap.auth_code), '')) AS auth_code, NULLIF(TRIM(ap.hospmain), '') AS hmain,
  EXISTS (SELECT 1 FROM er_regist er WHERE er.vn = a.vn) AS via_er, EXISTS (SELECT 1 FROM referin r WHERE r.vn = a.vn) AS referred
FROM ipt a
INNER JOIN patient pt ON pt.hn = a.hn
LEFT JOIN an_stat ans ON ans.an = a.an
LEFT JOIN pttype t ON t.pttype = a.pttype
LEFT JOIN ipt_pttype ap ON ap.an = a.an AND ap.pttype = a.pttype
LEFT JOIN dchstts s ON s.dchstts = a.dchstts
LEFT JOIN dchtype dt ON dt.dchtype = a.dchtype
LEFT JOIN ward w ON w.ward = a.ward
LEFT JOIN spclty sp ON sp.spclty = a.spclty
WHERE a.dchdate BETWEEN ? AND ? AND ${list("a.pttype", nPttype)}
ORDER BY a.dchdate, a.an`;

/** [...an] (สตริง ≤ CHUNK) → รายการทั้ง admission (ix_an) */
export const AIPN_ITEMS_SQL = (n: number) => `SELECT op.an AS ref, ${ITEM_COLS}
FROM opitemrece op FORCE INDEX (ix_an)
${ITEM_JOINS}
WHERE ${list("op.an", n)} AND (op.qty <> 0 OR op.sum_price <> 0)
ORDER BY op.an, COALESCE(op.rxdate, op.vstdate), op.icode`;

/** [...an] → วินิจฉัยผู้ป่วยใน (iptdiag) */
export const AIPN_DX_SQL = (n: number) => `SELECT id.an AS ref, REPLACE(id.icd10, '.', '') AS code, COALESCE(id.diagtype, '1') AS type, n.name,
  NULLIF(TRIM(doc.licenseno), '') AS license, NULL AS date
FROM iptdiag id
LEFT JOIN icd101 n ON n.code = id.icd10
LEFT JOIN doctor doc ON doc.code = id.doctor
WHERE ${list("id.an", n)}
ORDER BY id.an, id.diagtype, id.ipt_diag_id`;

/** [...an] → หัตถการผู้ป่วยใน (iptoprt) ; enddate ก่อน 1990 = ไม่ได้กรอก (HOSxP เก็บ 1899-12-30) ใช้เวลาเริ่ม แบบแฟ้ม IOP */
export const AIPN_OP_SQL = (n: number) => `SELECT io.an AS ref, REPLACE(io.icd9, '.', '') AS code, c.name, NULLIF(TRIM(doc.licenseno), '') AS license,
  DATE_FORMAT(TIMESTAMP(io.opdate, COALESCE(io.optime, '00:00:00')), '%Y-%m-%dT%H:%i:%s') AS start_dt,
  DATE_FORMAT(CASE WHEN io.enddate >= '1990-01-01' THEN TIMESTAMP(io.enddate, COALESCE(io.endtime, io.optime, '00:00:00'))
    ELSE TIMESTAMP(io.opdate, COALESCE(io.optime, '00:00:00')) END, '%Y-%m-%dT%H:%i:%s') AS end_dt
FROM iptoprt io
LEFT JOIN icd9cm1 c ON c.code = io.icd9
LEFT JOIN doctor doc ON doc.code = io.doctor
WHERE ${list("io.an", n)}
ORDER BY io.an, io.iptoprt_id`;

// ---- insight ----

/** [patient_type, channel, refs[]] → ชุดส่งออกล่าสุดที่ไม่ยกเลิกต่อราย ของช่องทางนี้ (claim_batch_item_ref_idx) */
export const LAST_BATCH_SQL = `SELECT DISTINCT ON (i.ref) i.ref, b.id::text AS id, to_char(b.created_at, 'YYYY-MM-DD HH24:MI') AS at,
  b.session_no, b.confirmed_at IS NOT NULL AS confirmed
FROM claim_batch_item i JOIN claim_batch b ON b.id = i.batch_id
WHERE i.patient_type = $1 AND b.channel = $2 AND i.ref = ANY($3::text[]) AND b.cancelled_at IS NULL
ORDER BY i.ref, b.created_at DESC`;
