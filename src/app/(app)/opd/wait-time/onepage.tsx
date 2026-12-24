"use client";

import { useEffect, useId, useMemo, type ReactNode } from "react";
import { StackedBarChart } from "@/components/stacked-bar-chart/stacked-bar-chart";
import { formatCount } from "@/lib/number-format";
import { STAGE_LABEL } from "@/app/api/opd/overview/overview";
import {
  DOWS, MEASURES, RANK_MIN_N, STEPS, TARGET_MIN, avgMin, busiestHour, comparablePrev, diffMin, dowOf, hourText, keyPoints, rankDepartments, ratio, slotMin, timeCoverage, topDepartments, within,
  type Agg, type CompareResponse, type DepRow, type Measure, type WaitTimeResponse,
} from "@/app/api/opd/wait-time/wait-time";
import { useJson } from "@/app/(app)/fund/_components/ui";
import { btn, card, f1, minText } from "../overview/opd-overview";
import { OpenDayNote, ReportHeader, TARGET, TIME_NOTE, UNIT, color, measured, pctText, pointCategories, rangeText } from "./parts";

// สรุปหน้าเดียว: ทั้งมุมมองต้องพิมพ์ลง A4 แนวตั้งหน้าเดียว (กว้าง 703px สูง ~1,032px จึงย่อ 0.9 ตอนพิมพ์) เพิ่มส่วนใหม่ต้องลองพิมพ์ใหม่
// กระดาษกว้างกว่า breakpoint sm แต่แคบกว่า md จึงใช้ sm: กับ layout ที่ต้องเหมือนกันทั้งบนจอและบนกระดาษ

const head = "pb-1 pl-2 text-right align-bottom font-medium whitespace-nowrap";
const num = "py-1 pl-2 text-right whitespace-nowrap tabular-nums print:py-0.5";
const rowHead = "py-1 text-left font-normal print:py-0.5";
const table = "w-full border-collapse text-sm print:text-xs";

function Box({ title, aside, className = "", children }: { title: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`${card} min-w-0 p-4 print:rounded-lg print:p-2 print:shadow-none ${className}`}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 print:mb-1">
        <h3 id={id} className="text-title print:text-sm">{title}</h3>
        {aside && <span className="text-xs text-muted tabular-nums">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

/** ต่างจากปีก่อน (นาที) ; + = ช้าลง, − = เร็วขึ้น ; เครื่องหมายบอกทิศด้วย ไม่ใช่สีอย่างเดียว */
function Diff({ cur, prev, loading }: { cur: number | null; prev: number | null; loading: boolean }) {
  const d = diffMin(cur, prev);
  if (loading) return <span className="text-muted" aria-label="กำลังโหลด">…</span>;
  if (d === null) return <span className="text-muted">–</span>;
  return (
    <span className={d < 0 ? "text-success" : d > 0 ? "text-danger" : ""} title={`ปีก่อน ${minText(prev)} นาที`}>
      <span aria-hidden="true">{d < 0 ? "−" : d > 0 ? "+" : ""}{f1.format(Math.abs(d))}</span>
      <span className="sr-only">{d === 0 ? "เท่าเดิม" : `${d < 0 ? "เร็วขึ้น" : "ช้าลง"} ${f1.format(Math.abs(d))} นาที`}</span>
    </span>
  );
}

/** ค่าเฉลี่ย + % ของครั้งที่วัดได้ในบรรทัดเดียว */
function Avg({ agg, m }: { agg: Agg; m: Measure }) {
  return (
    <span title={measured(agg, m)}>
      {minText(avgMin(agg, m))} <span className="text-xs text-subtle">({agg.visits ? Math.round((agg.n[m] / agg.visits) * 100) : 0}%)</span>
    </span>
  );
}

function Kpis({ total }: { total: Agg }) {
  const busy = busiestHour(total);
  const items: [string, string, string, string][] = [
    ["ครั้งรับบริการ", formatCount(total.visits), "", `ข้อมูลครบถ้วน ${formatCount(total.complete)} ครั้ง (${pctText(ratio(total.complete, total.visits))})`],
    ["เวลารวมเฉลี่ย", minText(avgMin(total, "TOTAL")), "นาที", measured(total, "TOTAL")],
    ["รอพบแพทย์เฉลี่ย", minText(avgMin(total, "WAIT_DOCTOR")), "นาที", measured(total, "WAIT_DOCTOR")],
    [`เสร็จภายใน ${TARGET_MIN} นาที`, pctText(ratio(within(total), total.n.TOTAL)), "", `${formatCount(within(total))} จาก ${formatCount(total.n.TOTAL)} ครั้งที่วัดได้`],
    ["เปิดบัตรมากที่สุด", busy ? `${busy.hour}:00` : "–", "น.", busy ? `${hourText(busy.hour)} ${formatCount(busy.slot.visits)} ครั้ง` : ""],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5 print:gap-2">
      {items.map(([label, value, unit, note]) => (
        <div key={label} className={`${card} min-w-0 p-3 print:rounded-lg print:p-2 print:shadow-none`}>
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="flex flex-wrap items-baseline gap-x-1 tabular-nums">
            <span className="text-kpi font-semibold tracking-tight">{value}</span>
            {unit && <span className="text-xs text-muted">{unit}</span>}
          </dd>
          <dd className="text-xs text-muted tabular-nums">{note}</dd>
        </div>
      ))}
    </dl>
  );
}

type Prev = ReturnType<typeof comparablePrev>;

function Steps({ total, prev, loading }: { total: Agg; prev: Prev; loading: boolean }) {
  const max = Math.max(1, ...STEPS.map((s) => avgMin(total, s) ?? 0));
  return (
    <Box title="เวลาเฉลี่ยรายขั้นตอน (นาที)">
      <table className={table}>
        <caption className="sr-only">เวลาเฉลี่ยรายขั้นตอน (นาที) และส่วนต่างจากช่วงเดียวกันปีก่อน</caption>
        <thead className="text-xs text-muted">
          <tr>
            <th scope="col" className="pb-1 text-left font-medium">ขั้นตอน</th>
            <th scope="col"><span className="sr-only">แท่งเทียบ</span></th>
            <th scope="col" className={head}>เฉลี่ย (วัดได้)</th>
            <th scope="col" className={head}>เทียบปีก่อน</th>
          </tr>
        </thead>
        <tbody>
          {STEPS.map((s) => (
            <tr key={s} className="border-t border-line">
              <th scope="row" className={`${rowHead} whitespace-nowrap`}>{STAGE_LABEL[s]}</th>
              <td aria-hidden="true" className="w-full py-1 pl-2">
                <div className="h-2.5 rounded-sm" style={{ width: `${((avgMin(total, s) ?? 0) / max) * 100}%`, background: color(s) }} />
              </td>
              <td className={num}><Avg agg={total} m={s} /></td>
              <td className={num}><Diff cur={avgMin(total, s)} prev={prev && avgMin(prev.total, s)} loading={loading} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  );
}

/** เวลารวมเทียบช่วงเดียวกันปีก่อน และประเด็นสำคัญ (ไม่ส่งส่วนเทียบให้ keyPoints เพราะอยู่บรรทัดบนแล้ว ; ไฟล์ Excel ส่ง) */
function Summary({ data, prev, loading, reason }: { data: WaitTimeResponse; prev: Prev; loading: boolean; reason: string }) {
  const cur = avgMin(data.total, "TOTAL");
  const old = prev && avgMin(prev.total, "TOTAL");
  const d = diffMin(cur, old);
  return (
    <Box title="เวลารวมเทียบช่วงเดียวกันปีก่อน">
      {d === null ? (
        <p className="text-sm text-muted">{loading ? "กำลังโหลดข้อมูลปีก่อน" : `– ${reason}`}</p>
      ) : (
        <p className="text-sm tabular-nums">
          <span className={`text-title ${d < 0 ? "text-success" : d > 0 ? "text-danger" : ""}`}>{d === 0 ? "เท่าเดิม" : `${d < 0 ? "เร็วขึ้น" : "ช้าลง"} ${f1.format(Math.abs(d))} นาที`}</span>{" "}
          <span className="text-muted">จาก {minText(old)} เป็น {minText(cur)} นาที ({prev!.start === prev!.end && `วัน${DOWS[dowOf(prev!.start)]}ที่ `}{rangeText(prev!.start, prev!.end)})</span>
        </p>
      )}
      <h3 className="mt-3 text-title print:mt-1.5 print:text-sm">ประเด็นสำคัญ</h3>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm tabular-nums marker:text-muted print:space-y-0 print:text-xs">
        {keyPoints(data.total, null, STAGE_LABEL).map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </Box>
  );
}

const TIME_SERIES = [{ key: "WAIT_DOCTOR", label: "รอพบแพทย์เฉลี่ย (นาที)", color: color("WAIT_DOCTOR") }];
const VISIT_SERIES = [{ key: "visits", label: "ครั้งรับบริการ", color: "var(--accent)" }];

const AVG_SERIES = [{ key: "avg", label: "เวลารวมเฉลี่ย (นาที)", color: color("TOTAL") }];

/** วันเดียวไม่มีแนวโน้ม แสดงตามชั่วโมงที่เปิดบัตรแทน */
function Trend({ data }: { data: WaitTimeResponse }) {
  const c = useMemo(() => {
    if (data.unit) {
      const aggs = data.points.map((p) => p.agg);
      return {
        categories: pointCategories(data.points),
        time: aggs.map((a) => [a && avgMin(a, "WAIT_DOCTOR")]),
        line: { label: "เวลารวมเฉลี่ย (นาที)", color: color("TOTAL"), values: aggs.map((a) => a && avgMin(a, "TOTAL")) },
        visits: aggs.map((a) => [a && a.visits]),
      };
    }
    const open = data.total.hours.flatMap((h, i) => (h.visits ? [i] : []));
    const hours = Array.from({ length: open[open.length - 1] - open[0] + 1 }, (_, i) => open[0] + i);
    return {
      categories: hours.map((h) => ({ key: String(h), label: String(h), title: hourText(h) })),
      time: hours.map((h) => [slotMin(data.total.hours[h])]),
      line: undefined,
      visits: hours.map((h) => [data.total.hours[h].visits || null]),
    };
  }, [data]);
  const each = data.unit ? UNIT[data.unit].each : "ตามชั่วโมงที่เปิดบัตร";
  const header = data.unit ? UNIT[data.unit].header : "ชั่วโมง";
  const label = `${each} ${rangeText(data.start, data.end)}`;
  return (
    <Box title={data.unit ? `แนวโน้ม${each}` : each}>
      <StackedBarChart label={`เวลาเฉลี่ย (นาที) ${label}`} categoryHeader={header} categories={c.categories} series={data.unit ? TIME_SERIES : AVG_SERIES} values={c.time} format={f1.format} line={c.line} target={TARGET} noTotal height={100} />
      <div className="mt-2 print:mt-1">
        <StackedBarChart label={`ครั้งรับบริการ${label}`} categoryHeader={header} categories={c.categories} series={VISIT_SERIES} values={c.visits} format={formatCount} integer noTotal height={75} />
      </div>
    </Box>
  );
}

function Departments({ data, cmp, prev, loading }: { data: WaitTimeResponse; cmp?: CompareResponse; prev: Prev; loading: boolean }) {
  const rows = topDepartments(data.deps, cmp && prev ? cmp.prev_deps : null);
  return (
    <Box title="แผนกที่มีผู้รับบริการมากที่สุด" className="sm:col-span-3">
      <div className="overflow-x-auto">
        <table className={table}>
          <caption className="sr-only">แผนกที่มีผู้รับบริการมากที่สุด เวลาเฉลี่ยเป็นนาที</caption>
          <thead className="text-xs text-muted">
            <tr>
              <th scope="col" className="pb-1 text-left align-bottom font-medium">แผนก</th>
              <th scope="col" className={head}>ครั้ง</th>
              <th scope="col" className={head}>รอพบแพทย์</th>
              <th scope="col" className={head}>เวลารวม</th>
              <th scope="col" className={head}>≤ {TARGET_MIN} นาที</th>
              <th scope="col" className={head}>เทียบปีก่อน</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.code} className="border-t border-line">
                <th scope="row" className={`${rowHead} w-full max-w-0 min-w-24`}>
                  <span className="block truncate" title={d.name}>{d.name}</span>
                </th>
                <td className={num}>{formatCount(d.agg.visits)}</td>
                <td className={num}><Avg agg={d.agg} m="WAIT_DOCTOR" /></td>
                <td className={num}><Avg agg={d.agg} m="TOTAL" /></td>
                <td className={num}>{pctText(ratio(within(d.agg), d.agg.n.TOTAL))}</td>
                <td className={num}><Diff cur={avgMin(d.agg, "TOTAL")} prev={d.prev && avgMin(d.prev, "TOTAL")} loading={loading} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Box>
  );
}

function RankTable({ title, rows }: { title: string; rows: DepRow[] }) {
  return (
    <table className={`${table} not-first:mt-3 print:not-first:mt-1.5`}>
      <caption className="pb-1 text-left text-sm font-medium print:text-xs">{title}</caption>
      <thead className="sr-only">
        <tr>
          <th scope="col">แผนก</th>
          <th scope="col">เวลารวมเฉลี่ย (นาที)</th>
          <th scope="col">วัดได้ (ครั้ง)</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((d) => (
          <tr key={d.code} className="border-t border-line">
            <th scope="row" className={`${rowHead} w-full max-w-0`}>
              <span className="block truncate" title={d.name}>{d.name}</span>
            </th>
            <td className={num}>{minText(avgMin(d.agg, "TOTAL"))}</td>
            <td className={`${num} w-18 min-w-18 text-xs text-subtle`}>{formatCount(d.agg.n.TOTAL)} ครั้ง</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Ranking({ deps }: { deps: DepRow[] }) {
  const { of, fastest, slowest } = rankDepartments(deps);
  return (
    <Box title="เวลารวมเฉลี่ยรายแผนก (นาที)" className="sm:col-span-2">
      {of > 0 ? (
        <>
          <RankTable title={`น้อยที่สุด จาก ${formatCount(of)} แผนกที่วัดได้ ≥ ${RANK_MIN_N} ครั้ง`} rows={fastest} />
          <RankTable title="มากที่สุด" rows={slowest} />
        </>
      ) : (
        <p className="text-sm text-muted">ไม่มีแผนกที่วัดเวลารวมได้ถึง {RANK_MIN_N} ครั้ง</p>
      )}
    </Box>
  );
}

/** "2569" หรือ "2568–2569" เมื่อช่วงข้ามปีปฏิทิน */
function yearText(start: string, end: string) {
  const [a, b] = [+start.slice(0, 4) + 543, +end.slice(0, 4) + 543];
  return a === b ? a : `${a}–${b}`;
}

function Years({ cmp, loading }: { cmp?: CompareResponse; loading: boolean }) {
  if (!cmp) return <Box title="เทียบ 3 ปี ช่วงวันเดียวกัน"><p className="text-sm text-muted">{loading ? "กำลังโหลดข้อมูลปีก่อน" : "– โหลดข้อมูลปีก่อนไม่สำเร็จ"}</p></Box>;
  const noTime = cmp.years.some((y) => y.time !== "ok");
  return (
    <Box title={`เทียบ ${cmp.years.length} ปี ช่วงวันเดียวกัน (เวลาเฉลี่ยเป็นนาที)`}>
      <div className="overflow-x-auto">
        <table className={table}>
          <caption className="sr-only">ครั้งรับบริการและเวลาเฉลี่ยรายขั้นตอน (นาที) เทียบช่วงวันเดียวกันของแต่ละปี ในวงเล็บคือสัดส่วนครั้งที่วัดได้</caption>
          <thead className="text-xs text-muted">
            <tr>
              <th scope="col" className="pb-1 text-left align-bottom font-medium">ปี พ.ศ.</th>
              <th scope="col" className={head}>ครั้ง</th>
              {MEASURES.map((m) => (
                <th key={m} scope="col" className={head}>{m === "WAIT_DRUG" ? "รอยา" : STAGE_LABEL[m]}</th>
              ))}
              <th scope="col" className={head}>≤ {TARGET_MIN} นาที</th>
            </tr>
          </thead>
          <tbody>
            {cmp.years.map((y) => (
              <tr key={y.start} className="border-t border-line">
                <th scope="row" className={`${rowHead} whitespace-nowrap`} title={rangeText(y.start, y.end)}>{yearText(y.start, y.end)}{y.time === "ok" ? "" : "*"}</th>
                <td className={num}>{formatCount(y.total.visits)}</td>
                {MEASURES.map((m) => (
                  <td key={m} className={num}>{y.time === "none" ? <span className="text-muted">–</span> : <Avg agg={y.total} m={m} />}</td>
                ))}
                <td className={num}>{y.time === "none" ? <span className="text-muted">–</span> : pctText(ratio(within(y.total), y.total.n.TOTAL))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {noTime && <p className="mt-1 text-xs text-muted">* HOSxP เริ่มบันทึกเวลาพบแพทย์และจ่ายยาต่อเนื่องตั้งแต่ 10 ก.พ. 2568 จึงไม่ใช้เทียบกับปีอื่น</p>}
    </Box>
  );
}

/** onSettled: ส่วนเทียบปีก่อนโหลดจบแล้ว (สำเร็จหรือไม่ก็ตาม) หน้าจึงเปิดปุ่มพิมพ์ */
export function Onepage({ data, query, filters, onSettled }: { data: WaitTimeResponse; query: string; filters: string[]; onSettled: () => void }) {
  const { loading, data: cmp, error, retry } = useJson<CompareResponse>(`/api/opd/wait-time?${query}&compare=1`);
  useEffect(() => {
    if (!loading) onSettled();
  }, [loading, onSettled]);
  const prev = cmp ? comparablePrev(cmp) : null;
  const last = cmp?.years.at(-2);
  const reason = error
    ? "โหลดข้อมูลปีก่อนไม่สำเร็จ"
    : !last
      ? "ไม่มีข้อมูลของช่วงเดียวกันปีก่อน"
      : !last.total.visits
        ? `ไม่มีผู้รับบริการในช่วงเดียวกันปีก่อน (${rangeText(last.start, last.end)})`
        : prev
          ? "วัดเวลารวมไม่ได้"
          : "ปีก่อนมีข้อมูลเวลาไม่ครบช่วงเดียวกัน";
  return (
    <article className="mx-auto flex max-w-5xl flex-col gap-3 print:max-w-none print:gap-2 print:px-px print:[zoom:0.9]">
      <ReportHeader name="สรุประยะเวลารอคอย OPD" data={data} filters={filters} />
      <OpenDayNote data={data} />
      {(loading || error) && (
        <div role={error ? "alert" : "status"} className="flex flex-wrap items-center justify-center gap-3 text-sm">
          {error ? (
            <>
              <span className="text-danger">โหลดข้อมูลเทียบปีก่อนไม่สำเร็จ: {error}</span>
              <button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>
            </>
          ) : (
            <span className="text-muted">กำลังโหลดข้อมูลเทียบปีก่อน ส่วนเทียบยังไม่ครบ</span>
          )}
        </div>
      )}
      <Kpis total={data.total} />
      <div className="grid gap-3 sm:grid-cols-2 print:gap-2">
        <Steps total={data.total} prev={prev} loading={loading} />
        <Summary data={data} prev={prev} loading={loading} reason={reason} />
      </div>
      <Trend data={data} />
      <div className="grid gap-3 sm:grid-cols-5 print:gap-2">
        <Departments data={data} cmp={cmp} prev={prev} loading={loading} />
        <Ranking deps={data.deps} />
      </div>
      <Years cmp={cmp} loading={loading} />
      <footer className="text-xs text-muted">
        {timeCoverage(data.start, data.end) !== "ok" && <p>{TIME_NOTE}</p>}
        <p>แหล่งข้อมูล HOSxP · เวลารวม = ลงทะเบียนเสร็จถึงจ่ายยา (ไม่มียาหรือส่งยาถึงบ้าน = ถึงจบพบแพทย์) · (%) = ครั้งที่วัดได้ · เทียบปีก่อนเป็นนาที</p>
      </footer>
    </article>
  );
}
