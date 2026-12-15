// pure ไม่มี import จึงรันทดสอบด้วย node ได้ตรง (adjust.test.mjs)

const cents = (v: string | number) => Math.round(Number(v) * 100);

/** คำขอลดหนี้ที่จะทำให้คงเหลือติดลบ (เพิ่มหนี้ หรือยอดติดลบอยู่แล้วแต่ขอเพิ่มกลับ ไม่ถือว่าเกิน) */
export const overReduces = (balance: string | number, amount: string | number) => cents(amount) < 0 && cents(balance) + cents(amount) < 0;

/** อนุมัติหลายรายการได้ครั้งละไม่เกินนี้ (ใบค้างหลัง admit ราว 140 รายต่อเดือน) */
export const MAX_DECIDE_IDS = 200;

/** adjust = ปรับหนี้ (ar_ledger kind adjust คู่รายได้) ; diff = ปิดเป็นส่วนต่างได้รับต่ำกว่า (ar_ledger kind diff) ลดหนี้เท่านั้น */
export type AdjustKind = "adjust" | "diff";
export const KIND_LABEL: Record<AdjustKind, string> = { adjust: "ปรับหนี้", diff: "ปิดเป็นส่วนต่างได้รับต่ำกว่า" };
/** ชนิดจาก body: ไม่ส่ง = adjust (แท็บเก่า) ; ค่าอื่น = null */
export const parseKind = (v: unknown): AdjustKind | null => (v === undefined || v === "adjust" ? "adjust" : v === "diff" ? "diff" : null);

/**
 * เหตุที่ปิดหนี้เป็นส่วนต่างไม่ได้ (null = ได้) ; diffCode = บัญชีคู่ที่สมุดรายวันจะลง (journalLines: diff_under_code หรือบัญชีปีงบก่อน)
 * บัญชีตัดเหมาจ่าย (clear_code) ปิดส่วนต่างด้วยรอบตัดเหมาจ่าย ไม่ใช่คำขอ
 */
export function diffError(account: string | null, clearCode: string | null, diffCode: string | null): string | null {
  if (!account) return "หนี้นี้ยังไม่ระบุบัญชี";
  if (clearCode) return `บัญชี ${account} ตัดด้วยเหมาจ่ายสิ้นเดือน ปิดส่วนต่างที่หน้าตัดหนี้เหมาจ่าย`;
  if (!diffCode) return `บัญชี ${account} ยังไม่กำหนดบัญชีส่วนต่าง (ได้รับต่ำกว่า) ให้ผู้ดูแลระบบตั้งที่ บัญชีลูกหนี้ตามสิทธิ`;
  return null;
}
