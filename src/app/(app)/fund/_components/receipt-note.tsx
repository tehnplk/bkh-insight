import { formatThaiDate } from "@/lib/thai-date";

/** เหตุที่ยังบันทึกใบเสร็จไม่ได้ (null = ครบ) ใช้ปิดปุ่มบันทึกคู่กับ ReceiptNote ; วันที่ต้องเลือกเองเสมอ เพราะค่าเริ่มต้นเคยทำให้ลงบัญชีผิดวัน */
export const receiptMissing = (no: string, date: string, dateLabel = "วันที่ใบเสร็จ", needNo = true) =>
  !date ? `เลือก${dateLabel}ก่อน` : needNo && !no.trim() ? "กรอกเลขที่ใบเสร็จก่อน" : null;

/** ข้างปุ่มบันทึก (id = aria-describedby ของปุ่ม): เหตุที่ยังบันทึกไม่ได้ หรือเลขที่และวันที่เต็มที่จะบันทึก ; เฉพาะเหตุเป็น live region ไม่อ่านซ้ำทุกตัวอักษรที่พิมพ์ */
export function ReceiptNote({ id, no, date, missing }: { id: string; no: string; date: string; missing: string | null }) {
  return (
    <p id={id} className="min-w-0 text-sm break-words tabular-nums">
      <span role="status" className="text-warning">{missing}</span>
      {!missing && (
        <>
          <span className="text-muted">ใบเสร็จ</span> <span className="font-semibold">{no.trim()}</span> <span className="text-muted">วันที่</span>{" "}
          <span className="font-semibold">{formatThaiDate(date, "long")}</span>
        </>
      )}
    </p>
  );
}
