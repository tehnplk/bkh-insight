import type { GridPage } from "@/lib/grid-query";
import { isIsoDate } from "../wait-board/wait-board";
import { addDays, thaiDay } from "../wait-moph/schedule/schedule";

// ผู้บาดเจ็บจราจร 7 วันอันตรายที่ส่งให้ สสจ.พิษณุโลก (pure, หน้า import ได้ จึงห้ามใส่ความลับ)

export const HOST = "accident.plkhealth.go.th";
/** วันรับบริการแรกที่ส่งได้ (ตาม SQL ในคู่มือของ สสจ.) */
export const START_MIN = "2026-12-22";
/** รหัส V ลงช้า (97–99% ลงภายใน 7 วัน) จึงส่งต่ออีก 7 วันหลังวันสิ้นสุด */
export const AFTER_END = 7;
/** ช่วงที่ส่งต่อรอบยาวได้กี่วันนับจากวันเริ่ม */
export const MAX_DAYS = 31;

/** visit ที่มีรหัสโรคขึ้นต้น V ; params: วันเริ่ม, วันสิ้นสุด (YYYY-MM-DD) ; String.raw เพราะ \r\n ต้องถึง HOSxP เป็น backslash */
export const CASES_SQL = String.raw`SELECT
 (SELECT hospitalcode FROM opdconfig LIMIT 1) AS hoscode,
 (SELECT hospitalname FROM opdconfig LIMIT 1) AS hosname,
 p.hn, p.cid,
 CONCAT(p.pname, p.fname, ' ', p.lname) AS patient_name,
 v.vn,
 DATE_FORMAT(v.vstdate, '%Y-%m-%d') AS visit_date,
 TIME_FORMAT(v.vsttime, '%H:%i:%s') AS visit_time,
 CASE p.sex WHEN '1' THEN 'ชาย' WHEN '2' THEN 'หญิง' ELSE NULL END AS sex,
 TIMESTAMPDIFF(YEAR, p.birthday, v.vstdate) AS age,
 p.addrpart AS house_no, p.moopart AS moo, p.road AS road,
 (SELECT t.name FROM thaiaddress t WHERE t.chwpart = p.chwpart AND t.amppart = p.amppart AND t.tmbpart = p.tmbpart AND t.codetype = '3' ORDER BY t.addressid LIMIT 1) AS tumbon,
 (SELECT a.name FROM thaiaddress a WHERE a.chwpart = p.chwpart AND a.amppart = p.amppart AND a.tmbpart = '00' AND a.codetype = '2' ORDER BY a.addressid LIMIT 1) AS amphoe,
 (SELECT c.name FROM thaiaddress c WHERE c.chwpart = p.chwpart AND c.amppart = '00' AND c.tmbpart = '00' AND c.codetype = '1' ORDER BY c.addressid LIMIT 1) AS changwat,
 CONCAT_WS(' | ',
  CONCAT('cc: ', NULLIF(NULLIF(TRIM(REGEXP_REPLACE(REGEXP_REPLACE(
   COALESCE(os.cc, er.er_list, ''), '[\r\n]', ' '), '[|]', '/')), ''), '""')),
  CONCAT('pi: ', NULLIF(NULLIF(TRIM(REGEXP_REPLACE(REGEXP_REPLACE(
   COALESCE((SELECT ph.hpi_text FROM patient_history_hpi ph WHERE ph.vn = v.vn
     ORDER BY ph.update_datetime DESC, ph.patient_history_hpi_id DESC LIMIT 1), os.hpi, ''),
   '[\r\n]', ' '), '[|]', '/')), ''), '""'))
 ) AS cc,
 et.name AS triage,
 CASE ost.export_code WHEN '1' THEN 'กลับบ้าน' WHEN '2' THEN 'รับไว้รักษา'
  WHEN '3' THEN 'ส่งต่อ' WHEN '4' THEN 'เสียชีวิต' ELSE NULL END AS status,
 (SELECT CONCAT(d1.icd10, '-', i1.name) FROM ovstdiag d1 LEFT JOIN icd101 i1 ON i1.code = d1.icd10
   WHERE d1.vn = v.vn AND d1.diagtype = '1' ORDER BY d1.ovst_diag_id LIMIT 1) AS pdx,
 (SELECT CONCAT(d2.icd10, '-', i2.name) FROM ovstdiag d2 LEFT JOIN icd101 i2 ON i2.code = d2.icd10
   WHERE d2.vn = v.vn AND d2.diagtype = '5' ORDER BY d2.ovst_diag_id LIMIT 1) AS ext_dx,
 (SELECT GROUP_CONCAT(DISTINCT dx.icd10 ORDER BY dx.diagtype, dx.icd10 SEPARATOR ' | ')
   FROM ovstdiag dx WHERE dx.vn = v.vn) AS dx_list,
 'auto' AS source,
 CASE WHEN nd.accident_alcohol_type_id = 1 THEN 1 ELSE 0 END AS alcohol
FROM ovst v
JOIN patient p ON p.hn = v.hn
LEFT JOIN opdscreen os ON os.vn = v.vn
LEFT JOIN er_regist er ON er.vn = v.vn
LEFT JOIN er_emergency_type et ON et.er_emergency_type = er.er_emergency_type
LEFT JOIN ovstost ost ON ost.ovstost = v.ovstost
LEFT JOIN er_nursing_detail nd ON nd.vn = v.vn
WHERE v.vstdate >= ? AND v.vstdate <= ?
 AND EXISTS (SELECT 1 FROM ovstdiag d0 FORCE INDEX (ix_vn_icd_unique) WHERE d0.vn = v.vn AND d0.icd10 LIKE 'V%')
ORDER BY v.vstdate, v.vsttime, v.vn`;

/** visit ที่ ER ลงประเภท "อุบัติเหตุการขนส่ง (V01-V89)" แต่ไม่มีรหัส V จึงไม่อยู่ใน CASES_SQL ; แสดงให้ไปแก้ใน HOSxP เท่านั้น ห้ามส่ง ; ไม่ครบทุกรายที่ตกหล่น (ER ลงประเภทนี้ราว 2 ใน 3) ; dx_list ตัดรหัสหัตถการ ICD-9 ; params เดียวกับ CASES_SQL */
export const MISSING_V_SQL = `SELECT v.vn, v.hn,
 CONCAT(p.pname, p.fname, ' ', p.lname) AS patient_name,
 DATE_FORMAT(v.vstdate, '%Y-%m-%d') AS visit_date,
 TIME_FORMAT(v.vsttime, '%H:%i:%s') AS visit_time,
 os.cc, ost.name AS status,
 (SELECT GROUP_CONCAT(DISTINCT dx.icd10 ORDER BY dx.diagtype, dx.icd10 SEPARATOR ', ')
   FROM ovstdiag dx WHERE dx.vn = v.vn AND dx.icd10 REGEXP '^[A-Za-z]') AS dx_list
FROM ovst v
JOIN er_nursing_detail nd ON nd.vn = v.vn AND nd.er_accident_type_id = 1
JOIN patient p ON p.hn = v.hn
LEFT JOIN opdscreen os ON os.vn = v.vn
LEFT JOIN ovstost ost ON ost.ovstost = v.ovstost
WHERE v.vstdate >= ? AND v.vstdate <= ?
 AND NOT EXISTS (SELECT 1 FROM ovstdiag d0 FORCE INDEX (ix_vn_icd_unique) WHERE d0.vn = v.vn AND d0.icd10 LIKE 'V%')
ORDER BY v.vstdate, v.vsttime, v.vn`;

type Text = string | null;
/** แถวจาก CASES_SQL = payload ของ POST /api/patient */
export type Case = Record<
  | "hoscode" | "hosname" | "hn" | "cid" | "patient_name" | "visit_time" | "sex" | "house_no" | "moo" | "road" | "tumbon" | "amphoe" | "changwat"
  | "cc" | "triage" | "status" | "pdx" | "ext_dx" | "dx_list" | "source",
  Text
> & { vn: string; visit_date: string; age: number | null; alcohol: number };

const FIELDS = [
  "hoscode", "hosname", "hn", "cid", "patient_name", "vn", "visit_date", "visit_time", "sex", "age", "house_no", "moo", "road", "tumbon", "amphoe", "changwat",
  "cc", "triage", "status", "pdx", "ext_dx", "dx_list", "source", "alcohol",
] as const satisfies readonly (keyof Case)[];
const blank = (v: unknown) => v == null || (typeof v === "string" && !v.trim());
/** เฉพาะช่องที่คู่มือกำหนด ; ช่องว่าง = null */
export const payloadOf = (c: Case) => Object.fromEntries(FIELDS.map((k) => [k, blank(c[k]) ? null : c[k]]));

const REQUIRED = {
  hoscode: "รหัสหน่วยบริการ",
  cid: "เลขบัตรประชาชน",
  patient_name: "ชื่อผู้ป่วย",
  visit_date: "วันที่รับบริการ",
  visit_time: "เวลารับบริการ",
  source: "ที่มา",
};
/** ชื่อช่องบังคับที่ว่าง (มี = ไม่ส่งแถวนี้) */
export const missingOf = (c: Case) => (Object.keys(REQUIRED) as (keyof typeof REQUIRED)[]).filter((k) => blank(c[k])).map((k) => REQUIRED[k]);

/** VN → VN ที่ส่งทีหลังและทับที่ สสจ. (hoscode + cid + visit_date เดียวกัน) ; cases ต้องเรียงตามลำดับที่ส่ง */
export function overwrites(cases: Case[]) {
  const key = (c: Case) => `${c.cid} ${c.visit_date}`;
  const sendable = cases.filter((c) => !missingOf(c).length);
  const last = new Map(sendable.map((c) => [key(c), c.vn]));
  return new Map(sendable.filter((c) => last.get(key(c)) !== c.vn).map((c) => [c.vn, last.get(key(c))!]));
}

/* ---------- ส่งอัตโนมัติทุกชั่วโมง ---------- */

const HOUR = 3_600_000;
const slot = (ms: number) => Math.floor(ms / HOUR);

export type Range = { start: string; end: string };
export type Schedule = {
  enabled: boolean;
  start_date: string;
  end_date: string | null;
  off_reason: string | null;
  updated_by: string | null;
  updated_at: string;
  /** รอบอัตโนมัติล่าสุดที่เริ่ม */
  last_at: string | null;
  last_ms: number | null;
};

/** วันรับบริการวันสุดท้ายที่ส่งได้ (ครบ MAX_DAYS นับจากวันเริ่ม) */
export const lastDay = (start: string) => addDays(start, MAX_DAYS - 1);

/** ทุกรอบส่งทั้งช่วงตั้งแต่วันเริ่ม เพราะจำนวนที่แจ้ง สสจ. เป็นยอดรวม ; null = ยังไม่ถึงวันเริ่ม หรือพ้น 7 วันหลังวันสิ้นสุด */
export function windowOf(s: Pick<Schedule, "start_date" | "end_date">, today: string): Range | null {
  if (today < s.start_date || (s.end_date && today > addDays(s.end_date, AFTER_END))) return null;
  return { start: s.start_date, end: s.end_date && s.end_date < today ? s.end_date : today };
}
/** ยาวเกิน MAX_DAYS = ต้องหยุดส่งอัตโนมัติ ห้ามตัดช่วง */
export const tooLong = (r: Range) => r.end > lastDay(r.start);

/** ช่วงวันที่ต้องส่งตอนนี้ (null = ไม่มี) ; หนึ่งรอบต่อชั่วโมงนาฬิกา รอบแรกเริ่มทันทีที่เปิด */
export const dueRun = (s: Schedule, now: number) => (s.enabled && slot(s.last_ms ?? 0) < slot(now) ? windowOf(s, thaiDay(now)) : null);

/** เวลาเริ่มครั้งถัดไป "YYYY-MM-DD HH:MM" ; null = ปิดอยู่ จบแล้ว หรือครบ MAX_DAYS */
export function nextRun(s: Schedule, now: number): string | null {
  if (!s.enabled) return null;
  if (thaiDay(now) < s.start_date) return `${s.start_date} 00:00`;
  const at = slot(s.last_ms ?? 0) < slot(now) ? now : (slot(now) + 1) * HOUR;
  const range = windowOf(s, thaiDay(at));
  return range && !tooLong(range) ? new Date(at + 7 * HOUR).toISOString().slice(0, 16).replace("T", " ") : null;
}

/** ตรวจ body ของ PUT (null = ใช้ได้) ; end_date null = ส่งต่อจนปิดเองหรือครบ MAX_DAYS */
export function settingsError(body: unknown, now: number): string | null {
  const { enabled, start_date, end_date } = (body ?? {}) as Record<string, unknown>;
  if (typeof enabled !== "boolean") return "enabled ต้องเป็น true หรือ false";
  if (!isIsoDate(start_date) || start_date < START_MIN) return "วันเริ่มต้องไม่ก่อนวันที่ 22 ธ.ค. 2569";
  if (end_date !== null && !(isIsoDate(end_date) && end_date >= start_date)) return "วันสิ้นสุดต้องไม่ก่อนวันเริ่ม";
  if (!enabled) return null;
  const today = thaiDay(now);
  if (end_date && today > addDays(end_date, AFTER_END)) return `วันสิ้นสุดผ่านมาเกิน ${AFTER_END} วันแล้ว ไม่มีรอบที่ต้องส่ง`;
  if (tooLong({ start: start_date, end: end_date ?? today })) return `ช่วงที่ส่งยาวได้ไม่เกิน ${MAX_DAYS} วันนับจากวันเริ่ม`;
  return null;
}

/* ---------- API ---------- */

export type SendRow = { vn: string; result: "sent" | "failed" | "skipped"; http_status: number | null; message: string | null };

/** แถวของตาราง ; ไม่มีเลขบัตรและอาการ */
export type CaseRow = Pick<Case, "vn" | "hn" | "patient_name" | "sex" | "age" | "visit_date" | "visit_time" | "triage" | "status" | "pdx" | "alcohol"> & {
  missing: string[];
  overwritten_by: string | null;
  last: (SendRow & { sent_at: string }) | null;
};
/** แถวจาก MISSING_V_SQL */
export type MissingV = Pick<Case, "vn" | "hn" | "patient_name" | "visit_date" | "visit_time" | "cc" | "status" | "dx_list">;
/** ของตัวกรองหัวคอลัมน์ "ผลส่งล่าสุด" ; none = ยังไม่เคยส่ง */
export const RESULT_LABEL = { none: "ยังไม่ส่ง", sent: "สำเร็จ", failed: "ไม่สำเร็จ", skipped: "ข้าม" };
export const failText = (r: Pick<SendRow, "http_status">) => (r.http_status ? `HTTP ${r.http_status}` : "ไม่ได้รับคำตอบ");
/** ผลส่งล่าสุดเป็นข้อความเดียว (Excel) */
export const resultText = ({ last }: CaseRow) =>
  !last ? RESULT_LABEL.none : [RESULT_LABEL[last.result], last.result === "failed" && failText(last), last.message, last.sent_at.slice(0, 16)].filter(Boolean).join(" · ");

export type CasePage = GridPage<CaseRow> & {
  /** ของทั้งช่วงวันที่ ไม่ขึ้นกับตัวกรอง */
  summary: Range & {
    total: number;
    missing: number;
    overwritten: number;
    /** null = ผู้ใช้ส่งไม่ได้ ; reason null = พร้อมส่ง */
    send: { reason: string | null } | null;
    /** อ่านผลส่งล่าสุดไม่ได้ */
    history_error: string | null;
    /** ไม่นับใน total และไม่ส่ง ; null = อ่านไม่ได้ */
    missing_v: MissingV[] | null;
  };
};

export type SendReply = {
  status: "pending" | "done" | "stopped" | "error";
  total_n: number | null;
  sent_n: number;
  failed_n: number;
  skipped_n: number;
  message: string | null;
};
export type RunLog = SendReply & {
  id: string;
  auto: boolean;
  start_date: string;
  end_date: string;
  sync_ok: boolean | null;
  sent_by: string;
  started_at: string;
  running: boolean;
  /** รายที่ไม่สำเร็จหรือข้าม ไม่เกิน 50 รายแรก */
  problems: (SendRow & { visit_date: string })[];
};
export type ScheduleResponse = {
  /** null = อ่านไม่ได้ (เหตุอยู่ใน error) */
  schedule: Omit<Schedule, "last_ms"> | null;
  runs: RunLog[];
  error: string | null;
  next: string | null;
  /** เหตุที่ส่งไม่ได้เพราะ env (null = พร้อม) */
  target_error: string | null;
  can_edit: boolean;
};
