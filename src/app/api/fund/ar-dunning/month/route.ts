import type { NextRequest } from "next/server";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type GridPage, type RowGetters } from "@/lib/grid-query";
import { xlsxResponse } from "@/lib/xlsx";
import { loadNames } from "../../fwf-card/data";
import { dunningUser, fail, loadMonthDebts, loadPttypeNames } from "../data";
import { DEBT_KIND_LABEL, PAY_LABEL, cents, debtKind, keyOf, monthBounds, payStatus, type DebtKind, type PatientType, type PayStatus } from "../dunning";

/** หนี้หนึ่งรายการที่ ref_date อยู่ในเดือนที่เลือก (รวมที่จ่ายครบแล้ว ไม่รวมที่ยอดเป็น 0) */
export type MonthRow = {
  key: string; ref: string; vn: string | null; an: string | null; patient_type: PatientType; ref_date: string; service_date: string | null;
  hn: string | null; name: string | null; pttype: string | null; pttype_name: string | null; kind: DebtKind;
  debt: number; paid: number; balance: number; status: PayStatus; paid_on: string | null; rcpno: string | null;
  letter_round: number | null; letter_on: string | null;
};
export type MonthTotals = { count: number; debt: number; paid: number; balance: number };
export type MonthPage = GridPage<MonthRow> & { summary: MonthTotals };

const SORTABLE = ["ref_date", "hn", "name", "patient_type", "pttype", "kind", "debt", "paid", "balance", "status", "paid_on", "letter_on"] as const;
const FILTERABLE = ["patient_type", "pttype", "kind", "status"] as const;
const GET_COL: RowGetters<MonthRow, (typeof FILTERABLE)[number]> = { patient_type: (r) => r.patient_type, pttype: (r) => r.pttype, kind: (r) => r.kind, status: (r) => r.status };
const pttypeText = (r: Pick<MonthRow, "pttype" | "pttype_name">) => `${r.pttype ?? ""} ${r.pttype_name ?? ""}`.trim();

// GET ?month=YYYY-MM รายหนี้ของเดือน (สัญญา DataGrid กรอง/เรียงในหน่วยความจำ) ค้นด้วย HN ชื่อ VN AN
export async function GET(request: NextRequest) {
  if (!(await dunningUser())) return fail("unauthorized", 401);
  const params = request.nextUrl.searchParams;
  const month = params.get("month");
  const range = monthBounds(month);
  if (!range) return fail("month ต้องเป็น YYYY-MM");
  const grid = parseGridQuery(params, SORTABLE);
  if (!grid.ok) return fail(grid.error);
  const { page, pageSize, sort, dir, q, format } = grid.query;
  const cf = parseColumnFilters(params, FILTERABLE);
  if (!cf.ok) return fail(cf.error);

  const debts = await loadMonthDebts(range.from, range.to);
  const [names, ptNames] = await Promise.all([loadNames(debts.flatMap((d) => (d.hn ? [d.hn] : []))), loadPttypeNames(debts.flatMap((d) => (d.pttype ? [d.pttype] : [])))]);
  const all: MonthRow[] = debts.map((d) => ({
    key: keyOf(d), ref: d.ref, vn: d.vn, an: d.an, patient_type: d.patient_type, ref_date: d.ref_date, service_date: d.service_date,
    hn: d.hn, name: d.hn ? names.get(d.hn) ?? null : null, pttype: d.pttype, pttype_name: d.pttype ? ptNames.get(d.pttype) ?? null : null, kind: debtKind(d),
    debt: Number(d.debt), paid: Number(d.paid), balance: Number(d.balance), status: payStatus(d.balance, d.paid),
    paid_on: cents(d.paid) > 0 ? d.paid_on : null, rcpno: cents(d.paid) > 0 ? d.rcpno : null,
    letter_round: d.sent?.round_no ?? null, letter_on: d.sent?.issued_on ?? null,
  })).filter((r) => r.status !== "zero"); // หนี้ที่ปรับเป็น 0 โดยไม่เคยรับเงินไม่แสดง (ผู้ใช้สั่ง) ; จ่ายครบยังแสดง

  const needle = q.toLowerCase();
  const searched = needle ? all.filter((r) => [r.hn, r.name, r.vn, r.an].some((v) => v?.toLowerCase().includes(needle))) : all;
  const { filters, facet, facetQ } = cf.query;
  const label = (v: string) => (facet === "kind" ? DEBT_KIND_LABEL[v as DebtKind] : facet === "status" ? PAY_LABEL[v as PayStatus] : facet === "pttype" ? pttypeText({ pttype: v, pttype_name: ptNames.get(v) ?? null }) : v) ?? v;
  if (facet) return Response.json(facetRows(filterRows(searched, filters, GET_COL, facet), GET_COL[facet], facetQ, label));
  const rows = filterRows(searched, filters, GET_COL);
  const key = sort ?? "ref_date";
  const sign = dir === "desc" ? -1 : 1;
  rows.sort((a, b) => {
    const x = a[key], y = b[key];
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th")) * sign || a.key.localeCompare(b.key);
  });

  if (format === "xlsx") {
    const out = rows.map((r) => ({
      ...r, pttype_text: pttypeText(r), kind_text: DEBT_KIND_LABEL[r.kind], status_text: PAY_LABEL[r.status],
      letter_text: r.letter_round ? `ครั้งที่ ${r.letter_round}` : null,
    }));
    return xlsxResponse<(typeof out)[number]>(`ar-dunning-${month}.xlsx`, [
      { key: "ref_date", header: "วันรับบริการ/จำหน่าย", width: 12 },
      { key: "hn", header: "HN", width: 10 },
      { key: "name", header: "ชื่อ-สกุล", width: 28 },
      { key: "vn", header: "VN", width: 14 },
      { key: "an", header: "AN", width: 12 },
      { key: "patient_type", header: "OP/IP", width: 6 },
      { key: "pttype_text", header: "สิทธิ", width: 30 },
      { key: "kind_text", header: "ประเภท", width: 16 },
      { key: "debt", header: "ยอดหนี้ (บาท)", width: 14, type: "money" },
      { key: "paid", header: "ชำระแล้ว (บาท)", width: 14, type: "money" },
      { key: "balance", header: "คงเหลือ (บาท)", width: 14, type: "money" },
      { key: "status_text", header: "สถานะ", width: 12 },
      { key: "paid_on", header: "ชำระล่าสุด", width: 12 },
      { key: "rcpno", header: "เลขที่ใบเสร็จ", width: 14 },
      { key: "letter_text", header: "หนังสือทวงล่าสุด", width: 12 },
      { key: "letter_on", header: "วันที่หนังสือ", width: 12 },
    ], out);
  }

  const sum = (f: (r: MonthRow) => number) => rows.reduce((t, r) => t + cents(f(r)), 0) / 100;
  const summary: MonthTotals = { count: rows.length, debt: sum((r) => r.debt), paid: sum((r) => r.paid), balance: sum((r) => r.balance) };
  return Response.json({ rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, summary } satisfies MonthPage);
}
