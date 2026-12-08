"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ClipboardPlus } from "lucide-react";
import { DataGrid, gridColumnHelper, type SummaryGrid } from "@/components/data-grid/data-grid";
import { copyable } from "@/components/copy-button/copy-button";
import { PatientName } from "@/components/patient-name/patient-name";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { DxFilter } from "@/components/dx-filter/dx-filter";
import { MultiSelect } from "@/components/multi-select/multi-select";
import { FdhPreviewModal } from "@/components/fdh-preview/fdh-preview";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import type { CodeOptionGroup } from "@/app/api/fund/types";
import { srmFilterLabel } from "@/app/api/opd/right-check/srm";
import { AdmitBadge, AdmitFilter } from "./admit-badge";
import { MAX_EXPORT_VNS, MAX_SELECT_VNS, OPD_MAX_DAYS, type ClaimStatus, type VisitRow, type VisitsPage } from "@/app/api/opd/admissions/admissions";
import { Money, btn, focusRing, num, useUrlParams } from "@/app/(app)/fund/_components/ui";
import { DebtorItems, Fact, Facts } from "@/app/(app)/fund/uc-debtor/uc-debtor-detail";
import { ClaimStats, FundSelect, RepBadge } from "@/app/(app)/ipd/admissions/admissions-grid";
import { SubfundBadges } from "@/app/(app)/fund/_components/subfund-badges";
import { ClaimBadge } from "@/app/(app)/fund/_components/claim-badge";
import { ClosePrivilegeButton } from "./close-button";
import { AppCloseBadge, Cid, HisCloseBadge } from "./close-log";
import { HisHcode, RightCheckContext, RightCheckStatus, SrmHcode, SrmRight, SrmStatus, useRightCheck } from "./right-check";

const FILTERS = ["pttypes", "deps", "dx", "dxpos", "unclosed"] as const;
const dash = <span className="text-muted">–</span>;
const nowrap = { className: "whitespace-nowrap" };
const CLAIM_LABEL: Record<ClaimStatus, string> = { closed: "ปิดสิทธิแล้ว", authen_only: "มีแค่ authen", none: "ยังไม่ปิดสิทธิ" };

/** ค่าหนึ่งฝั่ง ไม่มีค่า = ป้ายแดงสด (--c-fail) เฉพาะฝั่งนั้น ให้เห็นทันทีว่าขาดอะไร */
function Code({ value, missing }: { value: string | null; missing: string }) {
  if (value) return <>{value}</>;
  return (
    <span className="rounded bg-c-fail px-1.5 py-0.5 font-medium text-c-fail-fg">{missing}</span>
  );
}

/** Authen / ปิดสิทธิ คั่นด้วย "/" ; OFC ปิดสิทธิด้วย Approval Code จาก EDC
 *  เลขปิดสิทธิสีตามที่มา: HOSxP (ฟ้า) / ปิดผ่านระบบนี้ (เขียว กดดูประวัติ) มีทั้งคู่แสดงทั้งคู่ */
function Codes({ row }: { row: VisitRow }) {
  const missing = row.fund === "OFC" ? "ไม่พบ Approval Code" : "ไม่พบเลขปิดสิทธิ";
  return (
    <span className="inline-flex items-center gap-1 tabular-nums whitespace-nowrap">
      <Code value={row.auth_code} missing="ไม่พบ Authen" />
      <span className="text-muted">/</span>
      {row.close_code && <HisCloseBadge code={row.close_code} />}
      <AppCloseBadge row={row} title={detailTitle(row)} />
      {!row.close_code && !row.app_close && <Code value={null} missing={missing} />}
    </span>
  );
}

/** รหัส PDx พร้อมชื่อโรค ไม่มี PDx = ขาด */
function Pdx({ row }: { row: VisitRow }) {
  if (!row.pdx) return <span className="rounded bg-c-fail px-1.5 py-0.5 font-medium whitespace-nowrap text-c-fail-fg">ยังไม่มี PDx</span>;
  return (
    <span className="flex max-w-64 items-baseline gap-1.5" title={row.pdx_name ?? undefined}>
      <span className="font-medium tabular-nums">{row.pdx}</span>
      {row.pdx_name && <span className="truncate text-muted">{row.pdx_name}</span>}
    </span>
  );
}

/** visit ที่เลือกส่ง FDH: VN -> แถวตอนติ๊ก (คงอยู่ข้ามหน้าและข้ามตัวกรอง จนกว่าจะล้าง ; ปุ่มปิดสิทธิใช้คัดราย) */
type Selection = { picked: Map<string, VisitRow>; toggle: (rows: VisitRow[], on: boolean) => void };
const SelectionContext = createContext<Selection>({ picked: new Map(), toggle: () => {} });
const checkbox = `size-4 cursor-pointer accent-[var(--accent)] ${focusRing}`;

function SelectRow({ row }: { row: VisitRow }) {
  const { picked, toggle } = useContext(SelectionContext);
  return (
    <input
      type="checkbox"
      aria-label={`เลือก VN ${row.vn} ส่ง FDH`}
      checked={picked.has(row.vn)}
      onChange={(e) => toggle([row], e.target.checked)}
      className={checkbox}
    />
  );
}

function SelectPage({ rows }: { rows: VisitRow[] }) {
  const { picked, toggle } = useContext(SelectionContext);
  const n = rows.filter((r) => picked.has(r.vn)).length;
  return (
    <input
      type="checkbox"
      aria-label="เลือกทุกแถวในหน้านี้"
      checked={rows.length > 0 && n === rows.length}
      ref={(el) => {
        if (el) el.indeterminate = n > 0 && n < rows.length;
      }}
      onChange={(e) => toggle(rows, e.target.checked)}
      className={checkbox}
    />
  );
}

const col = gridColumnHelper<VisitRow>();
// ทุกคอลัมน์ (ยกเว้นเงิน) กรองจากหัวคอลัมน์ได้ ค่าและรายการมาจาก /api/opd/admissions?facet=<id>
const filterable = { ...nowrap, filter: true } as const;
const timeCell = { className: "whitespace-nowrap tabular-nums", filter: true } as const;
const text = (key: "hn" | "pttype_name" | "dep_name", header: string, sortable = true) =>
  col.accessor(key, { header, cell: (c) => c.getValue() || dash, meta: filterable, enableSorting: sortable });
const money = (key: "income" | "uc_money", header: string) =>
  col.accessor(key, { header, cell: (c) => <Money value={c.getValue()} />, meta: { className: num } });

const columns = col.columns([
  col.display({
    id: "select",
    header: (h) => <SelectPage rows={h.table.getRowModel().rows.map((r) => r.original)} />,
    cell: (c) => <SelectRow row={c.row.original} />,
  }),
  // visit ที่ admit: ป้ายใต้ VN (ค้างฝั่งผู้ป่วยนอก = แดงพร้อมยอด) ตัวกรอง cf "admit" อยู่ที่แถบสรุป (AdmitFilter)
  col.accessor("vn", {
    header: "VN",
    cell: (c) => (
      <span className="flex flex-col items-start gap-0.5">
        {c.getValue()}
        <AdmitBadge row={c.row.original} title={detailTitle(c.row.original)} />
      </span>
    ),
    meta: filterable,
  }),
  text("hn", "HN"),
  col.accessor("patient_name", {
    header: "ชื่อ-สกุล",
    cell: (c) => <PatientName name={c.getValue()} sexAge={c.row.original.sex_age} />,
    meta: filterable,
    enableSorting: false,
  }),
  col.accessor("fund", { header: "กองทุน", meta: filterable, enableSorting: false }),
  col.accessor("hospmain", { header: "HCODE(HIS)", cell: (c) => <HisHcode row={c.row.original} value={c.getValue()} />, meta: timeCell, enableSorting: false }),
  // ผลตรวจสิทธิกับ สปสช.: ที่บันทึกไว้ไม่เกิน 24 ชม. มากับแถว (row.right อยู่ใน Excel ด้วย) ผลจากปุ่มรอบนี้ทับ ; คนละฐานกับ his จึงไม่มี sort
  // ตัวกรองหัวคอลัมน์ srm_status เป็นสถานะ (route จัดจาก cache) ป้ายสถานะข้างปุ่มตรวจสอบสิทธิตั้งตัวกรองเดียวกัน
  col.display({ id: "srm_right", header: "สิทธิ(SRM)", cell: (c) => <SrmRight row={c.row.original} />, meta: nowrap }),
  col.display({ id: "srm_hcode", header: "HCODE(SRM)", cell: (c) => <SrmHcode row={c.row.original} />, meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.display({ id: "srm_status", header: "ผลตรวจสิทธิ", cell: (c) => <SrmStatus row={c.row.original} reload={c.table.options.meta?.reload} />, meta: { ...nowrap, filter: { format: srmFilterLabel } } }),
  text("pttype_name", "สิทธิ(HIS)"),
  col.display({ id: "codes", header: "Authen/ปิดสิทธิ", cell: (c) => <Codes row={c.row.original} />, meta: { filter: true } }),
  col.accessor("vstdate", { header: "วันที่มา", cell: (c) => formatThaiDate(c.getValue()) || dash, meta: { ...timeCell, filter: { format: (v) => formatThaiDate(v) || v } } }),
  col.accessor("vsttime", { header: "เวลา", cell: (c) => c.getValue() || dash, meta: timeCell }),
  text("dep_name", "แผนก"),
  col.accessor("pdx", { header: "PDx", cell: (c) => <Pdx row={c.row.original} />, meta: { filter: true } }),
  col.accessor("ovst_status", {
    header: "สถานะผู้ป่วย",
    // ชี้ดูชื่อสถานะใน HOSxP (เช่น "Admit แผนกอายุรกรรม", "รอผลตรวจ")
    cell: (c) => (c.getValue() ? <span title={c.row.original.ovst_status_detail ?? undefined}>{c.getValue()}</span> : dash),
    meta: filterable,
  }),
  col.accessor("rcpt_no", { header: "เลขที่ใบเสร็จ", cell: (c) => c.getValue() || dash, meta: timeCell, enableSorting: false }),
  // สถานะเคลมจากหลักฐานที่แรงสุด (STM > REP > HOSxP FDH > ส่งออกจากระบบนี้) คำนวณใน route จึงไม่มี sort ตัวกรองเป็นสถานะ
  col.display({
    id: "claim",
    header: "สถานะเคลม",
    cell: (c) => <ClaimBadge claim={c.row.original.claim} type="OP" />,
    meta: { filter: true },
  }),
  // REP อยู่ insight (คนละฐาน) จึงไม่มี sort ตัวกรองเป็นสถานะ (route จัดในโค้ด) ; พบ REP แสดงทุกกองทุน "ยังไม่มี REP" เฉพาะ UCS
  col.display({
    id: "rep",
    header: "REP",
    cell: (c) => <RepBadge rep={c.row.original.rep} type="opd" repKey={c.row.original.vn} title={detailTitle(c.row.original)} />,
    meta: { filter: true },
  }),
  // เลขที่ REP ล่าสุด (ซ้ำกับป้าย REP) มีไว้เป็นตัวกรองหัวคอลัมน์ rep_no เพราะคอลัมน์หนึ่งมีตัวกรองได้ตัวเดียว
  col.display({
    id: "rep_no",
    header: "เลขที่ REP",
    cell: (c) => c.row.original.rep?.rep_no || dash,
    meta: filterable,
  }),
  // กองทุนย่อยตามกติกาของ /admin/ar-funds สีตามผลเทียบ REP ; คำนวณใน route จึงไม่มี sort ตัวกรองเป็น "<รหัส>:<ผล REP>"
  col.display({
    id: "subfund",
    header: "กองทุนย่อย",
    cell: (c) => <SubfundBadges funds={c.row.original.subfunds} title={detailTitle(c.row.original)} />,
    meta: { filter: true },
  }),
  money("income", "มูลค่า (บาท)"),
  money("uc_money", "ลูกหนี้สิทธิ (บาท)"),
]);

const renderDetail = (r: VisitRow) => (
  <div className="text-sm">
    <Facts>
      <Fact label="HN">{copyable(r.hn, "HN")}</Fact>
      <Fact label="เลขบัตรประชาชน">
        <Cid vn={r.vn} />
      </Fact>
      <Fact label="สิทธิ">{r.pttype_name ? `${r.pttype_name} (${r.fund})` : r.fund}</Fact>
      <Fact label="วันที่มา">{`${formatThaiDate(r.vstdate)} ${r.vsttime ?? ""}`.trim()}</Fact>
      <Fact label="แผนก">{r.dep_name}</Fact>
      <Fact label="Authen">{r.auth_code}</Fact>
      <Fact label={r.fund === "OFC" ? "Approval Code (EDC)" : "ปิดสิทธิ (HOSxP)"}>{r.close_code}</Fact>
      {r.app_close && <Fact label="ปิดสิทธิ (BKH Insight)">{r.app_close.authen_code || "ปิดแล้ว"}</Fact>}
      <Fact label="สถานะปิดสิทธิ">{CLAIM_LABEL[r.claim_status]}</Fact>
      <Fact label="สถานะผู้ป่วย">{r.ovst_status && r.ovst_status_detail && r.ovst_status !== r.ovst_status_detail ? `${r.ovst_status} (${r.ovst_status_detail})` : r.ovst_status}</Fact>
      <Fact label="เลขที่ใบเสร็จ">{r.rcpt_no}</Fact>
      <Fact label="PDx">{r.pdx ? `${r.pdx} ${r.pdx_name ?? ""}`.trim() : null}</Fact>
      <Fact label="มูลค่า (บาท)">
        <span className="font-semibold">{formatBaht(r.income)}</span>
      </Fact>
      <Fact label="ลูกหนี้สิทธิ (บาท)">
        <span className="font-semibold">{formatBaht(r.uc_money)}</span>
      </Fact>
    </Facts>
    <DebtorItems vn={r.vn} an={null} debtor={r.uc_money} />
  </div>
);
const detailTitle = (r: VisitRow) => (
  <>
    {r.patient_name || "–"} <span className="font-normal text-muted tabular-nums">VN {copyable(r.vn, "VN")}</span>
  </>
);

/** ส่ง grid.reload ให้ปุ่มใน summaryActions (DataGrid ไม่ส่ง grid ให้ summaryActions) */
const ReloadContext = createContext<(reload: () => void) => void>(() => {});
function ReloadBridge({ grid }: { grid: SummaryGrid }) {
  const register = useContext(ReloadContext);
  useEffect(() => register(grid.reload), [register, grid.reload]);
  return null;
}

const renderSummary = (d: VisitsPage, grid: SummaryGrid) => (
  <div className="flex flex-col gap-1.5">
    <ReloadBridge grid={grid} />
    <p className="flex flex-wrap items-center gap-2 tabular-nums">
      <RightCheckButton grid={grid} />
      <span className="inline-flex items-baseline gap-1.5 rounded-md border border-line bg-surface-sunken px-2.5 py-1">
        <span className="text-sm">จำนวน</span>
        <span className="font-semibold">{formatCount(d.total)}</span> visit
      </span>
      <AdmitFilter active={grid.columnFilters.admit ?? []} onFilter={(v) => grid.setColumnFilter("admit", v)} />
      <ClaimStats grid={grid} counts={d.claim_counts} type="OP" />
    </p>
    {d.rep_error && (
      <p role="status" className="text-xs text-warning">
        โหลดสถานะ REP ไม่ได้ คอลัมน์ REP จึงว่าง
      </p>
    )}
    {d.subfund_error && (
      <p role="status" className="text-xs text-warning">
        โหลดกองทุนย่อยไม่ได้ คอลัมน์กองทุนย่อยจึงว่าง
      </p>
    )}
    {d.app_close_error && (
      <p role="status" className="text-xs text-warning">
        โหลดการปิดสิทธิผ่าน BKH Insight ไม่ได้ คอลัมน์ปิดสิทธิจึงแสดงเฉพาะเลขของ HOSxP
      </p>
    )}
    {d.claim_error && (
      <p role="status" className="text-xs text-warning">
        โหลดสถานะเคลมไม่ได้ คอลัมน์สถานะเคลมจึงว่าง
      </p>
    )}
  </div>
);

const split = (v: string) => (v ? v.split(",") : []);

function PreviewButton({ onOpen }: { onOpen: () => void }) {
  const { picked } = useContext(SelectionContext);
  const n = picked.size;
  return (
    <button
      type="button"
      disabled={!n || n > MAX_SELECT_VNS}
      onClick={onOpen}
      title={n ? undefined : "ติ๊กเลือก visit ที่จะส่ง FDH ในตารางก่อน"}
      className={`${btn} disabled:cursor-not-allowed disabled:opacity-60`}
    >
      {`ดู 16 แฟ้ม${n ? ` ${formatCount(n)} visit` : ""}`}
    </button>
  );
}

/** ตรวจสิทธิของ visit ที่ติ๊กกับ สปสช. (ชุดเดียวกับปุ่ม 16 แฟ้ม) วางหน้าจำนวน visit ในแถบสรุป ผลไปอยู่ในคอลัมน์ของตาราง
 *  จบรอบแล้วโหลด grid ใหม่ (ผลใหม่อยู่ใน cache แล้ว ตัวกรอง srm_status จึงรวมรายที่เพิ่งตรวจ) */
function RightCheckButton({ grid }: { grid: SummaryGrid }) {
  const { picked } = useContext(SelectionContext);
  const { run, start } = useContext(RightCheckContext);
  const n = picked.size;
  const running = !!run?.running;
  return (
    <>
      <button
        type="button"
        disabled={!n || running}
        // ชุด VN ตอนกด (ติ๊กเพิ่มระหว่างตรวจไม่ยิงใหม่)
        onClick={() => start([...picked.keys()], grid.reload)}
        title={!n ? "ติ๊กเลือก visit ในตารางก่อน" : undefined}
        className={`${btn} disabled:cursor-not-allowed disabled:opacity-60`}
      >
        ตรวจสอบสิทธิ(SRM)
      </button>
      <RightCheckStatus active={grid.columnFilters.srm_status ?? []} onFilter={(v) => grid.setColumnFilter("srm_status", v)} />
    </>
  );
}

function SelectionBar({ onClear }: { onClear: () => void }) {
  const { picked } = useContext(SelectionContext);
  const n = picked.size;
  if (!n) return null;
  return (
    <div className="mb-3 flex flex-col gap-1.5 rounded-lg border border-accent-line bg-accent-soft px-3 py-2 text-sm text-accent-text">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span>
          เลือก <span className="font-semibold tabular-nums">{formatCount(n)}</span> visit
        </span>
        <button type="button" onClick={onClear} className={`rounded px-1.5 underline-offset-2 hover:underline ${focusRing}`}>
          ล้างที่เลือก
        </button>
      </div>
      {n > MAX_SELECT_VNS && (
        <p role="alert" className="text-xs text-danger">
          เลือกได้ไม่เกิน {formatCount(MAX_SELECT_VNS)} visit ต่อครั้ง
        </p>
      )}
    </div>
  );
}

export function VisitsGrid({ pttypeOptions, depOptions }: { pttypeOptions: CodeOptionGroup[]; depOptions: CodeOptionGroup[] }) {
  usePersistedFilter("opd/admissions", FILTERS);
  const { start, end } = useDateRange(OPD_MAX_DAYS);
  const { pttypes, deps, dx, dxpos, unclosed, set } = useUrlParams(FILTERS);
  const [picked, setPicked] = useState<Map<string, VisitRow>>(() => new Map());
  const toggle = (rows: VisitRow[], on: boolean) =>
    setPicked((prev) => {
      const next = new Map(prev);
      for (const r of rows) {
        if (on) next.set(r.vn, r);
        else next.delete(r.vn);
      }
      return next;
    });
  const [previewOpen, setPreviewOpen] = useState(false);
  const rights = useRightCheck();
  const reloadRef = useRef<() => void>(() => {});
  const registerReload = useCallback((reload: () => void) => {
    reloadRef.current = reload;
  }, []);
  return (
    <SelectionContext.Provider value={{ picked, toggle }}>
      <RightCheckContext.Provider value={rights}>
        <ReloadContext.Provider value={registerReload}>
          <SelectionBar onClear={() => setPicked(new Map())} />
          <FdhPreviewModal
            open={previewOpen}
            onClose={() => setPreviewOpen(false)}
            ids={[...picked.keys()]}
            idField="vns"
            previewUrl="/api/opd/fdh-export"
            checkUrl="/api/opd/fdh-check"
            zipPrefix="op"
            chunkSize={MAX_EXPORT_VNS}
            unit="visit"
          />
          <DataGrid<VisitRow, VisitsPage>
            endpoint="/api/opd/admissions"
            params={{ start, end, pttypes, deps, dx, dxpos, unclosed }}
            liveSearch
            // fragment: ตัวกรองทุกตัวอยู่แถวเดียวกับช่องค้นหาของ DataGrid (จอแคบขึ้นบรรทัดใหม่เอง)
            toolbar={
              <>
                <FundSelect groups={pttypeOptions} value={split(pttypes)} onChange={(v) => set({ pttypes: v.join(",") })} />
                <MultiSelect label="กรองตามสิทธิการรักษา" hideLabel groups={pttypeOptions} value={split(pttypes)} onChange={(v) => set({ pttypes: v.join(",") })} />
                <MultiSelect label="กรองตามแผนก" hideLabel groups={depOptions} value={split(deps)} onChange={(v) => set({ deps: v.join(",") })} />
                <DxFilter />
                <div role="group" aria-label="วันที่รับบริการ" className="flex items-center gap-2">
                  <DateRangeFilter
                    maxDays={OPD_MAX_DAYS}
                    hideLabels
                    labels={{ preset: "ช่วงวันที่รับบริการ", start: "วันที่รับบริการ ตั้งแต่", end: "วันที่รับบริการ ถึง" }}
                  />
                </div>
                <label className="flex h-9 cursor-pointer items-center gap-2 text-sm whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={unclosed === "1"}
                    onChange={(e) => set({ unclosed: e.target.checked ? "1" : null })}
                    className={checkbox}
                  />
                  เฉพาะยังไม่ปิดสิทธิ
                </label>
              </>
            }
            columns={columns}
            getRowId={(r) => r.vn}
            renderDetail={renderDetail}
            detailTitle={detailTitle}
            detailSize="medium"
            renderSummary={renderSummary}
            exportPlacement="summary"
            summaryActions={
              <>
                <ClosePrivilegeButton rows={[...picked.values()]} reload={() => reloadRef.current()} />
                <PreviewButton onOpen={() => setPreviewOpen(true)} />
              </>
            }
            searchSize="compact"
            detailIcon={<ClipboardPlus aria-hidden className="size-4" />}
            detailInColumn="patient_name"
            reorderable
            hideable
            fitScreen
            pinColumns={5}
          />
        </ReloadContext.Provider>
      </RightCheckContext.Provider>
    </SelectionContext.Provider>
  );
}
