"use client";

import type { ReactNode } from "react";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { copyable } from "@/components/copy-button/copy-button";
import { PatientName } from "@/components/patient-name/patient-name";
import { formatBaht, formatCount } from "@/lib/number-format";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { SCHEMES, schemeColor } from "@/app/api/fund/schemes/schemes";
import { FY_BACK, fiscalYearOf } from "@/app/api/fund/uc-dashboard/dashboard";
import { MAX_DAYS, RANGE, type StmCaseRow, type StmCasesPage } from "@/app/api/fund/stm-cases/cases";
import { FilterChip, Money, focusRing, num, useUrlParams } from "../_components/ui";
import { FUNDS, SECTIONS, isCalc } from "../stm-import/labels";
import { Fact, Facts, RepDetail, Section } from "../uc-debtor/uc-debtor-detail";

const PARAMS = ["doc", "fy"] as const;
const ALL = "all";
const SELECT_CLASS = `h-9 rounded-md border border-line bg-surface pr-8 pl-3 ${focusRing}`;
const dash = <span className="text-muted">–</span>;
/** numeric ของ pg มาเป็น string */
const money = (v: string | null) => <Money value={v === null ? null : Number(v)} />;
const nowrap = "whitespace-nowrap tabular-nums";
/** stm_file.scheme (UCS) -> key ของสิทธิ (UC) ที่ใช้ชื่อและสีเดียวกับ /fund/schemes */
const schemeKey = (s: string) => SCHEMES.find((d) => d.stm === s)?.key ?? s;
const sectionLabel = (v: string) => SECTIONS[v] ?? v;
const refLabel = (r: StmCaseRow) => (r.patient_type === "IP" ? "AN" : "VN");

const Scheme = ({ value }: { value: string }) => (
  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
    <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: schemeColor(schemeKey(value)) }} />
    {schemeKey(value)}
  </span>
);

const col = gridColumnHelper<StmCaseRow>();
const COLUMNS = col.columns([
  col.accessor("scheme", { header: "สิทธิ", cell: (c) => <Scheme value={c.getValue()} />, meta: { filter: { format: schemeKey } } }),
  col.accessor("doc_no", { header: "Statement", meta: { className: nowrap } }),
  col.accessor("rep_no", { header: "REP", meta: { className: nowrap } }),
  col.accessor("hn", { header: "HN", cell: (c) => c.getValue() || dash, meta: { className: nowrap } }),
  col.accessor("patient_type", { header: "OP/IP", meta: { filter: true } }),
  col.accessor("ref", { header: "VN/AN", cell: (c) => c.getValue() || dash, meta: { className: nowrap } }),
  col.accessor("pid", { header: "เลขบัตรประชาชน", cell: (c) => c.getValue() || dash, meta: { className: nowrap } }),
  // ชื่ออยู่ his คนละฐานกับ STM (insight) จึง sort ไม่ได้
  col.accessor("full_name", { header: "ชื่อ-สกุล", enableSorting: false, cell: (c) => <PatientName name={c.getValue()} />, meta: { className: "whitespace-nowrap" } }),
  col.accessor("service_date", { header: "วันรับบริการ", cell: (c) => formatThaiDate(c.getValue() ?? "") || dash, meta: { className: nowrap } }),
  col.accessor("adjrw", { header: "AdjRW", cell: (c) => c.getValue() ?? dash, meta: { className: num } }),
  col.accessor("claim_total", { header: "เรียกเก็บ (บาท)", cell: (c) => money(c.getValue()), meta: { className: num } }),
  col.accessor("paid_total", { header: "ชดเชยทั้งสิ้น (บาท)", cell: (c) => money(c.getValue()), meta: { className: num } }),
  col.accessor("section", { header: "ส่วน", cell: (c) => sectionLabel(c.getValue()), meta: { className: "whitespace-nowrap", filter: { format: sectionLabel } } }),
]);

const detailTitle = (r: StmCaseRow) => (
  <>
    {r.ref ? <>{refLabel(r)} {copyable(r.ref, refLabel(r))}</> : r.rep_no}
    {r.hn && <span className="font-normal text-muted tabular-nums"> HN {copyable(r.hn, "HN")}</span>}
  </>
);

const th = "px-3 py-1.5 font-medium";
const td = "px-3 py-1.5";

function CaseDetail({ row: r }: { row: StmCaseRow }) {
  const funds = Object.entries(r.fund_amounts).filter(([k]) => !isCalc(k));
  return (
    <div className="text-sm">
      <Facts>
        <Fact label="ชื่อ-สกุล">{r.full_name}</Fact>
        <Fact label="เลขบัตรประชาชน">{copyable(r.pid, "เลขบัตรประชาชน")}</Fact>
        <Fact label="สิทธิ"><Scheme value={r.scheme} /></Fact>
        <Fact label="Statement">{r.doc_no}</Fact>
        <Fact label="งวด">{r.period_label}</Fact>
        <Fact label="วันที่ออก STM">{formatThaiDate(r.transfer_date)}</Fact>
        <Fact label="REP">{r.rep_no}</Fact>
        <Fact label="TRAN_ID">{r.tran_id}</Fact>
        <Fact label="ส่วน">{sectionLabel(r.section)}</Fact>
        <Fact label="วันรับบริการ">{formatThaiDate(r.service_date ?? "")}</Fact>
        {r.patient_type === "IP" && <Fact label="วันจำหน่าย">{formatThaiDate(r.discharge_at ?? "")}</Fact>}
        <Fact label="สิทธิหลัก (MAININSCL)">{r.main_inscl}</Fact>
        <Fact label="โครงการ">{r.proj}</Fact>
        <Fact label="AdjRW">{r.adjrw}</Fact>
        <Fact label="เรียกเก็บ (บาท)">{money(r.claim_total)}</Fact>
        <Fact label="ชดเชยทั้งสิ้น (บาท)"><span className="font-semibold">{money(r.paid_total)}</span></Fact>
      </Facts>
      <Section title="ยอดรายกองทุนใน STM">
        {funds.length ? (
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full border-collapse">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className={th}>กองทุน</th>
                  <th className={`${th} text-right`}>ยอด (บาท)</th>
                </tr>
              </thead>
              <tbody>
                {funds.map(([k, v]) => (
                  <tr key={k} className="border-t border-line">
                    <td className={td}>{FUNDS[k] ?? k}</td>
                    <td className={`${td} ${num}`}>{formatBaht(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-muted">ไม่มียอดรายกองทุน</p>
        )}
      </Section>
      <Section title="REP">
        {r.rep_tran ? (
          <RepDetail type={r.patient_type === "IP" ? "ipd" : "opd"} tranId={r.rep_tran} />
        ) : r.ref ? (
          <RepDetail type={r.patient_type === "IP" ? "ipd" : "opd"} repKey={r.ref} />
        ) : (
          <p className="text-muted">ไม่พบ VN/AN จึงหา REP ไม่ได้</p>
        )}
      </Section>
    </div>
  );
}
const renderDetail = (r: StmCaseRow) => <CaseDetail row={r} />;

const Value = ({ children }: { children: ReactNode }) => <span className="font-semibold text-foreground">{children}</span>;
const dot = <span aria-hidden="true"> · </span>;
const renderSummary = ({ summary: s, file }: StmCasesPage) => (
  <p className="text-muted tabular-nums">
    <Value>{formatCount(s.n)}</Value> รายการ{dot}เรียกเก็บ <Value>{formatBaht(Number(s.claim ?? 0))}</Value> บาท{dot}ชดเชยทั้งสิ้น{" "}
    <Value>{formatBaht(Number(s.paid ?? 0))}</Value> บาท
    {file && (
      <>
        {dot}Statement หัก <Value>{formatBaht(Number(file.deduction))}</Value> โอนสุทธิ <Value>{formatBaht(Number(file.net_total))}</Value> บาท
      </>
    )}
    {s.no_ref > 0 && (
      <>
        {dot}
        <span className="text-warning">หา VN/AN ไม่ได้ {formatCount(s.no_ref)} รายการ</span>
      </>
    )}
  </p>
);

export function StmCases() {
  usePersistedFilter("fund/stm-cases", ["fy", "start", "end"]);
  const p = useUrlParams(PARAMS);
  const currentFy = fiscalYearOf(todayIso());
  const fyOptions = Array.from({ length: FY_BACK + 1 }, (_, i) => currentFy - i);
  const fy = p.fy || String(currentFy);
  const range = fy === RANGE;
  const { start, end } = useDateRange(MAX_DAYS);
  const params: Record<string, string> = p.doc ? { doc: p.doc } : { fy: fy === ALL ? "" : fy, ...(range ? { start, end } : {}) };

  return (
    <DataGrid<StmCaseRow, StmCasesPage>
      endpoint="/api/fund/stm-cases"
      params={params}
      toolbar={
        p.doc ? (
          <FilterChip label={`กำลังดูเฉพาะ Statement: ${p.doc}`} onRemove={() => p.set({ doc: null })} />
        ) : (
          <>
            <label className="flex items-center gap-2">
              <span className="text-muted">วันรับบริการ</span>
              <select value={fy} onChange={(e) => p.set({ fy: e.target.value === String(currentFy) ? null : e.target.value })} className={SELECT_CLASS}>
                {fyOptions.map((y) => (
                  <option key={y} value={y}>ปีงบ {y}</option>
                ))}
                <option value={ALL}>ทุกปีงบ</option>
                <option value={RANGE}>กำหนดช่วงวันที่</option>
              </select>
            </label>
            {range && <DateRangeFilter maxDays={MAX_DAYS} hideLabels labels={{ preset: "ช่วงวันรับบริการ", start: "วันรับบริการ ตั้งแต่", end: "วันรับบริการ ถึง" }} />}
          </>
        )
      }
      columns={COLUMNS}
      getRowId={(r) => r.id}
      renderDetail={renderDetail}
      detailMode="modal"
      detailInColumn="full_name"
      detailTitle={detailTitle}
      detailSize="medium"
      renderSummary={renderSummary}
      exportPlacement="summary"
      fitScreen
      pinColumns={4}
      reorderable
      hideable
    />
  );
}
