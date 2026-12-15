// สถานะปัจจุบันของหนี้ (patient_type, ref) ของแถวสมุด คิดจากทุกแถวของหนี้ ไม่ขึ้นกับเดือนที่เลือก
// pure (ไม่ import db) หน้าเว็บจึง import ป้ายได้ ; สูตรอยู่ใน DEBT_STATUS_SQL ที่เดียว ใช้ทั้ง grid ตัวกรอง และ Excel

export type DebtStatus = "open" | "partial" | "closed" | "zero" | "negative";
export const DEBT_STATUS_LABEL: Record<DebtStatus, string> = {
  open: "ค้างชำระ",
  partial: "รับบางส่วน",
  closed: "ตัดครบ",
  zero: "ยอดเป็น 0",
  negative: "ติดลบ",
};

// คงเหลือทางบัญชี = ทุก source ของ (patient_type, ref) (เหมือน BALANCE_SQL ของ ar-adjust) ใช้ ar_ledger_debt_idx ;
// มีการรับ/ปิด = settle ของ source ใดก็ได้ หรือ diff ที่ไม่ใช่ source ของหนี้ (diff ของ rcpt_debt/ipt/arrears = เพดาน/สัดส่วน)
// ar_ledger ต้องไม่มี alias ใน FROM เพราะ WHERE/FILTER_DEFS ของ route อ้างคอลัมน์ตรงๆ
export const DEBT_JOIN = `LEFT JOIN LATERAL (SELECT SUM(x.amount) AS debt_balance,
  bool_or(x.kind = 'settle' OR (x.kind = 'diff' AND x.source IN ('stm', 'manual', 'fwf', 'capitation'))) AS debt_paid
  FROM ar_ledger x WHERE x.patient_type = ar_ledger.patient_type AND x.ref = ar_ledger.ref) d ON true`;
export const DEBT_STATUS_SQL = `CASE WHEN d.debt_balance < 0 THEN 'negative'
  WHEN d.debt_balance > 0 THEN CASE WHEN d.debt_paid THEN 'partial' ELSE 'open' END
  WHEN d.debt_paid THEN 'closed' ELSE 'zero' END`;
