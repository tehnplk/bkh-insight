"use client";

import { copyable } from "@/components/copy-button/copy-button";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { formatBaht, formatCount } from "@/lib/number-format";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { DASHBOARD_SCHEMES, parseDashboardScheme } from "@/app/api/fund/schemes/schemes";
import { AMOUNTS, AMOUNT_LABEL, fundName, kindsName, type Amounts, type CaseRow, type GroupRow, type ReportPage, type Summary } from "@/app/api/fund/settle-report/report";
import { FY_BACK, fiscalMonths, fiscalYearOf, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import { Money, btn, focusRing, num, useUrlParams } from "../_components/ui";
import { periodLabel } from "../stm-import/labels";

const API = "/api/fund/settle-report";
const FILTERS = ["fy", "month", "scheme", "type", "view"] as const;
const PARAMS = [...FILTERS, "q", "sort", "dir"] as const;
const VIEWS = [
  { key: "rep", label: "แยกตาม REP" },
  { key: "fund", label: "แยกตามประเภทการจ่าย" },
] as const;
const SELECT_CLASS = `h-9 rounded-md border border-line bg-surface pr-8 pl-3 ${focusRing}`;
const nowrap = "whitespace-nowrap tabular-nums";
const dash = <span className="text-muted">–</span>;
const schemeKey = (v: string) => parseDashboardScheme(v)?.key ?? v;

function Amount({ row, k }: { row: Amounts; k: keyof Amounts }) {
  if (k !== "paid" || row.paid === row.settled) return <Money value={row[k]} />;
  return (
    <span title={`ต่างจากที่ตัดได้ ${formatBaht(row.paid - row.settled)} บาท (เงิน PP, กองทุนที่ยังไม่ตัด หรือตัดช่วงอื่น)`}>
      <Money value={row.paid} />
    </span>
  );
}
const amountColumns = <T extends Amounts>() => {
  const helper = gridColumnHelper<T>();
  return AMOUNTS.map((k) =>
    helper.accessor((r) => r[k], { id: k, header: `${AMOUNT_LABEL[k]} (บาท)`, cell: (c) => <Amount row={c.row.original} k={k} />, meta: { className: num } }),
  );
};

const Receipt = ({ no, date, more = 0 }: { no: string | null; date: string; more?: number }) => (
  <>
    {no ?? dash} <span className="text-muted">{formatThaiDate(date)}</span>
    {more > 0 && <span className="text-muted" title={`อีก ${more} ใบเสร็จ`}> +{more}</span>}
  </>
);

const col = gridColumnHelper<GroupRow>();
const RIGHT_COLUMNS = [
  col.accessor("scheme", { header: "สิทธิ", cell: (c) => schemeKey(c.getValue()) }),
  col.accessor("patient_type", { header: "OP/IP" }),
];
const CASES_COLUMN = col.accessor("cases", { header: "จำนวนราย", cell: (c) => formatCount(c.getValue()), meta: { className: num } });
const COLUMNS = {
  rep: col.columns([
    col.accessor("rep_no", { header: "เลขที่ REP", meta: { className: nowrap } }),
    ...RIGHT_COLUMNS,
    col.accessor("doc_no", { header: "เอกสาร STM", cell: (c) => c.getValue() || dash, meta: { className: nowrap } }),
    col.accessor("receipt_date", {
      header: "ใบเสร็จล่าสุด",
      cell: (c) => <Receipt no={c.row.original.receipt_no} date={c.getValue()} more={c.row.original.receipts - 1} />,
      meta: { className: nowrap },
    }),
    CASES_COLUMN,
    ...amountColumns<GroupRow>(),
  ]),
  fund: col.columns([
    col.accessor("kinds", { header: "ประเภทที่จ่าย", cell: (c) => kindsName(c.getValue()), meta: { className: "whitespace-nowrap" } }),
    ...RIGHT_COLUMNS,
    col.accessor("reps", { header: "จำนวน REP", cell: (c) => formatCount(c.getValue()), meta: { className: num } }),
    CASES_COLUMN,
    ...amountColumns<GroupRow>(),
  ]),
};

const caseCol = gridColumnHelper<CaseRow>();
const CASE_COLUMNS = caseCol.columns([
  caseCol.accessor("ref", { header: "VN/AN", cell: (c) => copyable(c.getValue(), c.row.original.patient_type === "IP" ? "AN" : "VN") ?? dash, meta: { className: nowrap } }),
  caseCol.accessor("rep_no", { header: "เลขที่ REP", meta: { className: nowrap } }),
  caseCol.accessor("kinds", {
    header: "ประเภทที่จ่าย",
    cell: (c) => {
      const funds = Object.entries(c.row.original.funds);
      return (
        <>
          {kindsName(c.getValue())}
          {funds.length > 1 && <span className="block text-muted tabular-nums">{funds.map(([k, v]) => `${k} ${formatBaht(v)}`).join(" · ")}</span>}
        </>
      );
    },
    meta: { className: "whitespace-nowrap", filter: { format: kindsName } },
  }),
  caseCol.accessor("accounts", { header: "บัญชี", cell: (c) => c.getValue() || dash, meta: { className: nowrap } }),
  caseCol.accessor("ref_date", { header: "วันที่ของหนี้", cell: (c) => formatThaiDate(c.getValue()), meta: { className: nowrap } }),
  caseCol.accessor("receipt_date", { header: "ใบเสร็จล่าสุด", cell: (c) => <Receipt no={c.row.original.receipt_no} date={c.getValue()} />, meta: { className: nowrap } }),
  ...amountColumns<CaseRow>(),
]);

function MultiWarning({ n }: { n: number }) {
  if (!n) return null;
  return (
    <p role="status" className="text-warning">
      {formatCount(n)} รายมีหนี้ก้อนเดียวที่ตัดด้วยหลาย REP ยอดรวมของตั้งลูกหนี้ คงเหลือ และ{AMOUNT_LABEL.other}จึงนับซ้ำ
    </p>
  );
}

/** เครื่องหมายของสมการ ตั้ง − ตัดได้ − ต่ำกว่า + สูงกว่า + อื่น = คงเหลือ ; ยอดจ่ายไม่อยู่ในสมการ จึงอยู่หน้าสุด */
const FOOTER: [keyof Amounts, string?][] = [["paid"], ["debt"], ["settled", "−"], ["diff_under", "−"], ["diff_over", "+"], ["other", "+"], ["balance", "="]];
/** ยอดรวมทั้งผลกรอง (ทุกหน้าของตาราง) */
const renderFooter = ({ summary: s }: { summary: Summary }) => (
  <dl aria-label="ยอดรวม" className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg border border-line bg-surface-sunken px-4 py-2.5 tabular-nums">
    <div>
      <dt className="text-xs text-muted">รวม (ราย)</dt>
      <dd className="font-semibold">{formatCount(s.cases)}</dd>
    </div>
    {FOOTER.map(([k, sign]) => (
      <div key={k}>
        <dt className="text-xs text-muted">{AMOUNT_LABEL[k]} (บาท)</dt>
        <dd className="font-semibold">
          {sign && <span aria-hidden="true" className="mr-1.5 font-normal text-muted">{sign}</span>}
          {formatBaht(s.totals[k])}
        </dd>
      </div>
    ))}
  </dl>
);

/** ยอดจ่ายแยกได้จริงตามคอลัมน์ของ STM/REP ; รายที่ได้หลายประเภทนับในทุกประเภท */
function FundTotals({ funds }: { funds: Summary["funds"] }) {
  if (!funds.length) return null;
  return (
    <section className="w-full">
      <h2 className="mb-1.5 font-medium">ยอดที่ STM/REP จ่ายต่อประเภท (บาท)</h2>
      <dl className="flex flex-wrap gap-x-6 gap-y-2 tabular-nums">
        {funds.map((f) => (
          <div key={f.key}>
            <dt className="text-xs text-muted">{fundName(f.key)}</dt>
            <dd>
              <span className="font-semibold">{formatBaht(f.amount)}</span> <span className="text-muted">{formatCount(f.cases)} ราย</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const th = "px-3 py-1.5 font-medium whitespace-nowrap";
const td = "px-3 py-1.5";
function SetTable({ sets }: { sets: GroupRow[] }) {
  return (
    <div className="w-full overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse tabular-nums">
        <caption className="sr-only">แยกตามประเภทที่จ่าย</caption>
        <thead className="text-left text-xs text-muted">
          <tr>
            <th scope="col" className={th}>ประเภทที่จ่าย</th>
            <th scope="col" className={`${th} text-right`}>จำนวนราย</th>
            {AMOUNTS.map((k) => <th key={k} scope="col" className={`${th} text-right`}>{AMOUNT_LABEL[k]} (บาท)</th>)}
          </tr>
        </thead>
        <tbody>
          {sets.map((g) => (
            <tr key={g.id} className="border-t border-line">
              <th scope="row" className={`${td} text-left font-normal`}>{kindsName(g.kinds)}</th>
              <td className={`${td} ${num}`}>{formatCount(g.cases)}</td>
              {AMOUNTS.map((k) => <td key={k} className={`${td} ${num}`}><Amount row={g} k={k} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** รายตัวของ REP (sets = มีตารางแยกชุดประเภท) หรือของชุดประเภท */
const Cases = ({ params, sets }: { params: Record<string, string>; sets: boolean }) => (
  <DataGrid<CaseRow, ReportPage<CaseRow>>
    endpoint={API}
    params={{ ...params, view: "cases" }}
    localState={{ pageSize: "100" }}
    columns={CASE_COLUMNS}
    getRowId={(r) => r.id}
    renderSummary={({ summary: s }) => (
      <>
        <MultiWarning n={s.multi} />
        {sets && <SetTable sets={s.sets} />}
        <FundTotals funds={s.funds} />
      </>
    )}
    renderFooter={renderFooter}
    searchSize="compact"
    fitScreen
    pinColumns={2}
    reorderable
    hideable
  />
);

export function SettleReport() {
  usePersistedFilter("fund/settle-report", FILTERS);
  const p = useUrlParams(PARAMS);
  const today = todayIso();
  const currentFy = fiscalYearOf(today);
  const fy = parseFiscalYear(p.fy, currentFy) ?? currentFy;
  const months = fiscalMonths(fy).filter((m) => m <= today.slice(0, 7));
  const view = p.view === "fund" ? "fund" : "rep";
  // ค่าใน URL ที่ไม่รู้จัก (link ที่แก้มือ) = ไม่กรอง
  const params = {
    fy: String(fy),
    month: months.includes(p.month) ? p.month : "",
    scheme: parseDashboardScheme(p.scheme)?.value ?? "",
    type: p.type === "OP" || p.type === "IP" ? p.type : "",
  };
  const casesHref = `${API}?${new URLSearchParams({ ...params, q: p.q, view: "cases", format: "xlsx" })}`;

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="มุมมอง" className="inline-flex w-fit rounded-md border border-line p-0.5">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            aria-pressed={view === v.key}
            // คอลัมน์และคำค้นของสองมุมมองต่างกัน จึงล้างการเรียงและการค้นหา
            onClick={() => p.set({ view: v.key === "rep" ? null : v.key, q: null, sort: null, dir: null })}
            className={`h-8 rounded px-3 text-sm font-medium ${focusRing} ${view === v.key ? "bg-accent-soft text-accent-text" : "text-muted hover:bg-hover"}`}
          >
            {v.label}
          </button>
        ))}
      </div>
      <DataGrid<GroupRow, ReportPage<GroupRow>>
        key={view}
        endpoint={API}
        params={{ ...params, view }}
        toolbar={
          <>
            <label className="flex items-center gap-2">
              <span className="text-muted">วันที่ใบเสร็จ</span>
              <select value={fy} onChange={(e) => p.set({ fy: +e.target.value === currentFy ? null : e.target.value, month: null })} className={SELECT_CLASS}>
                {Array.from({ length: FY_BACK + 1 }, (_, i) => currentFy - i).map((y) => <option key={y} value={y}>ปีงบ {y}</option>)}
              </select>
            </label>
            <select aria-label="เดือนของใบเสร็จ" value={params.month} onChange={(e) => p.set({ month: e.target.value })} className={SELECT_CLASS}>
              <option value="">ทั้งปีงบ</option>
              {months.map((m) => <option key={m} value={m}>{periodLabel(`${m}-01`)}</option>)}
            </select>
            <select aria-label="สิทธิ" value={params.scheme} onChange={(e) => p.set({ scheme: e.target.value })} className={SELECT_CLASS}>
              <option value="">ทุกสิทธิ</option>
              {DASHBOARD_SCHEMES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <select aria-label="OP/IP" value={params.type} onChange={(e) => p.set({ type: e.target.value })} className={SELECT_CLASS}>
              <option value="">OP และ IP</option>
              <option value="OP">OP</option>
              <option value="IP">IP</option>
            </select>
          </>
        }
        columns={COLUMNS[view]}
        getRowId={(r) => r.id}
        renderSummary={({ summary: s, total }) => (
          <>
            <p className="text-muted tabular-nums">
              <span className="font-semibold text-foreground">{formatCount(total)}</span> {view === "rep" ? "REP" : "กลุ่ม"}
            </p>
            <MultiWarning n={s.multi} />
            {view === "fund" && <FundTotals funds={s.funds} />}
          </>
        )}
        renderFooter={renderFooter}
        renderDetail={(r) => (
          <Cases params={{ ...params, scheme: r.scheme, type: r.patient_type, ...(view === "rep" ? { rep: r.rep_no } : { kinds: r.kinds }) }} sets={view === "rep"} />
        )}
        detailMode="modal"
        detailSize="wide"
        detailInColumn={view === "rep" ? "rep_no" : "kinds"}
        detailTitle={(r) => `${view === "rep" ? `REP ${r.rep_no}` : kindsName(r.kinds)} · ${schemeKey(r.scheme)} ${r.patient_type}`}
        exportPlacement="summary"
        summaryActions={<a href={casesHref} download className={btn}>ส่งออก Excel รายตัว</a>}
        searchSize="compact"
        fitScreen
        pinColumns={view === "rep" ? 3 : 1}
        // ลำดับคอลัมน์จำต่อหน้า ไม่ใช่ต่อมุมมอง จึงจัดลำดับได้เฉพาะมุมมอง REP ที่คอลัมน์เยอะ
        reorderable={view === "rep"}
        hideable
      />
    </div>
  );
}
