import type { NextRequest } from "next/server";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { hisQuery, insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type GridPage, type RowGetters } from "@/lib/grid-query";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { badRequest, isAuthed, unauthorized } from "../_lib/fund";
import { FY_BACK, fiscalYearOf, parseFiscalYear } from "../uc-dashboard/dashboard";
import {
  STATUS_LABEL, hsubMissing, reconcile, summarize, toLine,
  type ReconcileRow, type ReconcileStatus, type ReconcileSummary, type SmtApiRow, type SmtLine, type StmFileInput,
} from "./reconcile";

/** smt_fetched_at = เวลาที่ดึง SMT จริง (ISO UTC) ของข้อมูลใน cache ; null = ดึงไม่สำเร็จ */
export type SmtReconcilePage = GridPage<ReconcileRow> & { summary: ReconcileSummary; smt_error: string | null; smt_fetched_at: string | null };

// SMT ของ สปสช. เป็น API สาธารณะ (ไม่ต้อง login) หนึ่ง request คืนทุกรายการโอนในช่วงวันที่ (budgetYear ไม่มีผล กรองด้วยวันที่โอนเท่านั้น)
const SMT_URL = "https://smt.nhso.go.th/smtf/api/budgetreport/budgetSummaryByVendorReport/search";
const SMT_TIMEOUT_MS = 20_000;
/** POST ดึงใหม่: ข้อมูลใน cache อายุไม่ถึงค่านี้ใช้ของเดิม กันกดถี่จนยิง SMT รัว */
const REFRESH_MIN_AGE_MS = 30_000;
const smtTag = (fy: number) => `smt-reconcile:${fy}`;

const SORTABLE = ["key", "period_month", "patient_type", "smt_date", "smt_total", "stm_doc", "stm_total", "hsub_total", "diff", "status"] as const;
const FILTER_GET = {
  key: (r) => r.key,
  period_month: (r) => r.period_month,
  patient_type: (r) => r.patient_type,
  stm_doc: (r) => r.stm_doc,
  status: (r) => r.status,
} satisfies RowGetters<ReconcileRow, string>;
type FilterKey = keyof typeof FILTER_GET;
const FILTERABLE = Object.keys(FILTER_GET) as FilterKey[];

/** "2026-11-19" -> "19/11/2569" (รูปแบบวันที่ของ SMT) */
const beDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${+iso.slice(0, 4) + 543}`;

// รายการโอนสิทธิ UC ทั้งปีงบ fy ถึงสิ้นปีงบถัดไป (โอนเพิ่ม/อุทธรณ์ของงวดปีนี้มาถึงปีหน้า) ใช้ราว 2-3 วินาที
// cache สั้น (cacheLife "minutes") แค่กันยิงซ้ำตอนเรียง/กรอง/เปลี่ยนหน้า error ไม่ถูก cache ; ปุ่ม "ดึงใหม่" (POST) ล้างด้วย tag ของปีงบ
async function loadSmt(fy: number, end: string): Promise<{ lines: SmtLine[]; fetched_at: string }> {
  "use cache";
  cacheLife("minutes");
  cacheTag(smtTag(fy));
  const [cfg] = await hisQuery<{ hospitalcode: string | null }>("SELECT hospitalcode FROM opdconfig LIMIT 1");
  const hcode = String(cfg?.hospitalcode ?? "").trim();
  if (!/^\d{5}$/.test(hcode)) throw new Error("ไม่พบรหัสหน่วยบริการ (opdconfig.hospitalcode)");
  const res = await fetch(SMT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      vendorSearchConditionCode: "2", vendorId5Digit: hcode, budgetSource: "UC", budgetYear: "",
      transferStartDate: `01/10/${fy - 1}`, transferEndDate: beDate(end), hospType: "", isTest: "",
    }),
    signal: AbortSignal.timeout(SMT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`SMT ตอบ HTTP ${res.status}`);
  const body = (await res.json()) as { status?: string; datas?: SmtApiRow[] };
  if (body.status !== "success" || !Array.isArray(body.datas)) throw new Error("SMT ตอบรูปแบบที่ไม่รู้จัก");
  return { lines: body.datas.map(toLine), fetched_at: new Date().toISOString() };
}

/** วันโอนสุดท้ายที่ดึง: สิ้นปีงบถัดไป หรือวันนี้ถ้ายังไม่ถึง */
function smtEnd(fy: number, today: string) {
  const nextFyEnd = `${fy - 542}-09-30`;
  return nextFyEnd < today ? nextFyEnd : today;
}

const smtErrorText = (e: Error) => `ดึงข้อมูล SMT ไม่สำเร็จ: ${e.name === "TimeoutError" ? "หมดเวลารอ" : e.message}`;

/** ปีงบจาก ?fy= (ไม่ส่ง = ปีงบปัจจุบัน) ; null = ไม่ถูกต้อง */
function parseFy(params: URLSearchParams, today: string) {
  const currentFy = fiscalYearOf(today);
  return params.get("fy") ? parseFiscalYear(params.get("fy")!, currentFy) : currentFy;
}
const badFy = (today: string) => badRequest(`ดูได้เฉพาะเดือนบริการในปีงบ ${fiscalYearOf(today) - FY_BACK}–${fiscalYearOf(today)}`);

// $1, $2 = เดือนบริการแรก/สุดท้ายของปีงบ ; hsub_total = รายงานพึงจ่าย รพ.สต. ที่แนบกับไฟล์ (ไม่มี = null)
const STM_SQL = `SELECT f.doc_no, f.patient_type, f.period_month, f.run_no, f.transfer_date, f.net_total, h.net_total AS hsub_total
FROM stm_file f
LEFT JOIN stm_hsub_file h ON h.stm_file_id = f.id
WHERE f.scheme = 'UCS' AND f.period_month BETWEEN $1 AND $2
ORDER BY f.period_month, f.patient_type, f.run_no`;

function sortRows(rows: ReconcileRow[], sort: (typeof SORTABLE)[number], dir: "asc" | "desc") {
  const sign = dir === "desc" ? -1 : 1;
  return rows.toSorted((a, b) => {
    const x = a[sort], y = b[sort];
    if (x === y) return a.key.localeCompare(b.key);
    if (x === null) return 1; // ว่างไว้ท้ายเสมอ
    if (y === null) return -1;
    return sign * (typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y)));
  });
}

const matches = (r: ReconcileRow, q: string) =>
  [r.key, r.stm_doc, r.batches, ...r.lines.map((l) => l.ref)].some((v) => v?.toLowerCase().includes(q.toLowerCase()));

export async function GET(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const params = request.nextUrl.searchParams;
  const today = todayIso();
  const fy = parseFy(params, today);
  if (fy === null) return badFy(today);
  const grid = parseGridQuery(params, SORTABLE);
  if (!grid.ok) return badRequest(grid.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const cf = parseColumnFilters<FilterKey>(params, FILTERABLE);
  if (!cf.ok) return badRequest(cf.error);
  const { filters, facet, facetQ } = cf.query;

  const [smt, files] = await Promise.all([
    loadSmt(fy, smtEnd(fy, today)).then(
      (r) => ({ ...r, error: null }),
      (e: Error) => ({ lines: [] as SmtLine[], fetched_at: null, error: smtErrorText(e) }),
    ),
    insightQuery<StmFileInput>(STM_SQL, [`${fy - 544}-10-01`, `${fy - 543}-09-01`]),
  ]);

  const all = reconcile(smt.lines, files, fy).filter((r) => !q || matches(r, q));
  if (facet) {
    return Response.json(facetRows(filterRows(all, filters, FILTER_GET, facet), FILTER_GET[facet], facetQ, facet === "status" ? (v) => STATUS_LABEL[v as ReconcileStatus] ?? v : undefined));
  }
  const rows = sortRows(filterRows(all, filters, FILTER_GET), sort ?? "key", sort ? dir : "asc");

  if (format === "xlsx") {
    return xlsxResponse(
      `smt-reconcile-${fy}.xlsx`,
      [
        { key: "key", header: "งวด", width: 12 },
        { key: "patient_type", header: "OP/IP", width: 8 },
        { key: "smt_date", header: "วันที่โอนล่าสุด (SMT)", width: 14 },
        { key: "batches", header: "ชุดโอน (SMT)", width: 20 },
        { key: "smt_total", header: "ยอดโอน SMT (บาท)", width: 16, type: "money" },
        { key: "stm_doc", header: "เลขที่ STM", width: 24 },
        { key: "stm_total", header: "ยอดโอนสุทธิ STM (บาท)", width: 16, type: "money" },
        { key: "hsub_total", header: "รพ.สต. Hsub (บาท)", width: 14, type: "money" },
        { key: "diff", header: "ส่วนต่าง SMT − (STM + Hsub) (บาท)", width: 18, type: "money" },
        { key: "status_label", header: "สถานะ", width: 24 },
      ],
      rows.map((r) => ({ ...r, status_label: `${STATUS_LABEL[r.status]}${hsubMissing(r) ? " (ยังไม่นำเข้า Hsub)" : ""}` })),
    );
  }
  const body: SmtReconcilePage = {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
    summary: summarize(rows),
    smt_error: smt.error,
    smt_fetched_at: smt.fetched_at,
  };
  return Response.json(body);
}

/** ปุ่ม "ดึงใหม่": ล้าง cache SMT ของปีงบ (?fy=) ให้ GET ถัดไปดึงสดจาก SMT ; revalidateTag เพราะ updateTag ใช้ได้แค่ใน Server Action */
export async function POST(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const today = todayIso();
  const fy = parseFy(request.nextUrl.searchParams, today);
  if (fy === null) return badFy(today);
  try {
    // cache ว่างจะดึงสดตรงนี้เลย (อายุ ~0) จึงไม่ต้องล้าง
    const { fetched_at } = await loadSmt(fy, smtEnd(fy, today));
    if (Date.now() - Date.parse(fetched_at) >= REFRESH_MIN_AGE_MS) revalidateTag(smtTag(fy), { expire: 0 });
  } catch (e) {
    return Response.json({ error: smtErrorText(e as Error) }, { status: 502 });
  }
  return Response.json({ ok: true });
}
