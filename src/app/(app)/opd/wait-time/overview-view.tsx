"use client";

import { useMemo, type ComponentType, type ReactNode } from "react";
import { ClipboardCheck, Clock, Send, Target, Users } from "lucide-react";
import { DataTableToggle, RankedBarChart } from "@/components/charts/charts";
import { StackedBarChart } from "@/components/stacked-bar-chart/stacked-bar-chart";
import { formatCount } from "@/lib/number-format";
import { STAGE_LABEL, STAGE_SPAN } from "@/app/api/opd/overview/overview";
import {
  BUCKETS, COMPLETE, DOWS, DOW_MIN_DAYS, MEASURES, STEPS, TARGET_MIN, WITHIN_BUCKETS, avgMin, daysIn, hourText, ratio, slotMin, timeCoverage, within,
  type Agg, type Slot, type WaitTimeResponse,
} from "@/app/api/opd/wait-time/wait-time";
import { Card, card, f1, minText } from "../overview/opd-overview";
import { OpenDayNote, ReportHeader, TARGET, TIME_NOTE, UNIT, color, measured, partialMonth, pctText, pointCategories, rangeText } from "./parts";

const TOTAL_COLOR = color("TOTAL");

/* ---------- KPI และการ์ดรายขั้นตอน ---------- */

function Kpi({ label, icon: Icon, value, unit, notes }: { label: string; icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>; value: string; unit?: string; notes: string[] }) {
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
      {notes.map((n) => (
        <dd key={n} className="mt-1 text-xs text-muted tabular-nums">{n}</dd>
      ))}
    </div>
  );
}

function KpiRow({ data }: { data: WaitTimeResponse }) {
  const { total, sent } = data;
  const measuredTotal = formatCount(total.n.TOTAL);
  return (
    <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5 print:grid-cols-3">
      <Kpi label="ครั้งรับบริการ" icon={Users} value={formatCount(total.visits)} unit="ครั้ง" notes={[]} />
      <Kpi label="เวลารวมเฉลี่ย" icon={Clock} value={minText(avgMin(total, "TOTAL"))} unit="นาที" notes={[TARGET.label, measured(total, "TOTAL")]} />
      <Kpi label={`เสร็จภายใน ${TARGET_MIN} นาที`} icon={Target} value={pctText(ratio(within(total), total.n.TOTAL))} notes={[`${formatCount(within(total))} จาก ${measuredTotal} ครั้งที่วัดเวลารวมได้`]} />
      <Kpi label="ข้อมูลครบถ้วน" icon={ClipboardCheck} value={pctText(ratio(total.complete, total.visits))} notes={[`${formatCount(total.complete)} จาก ${formatCount(total.visits)} ครั้ง`]} />
      <Kpi
        label="วันที่ส่งส่วนกลางครบ"
        icon={Send}
        value={sent ? formatCount(sent.days) : "–"}
        unit={sent ? `จาก ${formatCount(sent.of)} วัน` : undefined}
        notes={[sent ? "ทุกแผนก ตามช่วงวันที่" : "อ่านประวัติการส่งไม่ได้"]}
      />
    </dl>
  );
}

function StepCards({ total }: { total: Agg }) {
  return (
    <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6 print:grid-cols-3">
      {STEPS.map((s) => (
        <div key={s} className={`${card} min-w-0 p-4`}>
          <dt className="flex items-center gap-2 text-sm">
            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm" style={{ background: color(s) }} />
            {STAGE_LABEL[s]}
          </dt>
          <dd className="mt-2 flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
            <span className="text-kpi font-semibold tracking-tight">{minText(avgMin(total, s))}</span>
            <span className="text-sm text-muted">นาที</span>
          </dd>
          <dd className="mt-1 text-xs text-muted tabular-nums">{measured(total, s)}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------- แนวโน้มรายวัน/รายเดือน ---------- */

/** แล็บและเอกซเรย์เกิดซ้อนอยู่ในช่วงรออื่น จึงไม่อยู่ในกราฟนี้ */
const TREND_STEPS = ["WAIT_SCREEN", "WAIT_DOCTOR", "DOCTOR", "WAIT_DRUG"] as const;
const TREND_SERIES = TREND_STEPS.map((s) => ({ key: s, label: STAGE_LABEL[s], color: color(s) }));
const VISIT_SERIES = [{ key: "visits", label: "ครั้งรับบริการ", color: "var(--accent)" }];
const AVG_SERIES = [{ key: "avg", label: "เวลารวมเฉลี่ย (นาที)", color: TOTAL_COLOR }];

/** จำนวนจุดที่แท่งรายขั้นตอนยังอ่านได้ในการ์ดสองในสามของจอ เกินนี้ใช้เต็มความกว้าง */
const NARROW_POINTS = 14;

function Trend({ data, unit }: { data: WaitTimeResponse; unit: "day" | "month" }) {
  const c = useMemo(
    () => ({
      categories: pointCategories(data.points),
      steps: data.points.map(({ agg: a }) => TREND_STEPS.map((s) => a && avgMin(a, s))),
      line: { label: "เวลารวมเฉลี่ย", color: TOTAL_COLOR, values: data.points.map(({ agg: a }) => a && avgMin(a, "TOTAL")) },
      visits: data.points.map(({ agg: a }) => [a && a.visits]),
    }),
    [data],
  );
  const { each, header } = UNIT[unit];
  const partial = unit === "month" ? data.points.flatMap((p, i) => (partialMonth(p.start, p.end) ? [c.categories[i].title] : [])) : [];
  const wide = data.points.length > NARROW_POINTS;
  return (
    <div className={`grid items-start gap-4 ${wide ? "" : "lg:grid-cols-3"}`}>
      <Card id="wt-trend" title={`เวลาเฉลี่ย${each} (นาที)`} className={wide ? "" : "lg:col-span-2"}>
        <StackedBarChart
          label={`เวลาเฉลี่ยรายขั้นตอนและเวลารวม${each} (นาที) ${rangeText(data.start, data.end)}`}
          categoryHeader={header}
          categories={c.categories}
          series={TREND_SERIES}
          values={c.steps}
          format={f1.format}
          stacked={false}
          line={c.line}
          target={TARGET}
          noTotal
        />
        <p className="mt-2 text-xs text-muted">แต่ละขั้นตอนวัดได้คนละจำนวนครั้ง รวมกันจึงไม่เท่าเวลารวม</p>
        {partial.length > 0 && <p className="mt-1 text-xs text-muted">เดือนที่ไม่เต็ม: {partial.join(", ")}</p>}
      </Card>
      <Card id="wt-visits" title={`ครั้งรับบริการ${each}`}>
        <StackedBarChart label={`ครั้งรับบริการ${each} ${rangeText(data.start, data.end)}`} categoryHeader={header} categories={c.categories} series={VISIT_SERIES} values={c.visits} format={formatCount} integer noTotal />
      </Card>
    </div>
  );
}

/* ---------- ชั่วโมงที่เปิดบัตร และวันในสัปดาห์ ---------- */

type SlotRow = { key: string; label: string; title: string; slot: Slot };

/** จำนวนครั้งและเวลารวมเฉลี่ยบนแกนเดียวกัน แยกเป็นสองกราฟเพราะคนละหน่วย */
function SlotCard({ id, title, header, rows }: { id: string; title: string; header: string; rows: SlotRow[] }) {
  const visits = useMemo(() => rows.map((r) => [r.slot.visits || null]), [rows]);
  const avg = useMemo(() => rows.map((r) => [slotMin(r.slot)]), [rows]);
  return (
    <Card id={id} title={title}>
      <StackedBarChart label={`ครั้งรับบริการ${title}`} categoryHeader={header} categories={rows} series={VISIT_SERIES} values={visits} format={formatCount} integer noTotal height={180} />
      {rows.some((r) => r.slot.n) && (
        <div className="mt-4">
          <StackedBarChart label={`เวลารวมเฉลี่ย (นาที) ${title}`} categoryHeader={header} categories={rows} series={AVG_SERIES} values={avg} format={f1.format} target={TARGET} noTotal height={180} />
        </div>
      )}
    </Card>
  );
}

function Slots({ total, showDows }: { total: Agg; showDows: boolean }) {
  // ตัดชั่วโมงหัวท้ายที่ไม่มีคนเปิดบัตร ; ชั่วโมงว่างระหว่างกลางยังแสดงเป็นช่องว่าง
  const hours = useMemo(() => {
    const open = total.hours.flatMap((h, i) => (h.visits ? [i] : []));
    return total.hours.map((slot, i): SlotRow => ({ key: String(i), label: String(i), title: hourText(i), slot })).slice(open[0], open[open.length - 1] + 1);
  }, [total]);
  const dows = useMemo(() => total.dows.map((slot, i): SlotRow => ({ key: String(i), label: DOWS[i], title: `วัน${DOWS[i]}`, slot })), [total]);
  return (
    <div className={`grid items-start gap-4 ${showDows ? "lg:grid-cols-2" : ""}`}>
      <SlotCard id="wt-hours" title="ตามชั่วโมงที่เปิดบัตร" header="ชั่วโมง" rows={hours} />
      {showDows && <SlotCard id="wt-dows" title="ตามวันในสัปดาห์" header="วัน" rows={dows} />}
    </div>
  );
}

/* ---------- ช่วงเวลารวม ---------- */

const TONES = [
  { label: "ต่ำกว่า 90 นาที", color: "--success", from: 0, to: WITHIN_BUCKETS - 1 },
  { label: `90–${TARGET_MIN} นาที`, color: "--warning", from: WITHIN_BUCKETS - 1, to: WITHIN_BUCKETS },
  { label: `เกิน ${TARGET_MIN} นาที`, color: "--danger", from: WITHIN_BUCKETS, to: BUCKETS.length },
];

function Buckets({ total }: { total: Agg }) {
  const n = total.n.TOTAL;
  const items = useMemo(
    () =>
      total.buckets.map((v, i) => {
        const text = `${formatCount(v)} ครั้ง (${pctText(ratio(v, n))})`;
        return { label: `${BUCKETS[i]} นาที`, value: v, valueText: text, tooltip: text, color: TONES.find((t) => i < t.to)!.color };
      }),
    [total, n],
  );
  return (
    <Card id="wt-buckets" title="ครั้งรับบริการตามช่วงเวลารวม" aside={<span className="tabular-nums">{measured(total, "TOTAL")}</span>}>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="คำอธิบายสี">
        {TONES.map((t) => {
          const v = total.buckets.slice(t.from, t.to).reduce((a, b) => a + b, 0);
          return (
            <li key={t.color} className="flex items-center gap-1.5 tabular-nums">
              <span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm" style={{ background: `var(${t.color})` }} />
              {t.label} <span className="font-medium">{pctText(ratio(v, n))}</span>
            </li>
          );
        })}
      </ul>
      <RankedBarChart items={items} ariaLabel="ครั้งรับบริการตามช่วงเวลารวม" />
      <DataTableToggle caption="ครั้งรับบริการตามช่วงเวลารวม">
        <thead>
          <tr>
            <th scope="col" className="text-left">เวลารวม (นาที)</th>
            <th scope="col" className="text-right">ครั้ง</th>
            <th scope="col" className="text-right">% ของครั้งที่วัดได้</th>
          </tr>
        </thead>
        <tbody>
          {total.buckets.map((v, i) => (
            <tr key={BUCKETS[i]}>
              <th scope="row">{BUCKETS[i]}</th>
              <td>{formatCount(v)}</td>
              <td>{pctText(ratio(v, n))}</td>
            </tr>
          ))}
        </tbody>
      </DataTableToggle>
    </Card>
  );
}

/* ---------- แผนก ---------- */

const head = "pb-2 pl-3 text-right align-bottom font-medium print:pl-1.5";
const num = "py-2 pl-3 text-right align-top tabular-nums print:py-1 print:pl-1.5";

function DepCells({ agg }: { agg: Agg }) {
  const two = (value: string, sub: string) => (
    <>
      <span className="block">{value}</span>
      <span className="block text-xs font-normal whitespace-nowrap text-subtle">{sub}</span>
    </>
  );
  return (
    <>
      <td className={num}>{formatCount(agg.visits)}</td>
      {MEASURES.map((m) => (
        <td key={m} className={num} title={measured(agg, m)}>{two(minText(avgMin(agg, m)), formatCount(agg.n[m]))}</td>
      ))}
      <td className={num}>{two(pctText(ratio(within(agg), agg.n.TOTAL)), formatCount(within(agg)))}</td>
    </>
  );
}

function Departments({ data }: { data: WaitTimeResponse }) {
  return (
    <Card id="wt-deps" title="เวลาเฉลี่ยตามแผนก (นาที)" aside={`${formatCount(data.deps.length)} แผนก · บรรทัดล่าง = ครั้งที่วัดได้`}>
      <div className="max-h-[40rem] overflow-auto print:max-h-none print:overflow-visible">
        <table className="w-full border-collapse text-sm print:text-xs">
          <caption className="sr-only">เวลาเฉลี่ยแต่ละขั้นตอน (นาที) และครั้งที่วัดได้ ตามแผนก {rangeText(data.start, data.end)} เรียงตามจำนวนครั้ง</caption>
          <thead className="sticky top-0 z-10 bg-surface text-xs text-muted print:static">
            <tr>
              <th scope="col" className="pb-2 text-left align-bottom font-medium">แผนก</th>
              <th scope="col" className={head}>ครั้ง</th>
              {MEASURES.map((m) => (
                <th key={m} scope="col" className={head}>{STAGE_LABEL[m]}</th>
              ))}
              <th scope="col" className={head}>ภายใน {TARGET_MIN} นาที</th>
            </tr>
          </thead>
          <tbody>
            {data.deps.map((d) => (
              <tr key={d.code} className="border-t border-line">
                <th scope="row" className="max-w-64 py-2 text-left align-top font-normal print:max-w-40 print:py-1">
                  <span className="block truncate" title={`${d.code} ${d.name}`}>{d.name}</span>
                </th>
                <DepCells agg={d.agg} />
              </tr>
            ))}
          </tbody>
          <tfoot className="sticky bottom-0 bg-surface font-semibold print:static">
            <tr className="border-t border-line">
              <th scope="row" className="py-2 text-left align-top">รวม</th>
              <DepCells agg={data.total} />
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

/* ---------- นิยาม ---------- */

const RULES: [string, string][] = [
  ["ค่าเฉลี่ย", "ผลรวมเวลา ÷ ครั้งที่วัดได้ของขั้นตอนนั้น ; ค่าติดลบหรือเกิน 8 ชั่วโมงถือว่าวัดไม่ได้"],
  ["ข้อมูลครบถ้วน", `วัดได้ครบทั้ง ${COMPLETE.map((m) => STAGE_LABEL[m]).join(", ")}`],
  [`เสร็จภายใน ${TARGET_MIN} นาที`, "คิดจากครั้งที่วัดเวลารวมได้"],
  ["วันที่ส่งส่วนกลางครบ", "วันที่มีรอบส่งซึ่งส่วนกลางยืนยันรับครบทุกครั้งที่ส่งในรอบนั้น"],
];

function Definitions() {
  const rows: [string, ReactNode][] = [...MEASURES.map((m): [string, ReactNode] => [STAGE_LABEL[m], STAGE_SPAN[m]]), ...RULES];
  return (
    <Card id="wt-rules" title="นิยามการคำนวณ">
      <dl className="grid gap-x-8 gap-y-3 text-sm md:grid-cols-2 xl:grid-cols-3 print:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="font-medium">{k}</dt>
            <dd className="mt-0.5 whitespace-pre-line text-muted">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export function OverviewView({ data, filters }: { data: WaitTimeResponse; filters: string[] }) {
  return (
    <div className="flex flex-col gap-4">
      <ReportHeader name="ระยะเวลารอคอย OPD" data={data} filters={filters} className="hidden print:block" />
      <OpenDayNote data={data} />
      {timeCoverage(data.start, data.end) !== "ok" && <p className="text-sm text-muted">{TIME_NOTE}</p>}
      <KpiRow data={data} />
      <StepCards total={data.total} />
      {data.unit && <Trend data={data} unit={data.unit} />}
      <Slots total={data.total} showDows={daysIn(data.start, data.end) >= DOW_MIN_DAYS} />
      {data.total.n.TOTAL > 0 && <Buckets total={data.total} />}
      <Departments data={data} />
      <Definitions />
    </div>
  );
}
