import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery, insightTransaction } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "../../../_lib/fund";
import { monthRange } from "../../../ar-sync/ledger";
import { GL_BANK } from "../../gl";
import { actionError, parseHistoryAction, type ExportState, type GlExport, type GlExportPage, type GlExportRow } from "../history";
import { lockHistory, receiptError } from "../sql";

const ts = (col: string) => `to_char(${col}, 'YYYY-MM-DD HH24:MI') AS ${col}`;
// ประวัติของเดือน (ตาม doc_date) รวมที่ยกเลิกแล้ว
const LIST_SQL = `SELECT id::text AS id, kind, key, doc_date, lines, dr, file_name, exported_by, ${ts("exported_at")},
  confirmed_by, ${ts("confirmed_at")}, void_by, ${ts("void_at")}, void_reason
FROM gl_receipt_export WHERE doc_date BETWEEN $1 AND $2 ORDER BY doc_date, kind DESC, key, id DESC`;
const STATE_SQL = `SELECT id::text AS id, key, confirmed_at IS NOT NULL AS confirmed, void_at IS NOT NULL AS voided
FROM gl_receipt_export WHERE id = ANY($1::bigint[]) ORDER BY doc_date, key`;
const CONFIRM_SQL = `UPDATE gl_receipt_export SET confirmed_by = $2, confirmed_at = now()
WHERE id = ANY($1::bigint[]) AND void_at IS NULL AND confirmed_at IS NULL RETURNING id::text AS id`;
// $4 = ยกเลิกรายการที่ยืนยันนำเข้าแล้วได้ (admin ที่ลบ/กลับใบใน GL แล้ว)
const VOID_SQL = `UPDATE gl_receipt_export SET void_by = $2, void_at = now(), void_reason = $3
WHERE id = ANY($1::bigint[]) AND void_at IS NULL AND (confirmed_at IS NULL OR $4::boolean) RETURNING id::text AS id`;

/** GET ?month=YYYY-MM ประวัติส่งออกสมุดเงินรับของเดือน */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return unauthorized();
  const range = monthRange(request.nextUrl.searchParams.get("month") ?? "", todayIso());
  if (!range) return badRequest("month ต้องเป็น YYYY-MM ถึงเดือนปัจจุบัน");
  try {
    const rows = await insightQuery<Omit<GlExportRow, "money" | "dr"> & Pick<GlExport, "lines"> & { dr: string }>(LIST_SQL, [range.from, range.to]);
    const body: GlExportPage = {
      admin: session.user.role === "admin",
      rows: rows.map(({ lines, ...r }) => {
        const bank = lines.find((l) => l.code === GL_BANK);
        return { ...r, dr: Number(r.dr), money: bank ? bank.dr - bank.cr : null };
      }),
    };
    return Response.json(body);
  } catch (e) {
    return receiptError(e);
  }
}

/**
 * PATCH { action: "confirm", ids } ยืนยันว่านำเข้า GL แล้ว ; { action: "void", ids, reason, not_in_gl?, reversed? } ยกเลิกประวัติเพื่อส่งออกใหม่
 * ทำทั้งชุดหรือไม่ทำเลย ; ยกเลิกรายการที่ยังไม่ยืนยันต้องระบุว่าค้นใน GL แล้วไม่พบ (not_in_gl) ; ยกเลิกรายการที่ยืนยันแล้วได้เฉพาะ admin ที่ระบุว่าลบ/กลับใบใน GL แล้ว (reversed)
 */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  const by = session.user.name?.trim();
  if (!by) return badRequest("ไม่พบชื่อผู้ใช้ใน session");
  const a = parseHistoryAction(await request.json().catch(() => null));
  if ("error" in a) return badRequest(a.error);
  const admin = session.user.role === "admin";
  try {
    return await insightTransaction(async (tx) => {
      await lockHistory(tx);
      const denied = actionError(a, await tx<ExportState>(STATE_SQL, [a.ids]), admin);
      if (denied) return Response.json({ error: denied.error }, { status: denied.status });
      const done = a.action === "confirm" ? await tx(CONFIRM_SQL, [a.ids, by]) : await tx(VOID_SQL, [a.ids, by, a.reason, admin && a.reversed]);
      // อยู่ภายใต้ lock จึงต้องครบ ถ้าไม่ครบให้ ROLLBACK
      if (done.length !== a.ids.length) throw new Error("gl_receipt_export: จำนวนแถวที่แก้ไม่ตรงกับที่เลือก");
      return Response.json({ updated: done.length });
    });
  } catch (e) {
    return receiptError(e);
  }
}
