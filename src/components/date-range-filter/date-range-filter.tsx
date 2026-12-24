"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { todayIso } from "@/lib/thai-date";

// ช่วงวันที่อยู่ใน URL เป็น ISO ค.ศ. (start, end) ยาวไม่เกิน MAX_RANGE_DAYS วันรวมวันแรกและวันสุดท้าย
// ไม่มีค่า = วันนี้ถึงวันนี้ ตามเวลาไทย (ตรงกับ preset "วันนี้" ซึ่งเป็นตัวแรก)
// ใช้ useSearchParams ทั้งคู่ ผู้ใช้ต้องครอบ DateRangeFilter และ component ที่เรียก useDateRange ด้วย <Suspense>

/** ช่วงยาวสุดที่เลือกได้ (วัน รวมวันแรกและวันสุดท้าย) 31 = เลือกได้เต็มเดือน ต้องตรงกับ MAX_RANGE_DAYS ใน src/app/api/fund/_lib/fund.ts (API ตอบ 400 ถ้าเกิน) */
export const MAX_RANGE_DAYS = 31;

// คำนวณบน UTC ล้วน ไม่เลื่อนตาม timezone ของเครื่อง
const DAY_MS = 86_400_000;
const toTime = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const addDays = (iso: string, n: number) => new Date(toTime(iso) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((toTime(b) - toTime(a)) / DAY_MS);
const minIso = (a: string, b: string) => (a < b ? a : b);
const maxIso = (a: string, b: string) => (a > b ? a : b);
const valid = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(toTime(v)) && addDays(v, 0) === v;

/** ปรับช่วงให้ถูกต้อง: end >= start และยาวไม่เกิน maxDays (ตัดฝั่งที่ไม่ได้เลือก) */
function clampRange(start: string, end: string, keep: "start" | "end", today: string, maxDays: number) {
  const SPAN = maxDays - 1;
  if (keep === "start") {
    let e = maxIso(end, start);
    if (daysBetween(start, e) > SPAN) e = maxIso(start, minIso(addDays(start, SPAN), today));
    return { start, end: e };
  }
  let s = minIso(start, end);
  if (daysBetween(s, end) > SPAN) s = addDays(end, -SPAN);
  return { start: s, end };
}

/** วันแรก/วันสุดท้ายที่เลือกได้ (ISO) ไม่ส่ง = ไม่จำกัด */
export type DateBounds = { min?: string; max?: string };
function bound({ start, end }: { start: string; end: string }, { min, max }: DateBounds) {
  const fit = (iso: string) => (max && iso > max ? max : min && iso < min ? min : iso);
  return { start: fit(start), end: fit(end) };
}

function presets(today: string, maxDays: number, more: boolean) {
  const yesterday = addDays(today, -1);
  return [
    { id: "today", label: "วันนี้", start: today, end: today },
    ...(more ? [{ id: "yesterday", label: "เมื่อวาน", start: yesterday, end: yesterday }] : []),
    { id: "7d", label: "7 วันล่าสุด", start: addDays(today, -6), end: today },
    { id: "30d", label: "30 วันล่าสุด", start: addDays(today, -29), end: today },
    // ต้นเดือนถึงวันนี้ยาวไม่เกิน 31 วันเสมอ
    { id: "month", label: "เดือนนี้", start: `${today.slice(0, 8)}01`, end: today },
    ...(maxDays >= 90 ? [{ id: "90d", label: "90 วันล่าสุด", start: addDays(today, -89), end: today }] : []),
    ...(more ? [{ id: "fy", label: "ปีงบนี้", start: `${+today.slice(0, 4) - (today.slice(5, 7) >= "10" ? 0 : 1)}-10-01`, end: today }] : []),
  ];
}

/** ช่วงวันที่จาก URL (start, end) ที่ปรับให้ถูกต้องแล้ว (ค่าผิดรูปแบบใช้ค่าเริ่มต้น, end < start หรือยาวเกิน maxDays ถูกตัด และอยู่ใน bounds เมื่อส่งมา) */
export function useDateRange(maxDays = MAX_RANGE_DAYS, bounds: DateBounds = {}): { start: string; end: string } {
  const sp = useSearchParams();
  const today = todayIso();
  const start = sp.get("start");
  const end = sp.get("end");
  // ไม่มีค่า = วันนี้ (ถ้ามีแค่ end ให้ start = end)
  const e = valid(end) ? end : today;
  return bound(clampRange(valid(start) ? start : e, e, "start", today, maxDays), bounds);
}

/**
 * ตัวเลือกช่วงวันที่ ("ตั้งแต่" – "ถึง" + ช่วงสำเร็จรูป) เขียน start/end ลง URL และล้าง page ต้องอยู่ใต้ <Suspense>
 * maxDays: ยาวสุดที่ยอม (ค่าเริ่มต้น 31) ส่งค่าเดียวกับ useDateRange(maxDays) และ parseRange(params, maxDays) ของ API
 * ใช้เกิน 31 เฉพาะหน้าที่ไม่อ่าน opitemrece ตามช่วงวันที่ (ช่วงยาวล็อกตารางของ HOSxP)
 * hideLabels: ซ่อนป้าย "ตั้งแต่"/"ถึง" เป็น hint ตอนชี้ (ส่ง hideLabel ให้ ThaiDatePicker)
 * labels: ป้าย/hint ของ select ช่วงสำเร็จรูป วันเริ่ม และวันสิ้นสุด เช่น { preset: "ช่วงวันที่จำหน่าย", start: "จำหน่ายตั้งแต่", end: "จำหน่ายถึง" }
 * min/max: วันแรก/วันสุดท้ายที่เลือกได้ ส่งค่าเดียวกันให้ useDateRange(maxDays, { min, max })
 * morePresets: เพิ่ม "เมื่อวาน" และ "ปีงบนี้" (ต้องใช้ maxDays 366)
 */
export function DateRangeFilter({
  maxDays = MAX_RANGE_DAYS,
  hideLabels = false,
  labels = {},
  min,
  max,
  morePresets = false,
}: { maxDays?: number; hideLabels?: boolean; labels?: { preset?: string; start?: string; end?: string }; morePresets?: boolean } & DateBounds = {}) {
  const { preset = "ช่วงวันที่สำเร็จรูป", start: startLabel = "ตั้งแต่", end: endLabel = "ถึง" } = labels;
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { start, end } = useDateRange(maxDays, { min, max });
  const today = todayIso();
  const options = presets(today, maxDays, morePresets);
  const current = options.find((p) => p.start === start && p.end === end)?.id ?? "";

  function apply(nextStart: string, nextEnd: string, keep: "start" | "end" = "start") {
    const r = bound(clampRange(nextStart, nextEnd, keep, today, maxDays), { min, max });
    if (r.start === start && r.end === end) return;
    const next = new URLSearchParams(sp.toString());
    next.set("start", r.start);
    next.set("end", r.end);
    next.delete("page");
    router.replace(`${pathname}?${next}`, { scroll: false });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
      <select
        aria-label={preset}
        title={hideLabels ? preset : undefined}
        value={current}
        onChange={(e) => {
          const p = options.find((o) => o.id === e.target.value);
          if (p) apply(p.start, p.end);
        }}
        className="h-9 rounded-md border border-line bg-surface px-2 text-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      >
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
        {/* แสดงเฉพาะตอนช่วงไม่ตรงกับ preset ใด ("วันนี้" จึงเป็นตัวเลือกแรกเสมอ) */}
        {!current && (
          <option value="" disabled>
            กำหนดเอง
          </option>
        )}
      </select>
      <ThaiDatePicker label={startLabel} stepper={false} hideLabel={hideLabels} min={min} max={max} value={start} onChange={(v) => apply(v, end, "start")} />
      <ThaiDatePicker label={endLabel} stepper={false} hideLabel={hideLabels} min={min} max={max} value={end} onChange={(v) => apply(start, v, "end")} />
    </div>
  );
}
