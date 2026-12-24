import { Hourglass } from "lucide-react";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { STAGE_COLOR } from "@/app/api/opd/overview/overview";
import { DOWS, TARGET_MIN, dowOf, ratio, type Measure, type Sums, type WaitTimeResponse } from "@/app/api/opd/wait-time/wait-time";
import { f1, monthLong, monthMid, monthShort, range } from "../overview/opd-overview";

// ของที่ทั้งมุมมองภาพรวมและสรุปหน้าเดียวใช้ร่วมกัน

export const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
export const pctText = (p: number | null) => (p === null ? "–" : `${f1.format(p * 100)}%`);
/** ฐานของค่าเฉลี่ย: ครั้งที่วัดได้ และ % ของครั้งทั้งหมด */
export const measured = (a: Sums, m: Measure) => `วัดได้ ${formatCount(a.n[m])} ครั้ง (${pctText(ratio(a.n[m], a.visits))})`;
export const color = (m: Measure) => `var(${STAGE_COLOR[m]})`;
export const TARGET = { label: `เป้าหมาย ${TARGET_MIN} นาที`, value: TARGET_MIN };

export const TIME_NOTE = "HOSxP เริ่มบันทึกเวลาพบแพทย์และจ่ายยาต่อเนื่องตั้งแต่ 10 ก.พ. 2568 ก่อนหน้านั้นแทบวัดไม่ได้";
export const rangeText = (start: string, end: string) => (start === end ? formatThaiDate(start) : range(start, end));
export const UNIT = { day: { each: "รายวัน", header: "วันที่" }, month: { each: "รายเดือน", header: "เดือน" } };

/** แกนของกราฟแนวโน้ม ; เดือนที่ไม่เต็มบอกวันที่มีข้อมูลในหัว tooltip/แถวตาราง */
export const pointCategories = (points: WaitTimeResponse["points"]) =>
  points.map(({ key, start, end }) => {
    if (key.length > 7) return { key, label: `${+key.slice(8)} ${monthShort(key)}`, title: `${formatThaiDate(key)} (${DOWS[dowOf(key)]})` };
    return { key, label: monthMid(key), title: `${monthLong(key)}${partialMonth(start, end) ? ` (เฉพาะ ${rangeText(start, end)})` : ""}` };
  });
/** ช่วงนี้ไม่ครบทั้งเดือน (วันถัดจาก end ยังอยู่เดือนเดิม หรือไม่ได้เริ่มวันที่ 1) */
export const partialMonth = (start: string, end: string) =>
  start.slice(8) !== "01" || new Date(Date.parse(end) + 86_400_000).toISOString().slice(0, 7) === end.slice(0, 7);

/** วันเวลาไทย พ.ศ. เต็มเสมอ (อยู่บนกระดาษ) */
export function madeText(iso: string) {
  const t = new Date(Date.parse(iso) + 7 * 3_600_000).toISOString();
  return `${formatThaiDate(t)} ${t.slice(11, 16)} น.`;
}

/** วันสุดท้ายของช่วงยังไม่จบ: ตัวเลขยังเปลี่ยนได้ (พิมพ์ลงกระดาษด้วย) */
export function OpenDayNote({ data }: { data: WaitTimeResponse }) {
  if (!data.open_day) return null;
  const { n, visits } = data.total;
  return (
    <p className="flex items-start gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-sm text-warning tabular-nums print:py-0.5 print:text-xs">
      <Hourglass aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>
        ข้อมูลยังไม่ครบวัน ณ {madeText(data.computed_at)} วัดเวลารวมได้ {formatCount(n.TOTAL)} จาก {formatCount(visits)} ครั้ง ครั้งที่ยังไม่เสร็จไม่มีเวลารวม
      </span>
    </p>
  );
}

/** หัวรายงานบนกระดาษ (มุมมองสรุปหน้าเดียวแสดงบนจอด้วย) */
export function ReportHeader({ name, data, filters, className = "" }: { name: string; data: WaitTimeResponse; filters: string[]; className?: string }) {
  return (
    <header className={`text-center ${className}`}>
      <h2 className="text-title">{[name, data.hospital].filter(Boolean).join(" ")}</h2>
      <p className="mt-0.5 text-sm text-muted tabular-nums">
        {[`วันรับบริการ ${rangeText(data.start, data.end)}`, ...filters, `จัดทำ ${madeText(data.made_at)}`].join(" · ")}
      </p>
    </header>
  );
}
