import JSZip from "jszip";
import { auth } from "@/auth";
import { insightTransaction } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "../../_lib/fund";
import { monthRange } from "../../ar-sync/ledger";
import { SMT_SOURCES, fetchSmt, smtErrorText } from "../../ar-transfer/smt";
import { GL_RECEIPT_START, exportKey, glReceipts, missingExports, smtCheck, smtYears, type GlState, type SmtResult } from "../receipt";
import { addVoucher, xlsxBuffer, zipResponse } from "../zip";
import { beginSnapshot, loadReceipts, lockHistory, receiptError } from "./sql";
import { SUMMARY_COLUMNS, filePath, summaryRows, type SummaryRow } from "./summary";

// ($1 = ใบที่ปล่อยครั้งแรก jsonb, $2 = ชื่อผู้ส่งออก) คำสั่งเดียว = บันทึกครบทุกใบหรือไม่บันทึกเลย
const INSERT_SQL = `INSERT INTO gl_receipt_export (kind, key, smt_batch, doc_date, hash, lines, dr, cr, file_name, exported_by)
SELECT x.kind, x.key, x.smt_batch, x.doc_date, x.hash, x.lines, x.dr, x.cr, x.file_name, $2
FROM jsonb_to_recordset($1::jsonb) AS x(kind text, key text, smt_batch text, doc_date date, hash text, lines jsonb, dr numeric, cr numeric, file_name text)`;
const NONE = { error: "ไม่มีใบเสร็จรับเงินโอนในงวดนี้" };

const BUILD_TIMEOUT_MS = 30_000;
class BuildTimeout extends Error {}
/** exceljs ค้างแทนการแจ้ง error ได้เมื่อ zip ภายในล้ม: หมดเวลา = throw ให้ ROLLBACK คืน lock และ connection ; ผลที่มาทีหลังถูกทิ้ง */
function buildInTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BuildTimeout()), BUILD_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** "2026-12-01 14:05" เวลาไทย */
const now = () => new Date().toLocaleString("sv-SE", { timeZone: "Asia/Bangkok" }).slice(0, 16);

/** ดึง SMT สดทุกครั้ง (ไม่ใช้ cache) ทุกแหล่งของแต่ละปีงบ ; แหล่งที่ดึงไม่ได้คืนเหตุผล ใบที่เกี่ยวข้องจะไม่ปล่อย */
const loadSmt = (years: number[], today: string) =>
  Promise.all(years.flatMap((fy) => SMT_SOURCES.map(async (source): Promise<SmtResult> => {
    try {
      return { fy, source, rows: await fetchSmt(fy, today, source) };
    } catch (e) {
      return { fy, source, error: smtErrorText(e as Error) };
    }
  })));

/**
 * POST { month: "YYYY-MM" } (ตั้งแต่เดือนของ GL_RECEIPT_START) → zip ของ Excel ใบละใบเสร็จ (หัว AccCode1/AccName1/Dr1/Cr1 ตรงตาราง TB1) + summary.xlsx
 * ใบที่ปล่อยครั้งแรกอยู่โฟลเดอร์ new/ และบันทึกใน gl_receipt_export ; ใบที่เคยส่งออกแต่ยังไม่ยืนยันอยู่ already-exported/ ; ใบที่ไม่ปล่อย/นำเข้าแล้วอยู่ใน summary เท่านั้น ; ทุกใบไม่ปล่อยก็ยังได้ zip
 * 1) อ่าน snapshot หาปีงบที่ต้องเทียบ  2) ดึง SMT นอก transaction  3) REPEATABLE READ + lock: อ่านใหม่ทั้งหมด คำนวณ สร้าง zip แล้วบันทึกประวัติ จึง COMMIT
 *   ข้อมูลเปลี่ยนระหว่าง 1–3 = ยอดไม่ตรง SMT หรือปีงบไม่ได้ดึง ใบนั้นไม่ปล่อย ; zip ล้มหรือเกิน BUILD_TIMEOUT_MS = ROLLBACK ไม่มีประวัติค้าง ; ส่งกลับไม่ถึงหลัง COMMIT = ส่งออกใหม่ได้ไฟล์เดิม
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  const by = session.user.name?.trim();
  if (!by) return badRequest("ไม่พบชื่อผู้ใช้ใน session");
  const body = await request.json().catch(() => null);
  const month = typeof body?.month === "string" ? body.month : "";
  const today = todayIso();
  const range = monthRange(month, today);
  if (!range) return badRequest("month ต้องเป็น YYYY-MM ตั้งแต่ 2026-10 ถึงเดือนปัจจุบัน");
  if (range.from < GL_RECEIPT_START) return badRequest("สมุดเงินรับส่งออกได้ตั้งแต่ใบเสร็จ 1 ต.ค. 2569 เพราะก่อนนั้นการเงินลง GL ตามหลักเดิมแล้ว");
  try {
    const years = smtYears(month, await insightTransaction(async (tx) => {
      await beginSnapshot(tx, true);
      return loadReceipts(tx, range);
    }));
    const smtAt = now();
    const smt = smtCheck(await loadSmt(years, today));
    return await insightTransaction(async (tx) => {
      await beginSnapshot(tx);
      await lockHistory(tx);
      const data = await loadReceipts(tx, range);
      const vouchers = glReceipts(month, { ...data, smt });
      const missing = missingExports(month, vouchers, data.history);
      if (!vouchers.length && !missing.length && !data.unlinked.length) return Response.json(NONE, { status: 404 });

      const inState = (state: GlState) => vouchers.filter((v) => v.state === state);
      const fresh = inState("new"), again = inState("again");
      // ห้ามใช้ tx ในนี้ เพราะหมดเวลาแล้วงานเดิมอาจทำต่อหลัง ROLLBACK
      const response = await buildInTime((async () => {
        const zip = new JSZip();
        for (const v of [...fresh, ...again]) await addVoucher(zip, filePath(v), v.lines);
        zip.file("summary.xlsx", await xlsxBuffer<SummaryRow>("summary.xlsx", SUMMARY_COLUMNS, summaryRows(vouchers, missing, data.unlinked, smtAt)));
        return zipResponse(zip, `gl-receipt-${month}.zip`);
      })());
      // ให้หน้าเว็บบอกผลโดยไม่ต้องเปิด zip
      response.headers.set("X-Gl-New", String(fresh.length));
      response.headers.set("X-Gl-Again", String(again.length));
      response.headers.set("X-Gl-Held", String(inState("held").length));

      const records = fresh.map((v) => ({
        ...exportKey(v), smt_batch: v.smt_batch, doc_date: v.date, hash: v.hash, lines: v.lines.map(({ code, dr, cr }) => ({ code, dr, cr })), dr: v.dr, cr: v.cr, file_name: v.file,
      }));
      if (records.length) await tx(INSERT_SQL, [JSON.stringify(records), by]);
      return response;
    });
  } catch (e) {
    if (e instanceof BuildTimeout) return Response.json({ error: "สร้างไฟล์ไม่เสร็จในเวลาที่กำหนด ครั้งนี้ยังไม่ได้บันทึกประวัติ กดส่งออกใหม่" }, { status: 503 });
    return receiptError(e);
  }
}
