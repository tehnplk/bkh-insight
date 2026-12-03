import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import type { CaseLog } from "../cases";
import { caseSession } from "../session";

// ประวัติของหนึ่งรายในทะเบียนรายที่พัก (ต่อท้ายอย่างเดียว) เก่าไปใหม่ ; GET ?id=
export async function GET(request: NextRequest) {
  const { error } = await caseSession();
  if (error) return error;
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!/^[1-9]\d{0,17}$/.test(id)) return Response.json({ error: "id ต้องเป็นจำนวนเต็มบวก" }, { status: 400 });
  const rows = await insightQuery<CaseLog>(
    "SELECT id::text AS id, at, by_name, action, status, note FROM ar_case_log WHERE case_id = $1 ORDER BY id",
    [id],
  );
  return Response.json({ rows });
}
