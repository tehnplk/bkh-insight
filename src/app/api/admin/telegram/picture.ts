import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { slotsNear, thaiIso, timingError, type TelegramLog, type Timing } from "@/app/api/opd/_lib/telegram";
import { addDays, thaiDay } from "@/app/api/opd/wait-moph/schedule/schedule";

// ภาพและ caption สรุปผู้รับบริการรายวัน และรอบส่ง (pure, หน้า import ได้) ; มีได้แค่ยอดรวม ห้ามมีข้อมูลรายคน

export type Day = "today" | "yesterday";
export const DAY_LABEL: Record<Day, string> = { today: "วันนี้", yesterday: "เมื่อวาน" };
export const isDay = (v: unknown): v is Day => v === "today" || v === "yesterday";
/** วันรับบริการของรอบ ; at = เวลาของรอบ ไม่ใช่เวลาที่ส่งจริง (รอบ 23:50 อาจส่งหลังเที่ยงคืน) */
export const dateOf = (day: Day, at: number) => addDays(thaiDay(at), day === "today" ? 0 : -1);

export type Round = { time: string; day: Day };
export const timingOf = (rounds: Round[]): Timing => ({ times: rounds.map((r) => r.time), every: null });
/** null = ใช้ได้ ; เวลาซ้ำกันไม่ได้ เพราะรอบจองด้วยเวลา */
export function roundsError(rounds: unknown): string | null {
  if (!Array.isArray(rounds) || !rounds.every((r) => isDay(r?.day))) return "รอบส่งต้องระบุว่าเป็นภาพของวันนี้หรือเมื่อวาน";
  return timingError(timingOf(rounds));
}
export const sortRounds = (rounds: Round[]): Round[] => rounds.map(({ time, day }) => ({ time, day })).sort((a, b) => a.time.localeCompare(b.time));
/** รอบของเวลา at (epoch ms) */
export const roundAt = (rounds: Round[], at: number) => rounds.find((r) => r.time === thaiIso(at).slice(11, 16))!;
export function nextRound(rounds: Round[], now: number): { at: string; day: Day } {
  const at = slotsNear(timingOf(rounds), now).find((x) => x > now)!;
  return { at: thaiIso(at).slice(0, 16).replace("T", " "), day: roundAt(rounds, at).day };
}

const COUNTS = ["total", "er", "t1", "t2", "t3", "t4", "t5", "er_nolevel", "admitted", "refer", "acc", "road", "ip_ward", "ip_home"] as const;
export type Counts = Record<(typeof COUNTS)[number], number>;
/** SUM ของ MySQL มาเป็นข้อความ ; ไม่ใช่ตัวเลข = throw ห้ามส่งยอดที่ไม่จริง */
export function toCounts(row: Record<string, unknown>): Counts {
  const pairs = COUNTS.map((k) => [k, Number(row[k] ?? NaN)] as const);
  const bad = pairs.find(([, n]) => !Number.isInteger(n) || n < 0);
  if (bad) throw new Error(`HOSxP คืนยอด ${bad[0]} ไม่ถูกต้อง`);
  return Object.fromEntries(pairs) as Counts;
}

export type Board = {
  counts: Counts;
  hosname: string;
  /** วันรับบริการ */
  date: string;
  /** เวลาที่อ่าน HOSxP (epoch ms) */
  now: number;
};

/** "31 ธ.ค." */
export const dayMonth = (iso: string) => formatThaiDate(iso).slice(0, -5);
/** ชื่อเรื่องตามวันที่เทียบกับเวลาที่อ่าน: รอบ "วันนี้" ที่ส่งหลังเที่ยงคืนเป็นสรุปของเมื่อวานจริง */
function headOf({ date, now }: Board) {
  const today = thaiDay(now);
  const time = thaiIso(now).slice(11, 16);
  const title = date === today ? "ผู้รับบริการวันนี้" : date === addDays(today, -1) ? "สรุปผู้รับบริการเมื่อวาน" : "สรุปผู้รับบริการ";
  return {
    title,
    when: `${formatThaiDate(date)} ${date === today ? `${time} น.` : "ทั้งวัน"}`,
    // ผู้ป่วยในเป็นยอด ณ เวลาที่อ่านเสมอ ภาพของวันอื่นจึงต้องบอกวันที่ด้วย
    ward: `ณ ${date === today ? "" : `${dayMonth(today)} `}${time} น.`,
  };
}

/** ชื่อและสีของระดับคัดแยก (ผู้ใช้กำหนด) ; dark = ตัวอักษรเข้ม เพราะตัวขาวบนส้มและเหลืองอ่านยาก */
const LEVELS = [
  { key: "t1", name: "Resuscitation", note: "ต้องช่วยชีวิตทันที", color: "#e02127" },
  { key: "t2", name: "Emergency", note: "เสี่ยงทรุดลงอย่างรวดเร็ว", color: "#f47b20", dark: true },
  { key: "t3", name: "Urgent", note: "ใช้ทรัพยากรหลายอย่าง", color: "#f7c325", dark: true },
  { key: "t4", name: "Semi-Urgent", note: "ใช้ทรัพยากร 1 อย่าง", color: "#2e8b3d" },
  { key: "t5", name: "Non-Urgent", note: "ใช้ทรัพยากรน้อยหรือไม่ใช้เลย", color: "#1769c2" },
] as const;

const REFER_NOTE = "รวม OPD และผู้ป่วยใน";

/** ข้อความใต้ภาพ (ไม่ใช้ parse_mode) ; ชื่อโรงพยาบาลเป็นส่วนเดียวที่ความยาวไม่คงที่ จึงไม่ถึง 1,024 ตัวอักษรที่ Telegram รับ */
export function captionOf(b: Board): string {
  const { title, when, ward } = headOf(b);
  const c = b.counts;
  return [
    title,
    `${b.hosname.slice(0, 100)} · ${when}`,
    "",
    `ผู้ป่วยนอก ${formatCount(c.total)}`,
    `ห้องฉุกเฉิน ${formatCount(c.er)}`,
    `ผู้ป่วยใน ${ward} ${formatCount(c.ip_ward)} (Home ward อีก ${formatCount(c.ip_home)})`,
    `รับไว้รักษา ${formatCount(c.admitted)}`,
    `ใบส่งต่อ ${formatCount(c.refer)} (${REFER_NOTE})`,
    "",
    `อุบัติเหตุที่ ER ${formatCount(c.acc)}`,
    `จราจร ${formatCount(c.road)}`,
    `อื่นๆ ${formatCount(c.acc - c.road)}`,
    "",
    "ผู้ป่วย ER ตามระดับคัดแยก",
    ...LEVELS.map((l, i) => `${i + 1} ${l.name} ${formatCount(c[l.key])}`),
    `ยังไม่ลงระดับ ${formatCount(c.er_nolevel)} ราย`,
  ].join("\n");
}

export const WIDTH = 1080;
export const HEIGHT = 1642;
export const SUB = "#475569";

// อักขระควบคุมใช้ใน XML ไม่ได้แม้ escape แล้ว
const esc = (s: string) => s.replace(/[\0-\x1f]/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
type TextStyle = { fill?: string; bold?: boolean; anchor?: "middle" | "end" };
export const text = (x: number, y: number, size: number, s: string, { fill = "#0f172a", bold, anchor }: TextStyle = {}) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}"${bold ? ' font-weight="700"' : ""}${anchor ? ` text-anchor="${anchor}"` : ""}>${esc(s)}</text>`;
const heading = (y: number, s: string) => text(40, y, 38, s, { bold: true });

type Card = { x: number; w: number; label: string; n: number; notes?: string[]; fill?: string };
export const cards = (y: number, h: number, stroke: string, list: Card[]) =>
  list.map(({ x, w, label, n, notes = [], fill }) =>
    [
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="#ffffff" ${stroke}/>`,
      text(x + 28, y + 52, 30, label, { fill: "#334155" }),
      text(x + 28, y + 130, 80, formatCount(n), { bold: true, fill }), // 5 หลัก "99,999" กว้าง 246 ในการ์ดที่แคบสุดที่มีที่ 264
      ...notes.map((s, i) => text(x + 28, y + 168 + i * 32, 24, s, { fill: SUB })),
    ].join(""),
  );
export const thirds = [40, 380, 720];
export const LINE = 'stroke="#d8dee8" stroke-width="2"';
/** ม่วง: ไม่ซ้ำกับสีของระดับคัดแยก */
const ACCIDENT = 'stroke="#7c3aed" stroke-width="4"';

/** ฟอนต์ Sarabun อยู่ใน scripts/telegram-dashboard */
export function svgOf(b: Board): string {
  const { title, when, ward } = headOf(b);
  const c = b.counts;
  const third = (i: number, label: string, n: number, notes?: string[]): Card => ({ x: thirds[i], w: 320, label, n, notes });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" font-family="Sarabun">`,
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="#edf1f6"/>`,
    text(40, 86, 52, title, { bold: true }),
    text(40, 138, 32, `${b.hosname.slice(0, 40)} · ${when}`, { fill: SUB }),
    ...cards(172, 222, LINE, [third(0, "ผู้ป่วยนอก", c.total), third(1, "ห้องฉุกเฉิน", c.er), third(2, "ผู้ป่วยใน", c.ip_ward, [ward, `Home ward อีก ${formatCount(c.ip_home)}`])]),
    ...cards(414, 190, LINE, [{ x: 40, w: 490, label: "รับไว้รักษา", n: c.admitted }, { x: 550, w: 490, label: "ใบส่งต่อ", n: c.refer, notes: [REFER_NOTE] }]),
    heading(672, "อุบัติเหตุที่ ER"),
    ...cards(698, 160, ACCIDENT, [third(0, "ทั้งหมด", c.acc), third(1, "จราจร", c.road), third(2, "อื่นๆ", c.acc - c.road)]),
    heading(926, "ผู้ป่วย ER ตามระดับคัดแยก"),
    ...LEVELS.map((l, i) => {
      const y = 954 + i * 122;
      const fill = "dark" in l ? "#1f1400" : "#ffffff";
      return [
        `<rect x="40" y="${y}" width="1000" height="108" rx="20" fill="${l.color}"/>`,
        text(91, y + 73, 56, String(i + 1), { fill, bold: true, anchor: "middle" }),
        text(150, y + 48, 34, l.name, { fill, bold: true }),
        text(150, y + 88, 28, l.note, { fill }),
        text(1004, y + 79, 72, formatCount(c[l.key]), { fill, bold: true, anchor: "end" }),
      ].join("");
    }),
    text(40, 1606, 28, `ยังไม่ลงระดับ ${formatCount(c.er_nolevel)} ราย`, { fill: SUB }),
    "</svg>",
  ].join("\n");
}

/* ---------- API ---------- */

export type Settings = {
  enabled: boolean;
  rounds: Round[];
  /** แนบภาพอุบัติเหตุช่วงปีใหม่ (ส่งเฉพาะในช่วงที่ตั้งไว้ที่ /opd/accident) */
  accident: boolean;
  /** ใช้ตรวจว่ามีคนแก้ก่อน */
  updated_at: string;
};
export type DashboardResponse = {
  /** null = อ่านไม่ได้ (เหตุอยู่ใน error) */
  settings: Settings | null;
  error: string | null;
  /** null = ปิดอยู่ */
  next: { at: string; day: Day } | null;
  /** ใหม่สุดก่อน */
  logs: TelegramLog[];
  /** เหตุที่ส่งไม่ได้เพราะ env (null = พร้อม) */
  target_error: string | null;
};
