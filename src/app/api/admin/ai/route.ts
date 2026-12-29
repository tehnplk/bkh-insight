import { auth } from "@/auth";
import { insightExecute, insightQuery, insightTransaction } from "@/lib/db";
import { BASE_URL_RULE, isPreset, parseBaseUrl, type PresetKey } from "@/app/api/ai/_lib/presets";
import { decryptKey, encryptKey, notMigrated, type ProviderRow } from "@/app/api/ai/_lib/provider";

/** key ไม่ส่งกลับ client มีแค่ 4 ตัวท้าย ; key_ok = false ถอดรหัสไม่ได้ ต้องใส่ใหม่ */
export type AiProvider = Omit<ProviderRow, "key_cipher"> & { key_ok: boolean };
export type AiData = { enabled: boolean; provider_id: number | null; providers: AiProvider[] };

// proxy.ts กันไว้แล้ว แต่ route ใต้ /api/admin ต้องเช็คเองซ้ำ (เหมือน /api/admin/cup)
async function adminSession() {
  const session = await auth();
  if (!session) return { error: Response.json({ error: "unauthorized" }, { status: 401 }) };
  if (session.user.role !== "admin") return { error: Response.json({ error: "forbidden" }, { status: 403 }) };
  return { name: session.user.name ?? "admin" };
}
const fail = (error: string, status = 400) => Response.json({ error }, { status });
const NOT_FOUND = () => fail("ไม่พบค่ายนี้ อาจถูกลบไปแล้ว", 404);

/** รัน fn ; ยังไม่มีตาราง = 503 */
async function withTables(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (notMigrated(e)) return fail("ยังไม่ได้รัน migration ตั้งค่า AI (202612291500_ai_provider.sql)", 503);
    throw e;
  }
}

type Fields = { preset: PresetKey; name: string; base_url: string; model: string; key: string | null };
/** key ว่าง = null (ใช้ key เดิม) ; ผิด = ข้อความ error */
function parseFields(b: Record<string, unknown>): Fields | string {
  const text = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
  const [name, model, key, base_url] = [text("name"), text("model"), text("key"), parseBaseUrl(b.base_url)];
  if (!isPreset(b.preset)) return "ค่าย AI ไม่ถูกต้อง";
  if (!name || name.length > 60) return "ชื่อต้องมี 1–60 ตัวอักษร";
  if (!base_url) return BASE_URL_RULE;
  if (!/^[\w.:/@-]{1,100}$/.test(model)) return "ชื่อโมเดลต้องเป็นอักษรอังกฤษ ตัวเลข หรือ . : / @ _ - ไม่เกิน 100 ตัวอักษร";
  if (key && !/^[\x21-\x7e]{12,500}$/.test(key)) return "API key ต้องเป็นอักษรอังกฤษ ตัวเลข หรือเครื่องหมาย 12–500 ตัวอักษร ไม่มีช่องว่าง";
  return { preset: b.preset, name, base_url, model, key: key || null };
}
const readBody = async (request: Request) => {
  const b: unknown = await request.json().catch(() => null);
  return (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
};
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) < 2 ** 31;

export async function GET() {
  const { error } = await adminSession();
  if (error) return error;
  return withTables(async () => {
    const [setting] = await insightQuery<{ enabled: boolean; provider_id: number | null }>("SELECT enabled, provider_id FROM ai_setting");
    const rows = await insightQuery<ProviderRow>(
      "SELECT id, preset, name, base_url, model, key_cipher, key_last4, updated_by, updated_at FROM ai_provider ORDER BY id");
    const providers = rows.map(({ key_cipher, ...p }) => ({ ...p, key_ok: decryptKey(key_cipher, p.base_url) !== null }));
    return Response.json({ enabled: setting?.enabled ?? false, provider_id: setting?.provider_id ?? null, providers } satisfies AiData);
  });
}

// เพิ่มค่าย ; ยังไม่มีค่ายที่เลือกใช้ = เลือกค่ายนี้ให้
export async function POST(request: Request) {
  const { error, name: by } = await adminSession();
  if (error) return error;
  const f = parseFields(await readBody(request));
  if (typeof f === "string") return fail(f);
  if (!f.key) return fail("ใส่ API key");
  const { key } = f;
  return withTables(async () => {
    const id = await insightTransaction(async (tx) => {
      const [row] = await tx<{ id: number }>(
        `INSERT INTO ai_provider (preset, name, base_url, model, key_cipher, key_last4, updated_by)
VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [f.preset, f.name, f.base_url, f.model, encryptKey(key, f.base_url), key.slice(-4), by]);
      await tx("UPDATE ai_setting SET provider_id = $1, updated_by = $2, updated_at = now() WHERE provider_id IS NULL", [row.id, by]);
      return row.id;
    });
    return Response.json({ id });
  });
}

// { enabled } เปิด/ปิดทั้งระบบ ; { active: id } เลือกค่าย ; { id, ...fields } แก้ค่าย
export async function PATCH(request: Request) {
  const { error, name: by } = await adminSession();
  if (error) return error;
  const b = await readBody(request);

  if (typeof b.enabled === "boolean") {
    return withTables(async () => {
      await insightExecute("UPDATE ai_setting SET enabled = $1, updated_by = $2, updated_at = now()", [b.enabled, by]);
      return Response.json({ ok: true });
    });
  }
  if (isId(b.active)) {
    return withTables(async () => {
      const { rowCount } = await insightExecute(
        "UPDATE ai_setting SET provider_id = p.id, updated_by = $2, updated_at = now() FROM ai_provider p WHERE p.id = $1", [b.active, by]);
      return rowCount ? Response.json({ ok: true }) : NOT_FOUND();
    });
  }
  if (!isId(b.id)) return fail("คำขอไม่ถูกต้อง");
  const f = parseFields(b);
  if (typeof f === "string") return fail(f);
  return withTables(async () => {
    if (f.key) {
      const { rowCount } = await insightExecute(
        `UPDATE ai_provider SET preset = $2, name = $3, base_url = $4, model = $5, key_cipher = $6, key_last4 = $7, updated_by = $8, updated_at = now()
WHERE id = $1`,
        [b.id, f.preset, f.name, f.base_url, f.model, encryptKey(f.key, f.base_url), f.key.slice(-4), by]);
      return rowCount ? Response.json({ ok: true }) : NOT_FOUND();
    }
    // ไม่ใส่ key: แก้ได้เฉพาะเมื่อ base_url เท่าเดิม กันส่ง key เดิมไป host อื่น
    const { rowCount } = await insightExecute(
      "UPDATE ai_provider SET preset = $2, name = $3, model = $5, updated_by = $6, updated_at = now() WHERE id = $1 AND base_url = $4",
      [b.id, f.preset, f.name, f.base_url, f.model, by]);
    if (rowCount) return Response.json({ ok: true });
    const [row] = await insightQuery("SELECT 1 FROM ai_provider WHERE id = $1", [b.id]);
    return row ? fail("เปลี่ยน Base URL ต้องใส่ API key ใหม่") : NOT_FOUND();
  });
}

export async function DELETE(request: Request) {
  const { error } = await adminSession();
  if (error) return error;
  const { id } = await readBody(request);
  if (!isId(id)) return fail("คำขอไม่ถูกต้อง");
  return withTables(async () => {
    const { rowCount } = await insightExecute("DELETE FROM ai_provider WHERE id = $1", [id]);
    return rowCount ? Response.json({ ok: true }) : NOT_FOUND();
  });
}
