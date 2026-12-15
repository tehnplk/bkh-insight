/** คำค้นที่เป็นเลขบัตรประชาชน 13 หลัก (ตัดขีดและช่องว่างแล้ว) คืนตัวเลข 13 หลัก ไม่ใช่ = null (ไม่ตรวจหลักตรวจสอบ เพราะ HOSxP มีเลขที่หลักตรวจสอบผิดได้) */
export function cidQuery(q: string): string | null {
  const s = q.replace(/[\s-]/g, "");
  return /^\d{13}$/.test(s) ? s : null;
}
