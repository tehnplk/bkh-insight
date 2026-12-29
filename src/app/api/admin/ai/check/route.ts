import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { AiError, complete, listModels, notMigrated, targetOf, type ProviderRow } from "@/app/api/ai/_lib/provider";

/** test: ผลและเวลา ; models: รายชื่อโมเดล ; error = เหตุที่ไม่สำเร็จ */
export type AiCheck = { ms: number; models?: string[]; error?: string };

// ทดสอบด้วยข้อความคงที่ หรือดึงรายชื่อโมเดล ของค่ายที่บันทึกแล้วเท่านั้น (key และ URL มาจากฐาน ไม่รับจากหน้าเว็บ)
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (session.user.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });
  const b = (await request.json().catch(() => null)) as { id?: unknown; action?: unknown } | null;
  if (!Number.isInteger(b?.id) || (b?.action !== "test" && b?.action !== "models")) return Response.json({ error: "คำขอไม่ถูกต้อง" }, { status: 400 });

  let row: ProviderRow | undefined;
  try {
    [row] = await insightQuery<ProviderRow>("SELECT preset, base_url, model, key_cipher FROM ai_provider WHERE id = $1", [b.id]);
  } catch (e) {
    if (notMigrated(e)) return Response.json({ error: "ยังไม่ได้รัน migration ตั้งค่า AI (202612291500_ai_provider.sql)" }, { status: 503 });
    throw e;
  }
  if (!row) return Response.json({ error: "ไม่พบค่ายนี้ อาจถูกลบไปแล้ว" }, { status: 404 });

  const t0 = Date.now();
  try {
    const target = targetOf(row);
    if (b.action === "models") return Response.json({ models: await listModels(target), ms: Date.now() - t0 } satisfies AiCheck);
    await complete(target, 'ตอบเป็น json เท่านั้น ตัวอย่าง {"ok":true}', "ทดสอบการเชื่อมต่อ");
    return Response.json({ ms: Date.now() - t0 } satisfies AiCheck);
  } catch (e) {
    if (e instanceof AiError) return Response.json({ error: e.message, ms: Date.now() - t0 } satisfies AiCheck);
    throw e;
  }
}
