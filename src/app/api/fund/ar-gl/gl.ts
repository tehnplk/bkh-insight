// ส่งออกสมุดขาย (ตั้งหนี้ OP+IP) และสมุดทั่วไป (ตัดเหมาจ่าย, ตัดด้วยเงินรับล่วงหน้าต่างด้าว, ปรับปรุงหนี้ด้วยมือ, โอนคงเหลือบัตรต่างด้าวไปเงินบำรุง) เข้าโปรแกรม GL ผ่านตาราง TB1 (skill gl-hos)
//   แบบ pure ทดสอบด้วย node ได้ตรง (gl.test.mjs) ; สมุดเงินรับอยู่ที่ receipt.ts (รวมไฟล์ปิดส่วนต่างของ STM/REP และรับเงินที่บันทึกเอง) แถวที่ GL_BOOKS เลือกจึงไม่ซ้ำกับสมุดเงินรับ
//   ใบละวัน (entry_date) จาก journalLines() ของแถวที่สมุดนั้นเลือก (ห้ามเขียนกติกา Dr/Cr ซ้ำ) รวมเป็นยอดสุทธิต่อบัญชีภายในช่วง (block)
//   หนึ่งบรรทัดต่อบัญชีต่อช่วง ยอดสุทธิบวก = Dr ลบ = Cr (TB1/DataTbl1 validation >= 0) ไม่มีบรรทัด 0
//   เรียงแบบใบของการเงิน: ลูกหนี้ (11…) Dr → บรรทัด Cr (รายได้) → Dr ที่เหลือ (ส่วนต่าง) แต่ละกลุ่มตามรหัส
//   สมุดขาย OP กับ IP อยู่ไฟล์เดียวกัน (การเงินตอบ 4 ธ.ค. 2569 ข้อ 3) เป็นสองช่วงต่อกัน OP ก่อน ไม่หักกลบข้ามฝั่ง บัญชีที่ใช้ทั้งสองฝั่งจึงมีสองบรรทัด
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
export const GL_ARREARS_NOTE = "กลับรายการรายได้ค่ารักษาชำระเงินที่รับชำระจากลูกหนี้ค้างชำระ";
/** บัญชีทำใบนี้เองจากรายงานลูกหนี้ค้างชำระอยู่ก่อนมีไฟล์นี้ ระบบไม่เห็น GL จึงกันเองไม่ได้ */
export const GL_ARREARS_WARN = "ถ้าบัญชีกลับรายการค้างชำระของเดือนนี้เองจากรายงานลูกหนี้ค้างชำระแล้ว ห้ามนำเข้าไฟล์กลับรายการค้างชำระซ้ำ";
const SALES_KINDS = new Set(["set", "adjust", "cancel", "reverse", "diff"]);
/**
 * source ของหนี้ที่ลงสมุดขาย (IP รวมหนี้ย่อย :CR/:LENS เพราะ source ipt เดียวกัน) ; arrears = ค้างชำระของผู้ป่วย .106/.107 (การเงินตอบ 4 ธ.ค. 2569 ข้อ 1)
 * สมุดขายเลือกเฉพาะ SALES_KINDS จึงไม่มี settle (รับชำระค้างชำระการเงินลงจากสมุดเงินสดของห้องเก็บเงินเอง ห้ามส่งออกบรรทัดเงินสด ดูสมุด arrears)
 */
const SALES_SOURCES = ["rcpt_debt", "ipt", "arrears"];
const sales = (side: "OP" | "IP") => (r: GlRow) => r.patient_type === side && SALES_SOURCES.includes(r.source ?? "") && SALES_KINDS.has(r.kind);

const monthEnd = (d: string) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).toISOString().slice(0, 10);

/** ชื่อสมุดเป็น kind ของ gl_receipt_export ด้วย (key = วันที่ของใบ) */
export type GlBook = "sales" | "general" | "arrears";
/**
 * สมุดที่ส่งออกได้: ช่วงของใบ (แถว ar_ledger ที่แต่ละช่วงเลือก เรียงตามลำดับในไฟล์), เลขสมุดใน GL (BookTbl) และคำอธิบายหัวใบให้การเงินคีย์
 * กลับรายการค้างชำระ = รับชำระจากใบเสร็จ HOSxP (source arrears ทั้งค้างชำระของผู้ป่วยและเรียกเก็บหน่วยงาน สุทธิใบที่ยกเลิก) ใบเดียวต่อเดือน: วันออกใบเสร็จห้องเก็บเงินลง
 *   Dr เงินสด / Cr รายได้ แล้ว สิ้นเดือนจึงลง Dr รายได้ / Cr ลูกหนี้ (การเงิน 24 ธ.ค. 2569) ไม่มีบรรทัดเงินสด ; แยกจากสมุดทั่วไปเพราะใบวันสิ้นเดือนของสมุดนั้นอาจนำเข้าแล้ว
 * สมุดทั่วไป = ตัดเหมาจ่าย (capitation) และตัดด้วยเงินรับล่วงหน้าต่างด้าว (fwf) ลงวันสิ้นเดือนของชุด, ปรับปรุงหนี้ด้วยมือ (manual ที่ไม่ใช่ settle/diff
 *   จากคำขอปรับปรุงที่อนุมัติ, การเงินตอบ 4 ธ.ค. 2569 ข้อ 2) และโอนคงเหลือบัตรต่างด้าวที่หมดอายุ (kind release ข้อ 5) ; settle/diff ของ stm/manual อยู่สมุดเงินรับ
 */
export const GL_BOOKS: Record<GlBook, { label: string; book: string; note: string; file: string; blocks: ((r: GlRow) => boolean)[]; post?: (r: GlRow) => GlRow }> = {
  sales: { label: "สมุดขาย", book: "3 ขาย", note: GL_SALES_NOTE, file: "gl-sales", blocks: [sales("OP"), sales("IP")] },
  general: {
    label: "สมุดทั่วไป", book: "5 ทั่วไป", note: GL_GENERAL_NOTE, file: "gl-general",
    blocks: [(r) =>
      ((r.source === "capitation" || r.source === "fwf") && (r.kind === "settle" || r.kind === "diff"))
      || (r.source === "manual" && r.kind !== "settle" && r.kind !== "diff")
      || r.kind === "release"],
  },
  arrears: {
    label: "กลับรายการค้างชำระ", book: "5 ทั่วไป", note: GL_ARREARS_NOTE, file: "gl-arrears",
    blocks: [(r) => r.source === "arrears" && r.kind === "settle"],
    // adjust ติดลบ = Dr รายได้ / Cr ลูกหนี้ ; ไม่แยกหนี้ก่อน GL_START เพราะรายได้ที่กลับลงไว้ในเดือนที่ออกใบเสร็จ
    post: (r) => ({ ...r, kind: "adjust", entry_date: monthEnd(r.entry_date), prior_ref: false }),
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

/**
 * ใบสำคัญหนึ่งใบจากแถว ar_ledger (ยอดรวมตาม SQL ของ route) ของวันเดียว ; แต่ละ block หักกลบต่อบัญชีและเรียงในตัวเอง แล้วต่อกันตามลำดับ
 * (บัญชีเดียวกันในสอง block = สองบรรทัด ซึ่ง TB1 รับได้)
 */
export function glVoucher(date: string, ...blocks: JournalGroup[][]): GlVoucher {
  const fmt = (c: number) => (c / 100).toFixed(2);
  const lines: GlLine[] = [], unknownText: string[] = [];
  let dr = 0, cr = 0;
  for (const groups of blocks) {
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
    unknownText.push(...unknown.map((a) => `${a.code ?? a.name} ${fmt(a.cents)}`));
    const group = (a: { code: string; cents: number }) => (a.cents > 0 ? (a.code.startsWith("11") ? 0 : 2) : 1);
    const known = accounts.filter((a): a is { code: string; name: string; cents: number } => !unknown.includes(a));
    known.sort((a, b) => group(a) - group(b) || a.code.localeCompare(b.code));
    lines.push(...known.map((a) => ({ code: a.code, name: a.name, dr: a.cents > 0 ? baht(a.cents) : 0, cr: a.cents < 0 ? baht(-a.cents) : 0 })));
    dr += known.reduce((s, a) => s + Math.max(a.cents, 0), 0);
    cr += known.reduce((s, a) => s + Math.max(-a.cents, 0), 0);
  }
  const error = unknownText.length
    ? `ยังไม่กำหนดบัญชีหรือรหัสผิดรูปแบบ: ${unknownText.join(", ")} (กำหนดที่ /admin/ar-accounts)`
    : dr !== cr ? `Dr รวม ${fmt(dr)} ไม่เท่ากับ Cr รวม ${fmt(cr)}`
    : !lines.length ? "ยอดสุทธิทุกบัญชีเป็น 0" : null;
  return { date, lines, dr: baht(dr), cr: baht(cr), error };
}

/** ใบละ entry_date (หลัง post ของสมุด) เรียงตามวัน ของแถวที่สมุดเลือก ; แถว prior_ref แยกไว้ใน prior (วันที่มีแต่แถวนี้ก็มีใบ แต่ใช้ไม่ได้) */
export function glBook(rows: GlRow[], book: GlBook): GlBookVoucher[] {
  const { blocks, post = (r: GlRow) => r } = GL_BOOKS[book];
  const byDate = new Map<string, { cur: GlRow[][]; prior: GlRow[][] }>();
  for (const row of rows) {
    const i = blocks.findIndex((pick) => pick(row));
    if (i < 0) continue;
    const r = post(row);
    const d = byDate.get(r.entry_date) ?? { cur: blocks.map(() => []), prior: blocks.map(() => []) };
    (r.prior_ref ? d.prior : d.cur)[i].push(r);
    byDate.set(r.entry_date, d);
  }
  return [...byDate.keys()].sort().map((date) => {
    const { cur, prior } = byDate.get(date)!;
    const v = glVoucher(date, ...cur);
    return { ...v, error: cur.some((b) => b.length) ? v.error : "มีแต่รายการของหนี้ก่อน 1 ต.ค. 2569", prior: prior.some((b) => b.length) ? glVoucher(date, ...prior) : null };
  });
}
