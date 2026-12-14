"use client";

import { useState, type ReactNode } from "react";
import { copyable } from "@/components/copy-button/copy-button";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { MultiSelect } from "@/components/multi-select/multi-select";
import { formatBaht, formatCount } from "@/lib/number-format";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { FY_BACK, fiscalYearOf, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import {
  DEFAULT_RIGHTS, REASONS, RIGHTS, channelOf, parseRights, rightText,
  type CasePage, type CaseRow, type InstReport, type ItemRow, type Reason, type Right, type Sum, type Transfer,
} from "@/app/api/fund/inst-received/inst";
import { Money, Notice, Panel, Skeleton, btn, focusRing, num, useJson, useUrlParams } from "../_components/ui";
import { periodLabel } from "../stm-import/labels";

const API = "/api/fund/inst-received";
const PARAMS = ["fy", "rights"] as const;
const SELECT_CLASS = `h-9 rounded-md border border-line bg-surface pr-8 pl-3 ${focusRing}`;
const RIGHT_OPTIONS = [{ value: "uc", label: "บัตรทอง", options: RIGHTS.map((r) => ({ value: r.key, label: r.label, hint: r.key })) }];
const dash = <span className="text-muted">–</span>;

const box = "overflow-x-auto rounded-lg border border-line bg-surface";
const table = "w-full border-collapse text-sm tabular-nums";
const thead = "bg-surface-sunken text-muted";
const th = "px-3 py-2 font-medium whitespace-nowrap";
const td = `px-3 py-2 ${num}`;
const group = "border-l border-line";
const link = `cursor-pointer rounded underline decoration-line underline-offset-2 hover:text-accent-text ${focusRing}`;

type CaseFilter = { title: string; cf: Partial<Record<"pttype" | "icode" | "reason", string[]>> };

const col = gridColumnHelper<CaseRow>();
const COLUMNS = col.columns([
  col.accessor("vstdate", { header: "วันรับบริการ", cell: (c) => formatThaiDate(c.getValue()), meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("vn", { header: "VN", cell: (c) => copyable(c.getValue(), "VN"), meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("pttype", { header: "สิทธิ", cell: (c) => rightText(c.getValue()), meta: { className: "whitespace-nowrap", filter: true } }),
  col.accessor("icode", { header: "รายการ", cell: (c) => c.row.original.name, meta: { filter: true } }),
  col.accessor("qty", { header: "ชิ้น", cell: (c) => formatCount(c.getValue()), meta: { className: num } }),
  col.accessor("claim", { header: "ยอดเบิก (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  col.accessor("received", { header: "ได้รับ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  col.accessor("missing", { header: "ไม่พบยอดรับ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  col.accessor("rep_no", { header: "เลขที่ REP", cell: (c) => c.getValue() ?? dash, meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("reason", { header: "เหตุ", cell: (c) => { const r = c.getValue(); return r ? REASONS[r] : dash; }, meta: { filter: { format: (v) => REASONS[v as Reason] ?? v } } }),
  col.accessor("codes", { header: "รหัส C", enableSorting: false, cell: (c) => c.getValue().join(", ") || dash }),
]);

export function InstReceived({ title }: { title: ReactNode }) {
  usePersistedFilter("fund/inst-received", PARAMS);
  const p = useUrlParams(PARAMS);
  const currentFy = fiscalYearOf(todayIso());
  const fy = parseFiscalYear(p.fy, currentFy) ?? currentFy;
  const rights = parseRights(p.rights) ?? DEFAULT_RIGHTS;
  const query = { fy: String(fy), rights: rights.join(",") };
  const { loading, data, error, retry } = useJson<InstReport>(`${API}?${new URLSearchParams(query)}`);
  const [cases, setCases] = useState<CaseFilter | null>(null);

  let body: ReactNode;
  if (error) {
    body = <Notice title="โหลดข้อมูลไม่สำเร็จ" detail={error} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  } else if (!data) {
    body = <Skeleton rows={8} />;
  } else {
    body = (
      <div className="flex flex-col gap-8">
        <div className="grid gap-8 xl:grid-cols-2 [&>*]:min-w-0">
          <Panel title="สรุปตามสิทธิ"><RightTable data={data} /></Panel>
          <Panel title="เหตุที่ไม่พบยอดรับ"><ReasonTable data={data} onOpen={setCases} /></Panel>
        </div>
        <ItemPanel data={data} query={query} onOpen={setCases} />
        <TransferPanel rows={data.transfers} fy={fy} />
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {data && (
            <span className="text-muted">
              {data.stm_through ? `STM UC OP ถึง ${periodLabel(data.stm_through.period_month)} งวดที่ ${data.stm_through.run_no}` : "ยังไม่มี STM UC OP"}
            </span>
          )}
          <label className="flex items-center gap-2">
            <span className="text-muted">ปีงบ</span>
            <select value={fy} onChange={(e) => p.set({ fy: +e.target.value === currentFy ? null : e.target.value })} className={SELECT_CLASS}>
              {Array.from({ length: FY_BACK + 1 }, (_, i) => currentFy - i).map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </label>
          <MultiSelect
            label="สิทธิ"
            groups={RIGHT_OPTIONS}
            value={rights}
            onChange={(v) => p.set({ rights: !v.length || v.join() === DEFAULT_RIGHTS.join() ? null : v.join(",") })}
          />
        </div>
      </div>
      <div className="mt-6" aria-busy={loading}>
        {body}
      </div>
      <DetailModal open={!!cases} onClose={() => setCases(null)} size="wide" title={cases ? `${cases.title} · ปีงบ ${fy}` : ""}>
        {cases && (
          <div className="flex min-h-0 flex-1 flex-col">
            <DataGrid<CaseRow, CasePage>
              key={cases.title}
              endpoint={API}
              params={{ ...query, view: "cases" }}
              localState={{ pageSize: "100", cf: JSON.stringify(cases.cf) }}
              columns={COLUMNS}
              getRowId={(r) => r.id}
              searchSize="compact"
              fitScreen
              pinColumns={2}
            />
          </div>
        )}
      </DetailModal>
    </>
  );
}

function RightTable({ data }: { data: InstReport }) {
  const cells = (s: Sum) => (
    <>
      <td className={td}>{formatCount(s.visits)}</td>
      <td className={td}>{formatCount(s.qty)}</td>
      <td className={td}>{formatBaht(s.claim)}</td>
      <td className={td}>{formatBaht(s.received)}</td>
      <td className={td}>{formatBaht(s.missing)}</td>
    </>
  );
  return (
    <div className={box}>
      <table className={table}>
        <thead className={thead}>
          <tr>
            <th scope="col" className={`${th} text-left`}>สิทธิ</th>
            {["ราย", "ชิ้น", "ยอดเบิก (บาท)", "ได้รับ (บาท)", "ไม่พบยอดรับ (บาท)"].map((h) => (
              <th key={h} scope="col" className={`${th} text-right`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rights.map((k, i) => (
            <tr key={k} className="border-t border-line">
              <th scope="row" className="px-3 py-2 text-left font-normal whitespace-nowrap">{rightText(k)}</th>
              {cells(data.by[i])}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-line bg-surface-sunken font-semibold">
            <th scope="row" className="px-3 py-2 text-left">รวม</th>
            {cells(data.total)}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function ReasonTable({ data, onOpen }: { data: InstReport; onOpen: (f: CaseFilter) => void }) {
  if (!data.reasons.length) return <Notice title={data.total.qty ? "ได้รับครบทุกรายการ" : "ไม่มีการเบิกอุปกรณ์ในปีงบนี้"} />;
  return (
    <div className={box}>
      <table className={table}>
        <thead className={thead}>
          <tr>
            <th scope="col" rowSpan={2} className={`${th} text-left align-bottom`}>เหตุ</th>
            {[...data.rights.map(rightText), "รวม"].map((h) => (
              <th key={h} scope="colgroup" colSpan={2} className={`${th} ${group} text-center`}>{h}</th>
            ))}
          </tr>
          <tr className="border-t border-line">
            {[...data.rights, "total"].map((k) => <MiniHead key={k} />)}
          </tr>
        </thead>
        <tbody>
          {data.reasons.map((r) => {
            const label = REASONS[r.key];
            const cells = (s: Sum, right?: Right) => (
              <ReasonCells
                key={right ?? "total"}
                sum={s}
                label={`${label} ${right ? rightText(right) : "ทุกสิทธิที่เลือก"}`}
                onOpen={() => onOpen({ title: right ? `${label} · ${rightText(right)}` : label, cf: { reason: [r.key], ...(right && { pttype: [right] }) } })}
              />
            );
            return (
              <tr key={r.key} className="border-t border-line">
                <th scope="row" className="px-3 py-2 text-left font-normal">{label}</th>
                {r.by.map((s, i) => cells(s, data.rights[i]))}
                {cells(r.total)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const MiniHead = () => (
  <>
    <th scope="col" className={`${th} ${group} text-right`}>ราย</th>
    <th scope="col" className={`${th} text-right`}>บาท</th>
  </>
);

function ReasonCells({ sum, label, onOpen }: { sum: Sum; label: string; onOpen: () => void }) {
  return (
    <>
      <td className={`${td} ${group}`}>{sum.visits ? formatCount(sum.visits) : dash}</td>
      <td className={td}>
        {sum.visits ? (
          <button type="button" aria-haspopup="dialog" aria-label={`ดูราย ${label} ${formatBaht(sum.missing)} บาท`} onClick={onOpen} className={link}>
            {formatBaht(sum.missing)}
          </button>
        ) : dash}
      </td>
    </>
  );
}

function ItemPanel({ data, query, onOpen }: { data: InstReport; query: Record<string, string>; onOpen: (f: CaseFilter) => void }) {
  const [all, setAll] = useState(false);
  const items = all ? data.items : data.items.filter((i) => i.total.qty);
  const exportQuery = new URLSearchParams({ ...query, ...(all && { all: "1" }), format: "xlsx" });
  return (
    <Panel
      title="ตามรายการอุปกรณ์"
      aside={
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4 accent-accent" />
            แสดงทุกรายการ
          </label>
          <button type="button" aria-haspopup="dialog" disabled={!data.total.qty} onClick={() => onOpen({ title: "รายรายทั้งหมด", cf: {} })} className={`${btn} disabled:opacity-40`}>ดูรายราย</button>
          <a href={`${API}?${exportQuery}`} className={btn} download>ส่งออก Excel</a>
        </div>
      }
    >
      {items.length ? <ItemTable items={items} data={data} onOpen={onOpen} /> : <Notice title="ไม่มีการเบิกอุปกรณ์ในปีงบนี้" />}
    </Panel>
  );
}

function ItemTable({ items, data, onOpen }: { items: ItemRow[]; data: InstReport; onOpen: (f: CaseFilter) => void }) {
  const cells = (s: Sum, key: string) =>
    s.qty ? (
      <SumCells key={key} sum={s} />
    ) : (
      [0, 1, 2, 3].map((i) => <td key={`${key}${i}`} className={`${td} ${i ? "" : group}`}>{dash}</td>)
    );
  return (
    <div className={box}>
      <table className={table}>
        <thead className={thead}>
          <tr>
            <th scope="col" rowSpan={2} className={`${th} sticky left-0 bg-surface-sunken text-left align-bottom`}>รายการ</th>
            <th scope="col" rowSpan={2} className={`${th} text-right align-bottom`}>ราคา (บาท)</th>
            <th scope="col" rowSpan={2} className={`${th} text-left align-bottom`}>หน่วย</th>
            <th scope="col" rowSpan={2} className={`${th} text-left align-bottom`}>รหัสเบิก</th>
            <th scope="col" rowSpan={2} className={`${th} text-left align-bottom`}>ช่องทาง<span className="block">สิทธิคนพิการ</span></th>
            {[...data.rights.map(rightText), "รวม"].map((h) => (
              <th key={h} scope="colgroup" colSpan={4} className={`${th} ${group} text-center`}>{h}</th>
            ))}
          </tr>
          <tr className="border-t border-line">
            {[...data.rights, "total"].flatMap((k) =>
              ["ชิ้น", "ยอดเบิก", "ได้รับ", "ไม่พบยอดรับ"].map((h, i) => (
                <th key={`${k}${h}`} scope="col" className={`${th} text-right ${i ? "" : group}`}>{h}{i > 0 && <span className="block">(บาท)</span>}</th>
              )),
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((x) => {
            const used = x.total.qty > 0;
            return (
              // กดได้ทั้งแถว ; ปุ่มชื่อรายการให้คีย์บอร์ดและ screen reader (คลิกไหลขึ้นมาที่แถว)
              <tr key={x.icode} onClick={used ? () => onOpen({ title: x.name, cf: { icode: [x.icode] } }) : undefined} className={`group border-t border-line ${used ? "cursor-pointer hover:bg-hover" : ""}`}>
                <th scope="row" className={`sticky left-0 min-w-64 bg-surface px-3 py-2 text-left font-normal ${used ? "group-hover:bg-hover" : ""}`}>
                  {used ? <button type="button" aria-haspopup="dialog" className={`text-left ${link}`}>{x.name}</button> : x.name}
                  <span className="block text-xs text-subtle">{x.icode}{!x.active && " · ปิดใช้"}</span>
                </th>
                <td className={td}>{formatBaht(x.price)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{x.unit || dash}</td>
                <td className="px-3 py-2">{x.adp_code}</td>
                <td className="px-3 py-2">{channelOf(x.adp_code)}</td>
                {x.by.map((s, i) => cells(s, data.rights[i]))}
                {cells(x.total, "total")}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-line bg-surface-sunken font-semibold">
            <th scope="row" className="sticky left-0 bg-surface-sunken px-3 py-2 text-left">รวม</th>
            <td colSpan={4} />
            {data.by.map((s, i) => <SumCells key={data.rights[i]} sum={s} />)}
            <SumCells sum={data.total} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const SumCells = ({ sum }: { sum: Sum }) => (
  <>
    <td className={`${td} ${group}`}>{formatCount(sum.qty)}</td>
    <td className={td}>{formatBaht(sum.claim)}</td>
    <td className={td}>{formatBaht(sum.received)}</td>
    <td className={td}>{formatBaht(sum.missing)}</td>
  </>
);

function TransferPanel({ rows, fy }: { rows: Transfer[]; fy: number }) {
  return (
    <Panel title="เงินโอนค่าบริการฟื้นฟูสมรรถภาพด้านการแพทย์">
      <p className="mb-2 text-sm text-muted">ไม่รวมในยอดที่ได้รับด้านบน เพราะเงินโอนไม่ระบุว่าเป็นของอุปกรณ์ชิ้นใด · ตามวันที่โอน</p>
      {rows.length ? (
        <div className={`${box} max-w-3xl`}>
          <table className={table}>
            <thead className={thead}>
              <tr>
                <th scope="col" className={`${th} text-left`}>วันที่โอน</th>
                <th scope="col" className={`${th} text-left`}>เลขที่เอกสาร</th>
                <th scope="col" className={`${th} text-right`}>ยอดโอน (บาท)</th>
                <th scope="col" className={`${th} text-left`}>ใบเสร็จ</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className="border-t border-line">
                  <td className="px-3 py-2 whitespace-nowrap">{formatThaiDate(t.transfer_date)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{t.ref_doc_no ?? dash}</td>
                  <td className={td}>{formatBaht(t.amount)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {t.receipt_date ? `${t.receipt_no ?? "รับแล้ว ไม่มีเลขที่"} · ${formatThaiDate(t.receipt_date)}` : <span className="text-warning">รอออกใบเสร็จ</span>}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line bg-surface-sunken font-semibold">
                <th scope="row" colSpan={2} className="px-3 py-2 text-left">รวม {formatCount(rows.length)} รายการ</th>
                <td className={td}>{formatBaht(rows.reduce((s, t) => s + t.amount, 0))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <Notice title={`ไม่มีเงินโอนในปีงบ ${fy}`} />
      )}
    </Panel>
  );
}
