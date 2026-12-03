// รับเงินที่ไม่ได้มาจาก STM (บันทึกจาก modal รายละเอียดใน /fund/ar-ledger) แบบ pure ทดสอบด้วย node ได้ตรง (receipt.test.mjs) ยอดเป็นสตางค์

/** รับหลายรายต่อใบเสร็จได้ไม่เกินเท่านี้ต่อครั้ง (ลงใน transaction เดียวใต้ lock ar_ledger) */
export const MAX_RECEIPT_ITEMS = 200;

/**
 * แถวที่จะลง (สตางค์, ติดลบ = ลดหนี้): settle = ยอดที่รับ, diff = ส่วนที่เหลือเมื่อติ๊กปิดส่วนต่าง (0 = ไม่ลง)
 * รับได้ไม่เกินคงเหลือ (ไม่มีกรณีรับเกิน) ; คงเหลือ ≤ 0 = ไม่มีหนี้ให้รับ
 */
export function planReceipt(balance: number, amount: number, close: boolean): { settle: number; diff: number } | { error: string } {
  if (balance <= 0) return { error: "หนี้นี้ไม่มีคงเหลือแล้ว" };
  if (amount <= 0) return { error: "จำนวนเงินต้องมากกว่า 0" };
  if (amount > balance) return { error: `รับได้ไม่เกินคงเหลือ ${(balance / 100).toFixed(2)} บาท` };
  return { settle: -amount, diff: close && balance > amount ? amount - balance : 0 };
}

/** หนี้หนึ่งรายในใบเสร็จ: amount เป็นบาท */
export type ReceiptItem = { patient_type: "OP" | "IP"; ref: string; amount: number; close: boolean };

/**
 * ตรวจ items ของ POST (ขอบเขตความเชื่อถือ): 1..MAX_RECEIPT_ITEMS ราย, หนี้ไม่ซ้ำ, ref เป็นตัวเลข (OP = เลขที่ลูกหนี้, IP = AN ไม่ใช่หนี้ย่อย :CR/:LENS)
 * ยอด > 0 ทศนิยมไม่เกิน 2 ตำแหน่ง ; ข้อความ error ขึ้นต้นด้วยหนี้ที่ผิดเมื่อมีหลายราย
 */
export function parseReceiptItems(raw: unknown): ReceiptItem[] | { error: string } {
  if (!Array.isArray(raw) || !raw.length) return { error: "เลือกหนี้อย่างน้อย 1 ราย (โหลดหน้าใหม่ถ้าเปิดหน้าไว้นาน)" };
  if (raw.length > MAX_RECEIPT_ITEMS) return { error: `รับเงินได้ครั้งละไม่เกิน ${MAX_RECEIPT_ITEMS} ราย` };
  const out: ReceiptItem[] = [];
  const seen = new Set<string>();
  for (const b of raw) {
    const ref = typeof b?.ref === "string" ? b.ref.trim() : "";
    const at = raw.length > 1 && ref ? `${b?.patient_type} ${ref}: ` : "";
    if (b?.patient_type !== "OP" && b?.patient_type !== "IP") return { error: `${at}patient_type ต้องเป็น OP หรือ IP` };
    if (!/^\d{1,15}$/.test(ref)) return { error: `${at}เลขอ้างอิงต้องเป็นตัวเลข (OP = เลขที่ลูกหนี้, IP = AN)` };
    const amount = Number(b.amount);
    // เทียบแบบเผื่อ float: 1.15 * 100 = 114.99999999999999
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e10 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6)
      return { error: `${at}จำนวนเงินต้องมากกว่า 0 และมีทศนิยมไม่เกิน 2 ตำแหน่ง` };
    if (typeof b.close !== "boolean") return { error: `${at}close ต้องเป็น true/false` };
    const key = `${b.patient_type}|${ref}`;
    if (seen.has(key)) return { error: `${at}เลือกหนี้นี้ซ้ำ` };
    seen.add(key);
    out.push({ patient_type: b.patient_type, ref, amount, close: b.close });
  }
  return out;
}
