"use client";

import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import type { DrugComparePage } from "@/app/api/catalog/drug-nhso/compare/route";
import { LEVEL_LABEL, PROBLEMS, type CompareRow, type Level, type Problem } from "@/app/api/catalog/drug-nhso/compare/compare";
import { Money, focusRing, num, useUrlParams } from "@/app/(app)/fund/_components/ui";

const API = "/api/catalog/drug-nhso/compare";
const dash = <span className="text-muted">–</span>;
const textOr = (v: string | null) => v || dash;
const nowrap = { className: "whitespace-nowrap" };
const codeCell = { className: "whitespace-nowrap tabular-nums" };
const wrapCell = { className: "min-w-56" };
const problemLabel = (v: string) => PROBLEMS[v as Problem]?.label ?? v;
const levelLabel = (v: string) => LEVEL_LABEL[v as Level] ?? v;
// ชื่อปัญหาบอกความหมายอยู่แล้ว สีแค่ช่วยไล่ดูระดับ
const TONE: Record<Level, string> = { error: "text-danger", warn: "text-warning", info: "" };
const BADGE: Record<Level, string> = { error: "bg-danger-soft text-danger", warn: "bg-warning-soft text-warning", info: "bg-surface-sunken text-muted" };
const count = (v: number | null) => (v == null ? dash : formatCount(v));
const priceRange = (r: CompareRow) => {
  const xs = [...new Set([r.min_price, r.max_price].filter((x): x is number => x != null))];
  return xs.length ? xs.map(formatBaht).join("–") : dash;
};

const cc = gridColumnHelper<CompareRow>();
const columns = cc.columns([
  cc.accessor("code", { header: "icode", meta: codeCell }),
  cc.accessor("name", { header: "ชื่อยา", meta: wrapCell }),
  cc.accessor("problem", {
    header: "ปัญหา",
    cell: (c) => <span className={`inline-flex rounded px-1.5 py-0.5 ${BADGE[c.row.original.level]}`}>{problemLabel(c.getValue())}</span>,
    meta: { ...nowrap, filter: { format: problemLabel } },
  }),
  cc.accessor("level", { header: "ระดับ", cell: (c) => levelLabel(c.getValue()), meta: { ...nowrap, filter: { format: levelLabel } } }),
  cc.accessor("detail", { header: "รายละเอียด", cell: (c) => textOr(c.getValue()), enableSorting: false, meta: wrapCell }),
  cc.accessor((r) => PROBLEMS[r.problem].fix, { id: "fix", header: "วิธีแก้", enableSorting: false, meta: { className: "min-w-72 text-muted" } }),
  cc.accessor("op_visits", { header: "ผู้ป่วยนอก (ครั้ง)", cell: (c) => count(c.getValue()), meta: { className: num } }),
  cc.accessor("ip_admits", { header: "ผู้ป่วยใน (ราย)", cell: (c) => count(c.getValue()), meta: { className: num } }),
  cc.accessor("amount", { header: "มูลค่า (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  cc.accessor((r) => r.min_price, { id: "price_his", header: "ราคา HOSxP (บาท)", cell: (c) => priceRange(c.row.original), enableSorting: false, meta: { className: num } }),
  cc.accessor("cat_price", { header: "ราคา catalog (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  cc.accessor("tmt_his", { header: "TMT HOSxP", cell: (c) => textOr(c.getValue()), enableSorting: false, meta: codeCell }),
  cc.accessor("tmt_cat", { header: "TMT catalog", cell: (c) => textOr(c.getValue()), enableSorting: false, meta: codeCell }),
  cc.accessor("ised_cat", { header: "ISED catalog", cell: (c) => textOr(c.getValue()), enableSorting: false, meta: nowrap }),
  cc.accessor("drugaccount", { header: "บัญชียาหลัก HOSxP", cell: (c) => c.getValue() ?? <span className="text-muted">นอกบัญชี</span>, enableSorting: false, meta: nowrap }),
  cc.accessor("date_effective", { header: "วันที่มีผล", cell: (c) => formatThaiDate(c.getValue()) || dash, enableSorting: false, meta: codeCell }),
]);

/** ปัญหาของ Drug Catalog สปสช. เทียบยาใน HOSxP และยาที่จ่ายในช่วงวันที่ (คลิกจำนวนของปัญหา = กรองหัวคอลัมน์ "ปัญหา" เหมือน LabCompare) */
export function DrugCompare() {
  const { start, end } = useDateRange();
  const { cf, set } = useUrlParams(["cf"] as const);
  const selected = (() => {
    try {
      const v = JSON.parse(cf || "{}").problem;
      return Array.isArray(v) && v.length === 1 ? (v[0] as string) : null;
    } catch {
      return null;
    }
  })();
  // คลิกซ้ำ = ล้าง ; คงตัวกรองคอลัมน์อื่นไว้
  function pick(p: Problem) {
    let other: Record<string, unknown> = {};
    try {
      other = JSON.parse(cf || "{}");
    } catch {}
    const json = JSON.stringify({ ...other, problem: selected === p ? undefined : [p] });
    set({ cf: json === "{}" ? null : json });
  }
  const renderSummary = ({ total, summary: s }: DrugComparePage) =>
    !s.file ? (
      <p className="text-warning">ยังไม่ได้นำเข้า Drug catalog จึงยังเทียบกับ HOSxP ไม่ได้</p>
    ) : (
      <div className="flex flex-col gap-2 text-muted">
        <p className="tabular-nums">
          <span className="font-semibold text-foreground">{formatCount(total)}</span> ปัญหา ใน {formatCount(s.affected)} รหัส
          <span aria-hidden="true"> · </span>
          ยาที่จ่ายในช่วง {formatCount(s.dispensed)}
          <span aria-hidden="true"> · </span>
          รหัสใน catalog {formatCount(s.catalog)}
        </p>
        <p className="text-xs">
          ไฟล์ {s.file.file_name} นำเข้า {formatThaiDate(s.file.imported_at)} {s.file.imported_at.slice(11, 16)} น.
        </p>
        <div role="group" aria-label="กรองตามปัญหา" className="flex flex-wrap gap-1.5">
          {(Object.keys(PROBLEMS) as Problem[]).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={selected === p}
              onClick={() => pick(p)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-sm ${focusRing} ${
                selected === p ? "border-accent-line bg-accent-soft text-accent-text" : "border-line bg-surface hover:bg-hover"
              }`}
            >
              <span className={selected === p ? "" : TONE[PROBLEMS[p].level]}>{PROBLEMS[p].label}</span>
              <span className="font-semibold tabular-nums text-foreground">{formatCount(s.counts[p])}</span>
            </button>
          ))}
        </div>
      </div>
    );
  return (
    <DataGrid<CompareRow, DrugComparePage>
      endpoint={API}
      columns={columns}
      getRowId={(r) => r.key}
      params={{ start, end }}
      toolbar={<DateRangeFilter labels={{ preset: "ช่วงวันที่จ่ายยา", start: "จ่ายยาตั้งแต่", end: "จ่ายยาถึง" }} />}
      renderSummary={renderSummary}
      exportPlacement="summary"
      fitScreen
      pinColumns={2}
      reorderable
      hideable
    />
  );
}
