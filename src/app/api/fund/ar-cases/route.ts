import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import { parseColumnFilters, parseGridQuery } from "@/lib/grid-query";
import { columnFilterWhere, loadFacet, type ColumnFilterDefs, type SqlValue } from "@/lib/column-filter-sql";
import { formatThaiDate } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { attachPatients, loadNames } from "../fwf-card/data";
import { CASE_STATUS_LABEL, REASON_LABELS, SOURCE_LABEL, parseCasePatch, reasonLabel, type CasePage, type CaseRow } from "./cases";
import { caseSession } from "./session";
import { STALE_SQL } from "./sql";

// ทะเบียนรายที่ระบบพักไว้ (/fund/ar-cases): GET สัญญา DataGrid, PATCH บันทึกผลตรวจ ; มีข้อมูลผู้ป่วย จึงเปิดได้เฉพาะ admin และกลุ่มงานประกัน/การเงิน
// proxy.ts ตรวจแค่ว่า login แล้ว route จึงตรวจทั้ง 401 และ 403 เอง (caseSession)

const SORTABLE = ["first_seen_at", "last_seen_at", "reviewed_at", "amount", "status", "patient_type", "reason", "owner_name"] as const;
// $1 = VN/AN/เลขที่ลูกหนี้ ตรงตัว (null = ไม่ค้น)
const WHERE = "WHERE ($1::text IS NULL OR c.vn = $1 OR c.an = $1 OR c.ref = $1)";
const FILTER_DEFS: ColumnFilterDefs = {
  status: { expr: "c.status", labels: CASE_STATUS_LABEL },
  reason: { expr: "c.reason", labels: REASON_LABELS },
  source: { expr: "c.source", labels: SOURCE_LABEL },
  patient_type: { expr: "c.patient_type" },
  // ไม่มีคอลัมน์: ตั้งจากปุ่มในแถบสรุป
  stale: { expr: `CASE WHEN ${STALE_SQL} THEN '1' ELSE '0' END`, labels: { 1: "ค้างตรวจ", 0: "ตรวจแล้ว" } },
};
const FILTERABLE = Object.keys(FILTER_DEFS);
const COLS = `c.id::text AS id, c.patient_type, c.ref, c.vn, c.an, c.reason, c.source, c.doc, c.amount, c.first_seen_at, c.last_seen_at, c.status,
  c.owner_name, c.reviewed_at, c.reviewed_by, c.decision, c.closed_at, c.closed_by, c.updated_at, ${STALE_SQL} AS stale`;
const SUMMARY_SQL = `SELECT count(*) FILTER (WHERE c.status = 'open')::int AS open, count(*) FILTER (WHERE c.status = 'checking')::int AS checking,
  count(*) FILTER (WHERE ${STALE_SQL})::int AS stale
FROM ar_case c`;

type Raw = Omit<CaseRow, "hn" | "patient_name">;
/** HN และชื่ออ่านสดจาก HOSxP ตาม VN/AN (SQL ของ fwf-card) ; ไม่พบ = null */
async function withPatients(rows: Raw[]): Promise<CaseRow[]> {
  const hns = await attachPatients(rows.map((r) => ({
    source: r.patient_type === "OP" ? "rcpt_debt" : "ipt", ref: r.ref, vn: r.vn, an: r.an, patient_type: r.patient_type, ref_date: null, pttype: null,
    hipdata_code: null, hospmain: null, hospmain_chwpart: null, account_code: null, balance: 0,
  })));
  const names = await loadNames(hns.flatMap((d) => (d.hn ? [d.hn] : [])));
  return rows.map((r, i) => {
    const hn = hns[i].hn;
    return { ...r, hn, patient_name: hn ? (names.get(hn) ?? null) : null };
  });
}

export async function GET(request: NextRequest) {
  const { error } = await caseSession();
  if (error) return error;
  const sp = request.nextUrl.searchParams;
  const parsed = parseGridQuery(sp, SORTABLE);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const { page, pageSize, sort, dir, q, format } = parsed.query;
  const cf = parseColumnFilters(sp, FILTERABLE);
  if (!cf.ok) return Response.json({ error: cf.error }, { status: 400 });
  const { filters, facet, facetQ } = cf.query;
  const cfw = columnFilterWhere(FILTER_DEFS, filters, facet, "pg", 2);
  // ค่าเริ่มต้นแสดงเฉพาะที่ยังไม่ปิด จนกว่าจะเลือกสถานะเอง
  const open = !filters.status?.length && facet !== "status" ? " AND c.status <> 'closed'" : "";
  const where = `${WHERE}${open}${cfw.parts.map((p) => ` AND ${p}`).join("")}`;
  const args = [q?.trim() || null, ...cfw.params] as SqlValue[];
  if (facet) return Response.json(await loadFacet(insightQuery, FILTER_DEFS, facet, facetQ, "FROM ar_case c", { sql: where, params: args }, "pg"));
  // sort มาจาก allowlist ; ไม่ส่ง sort = พบใหม่ก่อน (parseGridQuery ให้ dir asc เป็นค่าเริ่มต้น จึงไม่ใช้ dir เมื่อไม่มี sort)
  const select = `SELECT ${COLS} FROM ar_case c ${where}
ORDER BY c.${sort ?? "first_seen_at"} ${sort && dir === "asc" ? "ASC" : "DESC"} NULLS LAST, c.id DESC`;

  if (format === "xlsx") {
    const rows = (await withPatients(await insightQuery<Raw>(select, args))).map((r) => ({
      ...r,
      key: r.vn ?? r.an ?? "",
      reason_label: reasonLabel(r.source, r.reason),
      source_label: SOURCE_LABEL[r.source],
      status_label: CASE_STATUS_LABEL[r.status],
      first_seen: formatThaiDate(r.first_seen_at),
      last_seen: formatThaiDate(r.last_seen_at),
      reviewed: r.reviewed_at ? formatThaiDate(r.reviewed_at) : "",
    }));
    return xlsxResponse<(typeof rows)[number]>("ar-cases.xlsx", [
      { key: "first_seen", header: "วันที่พบ", width: 14 },
      { key: "patient_type", header: "OP/IP", width: 8 },
      { key: "key", header: "VN/AN", width: 14 },
      { key: "ref", header: "เลขที่หนี้", width: 14 },
      { key: "hn", header: "HN", width: 10 },
      { key: "patient_name", header: "ชื่อ-สกุล", width: 24 },
      { key: "reason_label", header: "เหตุ", width: 30 },
      { key: "source_label", header: "แหล่ง", width: 10 },
      { key: "doc", header: "เอกสาร", width: 28 },
      { key: "amount", header: "ยอด (บาท)", width: 14, type: "money" },
      { key: "status_label", header: "สถานะ", width: 12 },
      { key: "owner_name", header: "ผู้รับผิดชอบ", width: 20 },
      { key: "reviewed", header: "ตรวจล่าสุด", width: 14 },
      { key: "reviewed_by", header: "ผู้ตรวจ", width: 20 },
      { key: "decision", header: "ผลตรวจ/คำตัดสิน", width: 40 },
      { key: "last_seen", header: "ระบบพบล่าสุด", width: 14 },
    ], rows);
  }

  const [raw, [{ total }], [summary]] = await Promise.all([
    insightQuery<Raw>(`${select}
LIMIT $${args.length + 1} OFFSET $${args.length + 2}`, [...args, pageSize, (page - 1) * pageSize]),
    insightQuery<{ total: number }>(`SELECT count(*)::int AS total FROM ar_case c ${where}`, args),
    insightQuery<CasePage["summary"]>(SUMMARY_SQL),
  ]);
  const body: CasePage = { rows: await withPatients(raw), total, summary };
  return Response.json(body);
}

/**
 * บันทึกผลตรวจ: สถานะ ผู้รับผิดชอบ ผลตรวจ/คำตัดสิน (บังคับเมื่อปิดเรื่อง) + แถว log ใน statement เดียว ; ผู้ตรวจจาก session
 * updated_at ต้องเท่าค่าที่ฟอร์มเห็น ไม่งั้น 409 (มีคนบันทึกหรือระบบพักซ้ำระหว่างนั้น)
 */
const PATCH_SQL = `WITH up AS (
  UPDATE ar_case c SET status = $2::text, owner_name = $3::text, decision = $4::text, reviewed_at = now(), reviewed_by = $5::text, updated_at = now(),
    closed_at = CASE WHEN $2::text = 'closed' THEN COALESCE(c.closed_at, now()) END,
    closed_by = CASE WHEN $2::text = 'closed' THEN COALESCE(c.closed_by, $5::text) END
  WHERE c.id = $1 AND c.updated_at = $6::timestamptz
  RETURNING c.id, c.status, c.decision
)
INSERT INTO ar_case_log (case_id, by_name, action, status, note)
SELECT id, $5::text, CASE WHEN status = 'closed' THEN 'close' ELSE 'review' END, status, decision FROM up
RETURNING case_id::text AS id`;

export async function PATCH(request: Request) {
  const { error, name } = await caseSession();
  if (error) return error;
  if (!name) return Response.json({ error: "ไม่พบชื่อผู้ใช้ใน session" }, { status: 400 });
  const body = parseCasePatch(await request.json().catch(() => null));
  if ("error" in body) return Response.json({ error: body.error }, { status: 400 });
  const [done] = await insightQuery<{ id: string }>(PATCH_SQL, [body.id, body.status, body.owner_name, body.decision, name, body.updated_at]);
  if (done) return Response.json({ id: done.id });
  const [exists] = await insightQuery<{ id: string }>("SELECT id::text AS id FROM ar_case WHERE id = $1", [body.id]);
  if (!exists) return Response.json({ error: "ไม่พบรายการนี้" }, { status: 404 });
  return Response.json({ error: "ยังไม่ได้บันทึก: มีคนบันทึกหรือระบบพักรายนี้ซ้ำหลังจากที่เปิดไว้ โหลดรายการใหม่ ตรวจผลล่าสุด แล้วบันทึกอีกครั้ง" }, { status: 409 });
}
