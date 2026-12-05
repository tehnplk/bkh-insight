import { createHash } from "node:crypto"; // แยกจาก settle.ts เพราะหน้าเว็บ import ไฟล์นั้น
import { planSettle, previewRows, type Cut, type DebtRow, type PreviewRow, type ReceiptPart, type RepGate, type SettleSummary, type StmLine } from "./settle";

/**
 * ลายนิ้วมือ (SHA-256 hex 64 ตัว) ของสิ่งที่ผู้ใช้เห็นและยืนยัน ; preview และ POST (ใน lock) คำนวณด้วยฟังก์ชันนี้จากข้อมูลที่โหลดแบบเดียวกัน ไม่ตรงกัน = 409 ไม่เขียน
 * hash ผลลัพธ์ ไม่ใช่ข้อมูลดิบ: จับได้ทั้งข้อมูลและกติกาที่เปลี่ยน (เช่น อัปเดตแอประหว่างนั้น) และไม่เปลี่ยนตามค่าที่ไม่มีผล ประกอบด้วย
 *   1) ทุกแถวตัวอย่างของเอกสาร/ใบเสร็จ ไม่ใช่เฉพาะหน้าที่แสดง
 *   2) ทุกแถวที่อาจลงสมุดเมื่อปิดทุกแถวที่ปิดได้ (หนี้ บัญชี ยอด วันที่ กองทุน ข้อมูลสิทธิ) การไม่ปิดบางรายเป็นส่วนย่อยของชุดนี้
 *   3) คงเหลือและบัญชีของทุก ref เพราะยอดรวมต่อรายเท่ากันได้แม้แต่ละหนี้เปลี่ยน
 *   4) เอกสาร ใบเสร็จของเงินโอนหรือ repGate ส่วนปรับลดค่าแรง และวันเริ่มงวดที่เปิด (trigger เลื่อนวันที่ลง)
 * ไม่รวมใบเสร็จที่ผู้ใช้กรอกเอง (POST ใช้ค่าที่ส่งมา) และกลุ่ม "REP งวดนี้ STM ไม่จ่าย" (ไม่อยู่ในเอกสาร ลงสมุดไม่ได้) ; ไม่มีค่าที่เปลี่ยนตามเวลา
 * เรียงทุกชุดด้วยข้อความ JSON จึงไม่ขึ้นกับลำดับจากฐาน การเรียง กรอง หรือแบ่งหน้า
 * rows = previewRows(lines, debts, [], file.patient_type, cut) ที่ผู้เรียกคำนวณไว้แล้ว (POST ใช้ต่อเข้าทะเบียนรายที่พัก) ไม่ส่ง = คำนวณเอง
 */
export function settleFingerprint({ file, lines, debts, cut, receipt, gate, labor, open_from, rows }: {
  file: Pick<SettleSummary["file"], "id" | "scheme" | "patient_type">; lines: StmLine[]; debts: DebtRow[];
  cut?: Cut; receipt?: ReceiptPart; gate?: RepGate; labor: number; open_from: string | null; rows?: PreviewRow[];
}): string {
  const entryDate = (receipt ?? gate)?.receipt?.receipt_date ?? "";
  const sorted = (xs: unknown[]) => xs.map((x) => JSON.stringify(x)).sort();
  return createHash("sha256").update(JSON.stringify([
    [file.id, file.scheme, file.patient_type, cut?.keys ?? null, receipt ?? null, gate ?? null, labor, open_from],
    sorted(rows ?? previewRows(lines, debts, [], file.patient_type, cut)),
    sorted(planSettle(lines, debts, { entryDate, close: () => true, cut })),
    sorted(debts.map((d) => [d.patient_type, d.ref, d.account_code, d.settles_by_stm, Math.round(Number(d.balance) * 100)])),
  ])).digest("hex");
}
