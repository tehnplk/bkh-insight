import type { NextRequest } from "next/server";
import { hisQuery } from "@/lib/db";
import { badRequest, isAuthed, unauthorized } from "../../_lib/fund";

/** response ของ /api/fund/ar-ledger/patient ; ไม่พบ visit/admission = patient null */
export type LedgerPatient = { patient: { hn: string; name: string; cid: string | null } | null };

// PDPA: ar_ledger ไม่มี HN จึงอ่าน HOSxP ตาม vn/an ตอนเปิด modal รายละเอียดเท่านั้น ไม่อยู่ในแถว grid/Excel (access_log บันทึกผู้ดูจาก proxy)
const COLS = "p.hn, CONCAT(COALESCE(p.pname, ''), COALESCE(p.fname, ''), ' ', COALESCE(p.lname, '')) AS name, p.cid";
const OP_SQL = `SELECT ${COLS} FROM ovst o JOIN patient p ON p.hn = o.hn WHERE o.vn = ?`;
const IP_SQL = `SELECT ${COLS} FROM ipt i JOIN patient p ON p.hn = i.hn WHERE i.an = ?`;

/** GET ?vn=<12 หลัก> หรือ ?an=<9 หลัก> */
export async function GET(request: NextRequest) {
  if (!(await isAuthed())) return unauthorized();
  const params = request.nextUrl.searchParams;
  const vn = params.get("vn");
  const an = params.get("an");
  if (vn != null ? !/^\d{12}$/.test(vn) : an == null || !/^\d{9}$/.test(an)) return badRequest("ต้องส่ง vn ตัวเลข 12 หลัก หรือ an ตัวเลข 9 หลัก");
  const [row] = await hisQuery<{ hn: string; name: string; cid: string | null }>(vn != null ? OP_SQL : IP_SQL, [vn ?? an]);
  const body: LedgerPatient = { patient: row ? { ...row, name: row.name.trim() } : null };
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
