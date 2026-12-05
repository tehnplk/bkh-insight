import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { loadLookups } from "@/app/api/fund/_lib/fund";
import { loadSubfunds } from "@/app/api/fund/_lib/subfund";
import type { SubFund } from "../../rules";

/** response ของ GET /api/admin/ar-funds/cases/detail?code=&vn= : ผลกติกาของ visit (รายการที่เข้าเกณฑ์ รหัสโรค กิจกรรม รายการจำเป็นที่ขาด ยอด REP) ไม่เข้าเกณฑ์ = null */
export type CaseDetailData = { fund: SubFund | null };

// ไม่มี SQL ใหม่: loadSubfunds ของคอลัมน์กองทุนย่อย (/opd/admissions) อ่าน opitemrece ตาม VN (FORCE INDEX ix_vn, VN เป็น bind parameter) และ REP ล่าสุดของ VN
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (session.user.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });
  const params = request.nextUrl.searchParams;
  const code = params.get("code") ?? "";
  const vn = params.get("vn") ?? "";
  if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(code) || !/^\d{1,15}$/.test(vn)) return Response.json({ error: "code หรือ vn ไม่ถูกต้อง" }, { status: 400 });
  // anySide: ตารางเทียบเทียบทุกกติกากับ VN ผู้ป่วยนอก (รวมกติกาที่ตั้งบัญชีฝั่ง IP อย่างเดียว) detail ต้องตรงกัน
  const funds = await loadSubfunds("OP", [vn], await loadLookups(), { names: true, codes: [code], anySide: true });
  const body: CaseDetailData = { fund: funds.get(vn)?.find((f) => f.code === code) ?? null };
  return Response.json(body);
}
