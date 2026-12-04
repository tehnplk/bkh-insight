import type { NextRequest } from "next/server";
import { insightQuery, insightTransaction } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type GridPage, type RowGetters } from "@/lib/grid-query";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { loadNames } from "../../fwf-card/data";
import { dunningUser, fail, loadDebtRows, loadPatients, loadPttypeNames } from "../data";
import { AGENCY_LABEL, STAGE_LABEL, isAgencyDebt, keyOf, parseAgency, type AgencyStatus, type Item } from "../dunning";

/** หนี้เรียกเก็บหน่วยงาน (16/44) หนึ่งแถวต่อหนี้ */
export type AgencyRow = Omit<Item, "agency"> & {
  key: string; name: string | null; pttype_name: string | null;
  status: AgencyStatus | "none"; status_date: string | null; note: string | null; status_by: string | null;
};
export type AgencyPage = GridPage<AgencyRow> & { summary: Record<AgencyStatus | "none", { count: number; total: number }> };

const SORTABLE = ["ref_date", "hn", "name", "pttype", "balance", "status", "status_date"] as const;
const FILTERABLE = ["pttype", "status", "patient_type"] as const;
const GET_COL: RowGetters<AgencyRow, (typeof FILTERABLE)[number]> = { pttype: (r) => r.pttype, status: (r) => r.status, patient_type: (r) => r.patient_type };

// รายการหนี้เรียกเก็บหน่วยงานที่คงเหลือ > 0 พร้อมสถานะ (สัญญา DataGrid ในหน่วยความจำ) ค้นด้วย HN ชื่อ VN AN
export async function GET(request: NextRequest) {
  if (!(await dunningUser())) return fail("unauthorized", 401);
  const params = request.nextUrl.searchParams;
  const grid = parseGridQuery(params, SORTABLE);
  if (!grid.ok) return fail(grid.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const cf = parseColumnFilters(params, FILTERABLE);
  if (!cf.ok) return fail(cf.error);

  const { patients, noHn, agency } = await loadPatients(insightQuery, todayIso());
  const items = [
    ...patients.flatMap((p) => p.items),
    ...noHn.map(({ agency: agency_debt, ...d }) => ({ ...d, stage: "agency" as const, sent: 0, next_round: null, due_on: null, agency_debt, agency: agency.get(keyOf(d)) ?? null })),
  ].filter((i) => i.agency_debt);
  const [names, ptNames] = await Promise.all([loadNames(items.flatMap((i) => (i.hn ? [i.hn] : []))), loadPttypeNames(items.flatMap((i) => (i.pttype ? [i.pttype] : [])))]);
  const all: AgencyRow[] = items.map(({ agency: a, ...i }) => ({
    ...i, key: keyOf(i), name: i.hn ? names.get(i.hn) ?? null : null, pttype_name: i.pttype ? ptNames.get(i.pttype) ?? null : null,
    status: a?.status ?? "none", status_date: a?.status_date ?? null, note: a?.note || null, status_by: a?.created_by ?? null,
  }));

  const needle = q.toLowerCase();
  const searched = needle ? all.filter((r) => [r.hn, r.name, r.vn, r.an].some((v) => v?.toLowerCase().includes(needle))) : all;
  const { filters, facet, facetQ } = cf.query;
  if (facet) return Response.json(facetRows(filterRows(searched, filters, GET_COL, facet), GET_COL[facet], facetQ));
  const rows = filterRows(searched, filters, GET_COL);
  const key = sort ?? "ref_date";
  const sign = dir === "desc" ? -1 : 1;
  const val = (r: AgencyRow) => (key === "balance" ? Number(r.balance) : r[key]);
  rows.sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th")) * sign || a.key.localeCompare(b.key);
  });

  if (format === "xlsx") {
    const out = rows.map((r) => ({ ...r, balance: Number(r.balance), status_text: AGENCY_LABEL[r.status], stage_text: r.stage === "agency" ? "" : STAGE_LABEL[r.stage], pttype_text: `${r.pttype ?? ""} ${r.pttype_name ?? ""}`.trim() }));
    return xlsxResponse<(typeof out)[number]>(`ar-agency-${todayIso()}.xlsx`, [
      { key: "pttype_text", header: "สิทธิ/หน่วยงาน", width: 30 },
      { key: "patient_type", header: "OP/IP", width: 6 },
      { key: "hn", header: "HN", width: 10 },
      { key: "name", header: "ชื่อ-สกุล", width: 28 },
      { key: "vn", header: "VN", width: 14 },
      { key: "an", header: "AN", width: 12 },
      { key: "service_date", header: "วันรับบริการ/admit", width: 12 },
      { key: "ref_date", header: "วันที่ของหนี้", width: 12 },
      { key: "balance", header: "คงเหลือ (บาท)", width: 14, type: "money" },
      { key: "status_text", header: "สถานะเรียกเก็บ", width: 20 },
      { key: "status_date", header: "วันที่สถานะ", width: 12 },
      { key: "note", header: "หมายเหตุ", width: 30 },
      { key: "status_by", header: "ผู้บันทึก", width: 20 },
      { key: "stage_text", header: "ทวงผู้ป่วย", width: 16 },
    ], out);
  }

  const summary = Object.fromEntries((["none", "billed", "refused"] as const).map((s) => {
    const xs = all.filter((r) => r.status === s);
    return [s, { count: xs.length, total: xs.reduce((t, r) => t + Math.round(Number(r.balance) * 100), 0) / 100 }];
  })) as AgencyPage["summary"];
  return Response.json({ rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, summary } satisfies AgencyPage);
}

const INSERT_SQL = `INSERT INTO ar_agency_status_log (patient_type, ref, status, status_date, note, created_by)
SELECT t, r, $3, $4, $5, $6 FROM unnest($1::text[], $2::text[]) AS u(t, r)`;

/** POST { refs, status, status_date, note } บันทึกสถานะเรียกเก็บหน่วยงาน (ต่อท้าย) เฉพาะหนี้เรียกเก็บหน่วยงานที่ยังค้าง */
export async function POST(request: Request) {
  const user = await dunningUser();
  if (!user) return fail("unauthorized", 401);
  const body = parseAgency(await request.json().catch(() => null), todayIso());
  if (!body.ok) return fail(body.error);
  const { refs, status, status_date, note } = body.value;
  const n = await insightTransaction(async (tx) => {
    const open = new Set((await loadDebtRows(tx)).filter(isAgencyDebt).map(keyOf));
    if (!refs.every((r) => open.has(keyOf(r)))) return null;
    await tx(INSERT_SQL, [refs.map((r) => r.patient_type), refs.map((r) => r.ref), status, status_date, note, user.name]);
    return refs.length;
  });
  if (n == null) return fail("มีรายการที่ไม่ใช่หนี้เรียกเก็บหน่วยงานที่ยังค้าง โหลดหน้าใหม่แล้วลองอีกครั้ง", 409);
  return Response.json({ saved: n });
}
