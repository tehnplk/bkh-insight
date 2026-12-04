// ประวัติส่งออกสมุดขาย/สมุดทั่วไป กันนำเข้า GL ซ้ำ (การเงินตอบ 4 ธ.ค. 2569 ข้อ 4) แบบ pure (test: gl.test.mjs) ใช้ฝั่ง server เท่านั้นเพราะ history.ts มี node:crypto
//   ใช้ตาราง gl_receipt_export เดียวกับสมุดเงินรับ: kind = ชื่อสมุด (GlBook), key = วันที่ของใบ ; กติกาเดียวกับใบเสร็จ
//   ยอดเดิมโหลดซ้ำได้จนยืนยันนำเข้า, ยืนยันแล้วไม่มีไฟล์, ยอดเปลี่ยน = ไม่ปล่อยพร้อมเหตุผล (ยกเลิกประวัติแล้วส่งออกใหม่ หรือทำใบปรับใน GL)
import { GL_BOOKS, type GlBook, type GlBookVoucher } from "./gl";
import { changeReason, exportState, glHash, type GlExport, type GlState } from "./receipt/history";

/** ใบของสมุดพร้อมสถานะเทียบประวัติ ; reasons = เหตุที่ไม่ปล่อย (หรือที่ตรวจพบหลังนำเข้า) ; file มีเฉพาะ state new/again */
export type GlBookExport = GlBookVoucher & { file: string; hash: string; prev: GlExport | null; state: GlState; reasons: string[] };

export function bookExports(book: GlBook, vouchers: GlBookVoucher[], history: GlExport[]): GlBookExport[] {
  return vouchers.map((v) => {
    const hash = glHash(v.lines);
    const prev = history.find((h) => h.kind === book && h.key === v.date) ?? null;
    const changed = prev && changeReason(prev, { hash, lines: v.lines });
    const reasons = [v.error, changed].filter((r): r is string => !!r);
    return { ...v, hash, prev, reasons, file: `${GL_BOOKS[book].file}-${v.date}.xlsx`, state: exportState(prev, !!changed, reasons) };
  });
}

/** record ของสมุดนี้ในเดือนที่ไม่มีใบแล้ว (แถวถูกกลับรายการหรือย้ายวัน) ซึ่งอาจนำเข้า GL ไปแล้ว */
export const bookMissing = (book: GlBook, month: string, vouchers: GlBookVoucher[], history: GlExport[]): GlExport[] =>
  history.filter((h) => h.kind === book && h.doc_date.startsWith(month) && !vouchers.some((v) => v.date === h.key));
