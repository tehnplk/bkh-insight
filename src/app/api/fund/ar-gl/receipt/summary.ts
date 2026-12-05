import { formatThaiDate } from "@/lib/thai-date";
import type { XlsxColumn } from "@/lib/xlsx";
import { GL_CLOSE_NOTE, GL_MANUAL_NOTE, GL_RECEIPT_NOTE, type GlReceipt, type GlState } from "../receipt";
import { thaiTime, type GlExport } from "./history";

/** ชุดตัดหนี้ที่ไม่ผูกเงินโอน (smt_batch และ rep_no ว่าง) ลงวันที่ในเดือน แสดงใน summary เท่านั้น ไม่มีไฟล์ ; ยอดบวก = ตัดหนี้/ได้รับต่ำกว่า */
export type UnlinkedBatch = {
  id: string; receipt_date: string; receipt_no: string | null; scheme: string; patient_type: string; doc_no: string; settled: string | number; diff: string | number;
};
export type SummaryRow = Partial<Pick<GlReceipt, "date" | "no" | "money" | "settled" | "labor" | "diff" | "dr" | "cr" | "file">> & {
  type: string; thai?: string; transfers?: string; docs?: string; book?: string; budget?: string; note?: string; n?: number; status?: string;
};

export const SUMMARY_COLUMNS: XlsxColumn<SummaryRow>[] = [
  { key: "type", header: "ประเภท", width: 16 },
  { key: "thai", header: "วันที่ใบเสร็จ/ปิดส่วนต่าง (พ.ศ.)", width: 18 },
  { key: "date", header: "วันที่บัญชี", width: 12 },
  { key: "no", header: "เลขที่ใบเสร็จ (RefID1 ของบรรทัดเงินฝาก)", width: 22 },
  { key: "transfers", header: "วันที่โอนและ batchNo", width: 28 },
  { key: "docs", header: "งวด/REP", width: 30 },
  { key: "book", header: "สมุด", width: 14 },
  { key: "budget", header: "ประเภทเงิน", width: 12 },
  { key: "note", header: "คำอธิบายหัวใบ", width: 40 },
  { key: "money", header: "เงินเข้า (บาท)", width: 16, type: "money" },
  { key: "settled", header: "ยอดตัดหนี้ (บาท)", width: 16, type: "money" },
  { key: "labor", header: "ปรับลดค่าแรง .265 (บาท)", width: 18, type: "money" },
  { key: "diff", header: "ส่วนต่างสุทธิ ขาด + เกิน − (บาท)", width: 18, type: "money" },
  { key: "n", header: "จำนวนบรรทัด", width: 12, type: "count" },
  { key: "dr", header: "Dr รวม (บาท)", width: 16, type: "money" },
  { key: "cr", header: "Cr รวม (บาท)", width: 16, type: "money" },
  { key: "file", header: "ไฟล์", width: 52 },
  { key: "status", header: "สถานะ", width: 100 },
];

const TYPE = { receipt: "รับเงินโอน", manual: "รับเงิน (บันทึกเอง)" } as const;
/** โฟลเดอร์ใน zip แยกไฟล์ที่เคยส่งออก (อาจนำเข้าไปแล้ว) ออกจากไฟล์ใหม่ ; ชื่ออังกฤษให้โปรแกรมแตก zip ทุกตัวบน Windows แสดงถูก */
const FOLDER: Partial<Record<GlState, string>> = { new: "new", again: "already-exported" };
/** path ใน zip ; "" = ใบนี้ไม่มีไฟล์ */
export const filePath = (v: { state: GlState; file: string }) => (FOLDER[v.state] ? `${FOLDER[v.state]}/${v.file}` : "");

/** find = สิ่งที่ให้ค้นใน GL ก่อนใช้ไฟล์ที่เคยส่งออก (ใบเสร็จ = เลขที่ใบเสร็จ, สมุดขาย/ทั่วไป = ใบสำคัญของวันนั้น) */
export function statusText({ state, prev, reasons }: { state: GlState; prev: GlExport | null; reasons: string[] }, find = "เลขที่ใบเสร็จ"): string {
  if (state === "new") return "ไฟล์ใหม่ พร้อมนำเข้า";
  if (state === "held") return `ไม่ปล่อย: ${reasons.join(" ; ")}`;
  if (state === "again") return `เคยส่งออกเมื่อ ${thaiTime(prev!.exported_at)} โดย ${prev!.exported_by} ยอดเดิม ยังไม่ยืนยันนำเข้า ค้น${find}ใน GL ว่ายังไม่มีก่อนใช้ไฟล์นี้`;
  const found = reasons.length ? ` ; ตรวจพบภายหลัง: ${reasons.join(" ; ")}` : "";
  return `นำเข้าแล้ว ยืนยันเมื่อ ${thaiTime(prev!.confirmed_at!)} โดย ${prev!.confirmed_by}${found}`;
}

function unlinkedText({ scheme, patient_type }: UnlinkedBatch): [type: string, status: string] {
  if (scheme !== "UCS") return [`ตัดหนี้ ${scheme} ${patient_type}`, "นอกขอบเขตไฟล์นี้ (ไม่มีเงินโอนในระบบ)"];
  return patient_type === "OP"
    ? ["ตัดหนี้ UC OP", "ยังไม่รองรับการส่งออก (ชุดตัดหนี้ไม่ผูกใบเสร็จของเงินโอน (smt_batch) จึงจับคู่กับเงินโอนไม่ได้)"]
    : ["ตัดหนี้ UC IP แบบเดิม", "ยังไม่รองรับการส่งออก (ไม่ผูกใบเสร็จของเงินโอน)"];
}

/** smtAt = เวลาที่เริ่มดึง SMT สด ("YYYY-MM-DD HH:MM" เวลาไทย) */
export function summaryRows(vouchers: GlReceipt[], missing: GlExport[], unlinked: UnlinkedBatch[], smtAt: string): SummaryRow[] {
  const total = (label: string, vs: GlReceipt[]): SummaryRow => {
    const sum = (k: "money" | "settled" | "labor" | "diff" | "dr" | "cr") => vs.reduce((s, v) => s + Math.round(v[k] * 100), 0) / 100;
    return { type: `${label} ${vs.length} ใบ`, money: sum("money"), settled: sum("settled"), labor: sum("labor"), diff: sum("diff"), dr: sum("dr"), cr: sum("cr") };
  };
  return [
    ...vouchers.map((v): SummaryRow => ({
      date: v.date, no: v.no, money: v.money, settled: v.settled, labor: v.labor, diff: v.diff, dr: v.dr, cr: v.cr,
      thai: formatThaiDate(v.date), n: v.lines.length, budget: "4 เงินบำรุง",
      transfers: v.transfers.map(([d, batch]) => `${formatThaiDate(d)} ${batch}`).join(", "), docs: v.docs.join(", "),
      ...(v.type === "close"
        ? { type: "ปิดส่วนต่าง", book: "5 ทั่วไป", note: GL_CLOSE_NOTE } // ไม่มีเงินเข้า (การเงินตอบข้อ 12 วันที่ 2 ธ.ค. 2569)
        : { type: TYPE[v.type], book: "1 เงินรับ", note: v.type === "manual" ? GL_MANUAL_NOTE : GL_RECEIPT_NOTE }),
      file: filePath(v), status: statusText(v),
    })),
    ...missing.map((h): SummaryRow => ({
      type: h.kind === "diff" ? "ปิดส่วนต่าง" : TYPE[h.kind as "receipt" | "manual"], date: h.doc_date, thai: formatThaiDate(h.doc_date), no: h.kind === "diff" ? "" : h.key,
      status: `เคยส่งออกเมื่อ ${thaiTime(h.exported_at)} โดย ${h.exported_by} แต่ไม่พบใบนี้ในงวดแล้ว ${h.confirmed_at ? "ยืนยันนำเข้าแล้ว ให้การเงินตรวจและปรับใน GL เอง" : "ถ้ายังไม่นำเข้า GL ให้ยกเลิกประวัติ"}`,
    })),
    total("รวมไฟล์ใหม่", vouchers.filter((v) => v.state === "new")),
    total("รวมเคยส่งออก ยังไม่ยืนยัน", vouchers.filter((v) => v.state === "again")),
    total("รวมนำเข้าแล้ว", vouchers.filter((v) => v.state === "imported")),
    total("รวมไม่ปล่อย", vouchers.filter((v) => v.state === "held")),
    ...unlinked.map((b): SummaryRow => {
      const [type, status] = unlinkedText(b);
      return { type, status, date: b.receipt_date, thai: formatThaiDate(b.receipt_date), no: b.receipt_no, docs: b.doc_no, settled: Number(b.settled), diff: Number(b.diff) };
    }),
    { type: `เทียบยอดชุดโอนกับ SMT สด ณ ${thaiTime(smtAt)}` },
    { type: "ไม่รวมการตัดหนี้ด้วย STM ของ OFC, SSS, BKK และ BMT เพราะไม่มีเงินโอนในระบบ ; รับเงินที่บันทึกเองในสมุดลูกหนี้ (เช่น พรบ.) อยู่ในประเภท รับเงิน (บันทึกเอง)" },
    { type: "ล้างตาราง TB1 และค้นเลขที่ใบเสร็จใน GL ว่ายังไม่มี ก่อนนำเข้าแต่ละไฟล์ นำเข้าแล้วให้ยืนยันที่ประวัติส่งออก GL" },
  ];
}
