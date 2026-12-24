"use client";

import { useState, type ReactNode } from "react";
import { CalendarX, CircleAlert, Download, Printer } from "lucide-react";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { MultiSelect } from "@/components/multi-select/multi-select";
import { printCss, usePrint } from "@/components/print-report/print-report";
import { SqlButton } from "@/components/sql-button/sql-button";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { todayIso } from "@/lib/thai-date";
import { DAILY_MIN_DATE } from "@/app/api/opd/overview/overview";
import { WAIT_TIME_SQL } from "@/app/api/opd/overview/sql";
import { MAX_DAYS, type WaitTimeResponse } from "@/app/api/opd/wait-time/wait-time";
import { useJson, useUrlParams } from "@/app/(app)/fund/_components/ui";
import { Freshness, Notice, Segmented, btn, pulse } from "../overview/opd-overview";
import { Onepage } from "./onepage";
import { OverviewView } from "./overview-view";
import { focusRing, madeText, rangeText } from "./parts";

// ตัวกรอง มุมมอง และช่วงวันที่ (start/end) อยู่ใน URL ; จำต่อ browser เฉพาะ PARAMS ช่วงวันที่ไม่จำ เปิดหน้าใหม่จึงเป็นวันนี้เสมอ
// (ไม่ส่ง deps = ทุกแผนก, appt = ทั้งนัดและไม่นัด, view = ภาพรวม)
const PARAMS = ["deps", "appt", "view"] as const;
const VIEWS = [{ key: "", label: "ภาพรวม" }, { key: "onepage", label: "สรุปหน้าเดียว" }];
const APPTS = ["", "1", "0"] as const;
const APPT_LABEL = { "": "ทั้งหมด", "1": "นัด", "0": "ไม่นัด" };
const PRINT_ID = "opd-wait-time";

const SQL_NOTE = (
  <>
    ช่วงข้ามเดือนอ่านทีละเดือน แถวละครั้งรับบริการ แล้วรวมเป็นยอดในโปรแกรม ; params = <code className="font-mono">[start, end]</code> × 5 คือวันแรกและวันสุดท้ายที่อ่าน
    ใส่ซ้ำ 5 คู่ตามเครื่องหมาย <code className="font-mono">?</code> ตามลำดับ ; เวลาเป็นวินาที NULL = วัดไม่ได้
  </>
);

export function WaitTimeSkeleton() {
  return (
    <div aria-busy="true" aria-label="กำลังโหลด" className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className={`${pulse} h-32`} />
        ))}
      </div>
      <div className={`${pulse} h-28`} />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className={`${pulse} h-96 lg:col-span-2`} />
        <div className={`${pulse} h-96`} />
      </div>
    </div>
  );
}

export function WaitTime({ title }: { title: ReactNode }) {
  usePersistedFilter("opd/wait-time", PARAMS);
  const p = useUrlParams(PARAMS);
  const print = usePrint();
  const today = todayIso();
  const { start, end } = useDateRange(MAX_DAYS, { min: DAILY_MIN_DATE, max: today });
  const deps = p.deps.split(",").filter(Boolean);
  const appt = APPTS.find((a) => a === p.appt) ?? "";
  const onepage = p.view === "onepage";

  const query = new URLSearchParams({ start, end, ...(deps.length && { deps: deps.join(",") }), ...(appt && { appt }) }).toString();
  const { loading, data: loaded, error, retry } = useJson<WaitTimeResponse>(`/api/opd/wait-time?${query}`);
  // เปลี่ยนตัวกรองในช่วงวันที่เดิม: แสดงค่าเดิมแบบจางระหว่างโหลด
  const [last, setLast] = useState<{ query: string; data: WaitTimeResponse } | null>(null);
  if (loaded && loaded !== last?.data) setLast({ query, data: loaded });
  const shown = last?.data.start === start && last.data.end === end ? last : null;
  const data = shown?.data;
  /** made_at ของชุดที่ส่วนเทียบปีก่อนโหลดจบแล้ว */
  const [settled, setSettled] = useState("");

  const depName = (code: string) => data?.dep_options.find((d) => d.code === code)?.name ?? code;
  // หัวรายงานบอกชื่อไม่เกิน 3 แผนก กันล้นหน้า (ไฟล์ Excel มีครบ)
  const depText = deps.slice(0, 3).map(depName).join(", ") + (deps.length > 3 ? ` และอีก ${deps.length - 3} แผนก` : "");
  const filters = [deps.length ? `แผนก ${depText}` : "", appt && `ผู้ป่วย${APPT_LABEL[appt]}`].filter(Boolean);
  const canPrint = !loading && !!data?.total.visits && (!onepage || settled === data.made_at);

  let body: ReactNode;
  if (error) {
    body = (
      <div role="alert">
        <Notice icon={<CircleAlert aria-hidden className="size-5" />} title="โหลดข้อมูลไม่สำเร็จ" detail={error} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
      </div>
    );
  } else if (!shown || !data) {
    body = <WaitTimeSkeleton />;
  } else if (!data.total.visits) {
    body = (
      <Notice
        icon={<CalendarX aria-hidden className="size-5" />}
        title={`${data.open_day ? "ยัง" : ""}ไม่มีผู้รับบริการ${filters.length ? "ตามตัวกรอง" : ""} ${rangeText(start, end)}`}
        detail={`ข้อมูล ณ ${madeText(data.computed_at)}`}
        action={filters.length > 0 && <button type="button" className={btn} onClick={() => p.set({ deps: null, appt: null })}>ล้างตัวกรอง</button>}
      />
    );
  } else {
    body = (
      <div className={loading ? "opacity-60 transition-opacity motion-reduce:transition-none" : ""}>
        {onepage ? (
          // key: ข้อมูลหลักชุดใหม่ = โหลดส่วนเทียบใหม่ด้วย
          <Onepage key={data.made_at} data={data} query={shown.query} filters={filters} onSettled={() => setSettled(data.made_at)} />
        ) : (
          <OverviewView data={data} filters={filters} />
        )}
      </div>
    );
  }

  const depGroups = [{ value: "deps", label: "แผนก", options: (data?.dep_options ?? []).map((d) => ({ value: d.code, label: d.name, hint: d.code === "UNKNOWN" ? undefined : d.code })) }];

  return (
    <>
      <style>{printCss(PRINT_ID)}</style>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {title}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {data && <Freshness data={{ through: data.end, computed_at: data.computed_at, live: true }} onRefreshed={retry} endpoint={`/api/opd/wait-time?${new URLSearchParams({ start, end })}`} />}
          <SqlButton sql={WAIT_TIME_SQL} note={SQL_NOTE} />
          <a href={`/api/opd/wait-time?${query}&format=xlsx${onepage ? "&view=onepage" : ""}`} className={btn}>
            <Download aria-hidden="true" className="size-4" />
            ส่งออก Excel
          </a>
          <button type="button" disabled={!canPrint} onClick={print} title={onepage && data && !canPrint ? "รอโหลดข้อมูลเทียบปีก่อน" : undefined} className={`${btn} disabled:opacity-50`}>
            <Printer aria-hidden="true" className="size-4" />
            พิมพ์
          </button>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm print:hidden">
        <div role="tablist" aria-label="มุมมอง" className="inline-flex rounded-md border border-line p-0.5">
          {VIEWS.map((v) => {
            const active = (v.key === "onepage") === onepage;
            return (
              <button
                key={v.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => p.set({ view: v.key || null })}
                className={`h-8 rounded px-3 text-sm font-medium ${focusRing} ${active ? "bg-accent-soft text-accent-text" : "text-muted hover:bg-hover"}`}
              >
                {v.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <DateRangeFilter maxDays={MAX_DAYS} min={DAILY_MIN_DATE} max={today} morePresets hideLabels labels={{ preset: "ช่วงวันรับบริการ", start: "วันรับบริการตั้งแต่", end: "วันรับบริการถึง" }} />
          <MultiSelect label="แผนก" allLabel="ทุกแผนก" groups={depGroups} value={deps} onChange={(v) => p.set({ deps: v.join(",") || null })} />
          <Segmented label="การนัด" options={APPTS} labels={APPT_LABEL} value={appt} onChange={(v) => p.set({ appt: v || null })} />
        </div>
      </div>
      <div id={PRINT_ID} aria-busy={loading} className="mt-5 print:mt-0">
        {body}
      </div>
    </>
  );
}
