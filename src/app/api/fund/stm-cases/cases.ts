// STM รายตัว (/fund/stm-cases) แบบ pure: ตัวกรองช่วงเวลาและชนิดของแถว
// ไม่มี import ค่า จึงใช้ได้ทั้ง route, หน้า (client) และ cases.test.mjs

/** ยาวสุดของช่วงวันรับบริการ (ไม่อ่าน his ตามช่วง อ่านแค่ stm_row ของ insight) ต้องตรงกับหน้า */
export const MAX_DAYS = 366;
/** ค่า fy ที่หมายถึง "ใช้ช่วงวันที่" (start/end) */
export const RANGE = "range";
const MAX_DOC = 64;

/** แถวของตาราง ; numeric ของ pg มาเป็น string */
export type StmCaseRow = {
  id: string;
  scheme: string;
  doc_no: string;
  period_label: string | null;
  patient_type: string;
  section: string;
  rep_no: string;
  tran_id: string | null;
  /** tran_id ของ rep_row ที่จับได้ (scheme เดียวกัน) null = ไม่พบ REP */
  rep_tran: string | null;
  hn: string | null;
  /** VN (OP) หรือ AN (IP) จาก STM ไม่มีใช้ของ REP ; null = หาไม่ได้ */
  ref: string | null;
  pid: string | null;
  full_name: string | null;
  service_date: string | null;
  discharge_at: string | null;
  proj: string | null;
  main_inscl: string | null;
  adjrw: string | null;
  claim_total: string | null;
  paid_total: string;
  fund_amounts: Record<string, number>;
  transfer_date: string;
};

export type StmCaseSummary = { n: number; no_ref: number; claim: string | null; paid: string | null };
/** ไฟล์ของ doc ที่เลือก (null = ไม่ได้เลือก หรือไม่พบ) */
export type StmCaseFile = { doc_no: string; paid_total: string; deduction: string; net_total: string; transfer_date: string } | null;
export type StmCasesPage = { rows: StmCaseRow[]; total: number; summary: StmCaseSummary; file: StmCaseFile };

/** ข้อความ 400 เมื่อ Excel เกินเพดาน (null = ส่งออกได้) ; doc เดียวไม่ตรวจเพราะไฟล์เดียวไม่เกินพันแถว */
export function exportLimitError(n: number, max: number, isDoc: boolean): string | null {
  if (isDoc || n <= max) return null;
  return `ส่งออก Excel ได้ไม่เกิน ${max.toLocaleString("en-US")} แถว (ตอนนี้ ${n.toLocaleString("en-US")} แถว) เลือกปีงบ ช่วงวันที่ หรือ Statement ให้แคบลงก่อน`;
}

export type CaseFilter =
  | { kind: "doc"; doc: string }
  | { kind: "all" }
  | { kind: "fy"; fy: number; start: string; end: string }
  | { kind: "range" };

/**
 * doc (เลขที่ Statement ตรงตัว) มาก่อนทุกตัวกรองช่วงเวลา เพราะหน้าแสดงทั้ง Statement ; fy ว่าง = ทุกปีงบ,
 * ปี พ.ศ. ในช่วง backYears ปีก่อนถึงปีงบปัจจุบัน = 1 ต.ค.–30 ก.ย. ของวันรับบริการ, "range" = route อ่าน start/end เอง
 */
export function parseCaseFilter(params: URLSearchParams, currentFy: number, backYears: number): { ok: true; filter: CaseFilter } | { ok: false; error: string } {
  const doc = (params.get("doc") ?? "").trim();
  if (doc) return doc.length > MAX_DOC ? { ok: false, error: `doc ยาวได้ไม่เกิน ${MAX_DOC} ตัวอักษร` } : { ok: true, filter: { kind: "doc", doc } };
  const fy = params.get("fy") ?? "";
  if (!fy) return { ok: true, filter: { kind: "all" } };
  if (fy === RANGE) return { ok: true, filter: { kind: "range" } };
  const y = /^\d{4}$/.test(fy) ? Number(fy) : NaN;
  if (!(y >= currentFy - backYears && y <= currentFy)) return { ok: false, error: `fy ต้องเป็นปีงบ ${currentFy - backYears}–${currentFy} หรือ ${RANGE}` };
  return { ok: true, filter: { kind: "fy", fy: y, start: `${y - 544}-10-01`, end: `${y - 543}-09-30` } };
}
