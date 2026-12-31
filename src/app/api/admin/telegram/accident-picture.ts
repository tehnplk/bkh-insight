import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { thaiIso } from "@/app/api/opd/_lib/telegram";
import { isStale, percent, runText, summarize, type MessageInput } from "@/app/api/opd/accident/telegram/message";
import { cards, dayMonth, LINE, SUB, text, thirds, WIDTH } from "./picture";

// ภาพอุบัติเหตุช่วงปีใหม่ (ภาพที่สอง) ; ยอดมาจาก summarize ตัวเดียวกับข้อความของ /opd/accident ; มีได้แค่ยอดรวม

const RED = "#c81e1e";
const AMBER = "#b45309";
const GREEN = "#15803d";
const BLUE = "#1769c2";
const LABEL = "#334155";

/** ผลส่งให้ สสจ. ล่าสุด ; เขียวเฉพาะรอบอัตโนมัติที่ส่งครบทุกรายและแจ้งยอดสำเร็จ */
export function provinceOf({ schedule: s, runs, now }: Pick<MessageInput, "schedule" | "runs" | "now">): { state: string; color?: string; notes: string[] } {
  const r = runs[0];
  const notes = r
    ? [
        `${r.auto ? "รอบ" : "ส่งเอง"} ${dayMonth(r.started_at)} ${r.started_at.slice(11, 16)} น.`,
        r.total_n === null ? "ไม่ทราบจำนวนที่ต้องส่ง" : `สำเร็จ ${formatCount(r.sent_n)} จาก ${formatCount(r.total_n)} ราย`,
      ]
    : [];
  if (!s.enabled) return s.off_reason ? { state: "ระบบปิดส่งอัตโนมัติ", color: RED, notes } : { state: "ปิดส่งอัตโนมัติอยู่", color: AMBER, notes };
  if (isStale(s, now)) return { state: "ไม่มีรอบส่งเกิน 2 ชั่วโมง", color: RED, notes };
  if (!r) return { state: "ยังไม่มีรอบส่ง", notes };
  if (r.running) return { state: runText(r), notes };
  if (r.status !== "done") return { state: runText(r), color: RED, notes };
  if (r.sent_n !== r.total_n) return { state: runText(r), color: AMBER, notes };
  if (!r.sync_ok) return { state: `ส่งครบ แต่${r.sync_ok === null ? "ยังไม่ได้แจ้งยอด" : "แจ้งยอดไม่สำเร็จ"}`, color: AMBER, notes };
  return { state: runText(r), color: r.auto ? GREEN : undefined, notes };
}

const HEIGHT = 1510;
const box = (x: number, y: number, w: number, h: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="#ffffff" ${LINE}/>`;
const bar = (x: number, y: number, h: number, fill: string) => `<rect x="${x}" y="${y}" width="80" height="${h}" fill="${fill}"/>`;
const MAX_ROWS = 5;
const BASE = 736; // เส้นฐานของแท่ง

export function accidentSvg(input: MessageInput): string {
  const { hosname, range, now, missingV } = input;
  const { all, recent, days, statuses, vehicles, alcohol } = summarize(input);
  const province = provinceOf(input);
  const top = vehicles.length > MAX_ROWS ? [...vehicles.slice(0, MAX_ROWS - 1), { name: "ประเภทอื่น", n: vehicles.slice(MAX_ROWS - 1).reduce((sum, v) => sum + v.n, 0) }] : vehicles;
  const max = Math.max(1, ...days.map((d) => d.total));
  const high = (n: number) => (n ? Math.max(6, (n / max) * 170) : 0);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" font-family="Sarabun">`,
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="#edf1f6"/>`,
    text(40, 86, 52, "อุบัติเหตุทางถนน ช่วงปีใหม่", { bold: true }),
    text(40, 138, 32, `${(hosname ?? "").slice(0, 40)} · ข้อมูล ณ ${formatThaiDate(thaiIso(now))} ${thaiIso(now).slice(11, 16)} น.`, { fill: SUB }),
    text(40, 182, 32, `วันรับบริการ ${formatThaiDate(range.start)} ถึง ${formatThaiDate(range.end)}`, { fill: SUB }),
    ...cards(216, 190, LINE, [
      { x: thirds[0], w: 320, label: "สะสม", n: all.total, notes: [`24 ชม. ล่าสุด ${formatCount(recent.total)} ราย`] },
      { x: thirds[1], w: 320, label: "บาดเจ็บ", n: all.hurt },
      { x: thirds[2], w: 320, label: "เสียชีวิต", n: all.died, notes: ["ที่ผู้ป่วยนอก/ER"], fill: all.died ? RED : undefined },
    ]),

    box(40, 426, 1000, 410),
    text(68, 482, 34, "รายวัน 7 วันล่าสุด (ราย)", { fill: LABEL, bold: true }),
    `<rect x="700" y="458" width="26" height="26" rx="5" fill="${BLUE}"/>`,
    text(736, 482, 28, "บาดเจ็บ", { fill: SUB }),
    `<rect x="870" y="458" width="26" height="26" rx="5" fill="${RED}"/>`,
    text(906, 482, 28, "เสียชีวิต", { fill: SUB }),
    `<rect x="68" y="${BASE}" width="944" height="2" fill="#cbd5e1"/>`,
    ...days.map((d, i) => {
      const x = 68 + (944 / days.length) * (i + 0.5);
      const [hurt, died] = [high(d.hurt), high(d.died)];
      return [
        hurt ? bar(x - 40, BASE - hurt, hurt, BLUE) : "",
        died ? bar(x - 40, BASE - hurt - died - (hurt ? 3 : 0), died, RED) : "",
        text(x, BASE - 16 - hurt - died, 34, formatCount(d.total), { bold: true, anchor: "middle" }),
        text(x, 776, 28, dayMonth(d.date), { fill: SUB, anchor: "middle" }),
        d.died ? text(x, 812, 24, `เสียชีวิต ${formatCount(d.died)}`, { fill: RED, bold: true, anchor: "middle" }) : "", // ไม่ให้สีเป็นข้อมูลเดียว
      ].join("");
    }),

    box(40, 856, 490, 362),
    text(68, 912, 34, "สถานะผู้ป่วย", { fill: LABEL, bold: true }),
    ...statuses.map(({ name, n }, i) =>
      [
        text(68, 968 + i * 54, 32, name, { fill: LABEL }),
        text(382, 968 + i * 54, 34, formatCount(n), { bold: true, anchor: "end", fill: name === "เสียชีวิต" && n ? RED : undefined }),
        text(502, 968 + i * 54, 26, percent(n, all.total), { fill: SUB, anchor: "end" }),
      ].join(""),
    ),
    box(550, 856, 490, 362),
    text(578, 912, 34, "ประเภทยานพาหนะ", { fill: LABEL, bold: true }),
    ...(top.length ? top : [{ name: "ไม่มีราย", n: null }]).map(({ name, n }, i) => text(578, 968 + i * 54, 32, name, { fill: LABEL }) + (n === null ? "" : text(1012, 968 + i * 54, 34, formatCount(n), { bold: true, anchor: "end" }))),

    ...cards(1238, 190, LINE, [{ x: 40, w: 490, label: "ดื่มแอลกอฮอล์", n: alcohol, notes: ["เฉพาะที่บันทึกว่าดื่ม"] }]),
    box(550, 1238, 490, 190),
    text(578, 1290, 30, "ส่งข้อมูลให้ สสจ.", { fill: LABEL }),
    text(578, 1334, 28, province.state, { bold: true, fill: province.color }),
    ...province.notes.map((s, i) => text(578, 1372 + i * 32, 24, s, { fill: SUB })),

    text(40, 1474, 28, `นับเฉพาะรายที่ลงรหัสอุบัติเหตุจราจร (V) แล้ว · ยังไม่มีรหัส V: ${missingV === null ? "ตรวจไม่สำเร็จ" : `${formatCount(missingV)} ราย`}`, { fill: SUB }),
    "</svg>",
  ].join("\n");
}
