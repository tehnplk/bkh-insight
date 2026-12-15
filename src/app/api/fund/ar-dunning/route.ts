import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type GridPage, type RowGetters } from "@/lib/grid-query";
import { todayIso } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { loadNames } from "../fwf-card/data";
import { dunningUser, fail, loadPatients, loadPttypeNames } from "./data";
import { STAGE_LABEL, cents, type Item, type Patient, type Stage } from "./dunning";

/** แถวต่อผู้ป่วย (ชื่ออ่านสดจาก HOSxP) items = หนี้ทุกรายการที่ค้างของ HN */
export type DunningRow = Omit<Patient, "items"> & { name: string | null; items: Item[]; rights: { pttype: string; name: string | null }[]; patient_types: ("OP" | "IP")[] };
export type DunningSummary = {
  stages: Record<Stage, number>;
  letter_total: number;
  no_hn: { count: number; total: number };
  rules: { wait_days: number; interval_months: number; max_rounds: number };
};
export type DunningPage = GridPage<DunningRow> & { summary: DunningSummary };

const SORTABLE = ["hn", "name", "debts", "total", "letter_total", "round", "last_sent", "next_due", "stage"] as const;
const FILTERABLE = ["stage", "last_round", "rights", "patient_types"] as const;
const GET_COL: RowGetters<DunningRow, (typeof FILTERABLE)[number]> = { stage: (r) => r.stage, last_round: (r) => String(r.last_round), rights: (r) => r.rights.map((x) => x.pttype), patient_types: (r) => r.patient_types };
const rightText = (x: { pttype: string; name: string | null }) => `${x.pttype} ${x.name ?? ""}`.trim();

// รายชื่อผู้ป่วยที่มีหนี้ .106/.107 ค้าง (สัญญา DataGrid กรอง/เรียงในหน่วยความจำ) ค้นด้วย HN, ชื่อ, VN, AN
export async function GET(request: NextRequest) {
  if (!(await dunningUser())) return fail("unauthorized", 401);
  const params = request.nextUrl.searchParams;
  const grid = parseGridQuery(params, SORTABLE);
  if (!grid.ok) return fail(grid.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const cf = parseColumnFilters(params, FILTERABLE);
  if (!cf.ok) return fail(cf.error);

  const { patients, setting, noHn } = await loadPatients(insightQuery, todayIso());
  const codes = [...new Set(patients.flatMap((p) => p.items.flatMap((i) => (i.pttype ? [i.pttype] : []))))];
  const [names, ptNames] = await Promise.all([loadNames(patients.map((p) => p.hn)), loadPttypeNames(codes)]);
  const all: DunningRow[] = patients.map((p) => ({
    ...p,
    name: names.get(p.hn) ?? null,
    rights: [...new Set(p.items.flatMap((i) => (i.pttype ? [i.pttype] : [])))].map((pttype) => ({ pttype, name: ptNames.get(pttype) ?? null })),
    patient_types: (["OP", "IP"] as const).filter((t) => p.items.some((i) => i.patient_type === t)),
  }));
  const rightName = (v: string) => rightText({ pttype: v, name: ptNames.get(v) ?? null });

  const needle = q.toLowerCase();
  const searched = needle
    ? all.filter((r) => r.hn.toLowerCase().includes(needle) || r.name?.toLowerCase().includes(needle) || r.items.some((i) => i.vn === q || i.an === q))
    : all;
  const { filters, facet, facetQ } = cf.query;
  if (facet) return Response.json(facetRows(filterRows(searched, filters, GET_COL, facet), GET_COL[facet], facetQ, facet === "rights" ? rightName : undefined));
  const rows = filterRows(searched, filters, GET_COL);
  const key = sort ?? "stage";
  const order: Stage[] = ["due", "interval", "wait", "agency", "done"];
  const val = (r: DunningRow) => (key === "stage" ? order.indexOf(r.stage) : r[key]);
  const sign = dir === "desc" ? -1 : 1;
  rows.sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th")) * sign || a.hn.localeCompare(b.hn);
  });

  if (format === "xlsx") {
    const out = rows.map((r) => ({ ...r, stage_text: STAGE_LABEL[r.stage], rights_text: r.rights.map(rightText).join(", "), types_text: r.patient_types.join(", ") }));
    return xlsxResponse<(typeof out)[number]>(`ar-dunning-${todayIso()}.xlsx`, [
      { key: "hn", header: "HN", width: 10 },
      { key: "name", header: "ชื่อ-สกุล", width: 28 },
      { key: "rights_text", header: "สิทธิ", width: 30 },
      { key: "types_text", header: "OP/IP", width: 8 },
      { key: "debts", header: "จำนวนรายการ", width: 10, type: "count" },
      { key: "total", header: "ค้างทั้งหมด (บาท)", width: 16, type: "money" },
      { key: "letter_total", header: "ยอดในหนังสือ (บาท)", width: 16, type: "money" },
      { key: "stage_text", header: "สถานะ", width: 22 },
      { key: "round", header: "ครั้งที่จะส่ง", width: 10, type: "count" },
      { key: "last_round", header: "ส่งแล้ว (ครั้ง)", width: 10, type: "count" },
      { key: "last_sent", header: "ส่งล่าสุด", width: 12 },
      { key: "next_due", header: "ครบรอบถัดไป", width: 12 },
      { key: "agency_pending", header: "รอผลหน่วยงาน (รายการ)", width: 12, type: "count" },
    ], out);
  }

  const stages = Object.fromEntries(order.map((s) => [s, all.filter((r) => r.stage === s).length])) as Record<Stage, number>;
  const body: DunningPage = {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
    summary: {
      stages,
      letter_total: all.reduce((t, r) => t + cents(r.letter_total), 0) / 100,
      no_hn: { count: noHn.length, total: noHn.reduce((t, d) => t + cents(d.balance), 0) / 100 },
      rules: { wait_days: setting.wait_days, interval_months: setting.interval_months, max_rounds: setting.max_rounds },
    },
  };
  return Response.json(body);
}
