import "server-only";
import type { Session } from "next-auth";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { canSeeCases } from "@/lib/ar-case-access";

// role/teams สดจาก users ไม่ใช้ค่าใน JWT (PDPA: ถอดกลุ่มหรือยกเลิกอนุมัติแล้วต้องเปิดไม่ได้ทันที ไม่รอ login ใหม่)
// teams ผ่าน to_jsonb: ก่อนรัน migration 202612031400 ได้ [] = ไม่มีกลุ่ม
const ACCESS_SQL = "SELECT u.role, COALESCE(to_jsonb(u) -> 'teams', '[]'::jsonb) AS teams FROM users u WHERE u.id = $1 AND u.is_approve";

/** เปิดทะเบียนรายที่พักได้ไหม ; super user (ไม่มี userId) ใช้ role จาก token ; อ่านฐานไม่ได้ = ไม่ได้ */
export async function casesAllowed(user: Session["user"] | undefined): Promise<boolean> {
  if (!user) return false;
  if (!user.userId) return canSeeCases({ role: user.role });
  const [row] = await insightQuery<{ role: string; teams: string[] }>(ACCESS_SQL, [user.userId]).catch(() => []);
  return canSeeCases(row);
}

/** session ที่เปิดทะเบียนรายที่พักได้ (ชื่อผู้ใช้) หรือ Response 401 (ไม่ login) / 403 (ไม่ใช่ admin หรือกลุ่มงานประกัน/การเงิน) */
export async function caseSession(): Promise<{ error: Response; name?: undefined } | { error?: undefined; name: string }> {
  const session = await auth();
  if (!session) return { error: Response.json({ error: "unauthorized" }, { status: 401 }) };
  if (!(await casesAllowed(session.user))) return { error: Response.json({ error: "forbidden" }, { status: 403 }) };
  return { name: session.user.name ?? "" };
}
