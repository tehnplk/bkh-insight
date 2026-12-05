import type { NextRequest } from "next/server";
import { cacheLife, cacheTag } from "next/cache";
import { insightQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, isAuthed, unauthorized } from "../_lib/fund";
import { fiscalYearOf, fiscalYearRange, parseFiscalYear } from "../uc-dashboard/dashboard";
import { buildCards, type DebtRaw, type RepDateRaw, type RepRaw, type SchemesResponse, type SmtRaw, type StmRaw } from "./schemes";

// SQL ทั้ง 5 ผ่าน prove-query กับฐาน insight แล้ว ; $1 = 1 ต.ค. ต้นปีงบ, $2 = สิ้นปีงบหรือวันนี้ (ปีงบปัจจุบัน)
// REP ล่าสุดต่อ VN (OP ตามวันรับบริการ) / AN (IP ตามวันจำหน่าย) ต่อ scheme เพราะ tran_id ชนข้าม scheme
const REP_SQL = `WITH latest AS ((SELECT DISTINCT ON (scheme, seq_no) scheme, 'OP'::text AS pt, net_nhso, net_affiliation, error_codes, claim_total, adjrw FROM rep_row WHERE patient_type = 'OP' AND seq_no IS NOT NULL AND admit_at >= $1::date AND admit_at < ($2::date + 1) ORDER BY scheme, seq_no, tran_id::bigint DESC) UNION ALL (SELECT DISTINCT ON (scheme, an) scheme, 'IP', net_nhso, net_affiliation, error_codes, claim_total, adjrw FROM rep_row WHERE patient_type = 'IP' AND an IS NOT NULL AND discharge_at >= $1::date AND discharge_at < ($2::date + 1) ORDER BY scheme, an, tran_id::bigint DESC)) SELECT scheme, pt, COUNT(*) AS n, COUNT(*) FILTER (WHERE cardinality(error_codes) = 0) AS passed, COUNT(*) FILTER (WHERE cardinality(error_codes) > 0) AS failed, SUM(claim_total) FILTER (WHERE cardinality(error_codes) > 0) AS failed_claim, SUM(net_nhso + COALESCE(net_affiliation, 0)) AS comp, AVG(adjrw) FILTER (WHERE pt = 'IP' AND adjrw > 0) AS cmi FROM latest GROUP BY scheme, pt`;
// STM ตามเดือนบริการ ; $2 ที่นี่ = 1 ก.ย. ของปีงบ (period_month เป็นวันที่ 1 ของเดือน)
const STM_SQL = `SELECT scheme, patient_type, COUNT(*) AS files, SUM(net_total) AS net, MAX(period_month)::text AS last_period FROM stm_file WHERE period_month BETWEEN $1::date AND $2::date GROUP BY 1, 2`;
// วันที่บริการล่าสุดของ REP ที่นำเข้า ไม่ผูกปีงบ
const REP_DATES_SQL = `SELECT scheme, max(admit_at) FILTER (WHERE patient_type='OP')::date AS rep_op, max(discharge_at) FILTER (WHERE patient_type='IP')::date AS rep_ip FROM rep_row GROUP BY scheme`;
// ลูกหนี้ที่ตั้งในปีงบ (ref_date) คงเหลือ = ทุก source ของ ref
const DEBT_SQL = `WITH s AS (SELECT l.patient_type, l.ref, COALESCE(l.vn, l.an) AS k, l.pttype FROM ar_ledger l WHERE l.kind = 'set' AND l.source IN ('rcpt_debt','ipt') AND l.ref_date BETWEEN $1::date AND $2::date), d AS (SELECT s.patient_type, s.k, s.pttype, SUM(l.amount) AS balance FROM s JOIN ar_ledger l ON l.patient_type = s.patient_type AND l.ref = s.ref GROUP BY s.patient_type, s.k, s.pttype) SELECT COALESCE(rp.right_code, '?') AS right_code, d.patient_type, COUNT(DISTINCT d.k) FILTER (WHERE d.balance > 0) AS open_n, SUM(d.balance) AS balance FROM d LEFT JOIN ar_right_pttype rp ON rp.pttype = d.pttype GROUP BY 1, 2`;
const SMT_SQL = `SELECT split_part(smt_key, '|', 1) AS src, SUM(amount) AS fy_amount, COUNT(*) FILTER (WHERE receipt_date IS NULL) AS pending_n, SUM(amount) FILTER (WHERE receipt_date IS NULL) AS pending FROM ar_transfer WHERE source = 'smt' AND cancelled_at IS NULL AND transfer_date BETWEEN $1::date AND $2::date GROUP BY 1`;

// REP ทั้งปีงบใช้ราว 1.5 วินาที จึง cache ต่อปีงบ ; ปีงบที่จบแล้วเปลี่ยนน้อย (days) ปีงบปัจจุบัน end = วันนี้ จึงขึ้น entry ใหม่ทุกวัน
async function loadSchemes(fy: number, start: string, end: string, lastMonth: string, live: boolean): Promise<SchemesResponse> {
  "use cache";
  if (live) cacheLife("minutes");
  else cacheLife("days");
  cacheTag(`schemes:${fy}`);
  const range = [start, end];
  const [rep, stm, repDates, debts, smt] = await Promise.all([
    insightQuery<RepRaw>(REP_SQL, range),
    insightQuery<StmRaw>(STM_SQL, [start, lastMonth]),
    insightQuery<RepDateRaw>(REP_DATES_SQL, []),
    insightQuery<DebtRaw>(DEBT_SQL, range),
    insightQuery<SmtRaw>(SMT_SQL, range),
  ]);
  return { fy, cards: buildCards({ rep, stm, repDates, debts, smt }) };
}

/** GET ?fy= ปีงบ พ.ศ. (ไม่ส่ง = ปีงบปัจจุบัน) -> การ์ดทุกสิทธิ */
export async function GET(request: NextRequest) {
  // auth อ่าน cookie จึงเช็คนอกฟังก์ชันที่ cache
  if (!(await isAuthed())) return unauthorized();
  const today = todayIso();
  const currentFy = fiscalYearOf(today);
  const raw = request.nextUrl.searchParams.get("fy");
  const fy = raw ? parseFiscalYear(raw, currentFy) : currentFy;
  if (fy === null) return badRequest("fy ไม่ถูกต้อง");
  const { start, end } = fiscalYearRange(fy, today);
  return Response.json(await loadSchemes(fy, start, end, `${fy - 543}-09-01`, fy === currentFy));
}
