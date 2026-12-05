import { auth } from "@/auth";
import { RecomputeChangedError, queueError, recomputeLedger } from "@/app/api/fund/ar-sync/sync";

// คำนวณบัญชีของหนี้ทั้ง ledger ใหม่ตามกติกาบัญชี: { apply: false } ดูผลอย่างเดียว (ค่าเริ่มต้น), { apply: true } ปรับสมุด
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (session.user.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });
  const body = await request.json().catch(() => ({}));
  try {
    return Response.json(await recomputeLedger(body?.apply === true));
  } catch (e) {
    // code "changed" = ยังไม่ได้เขียนอะไร ; หน้าเว็บล้างผลดูก่อนปรับหลังคำขอที่ไม่สำเร็จทุกแบบ ไม่ใช่เฉพาะ code นี้
    if (e instanceof RecomputeChangedError) return Response.json({ error: e.message, code: "changed" }, { status: 409 });
    console.error("ar-accounts/recompute", (e as Error).message);
    return queueError(e) ?? Response.json({ error: "คำนวณบัญชีใหม่ไม่สำเร็จ" }, { status: 500 });
  }
}
