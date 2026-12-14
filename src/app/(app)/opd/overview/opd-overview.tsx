"use client";

import { Fragment, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { ArrowDown, ArrowUp, CalendarCheck, CalendarX, CircleAlert, Clock, Code, Download, Hourglass, Minus, Pill, RefreshCw, Users } from "lucide-react";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { DataTableToggle, MultiTrendChart, TrendChart, type TrendSeries } from "@/components/charts/charts";
import { CopyButton } from "@/components/copy-button/copy-button";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { MultiSelect } from "@/components/multi-select/multi-select";
import { formatCount } from "@/lib/number-format";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { THAI_MONTHS, THAI_MONTHS_SHORT, formatThaiDate, todayIso } from "@/lib/thai-date";
import { FY_BACK, fiscalYearOf, fiscalYearRange, parseFiscalYear } from "@/app/api/fund/uc-dashboard/dashboard";
import {
  DAILY_MAX_DAYS, FIRST_FY, MEASURES, STAGE_COLOR, STAGE_LABEL, STAGE_SPAN, WAIT_SPLIT, avgMin, baseVisits, compareYears, coverage, groupView, isSplit, sameDayLastYear,
  type Agg, type CompareResponse, type DailyResponse, type GroupBy, type GroupPair, type Measure, type OverviewResponse, type Stage,
} from "@/app/api/opd/overview/overview";
import { MONTH_SQL, cardSql, type CardId, type CardSqlOpts } from "@/app/api/opd/overview/sql";
import { useJson, useUrlParams } from "@/app/(app)/fund/_components/ui";

// fy, ช่วงของตารางรายวัน (start/end) และตัวเลือกของการ์ดแยก Lab/จ่ายยา (gby/gdeps/gview) อยู่ใน URL และจำต่อ browser
// (ไม่ส่ง fy = ปีงบปัจจุบัน, ไม่ส่ง gby = Lab, ไม่ส่ง gdeps = ทุกแผนก, ไม่ส่ง gview = กราฟ)
// ส่วนเทียบ 3 ปีงบ/ปีงบก่อน และตารางรายวันโหลดหลังส่วนหลักเสร็จ (คนละ request ; cache รายเดือนอุ่นแล้ว)
const PARAMS = ["fy", "start", "end", "gby", "gdeps", "gview"] as const;

const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
const btn = `inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-sm hover:bg-hover ${focusRing}`;
/** การ์ดลอยบนพื้น bg-background แบบ /ipd/overview */
const card = "rounded-2xl bg-surface shadow-sm ring-1 ring-line/60";

const f1 = new Intl.NumberFormat("th-TH", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const minText = (n: number | null) => (n === null ? "–" : f1.format(n));
const pctText = (p: number | null) => (p === null ? "–" : p > 0 && p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`);

const beYear = (m: string) => +m.slice(0, 4) + 543;
const monthShort = (m: string) => THAI_MONTHS_SHORT[+m.slice(5, 7) - 1];
const monthLong = (m: string) => `${THAI_MONTHS[+m.slice(5, 7) - 1]} ${beYear(m)}`;
const monthMid = (m: string) => `${monthShort(m)} ${String(beYear(m)).slice(2)}`;
const range = (a: string, b: string) => `${formatThaiDate(a)}–${formatThaiDate(b)}`;

/** "14:05 น." ถ้าเป็นวันนี้ ไม่งั้นนำหน้าด้วยวันที่ พ.ศ. (เวลาไทย UTC+7) */
function thaiTime(iso: string) {
  const t = new Date(Date.parse(iso) + 7 * 3_600_000).toISOString();
  const day = t.slice(0, 10);
  return `${day === todayIso() ? "" : `${formatThaiDate(day)} `}${t.slice(11, 16)} น.`;
}

/** ขั้นตอนที่มีกราฟเส้นรายเดือน (ที่เหลืออยู่ในตารางข้อมูล) */
const TREND_STAGES: Stage[] = ["TOTAL", "WAIT_SCREEN", "WAIT_DOCTOR", "DOCTOR", "WAIT_DRUG"];
/** แท่งรายขั้นตอน (เวลารวมอยู่ใน KPI) */
const BAR_STAGES = MEASURES.filter((s) => s !== "TOTAL");

/* ---------- layout ---------- */

function Card({ id, title, aside, sql, className = "", children }: { id: string; title: string; aside?: ReactNode; sql?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={`${card} min-w-0 p-5 ${className}`}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id={id} className="text-title">
          {title}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {aside && <div className="text-sm text-muted">{aside}</div>}
          {sql}
        </div>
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

const pulse = "animate-pulse rounded-2xl bg-surface motion-reduce:animate-none";

export function OpdOverviewSkeleton() {
  return (
    <div aria-busy="true" aria-label="กำลังโหลด" className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className={`${pulse} h-36`} />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-5">
        <div className={`${pulse} h-96 lg:col-span-3`} />
        <div className={`${pulse} h-96 lg:col-span-2`} />
      </div>
      <div className={`${pulse} h-80`} />
    </div>
  );
}

const measuredTitle = (agg: Agg, s: Measure) => `วัดได้ ${formatCount(agg.n[s])} จาก ${formatCount(baseVisits(agg, s))} ครั้ง`;
const splitLabel = { WAIT_DOCTOR_LAB: "มีแล็บ", WAIT_DOCTOR_NOLAB: "ไม่มีแล็บ" };

/** ค่าเฉลี่ย (นาที) + บรรทัดสองเป็นสัดส่วน visit ที่วัดได้ ; split = ตารางแคบที่ไม่มีคอลัมน์มี/ไม่มีแล็บ แสดงค่าย่อยใต้รอพบแพทย์ */
function AvgCell({ agg, stage, split }: { agg: Agg; stage: Measure; split?: boolean }) {
  return (
    <td className="py-2 pl-3 text-right align-top tabular-nums">
      <span className="block">{minText(avgMin(agg, stage))}</span>
      <span className="block text-xs text-subtle" title={measuredTitle(agg, stage)}>
        วัดได้ {pctText(coverage(agg, stage))}
      </span>
      {split && stage === "WAIT_DOCTOR" && WAIT_SPLIT.map((s) => (
        <span key={s} className="block text-xs font-normal whitespace-nowrap text-muted" title={measuredTitle(agg, s)}>
          {splitLabel[s]} {minText(avgMin(agg, s))} <span className="text-subtle">· {pctText(coverage(agg, s))}</span>
        </span>
      ))}
    </td>
  );
}

const head = "pb-2 pl-3 text-right font-medium whitespace-nowrap";

/* ---------- KPI ---------- */

/** good: up = เพิ่มขึ้นดี, down = ลดลงดี, null = ไม่มีทิศ ; label = ข้อความสั้นที่เห็น ; title = ค่าที่เทียบ */
function Delta({ value, unit, good, label, title }: { value: number | null; unit: "%" | "จุด"; good: "up" | "down" | null; label: string; title: string }) {
  if (value === null) {
    return (
      <span className="text-muted" title={title}>
        <span aria-hidden="true">–</span>
        <span className="sr-only">ไม่มีข้อมูลเทียบปีงบก่อน</span>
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

function Kpi({ label, icon: Icon, value, unit, delta, note, opts }: { label: string; icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>; value: string; unit?: string; delta: ReactNode; note?: ReactNode; opts: CardSqlOpts }) {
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
      {note && <dd className="mt-1 text-xs text-muted tabular-nums">{note}</dd>}
      <dd className="mt-auto flex items-end justify-between gap-2 pt-1.5 text-sm">
        <div className="min-w-0">{delta}</div>
        <CardSql card="kpi" name={label} opts={opts} />
      </dd>
    </div>
  );
}

type Cmp = { data?: CompareResponse; error?: string };

function KpiRow({ data, cmp, opts }: { data: OverviewResponse; cmp: Cmp; opts: CardSqlOpts }) {
  const { total, last30, appt } = data;
  const prev = cmp.data?.prev_same ?? null;
  const label = `จากปีงบ ${data.fy - 1}`;
  const title = (text: string) => `ปีงบ ${data.fy - 1} ถึง ${prev ? formatThaiDate(prev.end) : "–"}: ${text}`;
  // ส่วนเทียบยังโหลดอยู่: แถบจางแทนตัวเลข ; โหลดไม่ได้หรือไม่มีปีงบก่อน = ขีด
  const delta = (node: () => ReactNode) =>
    !cmp.data && !cmp.error ? <span aria-hidden="true" className="block h-4 w-28 animate-pulse rounded bg-surface-sunken motion-reduce:animate-none" /> : node();
  const change = (cur: number | null, old: number | null) => (cur === null || old === null || !old ? null : ((cur - old) / old) * 100);
  const timeKpi = (stage: Stage) => {
    const cur = avgMin(total, stage);
    const old = prev && avgMin(prev.agg, stage);
    return {
      value: minText(cur),
      unit: "นาที",
      note: (
        <>
          <span className="block">30 วันล่าสุด {minText(avgMin(last30.agg, stage))} นาที</span>
          <span className="block">วัดได้ {formatCount(total.n[stage])} ครั้ง ({pctText(coverage(total, stage))})</span>
          {stage !== "WAIT_DOCTOR" ? <span className="block whitespace-pre-line">{STAGE_SPAN[stage]}</span> : WAIT_SPLIT.map((s) => (
            <span key={s} className="block">{splitLabel[s]} {minText(avgMin(total, s))} นาที ({formatCount(total.n[s])} ครั้ง)</span>
          ))}
        </>
      ),
      delta: delta(() => <Delta value={change(cur, old ?? null)} unit="%" good="down" label={label} title={title(`${minText(old ?? null)} นาที`)} />),
    };
  };
  const apptShare = total.visits ? appt.visits / total.visits : null;
  const prevShare = prev && prev.agg.visits ? prev.appt / prev.agg.visits : null;
  return (
    <dl className="grid grid-cols-2 gap-4 xl:grid-cols-5">
      <Kpi
        opts={opts}
        label="ครั้งรับบริการ"
        icon={Users}
        value={formatCount(total.visits)}
        unit="ครั้ง"
        note={`30 วันล่าสุด ${formatCount(last30.agg.visits)} ครั้ง`}
        delta={delta(() => <Delta value={prev && change(total.visits, prev.agg.visits)} unit="%" good={null} label={label} title={title(prev ? `${formatCount(prev.agg.visits)} ครั้ง` : "–")} />)}
      />
      <Kpi opts={opts} label="เวลารวมเฉลี่ย" icon={Clock} {...timeKpi("TOTAL")} />
      <Kpi opts={opts} label="รอพบแพทย์เฉลี่ย" icon={Hourglass} {...timeKpi("WAIT_DOCTOR")} />
      <Kpi opts={opts} label="รอยาหลังพบแพทย์เฉลี่ย" icon={Pill} {...timeKpi("WAIT_DRUG")} />
      <Kpi
        opts={opts}
        label="ผู้ป่วยนัด"
        icon={CalendarCheck}
        value={apptShare === null ? "–" : `${f1.format(apptShare * 100)}%`}
        unit={`${formatCount(appt.visits)} ครั้ง`}
        delta={delta(() => (
          <Delta
            value={apptShare === null || prevShare === null ? null : (apptShare - prevShare) * 100}
            unit="จุด"
            good={null}
            label={label}
            title={title(prevShare === null ? "–" : `${f1.format(prevShare * 100)}%`)}
          />
        ))}
      />
    </dl>
  );
}

/* ---------- เวลาเฉลี่ยรายขั้นตอน: ปีงบเทียบ 30 วันล่าสุด ---------- */

function StageBars({ data, opts }: { data: OverviewResponse; opts: CardSqlOpts }) {
  const { total, last30 } = data;
  const max = Math.max(1, ...BAR_STAGES.flatMap((s) => [avgMin(total, s) ?? 0, avgMin(last30.agg, s) ?? 0]));
  const bar = (agg: Agg, s: Measure, tone: string) => {
    const v = avgMin(agg, s);
    return (
      <div className="flex items-center gap-2">
        <div aria-hidden="true" className="h-2.5 min-w-0 flex-1">
          <div className={`h-full rounded-sm ${tone}`} style={{ width: `${((v ?? 0) / max) * 100}%` }} />
        </div>
        <span className="w-24 shrink-0 tabular-nums">
          {minText(v)} <span className="text-xs text-subtle">· {pctText(coverage(agg, s))}</span>
        </span>
      </div>
    );
  };
  return (
    <Card
      id="opd-stage"
      title="เวลาเฉลี่ยรายขั้นตอน"
      className="lg:col-span-3"
      sql={<CardSql card="stage" name="เวลาเฉลี่ยรายขั้นตอน" opts={opts} />}
      aside={
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2.5 rounded-sm bg-accent" />
            ปีงบ {data.fy}
          </span>
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span aria-hidden="true" className="size-2.5 rounded-sm bg-[color-mix(in_oklab,var(--accent)_40%,var(--surface))]" />
            30 วันล่าสุด ({range(last30.from, data.through)})
          </span>
        </span>
      }
    >
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">เวลาเฉลี่ยรายขั้นตอน (นาที) ปีงบ {data.fy} เทียบ 30 วันล่าสุด พร้อมสัดส่วนครั้งที่วัดได้</caption>
        <thead className="text-xs text-muted">
          <tr>
            <th scope="col" className="pb-2 text-left font-medium">ขั้นตอน</th>
            <th scope="col" className="pb-2 pl-3 text-left font-medium">เฉลี่ย (นาที) · วัดได้</th>
            <th scope="col" className={head}>วัดได้ (ครั้ง)</th>
          </tr>
        </thead>
        <tbody>
          {BAR_STAGES.map((s) => (
            <tr key={s} className="border-t border-line">
              <th scope="row" className={`py-2 text-left align-top font-normal whitespace-nowrap ${isSplit(s) ? "pl-4" : ""}`}>
                <span className="block">{STAGE_LABEL[s]}</span>
                <span className="block text-xs whitespace-pre text-subtle">{STAGE_SPAN[s]}</span>
              </th>
              <td className="w-full py-2 pl-3 align-top">
                <span className="sr-only">ปีงบ {data.fy}</span>
                {bar(total, s, "bg-accent")}
                <span className="sr-only">30 วันล่าสุด</span>
                <div className="mt-1">{bar(last30.agg, s, "bg-[color-mix(in_oklab,var(--accent)_40%,var(--surface))]")}</div>
              </td>
              <td className="py-2 pl-3 text-right align-top tabular-nums">{formatCount(total.n[s])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/* ---------- นัด / ไม่นัด ---------- */

function Appointment({ data, opts }: { data: OverviewResponse; opts: CardSqlOpts }) {
  const rows: [string, Agg][] = [["ผู้ป่วยนัด", data.appt], ["ไม่นัด", data.walkin], ["รวม", data.total]];
  return (
    <Card id="opd-appt" title="ผู้ป่วยนัดและไม่นัด" className="lg:col-span-2" sql={<CardSql card="appt" name="ผู้ป่วยนัดและไม่นัด" opts={opts} />}>
      <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">ผู้ป่วยนัดและไม่นัด ปีงบ {data.fy}</caption>
        <thead className="text-xs text-muted">
          <tr>
            <th scope="col" className="pb-2 text-left font-medium" />
            <th scope="col" className={head}>ครั้ง</th>
            <th scope="col" className={head}>สัดส่วน</th>
            <th scope="col" className={head}>รอพบแพทย์ (นาที)</th>
            <th scope="col" className={head}>รอยาหลังพบแพทย์ (นาที)</th>
            <th scope="col" className={head}>เวลารวม (นาที)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, agg], i) => (
            <tr key={label} className={`border-t border-line ${i === 2 ? "font-semibold" : ""}`}>
              <th scope="row" className={`py-2 text-left align-top ${i === 2 ? "font-semibold" : "font-normal"}`}>{label}</th>
              <td className="py-2 pl-3 text-right align-top tabular-nums">{formatCount(agg.visits)}</td>
              <td className="py-2 pl-3 text-right align-top tabular-nums">{pctText(data.total.visits ? agg.visits / data.total.visits : null)}</td>
              <AvgCell agg={agg} stage="WAIT_DOCTOR" split />
              <AvgCell agg={agg} stage="WAIT_DRUG" />
              <AvgCell agg={agg} stage="TOTAL" />
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </Card>
  );
}

/* ---------- รายเดือน ---------- */

/** ใช้กับส่วนที่แสดงปีงบ FIRST_FY */
const FIRST_FY_NOTE = `ปีงบ ${FIRST_FY}: HOSxP เริ่มบันทึกเวลาพบแพทย์และจ่ายยาต่อเนื่องตั้งแต่ 10 ก.พ. 2568 เดือนก่อนหน้านั้นวัดได้ไม่ถึง 1%`;

function Monthly({ data, opts }: { data: OverviewResponse; opts: CardSqlOpts }) {
  const shown = data.months.flatMap((m, i) => (data.by_month[i] ? [{ month: m, agg: data.by_month[i]! }] : []));
  // เดือนสุดท้ายที่ยังไม่จบ: บอกวันที่มีข้อมูลในหัว tooltip/แถวตาราง (ยอดครั้งของเดือนนั้นจึงต่ำ)
  const lastDay = `${data.through.slice(0, 7)}-${new Date(Date.UTC(+data.through.slice(0, 4), +data.through.slice(5, 7), 0)).getUTCDate()}`;
  const partial = data.through < lastDay ? data.through.slice(0, 7) : null;
  const upTo = (m: string) => (m === partial ? ` (ถึง ${formatThaiDate(data.through)})` : "");
  const categories = useMemo(() => data.months.map((m) => ({ label: monthShort(m), title: `${monthLong(m)}${m === partial ? ` (ถึง ${formatThaiDate(data.through)})` : ""}` })), [data.months, partial, data.through]);
  const series = useMemo<TrendSeries[]>(
    () =>
      TREND_STAGES.map((s) => ({
        key: s,
        label: STAGE_LABEL[s],
        color: STAGE_COLOR[s],
        values: data.by_month.map((a) => (a ? avgMin(a, s) : null)),
      })),
    [data.by_month],
  );
  const points = shown.map(({ month, agg }) => ({ label: monthShort(month), title: `${monthLong(month)}${upTo(month)}`, value: agg.visits, valueText: `${formatCount(agg.visits)} ครั้ง` }));
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card id="opd-trend" title="เวลาเฉลี่ยรายเดือน" className="lg:col-span-2" sql={<CardSql card="trend" name="เวลาเฉลี่ยรายเดือน" opts={opts} />}>
        <MultiTrendChart categories={categories} series={series} tickFormat={formatCount} valueFormat={(n) => `${f1.format(n)} นาที`} unit="นาที" ariaLabel={`เวลาเฉลี่ยรายขั้นตอนรายเดือน ปีงบ ${data.fy}`} />
        <DataTableToggle caption={`เวลาเฉลี่ยรายขั้นตอนรายเดือน (นาที) และสัดส่วนครั้งที่วัดได้ ปีงบ ${data.fy}`}>
          <thead>
            <tr>
              <th scope="col" className="text-left">เดือน</th>
              <th scope="col" className="text-right">ครั้ง</th>
              {MEASURES.map((s) => (
                <th key={s} scope="col" className="text-right">{STAGE_LABEL[s]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ month, agg }) => (
              <tr key={month}>
                <th scope="row">{monthMid(month)}{upTo(month)}</th>
                <td>{formatCount(agg.visits)}</td>
                {MEASURES.map((s) => (
                  <td key={s} className="whitespace-nowrap">
                    {minText(avgMin(agg, s))} <span className="text-xs text-subtle">{pctText(coverage(agg, s))}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </DataTableToggle>
        {data.fy === FIRST_FY && <p className="mt-3 text-xs text-muted">{FIRST_FY_NOTE}</p>}
      </Card>
      <Card id="opd-visits" title="ครั้งรับบริการรายเดือน" sql={<CardSql card="visits" name="ครั้งรับบริการรายเดือน" opts={opts} />} aside={partial && <span className="tabular-nums">{monthMid(partial)} ถึง {formatThaiDate(data.through)}</span>}>
        <TrendChart points={points} tickFormat={formatCount} unit="ครั้ง" ariaLabel={`ครั้งรับบริการรายเดือน ปีงบ ${data.fy}`} />
        <DataTableToggle caption={`ครั้งรับบริการรายเดือน ปีงบ ${data.fy}`}>
          <thead>
            <tr>
              <th scope="col" className="text-left">เดือน</th>
              <th scope="col" className="text-right">ครั้ง</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ month, agg }) => (
              <tr key={month}>
                <th scope="row">{monthMid(month)}{upTo(month)}</th>
                <td>{formatCount(agg.visits)}</td>
              </tr>
            ))}
          </tbody>
        </DataTableToggle>
      </Card>
    </div>
  );
}

/* ---------- 10 แผนก ---------- */

const DEP_STAGES: Stage[] = ["WAIT_DOCTOR", "DOCTOR", "WAIT_DRUG", "TOTAL"];

function Departments({ data, opts }: { data: OverviewResponse; opts: CardSqlOpts }) {
  return (
    <Card id="opd-deps" title="10 แผนกที่มีผู้รับบริการมากที่สุด" sql={<CardSql card="deps" name="10 แผนกที่มีผู้รับบริการมากที่สุด" opts={opts} />}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">10 แผนกที่มีผู้รับบริการมากที่สุด ปีงบ {data.fy} เวลาเฉลี่ยเป็นนาที</caption>
          <thead className="text-xs text-muted">
            <tr>
              <th scope="col" className="pb-2 text-left font-medium">แผนก</th>
              <th scope="col" className={head}>ครั้ง</th>
              {DEP_STAGES.map((s) => (
                <th key={s} scope="col" className={head}>{STAGE_LABEL[s]} (นาที)</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.deps.map((d) => (
              <tr key={d.code} className="border-t border-line">
                <th scope="row" className="max-w-56 py-2 text-left align-top font-normal">
                  <span className="block truncate" title={d.code ? `${d.code} ${d.name}` : d.name}>{d.name}</span>
                </th>
                <td className="py-2 pl-3 text-right align-top tabular-nums">{formatCount(d.agg.visits)}</td>
                {DEP_STAGES.map((s) => (
                  <AvgCell key={s} agg={d.agg} stage={s} split />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ---------- เทียบ 3 ปีงบ ---------- */

function Compare({ cmp, retry, opts }: { cmp: Cmp; retry: () => void; opts: CardSqlOpts }) {
  const years = cmp.data?.years ?? [];
  return (
    <Card id="opd-compare" title="เทียบปีงบ" sql={<CardSql card="compare" name="เทียบปีงบ" opts={opts} />}>
      {cmp.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-danger">โหลดข้อมูลเทียบปีงบไม่สำเร็จ: {cmp.error}</span>
          <button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>
        </div>
      ) : !cmp.data ? (
        <div aria-busy="true" aria-label="กำลังโหลดข้อมูลเทียบปีงบ" className="h-72 animate-pulse rounded-lg bg-surface-sunken motion-reduce:animate-none" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">เวลาเฉลี่ยรายขั้นตอน (นาที) เทียบปีงบ</caption>
            <thead className="text-xs text-muted">
              <tr>
                <th scope="col" className="pb-2 text-left align-bottom font-medium">ขั้นตอน (นาที)</th>
                {years.map((y) => (
                  <th key={y.fy} scope="col" className={`${head} align-bottom`}>
                    <span className="block text-sm text-foreground">ปีงบ {y.fy}</span>
                    <span className="block font-normal tabular-nums">{range(y.start, y.end)}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-line">
                <th scope="row" className="py-2 text-left font-normal">ครั้งรับบริการ</th>
                {years.map((y) => (
                  <td key={y.fy} className="py-2 pl-3 text-right tabular-nums">{formatCount(y.agg.visits)}</td>
                ))}
              </tr>
              {MEASURES.map((s) => (
                <tr key={s} className="border-t border-line">
                  <th scope="row" className={`py-2 text-left align-top ${s === "TOTAL" ? "font-semibold" : "font-normal"} ${isSplit(s) ? "pl-4" : ""}`}>{STAGE_LABEL[s]}</th>
                  {years.map((y) => (
                    <AvgCell key={y.fy} agg={y.agg} stage={s} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {years[0]?.fy === FIRST_FY && <p className="mt-3 text-xs text-muted">{FIRST_FY_NOTE}</p>}
        </div>
      )}
    </Card>
  );
}

/* ---------- รายวัน ---------- */

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("th-TH", { weekday: "short", timeZone: "UTC" });
const sticky = "sticky z-10 bg-surface";

function DayRow({ label, sub, agg, appt, strong }: { label: string; sub?: string; agg: Agg; appt: number; strong?: boolean }) {
  return (
    <>
      <th scope="row" className={`py-2 text-left align-top whitespace-nowrap ${strong ? "font-semibold" : "font-normal"}`}>
        <span className="block tabular-nums">{label}</span>
        {sub && <span className="block text-xs text-subtle">{sub}</span>}
      </th>
      <td className="py-2 pl-3 text-right align-top tabular-nums">{formatCount(agg.visits)}</td>
      <td className="py-2 pl-3 text-right align-top tabular-nums">
        <span className="block">{formatCount(appt)}</span>
        <span className="block text-xs text-subtle">{pctText(agg.visits ? appt / agg.visits : null)}</span>
      </td>
      {MEASURES.map((s) => (
        <AvgCell key={s} agg={agg} stage={s} />
      ))}
    </>
  );
}

type DailyRes = { data?: DailyResponse; error?: string; retry: () => void };

/** โหลดอยู่ = แถบจาง ; error = ข้อความ + ลองอีกครั้ง ; ใช้ร่วมกันสองการ์ดที่อ่าน response รายวันตัวเดียวกัน */
function Pending({ res, what, children }: { res: DailyRes; what: string; children: (data: DailyResponse) => ReactNode }) {
  if (res.error)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-danger">โหลด{what}ไม่สำเร็จ: {res.error}</span>
        <button type="button" className={btn} onClick={res.retry}>ลองอีกครั้ง</button>
      </div>
    );
  if (!res.data) return <div aria-busy="true" aria-label={`กำลังโหลด${what}`} className="h-72 animate-pulse rounded-lg bg-surface-sunken motion-reduce:animate-none" />;
  return children(res.data);
}

/** ช่วงวันรับบริการไม่เกิน DAILY_MAX_DAYS วัน (ค่าเริ่มต้น = วันนี้ ตาม DateRangeFilter) ไม่ขึ้นกับปีงบที่เลือก */
function Daily({ url, res, opts }: { url: string; res: DailyRes; opts: CardSqlOpts }) {
  return (
    <Card
      id="opd-daily"
      title="รายวัน"
      sql={<CardSql card="daily" name="ตารางรายวัน" opts={opts} />}
      aside={
        <div className="flex flex-wrap items-center gap-2">
          <DateRangeFilter maxDays={DAILY_MAX_DAYS} hideLabels labels={{ preset: "ช่วงวันรับบริการ", start: "วันรับบริการตั้งแต่", end: "วันรับบริการถึง" }} />
          <a href={`${url}&format=xlsx`} className={`${btn} text-foreground`}>
            <Download aria-hidden="true" className="size-4" />
            ส่งออก Excel
          </a>
        </div>
      }
    >
      <Pending res={res} what="ตารางรายวัน">
        {(data) => (
        <div className="max-h-[40rem] overflow-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">ครั้งรับบริการและเวลาเฉลี่ยรายขั้นตอน (นาที) รายวัน {range(data.start, data.end)}</caption>
            <thead className={`${sticky} top-0 text-xs text-muted`}>
              <tr>
                <th scope="col" className="pb-2 text-left font-medium">วันรับบริการ</th>
                <th scope="col" className={head}>ครั้ง</th>
                <th scope="col" className={head}>นัด</th>
                {MEASURES.map((s) => (
                  <th key={s} scope="col" className={head}>{STAGE_LABEL[s]} (นาที)</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={d.date} className="border-t border-line">
                  <DayRow label={formatThaiDate(d.date)} sub={weekday(d.date)} agg={d.agg} appt={d.appt} />
                </tr>
              ))}
            </tbody>
            <tfoot className={`${sticky} bottom-0`}>
              <tr className="border-t border-line">
                <DayRow label="รวม" agg={data.total.agg} appt={data.total.appt} strong />
              </tr>
            </tfoot>
          </table>
        </div>
        )}
      </Pending>
    </Card>
  );
}

/* ---------- เวลารวมแยก Lab / จ่ายยา ---------- */

// เหมือน Segmented ของ /ipd/overview (ไฟล์นั้นยังไม่ export)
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

const BYS = ["lab", "rx"] as const;
const BY_SEG: Record<GroupBy, string> = { lab: "Lab", rx: "จ่ายยา" };
/** [มี, ไม่มี] ; "จ่ายยา" = มีบันทึกของห้องยา ไม่ใช่ได้รับยาจริงทุกราย */
const GROUP_LABEL: Record<GroupBy, [string, string]> = { lab: ["มี Lab", "ไม่มี Lab"], rx: ["มีบันทึกจ่ายยา", "ไม่มีบันทึกจ่ายยา"] };
const GROUP_NOTE: Record<GroupBy, string> = {
  lab: "มี Lab = visit ที่มีใบสั่งแล็บ ; ห้อง LAB (เจาะเลือดอย่างเดียว) อยู่ในกลุ่มมี Lab ทุกครั้ง",
  rx: "มีบันทึกจ่ายยา = ห้องยาบันทึกรับใบสั่งยาหรือจ่ายยา ; ER และแผนกที่จ่ายยาเอง (PCU, แผนไทย) ไม่มีบันทึกนี้ จึงอยู่ในกลุ่มไม่มีบันทึกแม้ได้ยา ; ครั้งที่มียาแต่ไม่มีบันทึกวัดเวลารวมไม่ได้",
};
/** สีผูกกับกลุ่ม: มี = accent, ไม่มี = สีกลาง */
const GROUP_COLOR = ["--accent-text", "--chart-other"] as const;
const VIEWS = ["chart", "table"] as const;
const VIEW_LABEL = { chart: "กราฟ", table: "ตาราง" };

function GroupCells({ pair }: { pair: GroupPair }) {
  return (
    <>
      {pair.map((a, i) => (
        <Fragment key={i}>
          <td className="py-2 pl-3 text-right align-top tabular-nums">{formatCount(a.visits)}</td>
          <AvgCell agg={a} stage="TOTAL" />
        </Fragment>
      ))}
    </>
  );
}

function GroupHead({ first, labels }: { first: string; labels: [string, string] }) {
  return (
    <>
      <tr>
        <th scope="col" rowSpan={2} className="pb-2 text-left align-bottom font-medium">{first}</th>
        {labels.map((l) => (
          <th key={l} scope="colgroup" colSpan={2} className={`${head} text-center text-foreground`}>{l}</th>
        ))}
      </tr>
      <tr>
        {labels.map((l) => (
          <Fragment key={l}>
            <th scope="col" className={head}>ครั้ง</th>
            <th scope="col" className={head}>เวลารวม (นาที)</th>
          </Fragment>
        ))}
      </tr>
    </>
  );
}

function Groups({ res, opts }: { res: DailyRes; opts: CardSqlOpts }) {
  const p = useUrlParams(PARAMS);
  const by: GroupBy = p.gby === "rx" ? "rx" : "lab";
  const mode = p.gview === "table" ? "table" : "chart";
  const data = res.data;
  const known = useMemo(() => new Set(data?.groups.deps.map((d) => d.code)), [data]);
  // แผนกที่จำไว้แต่ไม่มีในช่วงนี้ไม่นับ (ไม่เหลือเลย = ทุกแผนก)
  const deps = useMemo(() => p.gdeps.split(",").filter((c) => known.has(c)), [p.gdeps, known]);
  const view = useMemo(() => (data ? groupView(data.groups, data.days.length, by, deps) : null), [data, by, deps]);
  const labels = GROUP_LABEL[by];
  const categories = useMemo(
    () => data?.days.map((d) => ({ label: `${+d.date.slice(8, 10)} ${monthShort(d.date)}`, title: `${formatThaiDate(d.date)} (${weekday(d.date)})` })) ?? [],
    [data],
  );
  const series = useMemo<TrendSeries[]>(
    () => labels.map((label, i) => ({ key: String(i), label, color: GROUP_COLOR[i], values: view?.days.map((d) => avgMin(d[i], "TOTAL")) ?? [] })),
    [labels, view],
  );
  const depGroups = [{ value: "deps", label: "แผนก", options: (data?.groups.deps ?? []).map((d) => ({ value: d.code, label: d.name, hint: d.code === "-" ? undefined : d.code })) }];
  return (
    <Card
      id="opd-groups"
      title="เวลารวมตาม Lab และการจ่ายยา"
      sql={<CardSql card="groups" name="เวลารวมตาม Lab และการจ่ายยา" opts={{ ...opts, groupBy: by, deps }} />}
      aside={
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="แยกตาม" options={BYS} labels={BY_SEG} value={by} onChange={(v) => p.set({ gby: v === "rx" ? v : null })} />
          <MultiSelect label="แผนก" hideLabel allLabel="ทุกแผนก" groups={depGroups} value={deps} onChange={(v) => p.set({ gdeps: v.join(",") || null })} />
          <Segmented label="มุมมอง" options={VIEWS} labels={VIEW_LABEL} value={mode} onChange={(v) => p.set({ gview: v === "table" ? v : null })} />
        </div>
      }
    >
      <Pending res={res} what="เวลารวมตาม Lab และการจ่ายยา">
        {(data) => {
          const span = range(data.start, data.end);
          const sel = deps.length ? `${formatCount(deps.length)} แผนกที่เลือก` : "ทุกแผนก";
          if (!view || !(view.total[0].visits + view.total[1].visits))
            return <p className="py-12 text-center text-sm text-muted">ไม่มีผู้รับบริการ{deps.length ? "ของแผนกที่เลือก" : ""} {span}</p>;
          return (
            <>
              {mode === "chart" ? (
                <MultiTrendChart categories={categories} series={series} tickFormat={formatCount} valueFormat={(n) => `${f1.format(n)} นาที`} unit="นาที" ariaLabel={`เวลารวมเฉลี่ยรายวัน ${labels.join(" เทียบ ")} ${sel} ${span}`} />
              ) : (
                <div className="flex flex-col gap-6">
                  <div className="max-h-[32rem] overflow-auto">
                    <table className="w-full border-collapse text-sm">
                      <caption className="sr-only">ครั้งและเวลารวมเฉลี่ย (นาที) รายวัน {labels.join(" และ ")} {sel} {span}</caption>
                      <thead className={`${sticky} top-0 text-xs text-muted`}>
                        <GroupHead first="วันรับบริการ" labels={labels} />
                      </thead>
                      <tbody>
                        {data.days.map((d, i) => (
                          <tr key={d.date} className="border-t border-line">
                            <th scope="row" className="py-2 text-left align-top font-normal whitespace-nowrap">
                              <span className="block tabular-nums">{formatThaiDate(d.date)}</span>
                              <span className="block text-xs text-subtle">{weekday(d.date)}</span>
                            </th>
                            <GroupCells pair={view.days[i]} />
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className={`${sticky} bottom-0 font-semibold`}>
                        <tr className="border-t border-line">
                          <th scope="row" className="py-2 text-left align-top font-semibold">รวม</th>
                          <GroupCells pair={view.total} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <div className="max-h-[32rem] overflow-auto">
                    <table className="w-full border-collapse text-sm">
                      <caption className="sr-only">ครั้งและเวลารวมเฉลี่ย (นาที) แยกแผนก {labels.join(" และ ")} {span}</caption>
                      <thead className={`${sticky} top-0 text-xs text-muted`}>
                        <GroupHead first="แผนก" labels={labels} />
                      </thead>
                      <tbody>
                        {view.deps.map((d) => (
                          <tr key={d.code} className="border-t border-line">
                            <th scope="row" className="max-w-56 py-2 text-left align-top font-normal">
                              <span className="block truncate" title={d.code === "-" ? d.name : `${d.code} ${d.name}`}>{d.name}</span>
                            </th>
                            <GroupCells pair={d.agg} />
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              <p className="mt-3 text-xs text-muted">
                <span className="tabular-nums">{span}</span> · {GROUP_NOTE[by]}
              </p>
            </>
          );
        }}
      </Pending>
    </Card>
  );
}

/** ตารางรายวันและการ์ดแยก Lab/จ่ายยา ใช้ช่วงวันและ response เดียวกัน */
function DailySection({ opts }: { opts: CardSqlOpts }) {
  const { start, end } = useDateRange(DAILY_MAX_DAYS);
  const url = `/api/opd/overview?start=${start}&end=${end}`;
  const res = useJson<DailyResponse>(url);
  const dayOpts = { ...opts, day: { start, end } };
  return (
    <>
      <Daily url={url} res={res} opts={dayOpts} />
      <Groups res={res} opts={dayOpts} />
    </>
  );
}

/* ---------- SQL ---------- */

const iconBtn = `inline-grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground ${focusRing}`;

function SqlBody({ sql, note }: { sql: string; note: ReactNode }) {
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
        <p className="max-w-[75ch] text-muted">{note}</p>
        <CopyButton value={sql} label="SQL" />
      </div>
      <pre className="mt-3 overflow-auto rounded-md bg-surface-sunken p-3 font-mono text-sm leading-relaxed">
        <code>{sql}</code>
      </pre>
    </>
  );
}

/** SQL หลักที่ route รันทีละเดือน */
function SqlButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={btn} onClick={() => setOpen(true)}>
        <Code aria-hidden="true" className="size-4" />
        SQL หลัก
      </button>
      <DetailModal open={open} onClose={() => setOpen(false)} title="SQL ที่อ่านจาก HOSxP" size="wide">
        <SqlBody
          sql={MONTH_SQL}
          note={
            <>
              ทุกการ์ดของหน้านี้อ่านด้วย SQL นี้ทีละเดือน (cache รายเดือน) ; params = <code className="font-mono">[start, end]</code> × 5 คือวันแรกและวันสุดท้ายของเดือนที่อ่าน
              (เดือนปัจจุบันสิ้นสุดที่วันนี้) ใส่ซ้ำ 5 คู่ตามเครื่องหมาย <code className="font-mono">?</code> ตามลำดับ ; SQL ของแต่ละการ์ดอยู่ที่ปุ่ม SQL ในหัวการ์ด
            </>
          }
        />
      </DetailModal>
    </>
  );
}

/** ความหมายคอลัมน์/แถวเฉพาะของแต่ละการ์ด */
const CARD_NOTE: Record<CardId, string> = {
  kpi: "แถว fy = ทั้งปีงบ, last30 = 30 วันล่าสุด, _same = ปีงบก่อนถึงวันเดียวกัน (ใช้คิดลูกศรเทียบ) ; appt = ครั้งผู้ป่วยนัด",
  stage: "แถว fy = ทั้งปีงบ, last30 = 30 วันล่าสุด",
  appt: "grp: appt = ผู้ป่วยนัด, walkin = ไม่นัด, total = รวม ; share_pct = สัดส่วนครั้งเทียบแถว total",
  trend: "แถวละเดือน (vst_month)",
  visits: "แถวละเดือน (vst_month)",
  deps: "10 แผนกที่มีครั้งมากที่สุด เสมอกันเรียงรหัส ; department เป็นชื่อเต็มใน HOSxP",
  compare: "แถวละปีงบ อ่านทุกปีงบที่เทียบในครั้งเดียว จึงใช้เวลานาน",
  daily: "แถวละวันและแถว total ; วันที่ไม่มีผู้รับบริการไม่มีแถว (ตารางแสดง 0) ; appt = ครั้งผู้ป่วยนัด",
  groups: "part: day = รายวัน, total = รวม, dep = รายแผนก ; _yes = มี, _no = ไม่มี (ตามตัวเลือกแยกตาม) ; กรองแผนกตามที่เลือก",
};

/** ปุ่มไอคอนในหัวการ์ด: SQL เดี่ยวที่ได้ตัวเลขเท่าการ์ด วันที่ใส่ตามที่การ์ดแสดง (สร้างตอนเปิด) */
function CardSql({ card, name, opts }: { card: CardId; name: string; opts: CardSqlOpts }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={`ดู SQL ของ${name}`} title="ดู SQL" className={iconBtn} onClick={() => setOpen(true)}>
        <Code aria-hidden="true" className="size-4" />
      </button>
      <DetailModal open={open} onClose={() => setOpen(false)} title={`SQL ของ${name}`} size="wide">
        {open && (
          <SqlBody
            sql={cardSql(card, opts)}
            note={
              <>
                {CARD_NOTE[card]}. ครอบ SQL หลักเป็นตาราง <code className="font-mono">b</code> (แถวต่อวัน × แผนก × นัด × มีแล็บ × มีบันทึกจ่ายยา × ขั้นตอน ;
                n = ครั้งที่วัดได้, sum_sec = ผลรวมวินาที, ขั้นตอน VISITS = ครั้งทั้งหมด) ใส่วันที่ไว้แล้ว คัดลอกไปรันได้เลย ; หน้าเว็บอ่านทีละเดือนเพื่อ cache
                ส่วน SQL นี้อ่านทั้งช่วงครั้งเดียว ผลเท่ากัน (ราว 6–8 วินาทีต่อเดือน) ; คอลัมน์ <code className="font-mono">&lt;ขั้นตอน&gt;_min</code> = เฉลี่ย (นาที),
                <code className="font-mono"> _n</code> = ครั้งที่วัดได้, <code className="font-mono">_pct</code> = % ของครั้งที่วัดได้ ; <code className="font-mono">wait_doctor_lab</code>/<code className="font-mono">_nolab</code> = รอพบแพทย์เฉพาะครั้งที่มี/ไม่มีใบสั่งแล็บ (_pct หารด้วยครั้งของกลุ่มนั้น) ; <code className="font-mono">wait_drug</code> = รอยาหลังพบแพทย์, <code className="font-mono">drug</code> = ห้องยาจัดยา
              </>
            }
          />
        )}
      </DetailModal>
    </>
  );
}

/* ---------- หน้า ---------- */

/** เวลาที่ดึงจาก HOSxP + ปุ่มดึงใหม่ (ล้าง cache เดือนนี้/เดือนก่อน แล้วโหลดใหม่) ปีงบที่จบแล้วไม่มีปุ่ม */
function Freshness({ data, onRefreshed }: { data: OverviewResponse; onRefreshed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function refresh() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/opd/overview", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `ดึงข้อมูลไม่สำเร็จ (HTTP ${res.status})`);
      onRefreshed();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <span className="text-muted tabular-nums" title={`ข้อมูล ณ ${thaiTime(data.computed_at)}`}>
        ถึง {formatThaiDate(data.through)}
      </span>
      {data.live && (
        <button type="button" onClick={refresh} disabled={busy} className={`${btn} disabled:cursor-wait disabled:opacity-60`}>
          <RefreshCw aria-hidden="true" className={`size-4 ${busy ? "motion-safe:animate-spin" : ""}`} />
          {busy ? "กำลังดึง…" : "ดึงใหม่"}
        </button>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </>
  );
}

/** ส่วนที่มีข้อมูลแล้ว: เริ่มโหลดส่วนเทียบปีงบหลังส่วนหลักเสร็จ (mount พร้อมข้อมูลหลัก) */
function Loaded({ data }: { data: OverviewResponse }) {
  const cmp = useJson<CompareResponse>(`/api/opd/overview?fy=${data.fy}&compare=1`);
  // ช่วงวันของ SQL รายการ์ด: สูตรเดียวกับ route (loadCompare) จึงไม่ต้องรอส่วนเทียบ
  const opts = useMemo<CardSqlOpts>(() => {
    const today = todayIso();
    return {
      fy: data.fy,
      start: data.start,
      through: data.through,
      last30: data.last30.from,
      years: compareYears(data.fy).map((y) => ({ fy: y, ...fiscalYearRange(y, today) })),
      prev: data.fy - 1 >= FIRST_FY ? { fy: data.fy - 1, start: fiscalYearRange(data.fy - 1, today).start, end: sameDayLastYear(data.through) } : null,
    };
  }, [data]);
  return (
    <div className="flex flex-col gap-4">
      <KpiRow data={data} cmp={cmp} opts={opts} />
      <div className="grid items-start gap-4 lg:grid-cols-5">
        <StageBars data={data} opts={opts} />
        <Appointment data={data} opts={opts} />
      </div>
      <Monthly data={data} opts={opts} />
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Departments data={data} opts={opts} />
        <Compare cmp={cmp} retry={cmp.retry} opts={opts} />
      </div>
      <DailySection opts={opts} />
    </div>
  );
}

export function OpdOverview({ title }: { title: ReactNode }) {
  usePersistedFilter("opd/overview", PARAMS);
  const p = useUrlParams(PARAMS);
  const currentFy = fiscalYearOf(todayIso());
  const parsed = parseFiscalYear(p.fy, currentFy);
  const fy = parsed !== null && parsed >= FIRST_FY ? parsed : currentFy;
  const fyOptions = Array.from({ length: FY_BACK + 1 }, (_, i) => currentFy - i).filter((y) => y >= FIRST_FY);
  const { loading, data, error, retry } = useJson<OverviewResponse>(`/api/opd/overview?fy=${fy}`);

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
  } else if (!data) {
    body = <OpdOverviewSkeleton />;
  } else if (!data.total.visits) {
    body = <Notice icon={<CalendarX aria-hidden className="size-5" />} title={`ไม่มีผู้รับบริการในปีงบ ${fy}`} />;
  } else {
    body = <Loaded key={data.fy} data={data} />;
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          {data && <Freshness data={data} onRefreshed={retry} />}
          <SqlButton />
          <label className="flex items-center gap-2">
            <span className="text-muted">ปีงบ</span>
            <select
              value={fy}
              onChange={(e) => p.set({ fy: +e.target.value === currentFy ? null : e.target.value })}
              className={`h-9 rounded-md border border-line bg-surface pr-8 pl-3 ${focusRing}`}
            >
              {fyOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <div aria-busy={loading} className="mt-5">
        {body}
      </div>
    </>
  );
}
