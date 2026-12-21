"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Chart } from "chart.js";
import { ArrowDown, ArrowUp, BedDouble, CalendarDays, CalendarX, CircleAlert, Gauge, HeartPulse, Hourglass, Minus, Printer, Scale } from "lucide-react";
import { DataTableToggle, MultiTrendChart, RankedBarChart, type RankedItem, type TrendSeries } from "@/components/charts/charts";
import { MultiSelect } from "@/components/multi-select/multi-select";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { StackedBarChart } from "@/components/stacked-bar-chart/stacked-bar-chart";
import { formatCount } from "@/lib/number-format";
import { storageUser, usePersistedFilter } from "@/lib/persisted-filter";
import { THAI_MONTHS, THAI_MONTHS_SHORT, formatThaiDate, todayIso } from "@/lib/thai-date";
import { FY_BACK, fiscalYearOf, fiscalYearRange, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import {
  RANGE_MAX_DAYS, adjrwMatrix, avgLos, buildAnalysis, buildView, f1, f2, f4, change, cmi, deathRate, keepKnown, parseList, partialDays, sameDayLastYear, toggleWard, wardList,
  type MatrixRow, type OverviewResponse, type OverviewView, type Stat, type Ward,
} from "@/app/api/ipd/overview/overview";
import { useJson, useUrlParams } from "@/app/(app)/fund/_components/ui";

// ทุกตัวเลือกอยู่ใน URL และจำต่อ browser: fy ไม่ส่ง = ปีงบปัจจุบัน ; start/end (ISO) = โหมดช่วงวันที่จำหน่ายแทนปีงบ ; funds/wards ไม่ส่ง = ทั้งหมด
// ทั้งปีงบ/ช่วงโหลดครั้งเดียว เปลี่ยนกองทุน/หอผู้ป่วยคำนวณในหน้า ไม่ยิง API ใหม่
// mview/mstack = มุมมองของส่วน Sum AdjRW แยกแผนก: ไม่ส่ง = กราฟแท่งซ้อน
const PARAMS = ["fy", "start", "end", "funds", "wards", "mview", "mstack"] as const;

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
const btn = `inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-sm hover:bg-hover ${focusRing}`;
/** การ์ดลอยบนพื้น bg-background แบบหน้าแรก */
const card = "rounded-2xl bg-surface shadow-sm ring-1 ring-line/60";

// ตอนพิมพ์: ซ่อน sidebar/topbar ของ AppShell (แบบ /fund/ar-report) ให้เหลือ <main> ; สีพิมพ์ตามจอ ; การ์ด/แถวไม่ขาดกลางหน้า
// ปุ่ม ตัวเลือกมุมมอง และปุ่มตารางข้อมูลของกราฟไม่พิมพ์ ; กราฟแท่งซ้อนปลดความกว้างขั้นต่ำ (เลื่อนแนวนอนบนจอ) ให้พอดีกระดาษ
const PRINT_CSS = `@media print {
  @page { size: A4 portrait; margin: 12mm; }
  html { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  html, body { height: auto !important; background: var(--surface) !important; }
  :has(> #main) > :not(#main), :has(> aside + div > #main) > aside { display: none !important; }
  :has(> #main), :has(> aside + div > #main) { display: block !important; height: auto !important; overflow: visible !important; margin: 0 !important; border: 0 !important; border-radius: 0 !important; }
  #main { overflow: visible !important; padding: 0 !important; }
  #ipd-report section, #ipd-report dl > div, #ipd-report tr { break-inside: avoid; }
  #ipd-report button, #ipd-report [role="radiogroup"], #ipd-report a[download] { display: none !important; }
  #ipd-report .overflow-x-auto { overflow: visible !important; }
  #ipd-report .overflow-x-auto > [style*="min-width"] { min-width: 0 !important; }
  #ipd-report canvas { max-width: 100% !important; height: auto !important; }
}`;
/** ความกว้างกราฟตอนพิมพ์: A4 ขอบ 12 มม. เหลือ 186 มม. (96 px/นิ้ว) ลบ padding การ์ด p-5 สองข้าง ; ทุกการ์ดเต็มความกว้างเพราะกระดาษแคบกว่า breakpoint md */
const PRINT_CHART_W = Math.floor((186 / 25.4) * 96) - 40;

const adjrwText = (n: number) => f2.format(n);
const cmiText = (n: number | null) => (n === null ? "–" : f4.format(n));
const losText = (n: number | null) => (n === null ? "–" : f1.format(n));

const beYear = (m: string) => +m.slice(0, 4) + 543;
const monthShort = (m: string) => THAI_MONTHS_SHORT[+m.slice(5, 7) - 1];
const monthLong = (m: string) => `${THAI_MONTHS[+m.slice(5, 7) - 1]} ${beYear(m)}`;
const monthMid = (m: string) => `${monthShort(m)} ${String(beYear(m)).slice(2)}`;
const pendingText = (p: number) => `รอจัดกลุ่ม DRG ${Math.round(p * 100)}%`;

/** "14:05 น." ถ้าเป็นวันนี้ ไม่งั้นนำหน้าด้วยวันที่ พ.ศ. (เวลาไทย UTC+7) */
function thaiTime(iso: string) {
  const t = new Date(Date.parse(iso) + 7 * 3_600_000).toISOString();
  const day = t.slice(0, 10);
  return `${day === todayIso() ? "" : `${formatThaiDate(day)} `}${t.slice(11, 16)} น.`;
}

const Dash = () => <span className="text-muted">–</span>;

const rangeText = (start: string, end: string) => `${formatThaiDate(start)} – ${formatThaiDate(end)}`;

/** ป้ายของช่วงที่แสดง: name = ใช้ในประโยค ("ปีงบ 2570"), cur/prev = หัวคอลัมน์/legend, delta = ข้อความใต้ KPI, prevTitle = ช่วงที่เทียบ (ชี้แล้วเห็น), total = หัวคอลัมน์รวม */
type Scope = { name: string; cur: string; prev: string; delta: string; prevTitle: string; total: string };

function scopeOf(fy: number, range: { start: string; end: string } | null, live: boolean): Scope {
  if (!range) {
    return { name: `ปีงบ ${fy}`, cur: `ปีงบ ${fy}`, prev: `ปีงบ ${fy - 1}`, delta: `จากปีงบ ${fy - 1}`, prevTitle: `ปีงบ ${fy - 1} ${live ? "ช่วงเดียวกัน" : "ทั้งปี"}`, total: "รวมปีงบ" };
  }
  return {
    name: `ช่วง ${rangeText(range.start, range.end)}`,
    cur: "ช่วงที่เลือก",
    prev: "ช่วงเดียวกันปีก่อน",
    delta: "จากปีก่อน",
    prevTitle: rangeText(sameDayLastYear(range.start), sameDayLastYear(range.end)),
    total: "รวม",
  };
}

/** เดือนแรก/สุดท้ายของช่วงที่ไม่เต็มเดือน: " (วันที่ 10–31)" ; โหมดปีงบหรือเต็มเดือน = "" */
function partialNote(data: OverviewResponse, month: string) {
  const d = data.range && partialDays(month, data.range.start, data.range.end);
  return d ? ` (วันที่ ${d})` : "";
}

/* ---------- layout ---------- */

function Card({ id, title, aside, className = "", children }: { id: string; title: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={`${card} min-w-0 p-5 ${className}`}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id={id} className="text-title">
          {title}
        </h2>
        {aside && <div className="text-sm text-muted">{aside}</div>}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Notice({ icon, title, detail, action }: { icon: ReactNode; title: string; detail?: string; action?: ReactNode }) {
  return (
    <div className={`${card} flex flex-col items-center justify-center px-4 py-12 text-center text-sm`}>
      <span className="text-muted">{icon}</span>
      <p className="mt-2 font-medium">{title}</p>
      {detail && <p className="mt-1 text-muted">{detail}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function IpdOverviewSkeleton() {
  const block = "animate-pulse rounded-2xl bg-surface motion-reduce:animate-none";
  return (
    <div aria-busy="true" aria-label="กำลังโหลด" className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className={`${block} h-32`} />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className={`${block} h-96 lg:col-span-2`} />
        <div className={`${block} h-96`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-5">
        <div className={`${block} h-80 lg:col-span-2`} />
        <div className={`${block} h-80 lg:col-span-3`} />
      </div>
    </div>
  );
}

/* ---------- KPI ---------- */

/** ทิศที่ดี: up = เพิ่มขึ้นดี (AdjRW, CMI), down = ลดลงดี (วันนอน, อัตราตาย), null = ไม่มีทิศ (จำนวนจำหน่าย) */
type Good = "up" | "down" | null;

/** label = ข้อความสั้นที่เห็น ("จากปีงบ 2569") ; title = ค่าที่เทียบ (ชี้แล้วเห็น) */
function Delta({ value, unit, good, label, title }: { value: number | null; unit: "%" | "จุด"; good: Good; label: string; title: string }) {
  if (value === null) {
    return (
      <span className="text-muted" title={title}>
        <span aria-hidden="true">–</span>
        <span className="sr-only">ไม่มีข้อมูลเทียบปีก่อน</span>
      </span>
    );
  }
  const flat = Math.abs(value) < 0.05;
  const Arrow = flat ? Minus : value > 0 ? ArrowUp : ArrowDown;
  const tone = flat || !good ? "text-foreground" : value > 0 === (good === "up") ? "text-success" : "text-danger";
  return (
    <span className="flex flex-wrap items-center gap-x-1 text-muted" title={title}>
      <span className={`inline-flex items-center gap-0.5 font-medium tabular-nums ${tone}`}>
        <Arrow aria-hidden className="size-3" />
        <span className="sr-only">{flat ? "เท่าเดิม" : value > 0 ? "เพิ่มขึ้น" : "ลดลง"}</span>
        {f1.format(Math.abs(value))}
        {unit === "%" ? "%" : " จุด"}
      </span>
      <span>{label}</span>
    </span>
  );
}

function Chip({ tone, icon, children }: { tone: "warning" | "neutral"; icon?: ReactNode; children: ReactNode }) {
  const cls = tone === "warning" ? "bg-warning-soft text-warning ring-warning-line" : "bg-surface-sunken text-muted ring-line";
  return <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs ring-1 ring-inset ${cls}`}>{icon}{children}</span>;
}

function Kpi({ label, icon: Icon, value, unit, delta, note }: { label: string; icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>; value: string; unit?: string; delta: ReactNode; note?: ReactNode }) {
  return (
    <div className={`${card} relative flex min-w-0 flex-col p-4`}>
      <span aria-hidden="true" className="absolute top-4 right-4 grid size-9 place-items-center rounded-lg bg-[color-mix(in_oklab,var(--chart-1)_14%,var(--surface))] text-(--chart-1)">
        <Icon aria-hidden className="size-[18px]" />
      </span>
      <dt className="min-h-9 pr-11 text-sm text-muted">{label}</dt>
      <dd className="mt-2 flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
        <span className="text-kpi font-semibold tracking-tight">{value}</span>
        {unit && <span className="text-sm text-muted">{unit}</span>}
      </dd>
      <dd className="mt-auto pt-1.5 text-sm">{delta}</dd>
      {note && <dd className="mt-1.5">{note}</dd>}
    </div>
  );
}

function KpiRow({ view, scope }: { view: OverviewView; scope: Scope }) {
  const { cur, prev } = view.kpi;
  const compare = (text: string) => ({ label: scope.delta, title: `${scope.prevTitle}: ${text}` });
  const p = prev;
  const rate = deathRate(cur);
  const pending = view.incomplete.at(-1);
  return (
    <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5 print:grid-cols-3">
      <Kpi
        label="จำหน่าย"
        icon={BedDouble}
        value={formatCount(cur.n)}
        unit="ราย"
        delta={<Delta value={p && change(cur.n, p.n)} unit="%" good={null} {...compare(p ? `${formatCount(p.n)} ราย` : "–")} />}
      />
      <Kpi
        label="Sum AdjRW"
        icon={Scale}
        value={adjrwText(cur.adjrw)}
        delta={<Delta value={p && change(cur.adjrw, p.adjrw)} unit="%" good="up" {...compare(p ? adjrwText(p.adjrw) : "–")} />}
        note={pending && <Chip tone="warning" icon={<Hourglass aria-hidden className="size-3" />}>{monthMid(pending.month)} {pendingText(pending.pending)}</Chip>}
      />
      <Kpi
        label="CMI"
        icon={Gauge}
        value={cmiText(cmi(cur))}
        delta={<Delta value={p && change(cmi(cur), cmi(p))} unit="%" good="up" {...compare(p ? cmiText(cmi(p)) : "–")} />}
      />
      <Kpi
        label="วันนอนเฉลี่ย"
        icon={CalendarDays}
        value={losText(avgLos(cur))}
        unit="วัน"
        delta={<Delta value={p && change(avgLos(cur), avgLos(p))} unit="%" good="down" {...compare(p ? `${losText(avgLos(p))} วัน` : "–")} />}
        note={cur.homeExcluded && <Chip tone="neutral">ไม่รวม Home ward</Chip>}
      />
      <Kpi
        label="อัตราตาย"
        icon={HeartPulse}
        value={rate === null ? "–" : `${f2.format(rate)}%`}
        unit={`${formatCount(cur.deaths)} ราย`}
        delta={<Delta value={p && change(rate, deathRate(p), "diff")} unit="จุด" good="down" {...compare(p && deathRate(p) !== null ? `${f2.format(deathRate(p)!)}%` : "–")} />}
      />
    </dl>
  );
}

/* ---------- รายเดือน ---------- */

function Monthly({ view, scope, data }: { view: OverviewView; scope: Scope; data: OverviewResponse }) {
  const pending = useMemo(() => new Map(view.incomplete.map((m) => [m.month, ` (${pendingText(m.pending)})`])), [view.incomplete]);
  const note = useCallback((m: string) => `${partialNote(data, m)}${pending.get(m) ?? ""}`, [data, pending]);
  const categories = useMemo(
    () => view.months.map((m) => ({ label: monthShort(m.month), title: `${monthLong(m.month)}${note(m.month)}` })),
    [view.months, note],
  );
  const hasPrev = view.months[0].prev !== null;
  const series = useCallback(
    (pick: (s: Stat) => number | null): TrendSeries[] => [
      { key: "cur", label: scope.cur, color: "--accent-text", values: view.months.map((m) => (m.cur ? pick(m.cur) : null)) },
      ...(hasPrev ? [{ key: "prev", label: scope.prev, color: "--chart-other", values: view.months.map((m) => (m.prev ? pick(m.prev) : null)) }] : []),
    ],
    [view.months, scope, hasPrev],
  );
  const adjrw = useMemo(() => series((s) => s.adjrw), [series]);
  const cmiSeries = useMemo(() => series(cmi), [series]);
  const shown = view.months.filter((m) => m.cur);
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card
        id="ipd-adjrw"
        title="Sum AdjRW รายเดือน"
        className="lg:col-span-2"
        aside={
          <span className="tabular-nums" title={`ข้อมูล ณ ${thaiTime(data.fetched_at)}`}>
            จำหน่ายถึง {formatThaiDate(data.through)}
          </span>
        }
      >
        <MultiTrendChart categories={categories} series={adjrw} tickFormat={formatCount} valueFormat={adjrwText} unit="Sum AdjRW" ariaLabel={`Sum AdjRW รายเดือน ${scope.name}`} />
        <MonthTable caption={`Sum AdjRW รายเดือนของหอที่เลือก ${scope.name} เทียบ${scope.prev}`} view={view} scope={scope} hasPrev={hasPrev} note={note} pick={(s) => s.adjrw} format={adjrwText} />
      </Card>
      <Card id="ipd-cmi" title="CMI รายเดือน" aside={<span className="tabular-nums">{shown.length} เดือน</span>}>
        <MultiTrendChart categories={categories} series={cmiSeries} tickFormat={(n) => f2.format(n)} valueFormat={(n) => f4.format(n)} unit="CMI" ariaLabel={`CMI รายเดือน ${scope.name}`} />
        <MonthTable caption={`CMI รายเดือนของหอที่เลือก ${scope.name} เทียบ${scope.prev}`} view={view} scope={scope} hasPrev={hasPrev} note={note} pick={cmi} format={cmiText} />
        <p className="mt-2 text-xs text-muted">CMI = Sum AdjRW ÷ รายที่จัดกลุ่ม DRG แล้ว</p>
      </Card>
    </div>
  );
}

/** ตารางข้อมูลของกราฟรายเดือน (canvas อ่านด้วย screen reader ไม่ได้): ปีงบ/ช่วงนี้เทียบปีก่อน */
function MonthTable({ caption, view, scope, hasPrev, note, pick, format }: {
  caption: string; view: OverviewView; scope: Scope; hasPrev: boolean; note: (m: string) => string; pick: (s: Stat) => number | null; format: (n: number) => string;
}) {
  const cell = (s: Stat | null) => {
    const v = s && pick(s);
    return v === null ? <Dash /> : format(v);
  };
  return (
    <DataTableToggle caption={caption}>
      <thead>
        <tr>
          <th scope="col" className="text-left">เดือนจำหน่าย</th>
          <th scope="col" className="text-right">{scope.cur}</th>
          {hasPrev && <th scope="col" className="text-right">{scope.prev}</th>}
        </tr>
      </thead>
      <tbody>
        {view.months.map(({ month, cur, prev }) => (
          <tr key={month}>
            <th scope="row">{monthMid(month)}{note(month)}</th>
            <td>{cell(cur)}</td>
            {hasPrev && <td>{cell(prev)}</td>}
          </tr>
        ))}
      </tbody>
    </DataTableToggle>
  );
}

/* ---------- ตาราง Sum AdjRW แผนก × เดือน (แบบไฟล์ Excel ของโรงพยาบาล) ---------- */

/** แถวรวม: ward ทั่วไป = accent-soft, ทุกแผนก = warning-soft ; คอลัมน์แรกตรึงตอนเลื่อนแนวนอน */
const MATRIX_ROW: Record<MatrixRow["kind"], string> = { ward: "bg-surface", subtotal: "bg-accent-soft font-semibold", total: "bg-warning-soft font-semibold" };

const VIEWS = ["chart", "table"] as const;
const VIEW_LABEL = { chart: "กราฟ", table: "ตาราง" };
const STACKS = ["1", "0"] as const;
const STACK_LABEL = { "1": "ซ้อน", "0": "เรียงกัน" };

function Segmented<T extends string>({ label, options, labels, value, onChange }: { label: string; options: readonly T[]; labels: Record<T, string>; value: T; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-md border border-line p-0.5 text-sm">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={value === o}
          onClick={() => onChange(o)}
          className={`h-7 rounded px-2.5 ${focusRing} ${value === o ? "bg-accent-soft font-medium text-accent-text" : "text-muted hover:bg-hover hover:text-foreground"}`}
        >
          {labels[o]}
        </button>
      ))}
    </div>
  );
}

function AdjrwMatrix({ rows, months, note, scope, wards, exportHref, mode, stack, onMode, onStack }: {
  rows: MatrixRow[]; months: string[]; note: (m: string) => string; scope: Scope; wards: Ward[]; exportHref: string;
  mode: "chart" | "table"; stack: "1" | "0"; onMode: (v: "chart" | "table") => void; onStack: (v: "1" | "0") => void;
}) {
  // แถวรวมไม่วาดเป็นแท่ง เพราะนับซ้ำกับหอ ; ความสูงแท่งซ้อน = "รวม AdjRW ทุกแผนก" อยู่แล้ว
  const wardRows = rows.filter((r) => r.kind === "ward");
  const color = new Map(wards.map((w) => [w.code, w.color]));
  return (
    <Card
      id="ipd-adjrw-matrix"
      title="Sum AdjRW รายเดือน แยกแผนกบริการ"
      aside={
        <div className="flex flex-wrap items-center gap-2">
          {mode === "chart" && <Segmented label="รูปแบบแท่ง" options={STACKS} labels={STACK_LABEL} value={stack} onChange={onStack} />}
          <Segmented label="มุมมอง" options={VIEWS} labels={VIEW_LABEL} value={mode} onChange={onMode} />
          <a href={exportHref} download className={btn}>
            ส่งออก Excel
          </a>
        </div>
      }
    >
      {mode === "chart" ? (
        <StackedBarChart
          label={`Sum AdjRW รายเดือน แยกแผนกบริการ ${scope.name}`}
          categoryHeader="เดือนจำหน่าย"
          categories={months.map((m) => ({ key: m, label: monthMid(m), title: `${monthLong(m)}${note(m)}` }))}
          series={wardRows.map((r) => ({ key: r.key, label: r.label, color: `var(${color.get(r.key) ?? "--chart-other"})` }))}
          values={months.map((_, i) => wardRows.map((r) => r.values[i] ?? 0))}
          format={adjrwText}
          stacked={stack === "1"}
          height={320}
        />
      ) : (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full border-collapse text-sm tabular-nums [&_td]:px-3 [&_td]:py-1.5 [&_td]:text-right [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-1.5 [&_th]:whitespace-nowrap [&_tr]:border-t [&_tr]:border-line">
            <caption className="sr-only">Sum AdjRW รายเดือนแยกแผนกบริการ {scope.name}</caption>
            <thead className="bg-surface-sunken text-muted">
              <tr className="[&_th]:font-medium">
                <th scope="col" className="sticky left-0 z-10 bg-surface-sunken text-left">แผนกบริการ</th>
                {months.map((m) => (
                  <th key={m} scope="col" className="text-right">{monthMid(m)}{note(m)}</th>
                ))}
                <th scope="col" className="text-right">{scope.total}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className={MATRIX_ROW[r.kind]}>
                  <th scope="row" className={`sticky left-0 z-10 text-left ${MATRIX_ROW[r.kind]} ${r.kind === "ward" ? "font-normal" : ""}`}>
                    {r.label}
                  </th>
                  {r.values.map((v, i) => (
                    <td key={months[i]}>{v === null ? "" : f4.format(v)}</td>
                  ))}
                  <td>{r.total === null ? "" : f4.format(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/* ---------- ตามหอผู้ป่วย ---------- */

function Wards({ view, scope, onToggleHref }: { view: OverviewView; scope: Scope; onToggleHref: (code: string) => string }) {
  const router = useRouter();
  const total = view.wards.reduce((s, w) => s + w.stat.adjrw, 0);
  const picked = view.wards.filter((w) => w.selected).length;
  const items = useMemo<RankedItem[]>(
    () =>
      view.wards.map((w) => ({
        label: w.name,
        value: w.stat.adjrw,
        valueText: `${adjrwText(w.stat.adjrw)} · CMI ${cmiText(cmi(w.stat))}`,
        tooltip: `${formatCount(w.stat.n)} ราย · Sum AdjRW ${adjrwText(w.stat.adjrw)} · CMI ${cmiText(cmi(w.stat))} · คลิกเพื่อ${w.selected ? "เอาออกจาก" : "เพิ่มใน"}ที่เลือก`,
        href: onToggleHref(w.code),
        color: w.color,
        dim: !w.selected,
      })),
    [view.wards, onToggleHref],
  );
  const onSelect = useCallback((it: RankedItem) => it.href && router.replace(it.href, { scroll: false }), [router]);
  const cell = "py-2 pl-3 text-right tabular-nums";
  const head = "pb-2 pl-3 text-right font-medium whitespace-nowrap";
  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <Card id="ipd-ward-chart" title="Sum AdjRW ตามหอผู้ป่วย" className="lg:col-span-2" aside={<span className="tabular-nums">เลือก {picked}/{view.wards.length} หอ</span>}>
        <RankedBarChart items={items} ariaLabel={`Sum AdjRW ตามหอผู้ป่วย ${scope.name}`} onSelect={onSelect} />
      </Card>
      <Card
        id="ipd-ward-table"
        title="สรุปตามหอผู้ป่วย"
        className="lg:col-span-3"
      >
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">สรุปตามหอผู้ป่วย {scope.name}</caption>
            <thead className="text-xs text-muted">
              <tr>
                <th scope="col" className="pb-2 text-left font-medium">หอผู้ป่วย</th>
                <th scope="col" className={head}>จำหน่าย (ราย)</th>
                <th scope="col" className={head}>Sum AdjRW</th>
                <th scope="col" className={head}>สัดส่วน</th>
                <th scope="col" className={head}>CMI</th>
                <th scope="col" className={head}>วันนอนเฉลี่ย (วัน)</th>
                <th scope="col" className={head}>เสียชีวิต (ราย)</th>
              </tr>
            </thead>
            <tbody>
              {view.wards.map((w) => (
                <tr key={w.code} className={`border-t border-line ${w.selected ? "" : "text-subtle"}`}>
                  <th scope="row" className="py-2 text-left font-normal">
                    <span className="flex min-w-0 items-center gap-2">
                      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${w.selected ? "" : "opacity-40"}`} style={{ background: `var(${w.color})` }} />
                      <span className="truncate" title={w.name}>
                        {w.name}
                      </span>
                      {!w.selected && <span className="sr-only">(ไม่ได้เลือก)</span>}
                    </span>
                  </th>
                  <td className={cell}>{formatCount(w.stat.n)}</td>
                  <td className={`${cell} ${w.selected ? "font-medium" : ""}`}>{adjrwText(w.stat.adjrw)}</td>
                  <td className={cell}>{total > 0 ? `${f1.format((w.stat.adjrw / total) * 100)}%` : <Dash />}</td>
                  <td className={cell}>{cmiText(cmi(w.stat))}</td>
                  <td className={cell}>{losText(avgLos(w.stat))}</td>
                  <td className={cell}>{formatCount(w.stat.deaths)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line font-semibold">
                <th scope="row" className="py-2 text-left font-semibold">{picked === view.wards.length ? "รวมทุกหอ" : `รวม ${picked} หอที่เลือก`}</th>
                <td className={cell}>{formatCount(view.kpi.cur.n)}</td>
                <td className={cell}>{adjrwText(view.kpi.cur.adjrw)}</td>
                <td className={cell}>{total > 0 ? `${f1.format((view.kpi.cur.adjrw / total) * 100)}%` : <Dash />}</td>
                <td className={cell}>{cmiText(cmi(view.kpi.cur))}</td>
                <td className={cell}>{losText(avgLos(view.kpi.cur))}</td>
                <td className={cell}>{formatCount(view.kpi.cur.deaths)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {view.kpi.cur.homeExcluded && <p className="mt-2 text-xs text-muted">วันนอนเฉลี่ยของแถวรวมไม่รวม Home ward</p>}
      </Card>
    </div>
  );
}

/* ---------- Semi ICU / High flow ---------- */

const pctText = (part: number, whole: number) => (whole ? `${f1.format((part / whole) * 100)}%` : null);

function SemiIcu({ view, scope, data }: { view: OverviewView; scope: Scope; data: OverviewResponse }) {
  const { cur, prev } = view.kpi;
  const figures: { label: string; pick: (s: Stat) => number; note?: string | null }[] = [
    { label: "อยู่ Semi ICU", pick: (s) => s.semi },
    { label: "High flow ใน Semi ICU", pick: (s) => s.hfSemi, note: cur.semi ? `${pctText(cur.hfSemi, cur.semi)} ของ Semi ICU` : null },
    { label: "High flow นอก Semi ICU", pick: (s) => s.hfOther },
  ];
  const cell = "py-2 pl-3 text-right tabular-nums";
  const head = "pb-2 pl-3 text-right font-medium whitespace-nowrap";
  const line = (s: Stat) => (
    <>
      <td className={cell}>{formatCount(s.semi)}</td>
      <td className={cell}>{formatCount(s.hfSemi)}</td>
      <td className={cell}>{pctText(s.hfSemi, s.semi) ?? <Dash />}</td>
      <td className={cell}>{formatCount(s.hfOther)}</td>
    </>
  );
  // อื่นๆ = รวม − เสียชีวิต − ส่งต่อ − กลับบ้าน (ปฏิเสธการรักษา/หนี/อื่นๆ) จึงรวมได้ 100%
  const outcomes = (s: Stat) => [
    { group: "Semi ICU", n: s.semi, b: [s.semiDead, s.semiRefer, s.semiHome] },
    { group: "High flow", n: s.hfSemi + s.hfOther, b: [s.hfDead, s.hfRefer, s.hfHome] },
  ];
  const outcomeCell = (n: number, part: number, key?: number) => (
    <td key={key} className={cell}>{n ? `${pctText(part, n)} (${formatCount(part)})` : <Dash />}</td>
  );
  const outcomeRows = (s: Stat, label: (g: string) => string, cls = "") =>
    outcomes(s).map(({ group, n, b }) => (
      <tr key={`${cls}${group}`} className={`border-t border-line ${cls}`}>
        <th scope="row" className="py-2 text-left font-normal whitespace-nowrap">{label(group)}</th>
        <td className={cell}>{formatCount(n)}</td>
        {b.map((v, i) => outcomeCell(n, v, i))}
        {outcomeCell(n, n - b[0] - b[1] - b[2])}
      </tr>
    ));
  const categories = view.months.map((m) => ({ label: monthShort(m.month), title: `${monthLong(m.month)}${partialNote(data, m.month)}` }));
  const trend: TrendSeries[] = [
    { key: "semi", label: "Semi ICU", color: "--chart-1", pick: (s: Stat) => s.semi },
    { key: "hfSemi", label: "High flow ใน Semi ICU", color: "--chart-2", pick: (s: Stat) => s.hfSemi },
    { key: "hfOther", label: "High flow นอก Semi ICU", color: "--chart-3", pick: (s: Stat) => s.hfOther },
  ].map(({ pick, ...r }) => ({ ...r, values: view.months.map((m) => (m.cur ? pick(m.cur) : null)) }));
  return (
    <Card id="ipd-semi-icu" title="Semi ICU และ High flow">
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {figures.map(({ label, pick, note }) => (
          <div key={label} className="min-w-0">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="mt-1 flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
              <span className="text-kpi font-semibold tracking-tight">{formatCount(pick(cur))}</span>
              <span className="text-sm text-muted">ราย</span>
              {note && <span className="text-sm text-muted">· {note}</span>}
            </dd>
            <dd className="mt-1 text-sm">
              <Delta value={prev && change(pick(cur), pick(prev))} unit="%" good={null} label={scope.delta} title={`${scope.prevTitle}: ${prev ? `${formatCount(pick(prev))} ราย` : "–"}`} />
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-5 overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">สถานะจำหน่าย Semi ICU และ High flow {scope.name}</caption>
          <thead className="text-xs text-muted">
            <tr>
              <th scope="col" className="pb-2 text-left font-medium">สถานะจำหน่าย</th>
              <th scope="col" className={head}>รวม (ราย)</th>
              <th scope="col" className={head}>เสียชีวิต</th>
              <th scope="col" className={head}>ส่งต่อ</th>
              <th scope="col" className={head}>กลับบ้าน</th>
              <th scope="col" className={head}>อื่นๆ</th>
            </tr>
          </thead>
          <tbody>
            {outcomeRows(cur, (g) => g)}
            {prev && outcomeRows(prev, (g) => `${g} · ${scope.prev}`, "text-muted")}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted">เสียชีวิต = ผลจำหน่าย 09 หรือประเภทจำหน่าย 08/09 · ส่งต่อ = 04 · กลับบ้าน = 01 · อื่นๆ = ที่เหลือ</p>
      </div>
      <div className="mt-5">
        <MultiTrendChart categories={categories} series={trend} tickFormat={formatCount} valueFormat={formatCount} unit="ราย" ariaLabel={`Semi ICU และ High flow รายเดือน ${scope.name}`} />
      </div>
      <div className="mt-5 overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">Semi ICU และ High flow รายเดือน {scope.name}</caption>
          <thead className="text-xs text-muted">
            <tr>
              <th scope="col" className="pb-2 text-left font-medium">เดือนจำหน่าย</th>
              <th scope="col" className={head}>Semi ICU (ราย)</th>
              <th scope="col" className={head}>High flow ใน Semi ICU (ราย)</th>
              <th scope="col" className={head}>สัดส่วน</th>
              <th scope="col" className={head}>High flow นอก Semi ICU (ราย)</th>
            </tr>
          </thead>
          <tbody>
            {view.months.flatMap(({ month, cur: s }) =>
              s
                ? [
                    <tr key={month} className="border-t border-line">
                      <th scope="row" className="py-2 text-left font-normal whitespace-nowrap">{monthMid(month)}{partialNote(data, month)}</th>
                      {line(s)}
                    </tr>,
                  ]
                : [],
            )}
          </tbody>
          <tfoot>
            <tr className="border-t border-line font-semibold">
              <th scope="row" className="py-2 text-left font-semibold">{scope.total}</th>
              {line(cur)}
            </tr>
            {prev && (
              <tr className="border-t border-line text-muted">
                <th scope="row" className="py-2 text-left font-normal" title={scope.prevTitle}>{scope.prev}</th>
                {line(prev)}
              </tr>
            )}
          </tfoot>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted">นับ AN ตามเดือนจำหน่าย · High flow = ICD-9 9390</p>
    </Card>
  );
}

/* ---------- พิมพ์ ---------- */

/** หัวรายงาน (เฉพาะตอนพิมพ์) แทนหัวข้อและตัวเลือกของหน้า */
function PrintHeader({ data, filters }: { data: OverviewResponse; filters: string }) {
  const period = data.range
    ? `วันที่จำหน่าย ${rangeText(data.range.start, data.range.end)} เทียบช่วงเดียวกันปีก่อน`
    : `ปีงบประมาณ ${data.fy! - 1}-${data.fy}`;
  const asOf = new Date(Date.parse(data.fetched_at) + 7 * 3_600_000).toISOString().slice(0, 10);
  return (
    <header className="mb-4 hidden text-center print:block">
      <p className="text-title font-bold">{["รายงานข้อมูล SumAdjRW", period, data.hospital, "เปรียบเทียบรายเดือน"].filter(Boolean).join(" ")}</p>
      <p className="text-title font-bold">(แหล่งข้อมูล BKH Insight ฐานข้อมูล HOSxP) ข้อมูล ณ {formatThaiDate(asOf, "long")}</p>
      {filters && <p className="mt-1 text-sm">{filters}</p>}
    </header>
  );
}

/**
 * ช่องวิเคราะห์ช่องเดียว: ยังไม่แก้ = บทสรุปอัตโนมัติล่าสุดตามข้อมูล/ตัวกรอง (buildAnalysis ไม่บันทึก) ;
 * แก้แล้ว = ข้อความที่แก้ จำใน localStorage ต่อผู้ใช้ต่อปีงบ/ช่วง (ไม่ลงฐาน ; ข้อความเก่าที่มีแค่ความเห็นถือว่าแก้แล้ว)
 * ตอนพิมพ์เป็นย่อหน้า ว่าง = ไม่พิมพ์ส่วนนี้
 */
function Analysis({ storageKey, summary }: { storageKey: string; summary: string }) {
  const [saved, setSaved] = useState<string | null>(() => {
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  });
  const text = saved ?? summary;
  const save = (v: string | null) => {
    // แก้จนตรงกับบทสรุปอัตโนมัติ = กลับเป็นยังไม่แก้ ; ลบจนว่าง = แก้แล้ว (บันทึก "" ไว้ ไม่ให้บทสรุปกลับมาเอง)
    const next = v === summary ? null : v;
    setSaved(next);
    try {
      if (next === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, next);
    } catch {
      // storage ใช้ไม่ได้ = แก้ได้แต่ไม่จำ
    }
  };
  const reset = () => {
    if (window.confirm("แทนที่ข้อความที่แก้ไว้ด้วยบทสรุปอัตโนมัติจากข้อมูลปัจจุบัน? ข้อความที่แก้ไว้จะหาย")) save(null);
  };
  return (
    <section aria-labelledby="ipd-analysis" className={`${card} p-5 print:p-0 print:shadow-none print:ring-0 ${text.trim() ? "" : "print:hidden"}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id="ipd-analysis" className="text-title">
          <label htmlFor="ipd-analysis-text">วิเคราะห์ข้อมูล จากกราฟ</label>
        </h2>
        <div className="flex items-center gap-2 print:hidden">
          <Chip tone="neutral">{saved === null ? "สรุปจากข้อมูลอัตโนมัติ" : "แก้ไขแล้ว"}</Chip>
          {saved !== null && saved !== summary && summary && (
            <button type="button" onClick={reset} className={btn}>
              ใช้บทสรุปอัตโนมัติใหม่
            </button>
          )}
        </div>
      </div>
      {/* field-sizing สูงตามข้อความ ; browser ที่ไม่รองรับใช้ rows ตามจำนวนบรรทัด */}
      <textarea
        id="ipd-analysis-text"
        rows={Math.max(6, text.split("\n").length + 1)}
        value={text}
        onChange={(e) => save(e.target.value)}
        className={`mt-3 block min-h-36 w-full resize-y rounded-md border border-line bg-surface px-3 py-2 text-base field-sizing-content print:hidden ${focusRing}`}
      />
      <p className="mt-2 hidden text-base whitespace-pre-wrap print:block">{text}</p>
    </section>
  );
}

/* ---------- หน้า ---------- */

export function IpdOverview({ title }: { title: ReactNode }) {
  usePersistedFilter("ipd/overview", PARAMS);
  const p = useUrlParams(PARAMS);
  const pathname = usePathname();
  const sp = useSearchParams();
  const today = todayIso();
  const currentFy = fiscalYearOf(today);
  const fy = parseFiscalYear(p.fy, currentFy) ?? currentFy;
  const fyOptions = Array.from({ length: FY_BACK + 1 }, (_, i) => currentFy - i);
  // โหมดช่วงวันที่: useDateRange ปรับช่วงที่ผิด/ยาวเกินแล้ว ตัดวันอนาคตเพิ่ม (API ตอบ 400 ถ้า end เกินวันนี้)
  const picked = useDateRange(RANGE_MAX_DAYS);
  const range = p.start || p.end ? { start: picked.start > today ? today : picked.start, end: picked.end > today ? today : picked.end } : null;
  const scopeQuery: Record<string, string> = range ? { start: range.start, end: range.end } : { fy: String(fy) };
  const { loading, data, error, retry } = useJson<OverviewResponse>(`/api/ipd/overview?${new URLSearchParams(scopeQuery)}`);
  // ป้ายตามข้อมูลที่ได้มา (ไม่ใช่ URL) จึงตรงกับตัวเลขที่แสดงเสมอ
  const scope = useMemo(() => scopeOf(data?.fy ?? fy, data?.range ?? null, data?.prev_same != null), [data, fy]);

  const funds = useMemo(() => parseList(p.funds), [p.funds]);
  const wards = useMemo(() => parseList(p.wards), [p.wards]);
  const allWards = useMemo(() => (data ? wardList(data.rows) : []), [data]);
  const view = useMemo(() => (data ? buildView(data, funds, wards) : null), [data, funds, wards]);
  const matrix = useMemo(() => (data ? adjrwMatrix(data, funds, wards) : []), [data, funds, wards]);
  const summary = useMemo(() => (data ? buildAnalysis(data, funds, wards).join("\n\n") : ""), [data, funds, wards]);

  // ค่าที่จำไว้จากปีงบอื่นแต่ไม่มีในปีงบนี้: ตัดทิ้งเงียบๆ (ไม่ให้หน้าว่าง) และเขียน URL/ที่จำใหม่
  const cleanWards = data ? keepKnown(wards, allWards.map((w) => w.code)).join(",") : p.wards;
  const cleanFunds = data ? keepKnown(funds, data.funds.map((f) => f.code)).join(",") : p.funds;
  const { set } = p;
  useEffect(() => {
    if (cleanWards !== p.wards || cleanFunds !== p.funds) set({ wards: cleanWards || null, funds: cleanFunds || null });
  }, [cleanWards, cleanFunds, p.wards, p.funds, set]);

  const toggleHref = useCallback(
    (code: string) => {
      const next = new URLSearchParams(sp.toString());
      const w = toggleWard(wards, code, allWards.map((x) => x.code)).join(",");
      if (w) next.set("wards", w);
      else next.delete("wards");
      const qs = next.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [sp, pathname, wards, allWards],
  );
  // พิมพ์: กระดาษเป็นธีมสว่างเสมอ (ปุ่มพิมพ์สลับก่อนเปิดหน้าพิมพ์ ให้กราฟวาดใหม่ด้วยสีสว่างทัน ; Ctrl+P สลับตอน beforeprint ซึ่ง HTML ทันแต่กราฟอาจยังเป็นสีธีมมืด)
  // canvas ไม่ resize เองตอนพิมพ์ จึงตั้งขนาดกราฟเป็นความกว้างกระดาษใน beforeprint แล้วคืนขนาดอัตโนมัติใน afterprint (แนวทาง chart.js)
  const wasDark = useRef(false);
  const toLight = useCallback(() => {
    const html = document.documentElement;
    if (html.dataset.theme !== "dark") return;
    wasDark.current = true;
    html.dataset.theme = "light";
  }, []);
  useEffect(() => {
    const before = () => {
      toLight();
      for (const c of Object.values(Chart.instances)) {
        c.stop();
        c.resize(PRINT_CHART_W, c.height);
        c.update("none");
      }
    };
    const after = () => {
      for (const c of Object.values(Chart.instances)) c.resize();
      if (wasDark.current) document.documentElement.dataset.theme = "dark";
      wasDark.current = false;
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, [toLight]);
  const print = async () => {
    toLight();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.print();
  };
  const filters = data
    ? [
        funds.length ? `กองทุน: ${funds.map((c) => data.funds.find((f) => f.code === c)?.name ?? c).join(", ")}` : "",
        wards.length ? `หอผู้ป่วย: ${wards.map((c) => allWards.find((w) => w.code === c)?.name ?? c).join(", ")}` : "",
      ].filter(Boolean).join(" · ")
    : "";
  const noteKey = data && `bkh:ipd-overview-note:${storageUser()}:${data.range ? `${data.range.start}_${data.range.end}` : data.fy}`;

  const exportHref = `/api/ipd/overview?${new URLSearchParams({ ...scopeQuery, funds: p.funds, wards: p.wards, format: "xlsx" })}`;

  let body: ReactNode;
  if (error) {
    body = (
      <div role="alert">
        <Notice
          icon={<CircleAlert aria-hidden className="size-5" />}
          title="โหลดข้อมูลไม่สำเร็จ"
          detail={error}
          action={
            <button type="button" className={btn} onClick={retry}>
              ลองอีกครั้ง
            </button>
          }
        />
      </div>
    );
  } else if (!data || !view) {
    body = <IpdOverviewSkeleton />;
  } else if (!data.rows.length) {
    body = <Notice icon={<CalendarX aria-hidden className="size-5" />} title={`ไม่มีผู้ป่วยจำหน่ายใน${scope.name}`} />;
  } else if (!view.kpi.cur.n) {
    body = (
      <Notice
        icon={<CalendarX aria-hidden className="size-5" />}
        title="ไม่มีผู้ป่วยจำหน่ายของกองทุนและหอผู้ป่วยที่เลือก"
        detail={scope.name}
        action={
          <button type="button" className={btn} onClick={() => p.set({ funds: null, wards: null })}>
            ล้างตัวกรอง
          </button>
        }
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <KpiRow view={view} scope={scope} />
        <Monthly view={view} scope={scope} data={data} />
        <Wards view={view} scope={scope} onToggleHref={toggleHref} />
        <SemiIcu view={view} scope={scope} data={data} />
        <AdjrwMatrix
          rows={matrix}
          months={data.months}
          note={(m) => partialNote(data, m)}
          scope={scope}
          wards={allWards}
          exportHref={exportHref}
          mode={p.mview === "table" ? "table" : "chart"}
          stack={p.mstack === "0" ? "0" : "1"}
          onMode={(v) => p.set({ mview: v === "table" ? v : null })}
          onStack={(v) => p.set({ mstack: v === "0" ? v : null })}
        />
        {noteKey && <Analysis key={noteKey} storageKey={noteKey} summary={summary} />}
      </div>
    );
  }

  const fundGroups = [{ value: "funds", label: "กองทุน", options: (data?.funds ?? []).map((f) => ({ value: f.code, label: f.name, hint: f.name === f.code ? undefined : f.code })) }];
  const wardGroups = [{ value: "wards", label: "หอผู้ป่วย", options: allWards.map((w) => ({ value: w.code, label: w.name, hint: w.code })) }];

  return (
    <>
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {title}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <select
            aria-label="ช่วงข้อมูล"
            value={range ? "range" : fy}
            onChange={(e) => {
              const v = e.target.value;
              // เปลี่ยนเป็นช่วงวันที่: เริ่มจากปีงบที่ดูอยู่ (ไม่เกิน 366 วัน) ; เลือกปีงบ = ล้าง start/end
              if (v === "range") p.set({ fy: null, ...fiscalYearRange(fy, today) });
              else p.set({ fy: +v === currentFy ? null : v, start: null, end: null });
            }}
            className={`h-9 rounded-md border border-line bg-surface pr-8 pl-3 ${focusRing}`}
          >
            {fyOptions.map((y) => (
              <option key={y} value={y}>
                ปีงบ {y}
              </option>
            ))}
            <option value="range">กำหนดช่วงวันที่</option>
          </select>
          {range && (
            <DateRangeFilter
              maxDays={RANGE_MAX_DAYS}
              hideLabels
              labels={{ preset: "ช่วงวันที่จำหน่ายสำเร็จรูป", start: "จำหน่ายตั้งแต่", end: "จำหน่ายถึง" }}
            />
          )}
          <MultiSelect label="กองทุน" groups={fundGroups} value={funds} onChange={(v) => p.set({ funds: v.join(",") || null })} allLabel="ทุกกองทุน" />
          <MultiSelect
            label="หอผู้ป่วย"
            groups={wardGroups}
            value={wards}
            onChange={(v) => p.set({ wards: keepKnown(v, allWards.map((w) => w.code)).join(",") || null })}
            allLabel="ทุกหอ"
          />
          <button type="button" disabled={!view?.kpi.cur.n} onClick={print} className={`inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-sm hover:bg-hover disabled:pointer-events-none disabled:opacity-50 ${focusRing}`}>
            <Printer aria-hidden className="size-4" />
            พิมพ์
          </button>
        </div>
      </div>
      <div id="ipd-report" aria-busy={loading} className="mt-5 print:mt-0">
        {data && view?.kpi.cur.n ? <PrintHeader data={data} filters={filters} /> : null}
        {body}
      </div>
    </>
  );
}
