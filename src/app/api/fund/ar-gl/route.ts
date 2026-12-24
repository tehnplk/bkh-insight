import JSZip from "jszip";
import { auth } from "@/auth";
import { insightTransaction } from "@/lib/db";
import { formatBaht } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "../_lib/fund";
import { isArrearsRef, monthRange } from "../ar-sync/ledger";
import { bookExports, bookMissing, type GlBookExport } from "./books";
import { GL_ARREARS_WARN, GL_BOOKS, GL_START, glBook, type GlBook, type GlRow } from "./gl";
import { thaiTime, type GlExport } from "./receipt/history";
import { HISTORY_SQL, INSERT_SQL, beginSnapshot, lockHistory, receiptError } from "./receipt/sql";
import { filePath, statusText } from "./receipt/summary";
import { addVoucher, buildInTime, xlsxBuffer, zipResponse } from "./zip";

// ยอดรวมต่อ (วัน, ผู้ป่วย, บัญชี, kind, source, หนี้ก่อน GL_START, เครื่องหมาย) = SQL ของ ar-journal แยกรายวัน ; glBook เลือกแถวของสมุดเอง
// prior_ref ไม่ใช้ชื่อ prior_year เพราะ journalLines ใช้ prior_year เลือกบัญชีส่วนต่างของ stm/manual
// UNION: โอนคงเหลือบัตรต่างด้าวที่หมดอายุไปเงินบำรุง (fwf_card_release ตาม released_on แยกตาม op_pct ของชนิดบัตร) เป็น kind release ของสมุดทั่วไป ไม่มีบัญชีลูกหนี้
const SQL = `SELECT l.entry_date::text AS entry_date, l.patient_type, l.account_code, a.name AS account_name, l.kind, l.source, a.revenue_code, a.diff_under_code, a.diff_over_code,
  cb.clear_code, cb.clear_short_code, COALESCE(l.ref_date < $3::date, false) AS prior_ref, count(*)::int AS n, SUM(l.amount) AS amount, NULL::numeric AS op_pct
FROM ar_ledger l LEFT JOIN ar_account a ON a.code = l.account_code LEFT JOIN ar_capitation_batch cb ON cb.id = l.capitation_batch_id
WHERE l.entry_date BETWEEN $1 AND $2
GROUP BY l.entry_date, l.patient_type, l.account_code, a.name, l.kind, l.source, a.revenue_code, a.diff_under_code, a.diff_over_code, cb.clear_code, cb.clear_short_code, prior_ref, sign(l.amount)
UNION ALL
SELECT r.released_on::text, '', NULL, NULL, 'release', 'fwf', NULL, NULL, NULL, NULL, NULL, false, count(*)::int, SUM(r.amount), t.op_pct
FROM fwf_card_release r JOIN fwf_card c ON c.id = r.card_id JOIN fwf_card_type t ON t.id = c.card_type_id
WHERE r.released_on BETWEEN $1 AND $2 GROUP BY r.released_on, t.op_pct`;

// ใบเสร็จที่รวมอยู่ในใบกลับรายการค้างชำระ (แถวเดียวกับที่สมุด arrears เลือก) ให้บัญชีเทียบกับรายงานลูกหนี้ค้างชำระ ; ไม่มีชื่อ HN หรือเลขบัตร
const RECEIPTS_SQL = `SELECT rcpno, entry_date::text AS entry_date, patient_type, vn, an, ref, account_code, -amount AS amount
FROM ar_ledger WHERE source = 'arrears' AND kind = 'settle' AND entry_date BETWEEN $1 AND $2 ORDER BY entry_date, id`;
type Receipt = { rcpno: string; entry_date: string; patient_type: string; vn: string | null; an: string | null; ref: string; account_code: string; amount: string };

type SummaryRow = { thai: string; date: string; book: string; status: string; budget?: string; note?: string; n?: number; dr?: number; cr?: number; file?: string; prior?: string };
const lineText = (v: GlBookExport["prior"]) =>
  v ? [...v.lines.map((l) => `${l.code} ${l.dr ? `Dr ${formatBaht(l.dr)}` : `Cr ${formatBaht(l.cr)}`}`), v.error].filter(Boolean).join(", ") : "";

/**
 * POST { month: "YYYY-MM", book: "sales" | "general" | "arrears" } → zip ของ Excel ใบละวัน (หัว AccCode1/AccName1/Dr1/Cr1 ตรงตาราง TB1 ของโปรแกรม GL) + summary.xlsx
 * arrears = ใบเดียววันสิ้นเดือน (เดือนที่จบแล้วเท่านั้น) และแนบรายการใบเสร็จ receipts.xlsx
 * กันนำเข้าซ้ำแบบสมุดเงินรับ (gl_receipt_export kind = book, key = วันที่): ใบใหม่อยู่ new/ และบันทึกประวัติ, เคยส่งออกยอดเดิมยังไม่ยืนยันอยู่ already-exported/,
 * นำเข้าแล้ว/ยอดเปลี่ยน/ใช้ไม่ได้อยู่ใน summary เท่านั้น ; REPEATABLE READ + lock ประวัติก่อน SELECT แรก แล้วบันทึกก่อน COMMIT (ไม่ได้ zip = ส่งออกใหม่ได้ไฟล์เดิม)
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  const by = session.user.name?.trim();
  if (!by) return badRequest("ไม่พบชื่อผู้ใช้ใน session");
  const body = await request.json().catch(() => null);
  const month = typeof body?.month === "string" ? body.month : "";
  const book = body?.book as GlBook;
  if (typeof book !== "string" || !Object.hasOwn(GL_BOOKS, book)) return badRequest("book ต้องเป็น sales, general หรือ arrears");
  const range = monthRange(month, todayIso());
  if (!range) return badRequest("month ต้องเป็น YYYY-MM ตั้งแต่ 2025-10 ถึงเดือนปัจจุบัน");
  if (month < GL_START.slice(0, 7)) return badRequest(`ส่งออก GL ได้ตั้งแต่งวด ${formatThaiDate(GL_START)} เพราะก่อนนั้นการเงินลง GL ด้วยวิธีเดิมแล้ว`);
  const arrears = book === "arrears";
  if (arrears && month >= todayIso().slice(0, 7)) return badRequest("กลับรายการค้างชำระได้เมื่อจบเดือนแล้ว เพราะรวมใบเสร็จทั้งเดือนเป็นใบเดียว");
  const { label, book: bookNo, note, file } = GL_BOOKS[book];
  try {
    return await insightTransaction(async (tx) => {
      await beginSnapshot(tx);
      await lockHistory(tx);
      const rows = await tx<GlRow>(SQL, [range.from, range.to, GL_START]);
      const receipts = arrears ? await tx<Receipt>(RECEIPTS_SQL, [range.from, range.to]) : [];
      const history = await tx<GlExport>(HISTORY_SQL);
      const vouchers = glBook(rows, book);
      const exports = bookExports(book, vouchers, history);
      const missing = bookMissing(book, month, vouchers, history);
      if (!exports.length && !missing.length) return Response.json({ error: `ไม่มีรายการของ${label}ในงวดนี้` }, { status: 404 });

      const inState = (state: GlBookExport["state"]) => exports.filter((v) => v.state === state);
      const fresh = inState("new"), again = inState("again");
      const summary: SummaryRow[] = [
        ...exports.map((v) => ({
          thai: formatThaiDate(v.date), date: v.date, book: bookNo, budget: "4 เงินบำรุง", note,
          n: v.lines.length, dr: v.dr, cr: v.cr, file: filePath(v),
          status: `${statusText(v, "ใบสำคัญของวันนี้")}${v.prior ? " · มีรายการหนี้ก่อน 1 ต.ค. 2569 ที่ไม่อยู่ในไฟล์ ให้การเงินตรวจ" : ""}${arrears ? ` · ${GL_ARREARS_WARN}` : ""}`,
          prior: lineText(v.prior),
        })),
        ...missing.map((h) => ({
          thai: formatThaiDate(h.doc_date), date: h.doc_date, book: bookNo,
          status: `เคยส่งออกเมื่อ ${thaiTime(h.exported_at)} โดย ${h.exported_by} แต่ไม่มีรายการของวันนี้แล้ว ${h.confirmed_at ? "ยืนยันนำเข้าแล้ว ให้การเงินตรวจและปรับใน GL เอง" : "ถ้ายังไม่นำเข้า GL ให้ยกเลิกประวัติ"}`,
        })),
      ];
      // ห้ามใช้ tx ในนี้ เพราะหมดเวลาแล้วงานเดิมอาจทำต่อหลัง ROLLBACK
      const response = await buildInTime((async () => {
        const zip = new JSZip();
        for (const v of [...fresh, ...again]) await addVoucher(zip, filePath(v), v.lines);
        if (arrears)
          zip.file("receipts.xlsx", await xlsxBuffer("receipts.xlsx", [
            { key: "no", header: "ใบเสร็จ (เล่ม/เลขที่)", width: 18 },
            { key: "thai", header: "วันที่ลงบัญชี", width: 14 },
            { key: "type", header: "ประเภท", width: 22 },
            { key: "side", header: "OP/IP", width: 8 },
            { key: "id", header: "VN/AN", width: 16 },
            { key: "account_code", header: "บัญชีลูกหนี้", width: 18 },
            { key: "amount", header: "รับชำระ (บาท)", width: 16, type: "money" },
            { key: "note", header: "หมายเหตุ", width: 18 },
          ], receipts.map((x) => ({
            no: x.rcpno.replace(":", "/"), thai: formatThaiDate(x.entry_date), type: isArrearsRef(x.ref) ? "ค้างชำระของผู้ป่วย" : "เรียกเก็บหน่วยงาน",
            side: x.patient_type, id: x.vn ?? x.an, account_code: x.account_code, amount: x.amount, note: Number(x.amount) < 0 ? "ยกเลิกใบเสร็จ" : "",
          }))));
        zip.file("summary.xlsx", await xlsxBuffer<SummaryRow>("summary.xlsx", [
          { key: "thai", header: "วันที่ (พ.ศ.)", width: 14 },
          { key: "date", header: "วันที่บัญชี", width: 12 },
          { key: "book", header: "สมุด", width: 10 },
          { key: "budget", header: "ประเภทเงิน", width: 12 },
          { key: "note", header: "คำอธิบายหัวใบ", width: 40 },
          { key: "n", header: "จำนวนบรรทัด", width: 12, type: "count" },
          { key: "dr", header: "Dr รวม (บาท)", width: 16, type: "money" },
          { key: "cr", header: "Cr รวม (บาท)", width: 16, type: "money" },
          { key: "file", header: "ไฟล์", width: 40 },
          { key: "status", header: "สถานะ", width: 80 },
          { key: "prior", header: "หนี้ก่อน 1 ต.ค. 2569 ที่ไม่อยู่ในไฟล์ (ยอดสุทธิ บาท)", width: 60 },
        ], summary));
        return zipResponse(zip, `${file}-${month}.zip`);
      })());
      response.headers.set("X-Gl-New", String(fresh.length));
      response.headers.set("X-Gl-Again", String(again.length));
      response.headers.set("X-Gl-Held", String(inState("held").length));

      const records = fresh.map((v) => ({
        kind: book, key: v.date, smt_batch: null, doc_date: v.date, hash: v.hash, lines: v.lines.map(({ code, dr, cr }) => ({ code, dr, cr })), dr: v.dr, cr: v.cr, file_name: v.file,
      }));
      if (records.length) await tx(INSERT_SQL, [JSON.stringify(records), by]);
      return response;
    });
  } catch (e) {
    return receiptError(e);
  }
}
