import type { NextRequest } from "next/server";
import { insightExecute, insightQuery } from "@/lib/db";
import { dunningUser, fail } from "../data";
import { IMAGE_KINDS, MAX_IMAGE_BYTES, imageMime, type ImageKind } from "../dunning";

const kindOf = (v: unknown): ImageKind | null => (typeof v === "string" && Object.hasOwn(IMAGE_KINDS, v) ? (v as ImageKind) : null);

// GET ?kind= รูปของหนังสือ (ผู้ login ทุกคน เพราะหน้าพิมพ์ใช้) ; ไม่มีรูป = 404
export async function GET(request: NextRequest) {
  if (!(await dunningUser())) return fail("unauthorized", 401);
  const kind = kindOf(request.nextUrl.searchParams.get("kind"));
  if (!kind) return fail("kind ไม่ถูกต้อง");
  const [img] = await insightQuery<{ mime: string; data: Buffer }>("SELECT mime, data FROM ar_dunning_image WHERE kind = $1", [kind]);
  if (!img) return fail("ไม่มีรูป", 404);
  return new Response(new Uint8Array(img.data), { headers: { "Content-Type": img.mime, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
}

// POST multipart { kind, file } แทนที่รูปเดิม ; PNG/JPEG ตาม magic bytes ไม่เกิน 1 MB (เฉพาะผู้ตั้งค่าได้)
export async function POST(request: Request) {
  const user = await dunningUser();
  if (!user) return fail("unauthorized", 401);
  if (!user.canConfigure) return fail("เฉพาะผู้ดูแลระบบหรือกลุ่มการเงิน", 403);
  const form = await request.formData().catch(() => null);
  const kind = kindOf(form?.get("kind"));
  const file = form?.get("file");
  if (!kind || !(file instanceof File)) return fail("ต้องส่ง kind และไฟล์รูป");
  if (file.size === 0 || file.size > MAX_IMAGE_BYTES) return fail("ไฟล์รูปต้องไม่เกิน 1 MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = imageMime(bytes);
  if (!mime) return fail("รองรับเฉพาะ PNG หรือ JPEG");
  await insightExecute(
    `INSERT INTO ar_dunning_image (kind, mime, data, updated_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (kind) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [kind, mime, Buffer.from(bytes), user.name],
  );
  return Response.json({ ok: true });
}

// DELETE ?kind= ลบรูป (ลายเซ็นไม่มี = เว้นที่ให้เซ็นเอง)
export async function DELETE(request: NextRequest) {
  const user = await dunningUser();
  if (!user) return fail("unauthorized", 401);
  if (!user.canConfigure) return fail("เฉพาะผู้ดูแลระบบหรือกลุ่มการเงิน", 403);
  const kind = kindOf(request.nextUrl.searchParams.get("kind"));
  if (!kind) return fail("kind ไม่ถูกต้อง");
  await insightExecute("DELETE FROM ar_dunning_image WHERE kind = $1", [kind]);
  return Response.json({ ok: true });
}
