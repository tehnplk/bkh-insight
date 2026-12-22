// ระยะเวลารอคอยผู้ป่วยนอกราย visit ที่จะส่งเข้าส่วนกลาง (MOPH service-time API) ; การส่งอยู่ใน send.ts และ job.ts
// ปลายทาง POST https://nrefer.moph.go.th/api/his/service-time/save-service-time body { data: [visit] } ไม่เกิน 5 MiB ต่อคำขอ
// pure ไม่มี import หน้าและ test import ได้
// ช่วงวันเดียวกัน (ovst_service_time / rx / เวลา ER): เริ่ม >= vstdate และ < GREATEST(vstdate + 1 วัน, vstdate + vsttime + 6 ชม.) เพราะ HOSxP มีแถวที่บันทึกก่อนวันรับบริการ 22–25 วัน (ลงทะเบียนล่วงหน้า) และ FINANCE/RX วันถัดไป ; + 6 ชม. ให้ visit ดึกยังได้ขั้นตอนหลังเที่ยงคืน
// ไม่ส่ง CONS เพราะคำตอบ doctor_consult มาหลังหลายวันและไม่มี VN ปลายทาง ; ไม่ส่ง OBSV/PATHO/CYTO เพราะ HOSxP ไม่มีข้อมูลที่ใช้ได้

// เรื่องที่ยังรอตัดสิน:
// - triage_level: ไม่มีระดับ = '5' (ค่าเริ่มต้นของสเปก) ยกเว้น ER (clinic_type E) = 'N'
// - register_type = '1' ทุกราย (ยังไม่แยกช่องทางลงทะเบียน)
// - time_arrival = null (HOSxP ไม่มีเวลามาถึงก่อนลงทะเบียน)
// - prescription_no = vn
// - SCR/PE/CASH และเวลาจบของ reg_end/doc_end1/doc_endn/last_end: ไม่เกินเริ่ม + service_time_second เหมือน /opd/overview
// - PE reference_type ตามประเภทผู้ให้บริการ (provider_type_code 2 หลักแรก): 01 DR, 02 DENT, 03 NURSE, อื่น LIC
// - SCR ของ ER ที่ไม่บันทึกคัดกรอง = จุดเดียว (เริ่ม = จบ = เริ่มบริการ ER หรือเวลา triage)
// - visit_id ไม่ส่ง (ส่วนกลางคำนวณเอง)

/** visit ของวัน (param ? = วันรับบริการ) */
export const VISIT_SQL = `WITH d AS (SELECT CAST(? AS DATE) AS vd)
SELECT oc.hospitalcode AS hospcode, o.vn, o.vstdate AS visit_date, o.vn AS prescription_no,
  COALESCE(er.er_emergency_level_id, er.er_emergency_type) AS triage_level,
  IF(ap.n > 0, '2', '1') AS service_type,
  '1' AS register_type,
  o.main_dep AS clinic_code,
  CASE WHEN o.main_dep = '011' THEN 'E' WHEN o.main_dep = '053' THEN 'P' WHEN o.visit_type IN ('O', 'P') THEN 'O' ELSE 'G' END AS clinic_type,
  ap.appt_time AS time_appointment,
  NULL AS time_arrival,
  COALESCE(s.reg_end, TIMESTAMP(o.vstdate, o.vsttime)) AS time_regis,
  COALESCE(IF(pd.vn IS NOT NULL, s.doc_endn, IF(o.ovstost = '99' AND EXISTS (SELECT 1 FROM opitemrece i FORCE INDEX (ix_vn) WHERE i.vn = o.vn AND i.icode LIKE '1%'), r.rx_last, s.doc_end1)), s.last_end, l.lab_last) AS time_finished,
  CASE WHEN o.an IS NOT NULL THEN '2' WHEN ost.export_code IS NULL THEN 'N' ELSE CAST(ost.export_code AS CHAR) END AS result_code
FROM ovst o
JOIN d ON o.vstdate = d.vd
JOIN (SELECT hospitalcode FROM opdconfig LIMIT 1) oc
LEFT JOIN ovstost ost ON ost.ovstost = o.ovstost
LEFT JOIN er_regist er ON er.vn = o.vn
LEFT JOIN prscrpt_delivery pd ON pd.vn = o.vn
LEFT JOIN (
  SELECT a.visit_vn, COUNT(*) AS n, MIN(TIMESTAMP(a.nextdate, a.nexttime)) AS appt_time
  FROM oapp a JOIN ovst o5 ON o5.vn = a.visit_vn JOIN d d5 ON o5.vstdate = d5.vd
  WHERE a.oapp_status_id <> 4
  GROUP BY a.visit_vn
) ap ON ap.visit_vn = o.vn
LEFT JOIN (
  SELECT t.vn,
    MIN(IF(t.ovst_service_time_type_code = 'OPD-NEW-VISIT', LEAST(t.service_end_datetime, DATE_ADD(t.service_begin_datetime, INTERVAL COALESCE(t.service_time_second, TIMESTAMPDIFF(SECOND, t.service_begin_datetime, t.service_end_datetime)) SECOND)), NULL)) AS reg_end,
    MIN(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', LEAST(t.service_end_datetime, DATE_ADD(t.service_begin_datetime, INTERVAL COALESCE(t.service_time_second, TIMESTAMPDIFF(SECOND, t.service_begin_datetime, t.service_end_datetime)) SECOND)), NULL)) AS doc_end1,
    MAX(IF(t.ovst_service_time_type_code = 'OPD-DOCTOR', LEAST(t.service_end_datetime, DATE_ADD(t.service_begin_datetime, INTERVAL COALESCE(t.service_time_second, TIMESTAMPDIFF(SECOND, t.service_begin_datetime, t.service_end_datetime)) SECOND)), NULL)) AS doc_endn,
    MAX(IF(t.ovst_service_time_type_code <> 'OPD-NEW-VISIT', LEAST(t.service_end_datetime, DATE_ADD(t.service_begin_datetime, INTERVAL COALESCE(t.service_time_second, TIMESTAMPDIFF(SECOND, t.service_begin_datetime, t.service_end_datetime)) SECOND)), NULL)) AS last_end
  FROM ovst_service_time t JOIN ovst o1 ON o1.vn = t.vn JOIN d d1 ON o1.vstdate = d1.vd
  WHERE t.service_begin_datetime >= o1.vstdate AND t.service_begin_datetime < GREATEST(DATE_ADD(o1.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o1.vstdate, o1.vsttime), INTERVAL 6 HOUR))
  GROUP BY t.vn
) s ON s.vn = o.vn
LEFT JOIN (
  SELECT q.vn, MAX(q.rx_dispenser_datetime) AS rx_last
  FROM rx_dispenser_detail q JOIN ovst o4 ON o4.vn = q.vn JOIN d d4 ON o4.vstdate = d4.vd
  WHERE q.rx_dispenser_datetime >= o4.vstdate AND q.rx_dispenser_datetime < GREATEST(DATE_ADD(o4.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o4.vstdate, o4.vsttime), INTERVAL 6 HOUR))
  GROUP BY q.vn
) r ON r.vn = o.vn
LEFT JOIN (
  SELECT h.vn, MAX(TIMESTAMP(h.report_date, h.report_time)) AS lab_last
  FROM lab_head h JOIN ovst o6 ON o6.vn = h.vn JOIN d d6 ON o6.vstdate = d6.vd
  GROUP BY h.vn
) l ON l.vn = o.vn
ORDER BY o.vn`;

/** เวลารายขั้นตอนของ visit ในวัน (param ? = วันรับบริการ) */
export const STAGE_SQL = `WITH d AS (SELECT CAST(? AS DATE) AS vd)
SELECT t.vn, 'SCR' AS stage_code, t.service_begin_datetime AS time_start, LEAST(t.service_end_datetime, DATE_ADD(t.service_begin_datetime, INTERVAL COALESCE(t.service_time_second, TIMESTAMPDIFF(SECOND, t.service_begin_datetime, t.service_end_datetime)) SECOND)) AS time_end, NULL AS reference_type, NULL AS reference_code
FROM ovst_service_time t JOIN ovst o ON o.vn = t.vn JOIN d ON o.vstdate = d.vd
WHERE t.ovst_service_time_type_code = 'OPD-SCREEN' AND t.service_end_datetime >= t.service_begin_datetime
  AND t.service_begin_datetime >= o.vstdate AND t.service_begin_datetime < GREATEST(DATE_ADD(o.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o.vstdate, o.vsttime), INTERVAL 6 HOUR))
UNION ALL
SELECT o.vn, 'SCR', COALESCE(e.er_beg, er.triage_datetime), COALESCE(e.er_beg, er.triage_datetime), NULL, NULL
FROM ovst o JOIN d ON o.vstdate = d.vd
LEFT JOIN er_regist er ON er.vn = o.vn AND er.triage_datetime >= o.vstdate AND er.triage_datetime < GREATEST(DATE_ADD(o.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o.vstdate, o.vsttime), INTERVAL 6 HOUR))
LEFT JOIN (SELECT t.vn, MIN(t.service_begin_datetime) AS er_beg FROM ovst_service_time t JOIN ovst o1 ON o1.vn = t.vn JOIN d d1 ON o1.vstdate = d1.vd WHERE t.ovst_service_time_type_code = 'OPD-ER' AND t.service_begin_datetime >= o1.vstdate AND t.service_begin_datetime < GREATEST(DATE_ADD(o1.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o1.vstdate, o1.vsttime), INTERVAL 6 HOUR)) GROUP BY t.vn) e ON e.vn = o.vn
WHERE COALESCE(e.er_beg, er.triage_datetime) IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM ovst_service_time sc WHERE sc.vn = o.vn AND sc.ovst_service_time_type_code = 'OPD-SCREEN' AND sc.service_begin_datetime >= o.vstdate AND sc.service_begin_datetime < GREATEST(DATE_ADD(o.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o.vstdate, o.vsttime), INTERVAL 6 HOUR)))
UNION ALL
SELECT t.vn, 'PE', t.service_begin_datetime, LEAST(t.service_end_datetime, DATE_ADD(t.service_begin_datetime, INTERVAL COALESCE(t.service_time_second, TIMESTAMPDIFF(SECOND, t.service_begin_datetime, t.service_end_datetime)) SECOND)), CASE LEFT(dr.provider_type_code, 2) WHEN '01' THEN 'DR' WHEN '02' THEN 'DENT' WHEN '03' THEN 'NURSE' ELSE 'LIC' END, NULLIF(dr.licenseno, '')
FROM ovst_service_time t JOIN ovst o ON o.vn = t.vn JOIN d ON o.vstdate = d.vd
LEFT JOIN doctor dr ON dr.code = t.doctor
WHERE t.ovst_service_time_type_code = 'OPD-DOCTOR' AND t.service_end_datetime >= t.service_begin_datetime
  AND t.service_begin_datetime >= o.vstdate AND t.service_begin_datetime < GREATEST(DATE_ADD(o.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o.vstdate, o.vsttime), INTERVAL 6 HOUR))
UNION ALL
SELECT h.vn, 'LAB', TIMESTAMP(h.order_date, h.order_time), TIMESTAMP(h.report_date, h.report_time), NULL, NULL
FROM lab_head h JOIN ovst o ON o.vn = h.vn JOIN d ON o.vstdate = d.vd
WHERE TIMESTAMP(h.report_date, h.report_time) >= TIMESTAMP(h.order_date, h.order_time)
UNION ALL
SELECT z.vn, 'XRAY', TIMESTAMP(z.request_date, z.request_time), COALESCE(TIMESTAMP(z.report_date, z.report_time), TIMESTAMP(z.accept_date, z.accept_time)), NULL, NULL
FROM xray_report z JOIN ovst o ON o.vn = z.vn JOIN d ON o.vstdate = d.vd
WHERE COALESCE(TIMESTAMP(z.report_date, z.report_time), TIMESTAMP(z.accept_date, z.accept_time)) >= TIMESTAMP(z.request_date, z.request_time)
UNION ALL
SELECT r.vn, 'DRUG', r.rx1, r.rx4, NULL, NULL
FROM (
  SELECT q.vn, MIN(IF(q.rx_dispenser_type_id = 1, q.rx_dispenser_datetime, NULL)) AS rx1, MIN(IF(q.rx_dispenser_type_id = 4, q.rx_dispenser_datetime, NULL)) AS rx4
  FROM rx_dispenser_detail q JOIN ovst o4 ON o4.vn = q.vn JOIN d d4 ON o4.vstdate = d4.vd
  WHERE q.rx_dispenser_datetime >= o4.vstdate AND q.rx_dispenser_datetime < GREATEST(DATE_ADD(o4.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o4.vstdate, o4.vsttime), INTERVAL 6 HOUR))
  GROUP BY q.vn
) r
WHERE r.rx4 >= r.rx1 AND NOT EXISTS (SELECT 1 FROM prscrpt_delivery pd WHERE pd.vn = r.vn)
UNION ALL
SELECT t.vn, 'CASH', t.service_begin_datetime, LEAST(t.service_end_datetime, DATE_ADD(t.service_begin_datetime, INTERVAL COALESCE(t.service_time_second, TIMESTAMPDIFF(SECOND, t.service_begin_datetime, t.service_end_datetime)) SECOND)), NULL, NULL
FROM ovst_service_time t JOIN ovst o ON o.vn = t.vn JOIN d ON o.vstdate = d.vd
WHERE t.ovst_service_time_type_code = 'OPD-FINANCE' AND t.service_end_datetime >= t.service_begin_datetime
  AND t.service_begin_datetime >= o.vstdate AND t.service_begin_datetime < GREATEST(DATE_ADD(o.vstdate, INTERVAL 1 DAY), DATE_ADD(TIMESTAMP(o.vstdate, o.vsttime), INTERVAL 6 HOUR))`;

/** รหัสโรค ICD-10 ของ visit ในวัน (param ? = วันรับบริการ) ; ไม่เอาหัตถการ ICD-9-CM ที่ HOSxP เก็บปนใน ovstdiag */
export const DIAG_SQL = `SELECT g.vn, g.diagtype, 'WHO' AS diagcode_type, g.icd10 AS diagcode
FROM ovst o JOIN ovstdiag g ON g.vn = o.vn
WHERE o.vstdate = ? AND g.icd10 REGEXP '^[A-Za-z]' AND g.diagtype IN ('1', '2', '3', '4', '5')
ORDER BY g.vn, g.diagtype, g.ovst_diag_id`;

type Val = string | number | null;
export type VisitRow = {
  hospcode: Val; vn: string; visit_date: string; prescription_no: string; triage_level: Val; service_type: string; register_type: string;
  clinic_code: Val; clinic_type: string; time_appointment: Val; time_arrival: Val; time_regis: Val; time_finished: Val; result_code: string;
};
export type StageRow = { vn: string; stage_code: string; time_start: Val; time_end: Val; reference_type: Val; reference_code: Val };
export type DiagRow = { vn: string; diagtype: Val; diagcode_type: string; diagcode: string };

export type MophStage = {
  vn: string; stage_code: string; reference_type: string | null; reference_code: string | null;
  clinic_code: string | null; clinic_type: string; time_start: string | null; time_end: string | null; detail: null;
};
export type MophDiag = { diagtype: number; diagcode_type: string; diagcode: string };
export type MophVisit = {
  hospcode: string; vn: string; visit_date: string; prescription_no: string; triage_level: string; service_type: string; register_type: string;
  clinic_code: string | null; clinic_type: string; time_appointment: string | null; time_arrival: string | null; time_regis: string | null;
  time_finished: string | null; result_code: string; data_source: string;
  opd_visit_timestamp: MophStage[]; diagnosis_opd: MophDiag[];
};

export const DATA_SOURCE = "BKH Insight";

const str = (v: Val) => (v === null || v === undefined || v === "" ? null : String(v));
/** "YYYY-MM-DD HH:mm:ss" (his คืน datetime เป็น string อยู่แล้ว ตัดเศษวินาทีถ้ามี) */
const dt = (v: Val) => (str(v) === null ? null : String(v).replace("T", " ").slice(0, 19));

function groupBy<T extends { vn: string }>(rows: T[]) {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const list = m.get(r.vn);
    if (list) list.push(r);
    else m.set(r.vn, [r]);
  }
  return m;
}

/** รวมผล 3 query เป็น data ที่จะส่ง ; ขั้นตอนเรียงตามเวลาเริ่ม (UNION ALL ไม่การันตีลำดับ) */
export function buildPayload(visits: VisitRow[], stages: StageRow[], diags: DiagRow[]): MophVisit[] {
  const st = groupBy(stages);
  const dg = groupBy(diags);
  return visits.map((v) => {
    const clinic_code = str(v.clinic_code);
    const clinic_type = String(v.clinic_type);
    const triage = str(v.triage_level);
    return {
      hospcode: String(v.hospcode ?? "").trim(),
      vn: String(v.vn),
      visit_date: String(v.visit_date).slice(0, 10),
      prescription_no: String(v.prescription_no),
      triage_level: triage ?? (clinic_type === "E" ? "N" : "5"),
      service_type: String(v.service_type),
      register_type: String(v.register_type),
      clinic_code,
      clinic_type,
      time_appointment: dt(v.time_appointment),
      time_arrival: dt(v.time_arrival),
      time_regis: dt(v.time_regis),
      time_finished: dt(v.time_finished),
      result_code: String(v.result_code),
      data_source: DATA_SOURCE,
      opd_visit_timestamp: (st.get(v.vn) ?? [])
        .map((s) => ({
          vn: String(s.vn),
          stage_code: s.stage_code,
          reference_type: str(s.reference_type),
          reference_code: str(s.reference_code),
          clinic_code,
          clinic_type,
          time_start: dt(s.time_start),
          time_end: dt(s.time_end),
          detail: null,
        }))
        // เทียบ string ตรงๆ (localeCompare อาจเรียง "~" ก่อนตัวเลข) ; ไม่มีเวลาเริ่มอยู่ท้าย
        .sort((a, b) => { const x = a.time_start ?? "~", y = b.time_start ?? "~"; return x < y ? -1 : x > y ? 1 : 0; }),
      diagnosis_opd: (dg.get(v.vn) ?? []).map((g) => ({ diagtype: Number(g.diagtype), diagcode_type: g.diagcode_type, diagcode: g.diagcode })),
    };
  });
}

/** จำนวนแถวต่อขั้นตอน */
export function countStages(data: MophVisit[]) {
  const out: Record<string, number> = {};
  for (const v of data) for (const s of v.opd_visit_timestamp) out[s.stage_code] = (out[s.stage_code] ?? 0) + 1;
  return out;
}

/** ขนาดต่อคำขอที่ส่วนกลางรับได้ */
export const MAX_BYTES = 5 * 1024 * 1024;

/** pending = บันทึกก่อนส่งแล้วแต่ยังไม่มีผล (กำลังส่ง หรือ process หยุดกลางทาง) */
export type SendStatus = "pending" | "sent" | "partial" | "rejected" | "unknown";
/** VN ที่ส่วนกลางไม่ยืนยันว่ารับ ; status null = คำตอบไม่มีผลของ VN นี้ */
export type FailedRow = { vn: string; status: string | null; message: string | null };
/** rest = visit ที่ส่วนกลางยังไม่ยืนยันว่ารับ หรือข้อมูลเปลี่ยนจากที่ยืนยัน */
export type SendScope = "all" | "single" | "rest";
export type MophSend = {
  id: string; scope: SendScope; vn: string | null; visits_n: number; chunks_n: number; chunks_done: number; accepted_n: number; rejected_n: number;
  status: SendStatus; http_status: number | null; message: string | null; sent_by: string; sent_at: string; failed: FailedRow[];
  /** false = ส่งก่อนที่ระบบจะเก็บข้อมูลที่ส่ง */
  has_payload: boolean;
  /** pending ที่ยังไม่เกินเวลาต่อครั้ง ; นานกว่านั้น = process หยุดกลางทาง */
  running: boolean;
};
/** ข้อมูลอาจถึงส่วนกลางแล้ว ส่งวันเดิมอีกต้องยืนยันซ้ำ */
export const maybeReceived = (h: Pick<MophSend, "status" | "chunks_done">) => h.status !== "rejected" || h.chunks_done > 0;

export type SendReply = { status: Exclude<SendStatus, "pending">; message: string | null; accepted_n: number; rejected_n: number; visits_n: number; logged: boolean };

export type WaitMophResponse = {
  date: string; hospcode: string | null; visits: number; stages: Record<string, number>; diagnoses: number; bytes: number; data: MophVisit[];
  /** ของทั้งวัน */
  fingerprint: string;
  /** ราย visit ลำดับเดียวกับ data */
  visit_fingerprints: string[];
  /** null = ไม่ใช่ผู้ดูแลระบบ ; reason = เหตุที่ส่งไม่ได้ (null = ส่งได้), target = host ปลายทาง, rest = ที่เหลือของวัน (null = ยังไม่มี visit ที่ยืนยันว่ารับ) */
  send: { reason: string | null; target: string | null; rest: { visits: number; fingerprint: string } | null } | null;
  /** null = อ่านไม่ได้ (เหตุอยู่ใน send.reason) */
  history: MophSend[] | null;
};
