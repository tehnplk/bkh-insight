import JSZip from "jszip";
import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import { formatBaht } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { badRequest, isAuthed, unauthorized } from "../_lib/fund";
import { monthRange } from "../ar-sync/ledger";
import { GL_BOOKS, GL_START, glBook, type GlBook, type GlBookVoucher, type GlRow } from "./gl";
import { addVoucher, xlsxBuffer, zipResponse } from "./zip";

// ยอดรวมต่อ (วัน, ผู้ป่วย, บัญชี, kind, source, หนี้ก่อน GL_START, เครื่องหมาย) = SQL ของ ar-journal แยกรายวัน ; glBook เลือกแถวของสมุดเอง
// prior_ref ไม่ใช้ชื่อ prior_year เพราะ journalLines ใช้ prior_year เลือกบัญชีส่วนต่างของ stm/manual
const SQL = `SELECT l.entry_date::text AS entry_date, l.patient_type, l.account_code, a.name AS account_name, l.kind, l.source, a.revenue_code, a.diff_under_code, a.diff_over_code,
  cb.clear_code, cb.clear_short_code, COALESCE(l.ref_date < $3::date, false) AS prior_ref, count(*)::int AS n, SUM(l.amount) AS amount
FROM ar_ledger l LEFT JOIN ar_account a ON a.code = l.account_code LEFT JOIN ar_capitation_batch cb ON cb.id = l.capitation_batch_id
WHERE l.entry_date BETWEEN $1 AND $2
GROUP BY l.entry_date, l.patient_type, l.account_code, a.name, l.kind, l.source, a.revenue_code, a.diff_under_code, a.diff_over_code, cb.clear_code, cb.clear_short_code, prior_ref, sign(l.amount)`;

const lineText = (v: GlBookVoucher["prior"]) =>
  v ? [...v.lines.map((l) => `${l.code} ${l.dr ? `Dr ${formatBaht(l.dr)}` : `Cr ${formatBaht(l.cr)}`}`), v.error].filter(Boolean).join(", ") : "";

/** GET ?month=YYYY-MM&book=op|ip|general (ค่าเริ่มต้น op) → zip ของ Excel ใบละวัน (หัว AccCode1/AccName1/Dr1/Cr1 ตรงตาราง TB1 ของโปรแกรม GL) + summary.xlsx */
export async function GET(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const today = todayIso();
  const params = request.nextUrl.searchParams;
  const month = params.get("month") || today.slice(0, 7);
  const book = (params.get("book") || "op") as GlBook;
  if (!Object.hasOwn(GL_BOOKS, book)) return badRequest("book ต้องเป็น op, ip หรือ general");
  const range = monthRange(month, today);
  if (!range) return badRequest("month ต้องเป็น YYYY-MM ตั้งแต่ 2025-10 ถึงเดือนปัจจุบัน");
  if (month < GL_START.slice(0, 7)) return badRequest(`ส่งออก GL ได้ตั้งแต่งวด ${formatThaiDate(GL_START)} เพราะก่อนนั้นการเงินลง GL ด้วยวิธีเดิมแล้ว`);
  const { label, book: bookNo, note, file } = GL_BOOKS[book];
  const vouchers = glBook(await insightQuery<GlRow>(SQL, [range.from, range.to, GL_START]), book);
  if (!vouchers.length) return Response.json({ error: `ไม่มีรายการของ${label}ในงวดนี้` }, { status: 404 });

  const zip = new JSZip();
  const fileOf = (v: GlBookVoucher) => (v.error ? "" : `${file}-${v.date}.xlsx`);
  for (const v of vouchers) {
    const name = fileOf(v);
    if (name) await addVoucher(zip, name, v.lines);
  }
  const summary = vouchers.map((v) => ({
    thai: formatThaiDate(v.date), date: v.date, book: bookNo, budget: "4 เงินบำรุง", note,
    n: v.lines.length, dr: v.dr, cr: v.cr, file: fileOf(v),
    status: v.error ? `ใช้ไม่ได้: ${v.error}` : v.prior ? "พร้อมนำเข้า · มีรายการหนี้ก่อน 1 ต.ค. 2569 ที่ไม่อยู่ในไฟล์ ให้การเงินตรวจ" : "พร้อมนำเข้า",
    prior: lineText(v.prior),
  }));
  zip.file("summary.xlsx", await xlsxBuffer<(typeof summary)[number]>("summary.xlsx", [
    { key: "thai", header: "วันที่ (พ.ศ.)", width: 14 },
    { key: "date", header: "วันที่บัญชี", width: 12 },
    { key: "book", header: "สมุด", width: 10 },
    { key: "budget", header: "ประเภทเงิน", width: 12 },
    { key: "note", header: "คำอธิบายหัวใบ", width: 40 },
    { key: "n", header: "จำนวนบรรทัด", width: 12, type: "count" },
    { key: "dr", header: "Dr รวม (บาท)", width: 16, type: "money" },
    { key: "cr", header: "Cr รวม (บาท)", width: 16, type: "money" },
    { key: "file", header: "ไฟล์", width: 28 },
    { key: "status", header: "สถานะ", width: 60 },
    { key: "prior", header: "หนี้ก่อน 1 ต.ค. 2569 ที่ไม่อยู่ในไฟล์ (ยอดสุทธิ บาท)", width: 60 },
  ], summary));
  return zipResponse(zip, `${file}-${month}.zip`);
}
