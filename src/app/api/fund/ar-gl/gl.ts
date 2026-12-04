// ส่งออกสมุดขาย (ตั้งหนี้ OP/IP) และสมุดทั่วไปสิ้นเดือน (ตัดเหมาจ่าย, ตัดด้วยเงินรับล่วงหน้าต่างด้าว) เข้าโปรแกรม GL ผ่านตาราง TB1 (skill gl-hos)
//   แบบ pure ทดสอบด้วย node ได้ตรง (gl.test.mjs) ; สมุดเงินรับอยู่ที่ receipt.ts (รวมไฟล์ปิดส่วนต่างของ STM/REP) แถวที่ GL_BOOKS เลือกจึงไม่ซ้ำกับสมุดเงินรับ
//   ใบละวัน (entry_date) จาก journalLines() ของแถวที่สมุดนั้นเลือก (ห้ามเขียนกติกา Dr/Cr ซ้ำ) รวมเป็นยอดสุทธิต่อบัญชี
//   หนึ่งบรรทัดต่อบัญชี ยอดสุทธิบวก = Dr ลบ = Cr (TB1/DataTbl1 validation >= 0) ไม่มีบรรทัด 0
//   เรียงแบบใบของการเงิน: ลูกหนี้ (11…) Dr → บรรทัด Cr (รายได้) → Dr ที่เหลือ (ส่วนต่าง) แต่ละกลุ่มตามรหัส
import { journalLines, type JournalGroup } from "../ar-journal/journal";
import { ACCOUNT_RE } from "../ar-transfer/transfer";
import { fiscalYearOf } from "../uc-dashboard/dashboard";

/**
 * การเงินเริ่มใช้ไฟล์ GL จากระบบทุกสมุดตั้งแต่วันนี้ (ปีงบ 2570, การเงินตอบ 3 ธ.ค. 2569) ; ก่อนหน้านี้ GL ลงด้วยวิธีเดิมครบแล้ว
 * (อยู่ไฟล์นี้เพราะหน้าเว็บใช้ด้วย ส่วน receipt.ts ใช้ฝั่ง server เท่านั้น)
 */
export const GL_START = "2026-10-01";
export const GL_RECEIPT_START = GL_START;
/** บัญชีที่เงินโอนของ สปสช. (UC และ อปท.) เข้า */
export const GL_BANK = "1101030102.10105";
export const GL_SALES_NOTE = "บันทึกบัญชีลูกหนี้ค่ารักษาพยาบาลประจำวัน";
export const GL_GENERAL_NOTE = "ปรับปรุงบัญชีลูกหนี้ตามนโยบายบัญชีสิ้นเดือน";
const SALES_KINDS = new Set(["set", "adjust", "cancel", "reverse", "diff"]);
/**
 * source ของหนี้ที่ลงสมุดขายต่อฝั่ง (IP รวมหนี้ย่อย :CR/:LENS เพราะ source ipt เดียวกัน) ; หนี้ชนิดใหม่ (เช่น ลูกหนี้ค้างชำระ) เพิ่ม source ที่นี่
 * สมุดขายเลือกเฉพาะ SALES_KINDS จึงไม่มี settle (รับชำระค้างชำระการเงินลงจากสมุดเงินสดของห้องเก็บเงินเอง ห้ามส่งออก)
 */
const SALES_SOURCES: Record<"OP" | "IP", string[]> = { OP: ["rcpt_debt"], IP: ["ipt"] };
const sales = (side: "OP" | "IP") => (r: GlRow) => r.patient_type === side && SALES_SOURCES[side].includes(r.source ?? "") && SALES_KINDS.has(r.kind);

export type GlBook = "op" | "ip" | "general";
/**
 * สมุดที่ส่งออกได้: แถว ar_ledger ที่เลือก, เลขสมุดใน GL (BookTbl) และคำอธิบายหัวใบให้การเงินคีย์
 * สมุดทั่วไป = ตัดเหมาจ่าย (capitation) และตัดด้วยเงินรับล่วงหน้าต่างด้าว (fwf) ลงวันสิ้นเดือนของชุด ; settle/diff ของ stm/manual ไม่อยู่ (สมุดเงินรับ)
 */
export const GL_BOOKS: Record<GlBook, { label: string; book: string; note: string; file: string; pick: (r: GlRow) => boolean }> = {
  op: { label: "สมุดขาย OP", book: "3 ขาย", note: GL_SALES_NOTE, file: "gl-sales-op", pick: sales("OP") },
  ip: { label: "สมุดขาย IP", book: "3 ขาย", note: GL_SALES_NOTE, file: "gl-sales-ip", pick: sales("IP") },
  general: {
    label: "สมุดทั่วไป", book: "5 ทั่วไป", note: GL_GENERAL_NOTE, file: "gl-general",
    pick: (r) => (r.source === "capitation" || r.source === "fwf") && (r.kind === "settle" || r.kind === "diff"),
  },
};

// รหัส Manual "ภายในกรมเดียวกัน" ที่การเงินใช้แทนรหัสหลัก: ไฟล์ GL_HOS_70 (ปีงบ 2570) ลง UC OP นอก CUP ในจังหวัด สธ. ที่ .20301
// ส่วนไฟล์ปีงบ 2569 สมุดขายยังลง .203 (skill gl-hos ข้อ 3 และ references/schema.md) จึงแปลงตั้งแต่ปีงบ 2570
const MANUAL_FROM_FY = 2570;
const MANUAL_CODES: Record<string, string> = {
  "1102050101.203": "1102050101.20301",
  "4301020105.203": "4301020105.20301",
};
export const glCode = (code: string, date: string) => (fiscalYearOf(date) >= MANUAL_FROM_FY ? (MANUAL_CODES[code] ?? code) : code);

/** prior_ref = หนี้ที่วันบริการ/จำหน่าย (ref_date) ก่อน GL_START: GL ตั้งหนี้นี้ด้วยวิธีเดิม จึงไม่อยู่ในไฟล์ ให้การเงินตรวจจาก summary */
export type GlRow = JournalGroup & { entry_date: string; patient_type: string; prior_ref?: boolean };
export type GlLine = { code: string; name: string; dr: number; cr: number };
/** error = ใบนั้นนำเข้าไม่ได้ (ไม่สร้างไฟล์) */
export type GlVoucher = { date: string; lines: GlLine[]; dr: number; cr: number; error: string | null };
/** prior = ยอดสุทธิต่อบัญชีของแถว prior_ref ของวันนั้น (ไม่อยู่ในไฟล์) */
export type GlBookVoucher = GlVoucher & { prior: GlVoucher | null };

const baht = (cents: number) => cents / 100;

/** ใบสำคัญหนึ่งใบจากแถว ar_ledger (ยอดรวมตาม SQL ของ route) ของวันเดียว */
export function glVoucher(date: string, groups: JournalGroup[]): GlVoucher {
  const net = new Map<string, { code: string | null; name: string; cents: number }>();
  const add = (code: string | null, name: string, cents: number) => {
    const c = code && glCode(code, date);
    const key = c ?? `\0${name}`;
    const acc = net.get(key) ?? { code: c, name, cents: 0 };
    acc.cents += cents;
    net.set(key, acc);
  };
  for (const l of journalLines(groups)) {
    const cents = Math.round(l.amount * 100);
    add(l.dr_code, l.dr_name, cents);
    add(l.cr_code, l.cr_name, -cents);
  }
  const accounts = [...net.values()].filter((a) => a.cents !== 0);
  const unknown = accounts.filter((a) => !a.code || !ACCOUNT_RE.test(a.code));
  const group = (a: { code: string; cents: number }) => (a.cents > 0 ? (a.code.startsWith("11") ? 0 : 2) : 1);
  const known = accounts.filter((a): a is { code: string; name: string; cents: number } => !unknown.includes(a));
  known.sort((a, b) => group(a) - group(b) || a.code.localeCompare(b.code));
  const lines = known.map((a) => ({ code: a.code, name: a.name, dr: a.cents > 0 ? baht(a.cents) : 0, cr: a.cents < 0 ? baht(-a.cents) : 0 }));
  const dr = known.reduce((s, a) => s + Math.max(a.cents, 0), 0);
  const cr = known.reduce((s, a) => s + Math.max(-a.cents, 0), 0);
  const fmt = (c: number) => (c / 100).toFixed(2);
  const error = unknown.length
    ? `ยังไม่กำหนดบัญชีหรือรหัสผิดรูปแบบ: ${unknown.map((a) => `${a.code ?? a.name} ${fmt(a.cents)}`).join(", ")} (กำหนดที่ /admin/ar-accounts)`
    : dr !== cr ? `Dr รวม ${fmt(dr)} ไม่เท่ากับ Cr รวม ${fmt(cr)}`
    : !lines.length ? "ยอดสุทธิทุกบัญชีเป็น 0" : null;
  return { date, lines, dr: baht(dr), cr: baht(cr), error };
}

/** ใบละ entry_date เรียงตามวัน ของแถวที่สมุดเลือก ; แถว prior_ref แยกไว้ใน prior (วันที่มีแต่แถวนี้ก็มีใบ แต่ใช้ไม่ได้) */
export function glBook(rows: GlRow[], book: GlBook): GlBookVoucher[] {
  const byDate = new Map<string, { cur: GlRow[]; prior: GlRow[] }>();
  for (const r of rows) {
    if (!GL_BOOKS[book].pick(r)) continue;
    const d = byDate.get(r.entry_date) ?? { cur: [], prior: [] };
    (r.prior_ref ? d.prior : d.cur).push(r);
    byDate.set(r.entry_date, d);
  }
  return [...byDate.keys()].sort().map((date) => {
    const { cur, prior } = byDate.get(date)!;
    const v = glVoucher(date, cur);
    return { ...v, error: cur.length ? v.error : "มีแต่รายการของหนี้ก่อน 1 ต.ค. 2569", prior: prior.length ? glVoucher(date, prior) : null };
  });
}
