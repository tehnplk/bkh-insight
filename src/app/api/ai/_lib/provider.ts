import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { insightQuery } from "@/lib/db";
import { PRESETS, type PresetKey } from "./presets";

// เรียกค่าย AI และเก็บ API key ; ห้าม log ข้อความคำสั่ง คำตอบ key หรือข้อความ error ของค่าย (อาจมี key หรือข้อความคำสั่งปน)

/* ---------- API key ---------- */

function cipherKey(): Buffer {
  if (!process.env.AUTH_SECRET) throw new Error("AUTH_SECRET is not set");
  return Buffer.from(hkdfSync("sha256", process.env.AUTH_SECRET, "", "bkh-insight/ai-provider-key/v1", 32));
}

/** AES-256-GCM base64(iv|tag|data) ผูกกับ base_url (AAD): แก้ URL ในฐานตรงๆ แล้วถอด key ไปส่ง host อื่นไม่ได้ */
export function encryptKey(key: string, baseUrl: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", cipherKey(), iv).setAAD(Buffer.from(baseUrl));
  const data = Buffer.concat([c.update(key, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}

/** ถอดไม่ได้ (AUTH_SECRET เปลี่ยน หรือข้อมูล/base_url ถูกแก้) = null */
export function decryptKey(cipher: string, baseUrl: string): string | null {
  try {
    const b = Buffer.from(cipher, "base64");
    const d = createDecipheriv("aes-256-gcm", cipherKey(), b.subarray(0, 12), { authTagLength: 16 })
      .setAAD(Buffer.from(baseUrl))
      .setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/* ---------- การตั้งค่าในฐาน insight ---------- */

/** ข้อความของ error นี้แสดงให้ผู้ใช้ได้ */
export class AiError extends Error {}
/** ใช้ AI ไม่ได้เพราะการตั้งค่า (route ตอบ 503) */
export class AiSetupError extends AiError {}

export const KEY_LOST = "ถอดรหัส API key ไม่ได้ (AUTH_SECRET เปลี่ยน) ให้ใส่ key ใหม่";
export const notMigrated = (e: unknown) => (e as { code?: string } | null)?.code === "42P01";

export type ProviderRow = {
  id: number; preset: PresetKey; name: string; base_url: string; model: string;
  key_cipher: string; key_last4: string; updated_by: string; updated_at: string;
};
export type Target = Pick<ProviderRow, "preset" | "base_url" | "model"> & { key: string };

export function targetOf(p: Pick<ProviderRow, "preset" | "base_url" | "model" | "key_cipher">): Target {
  const key = decryptKey(p.key_cipher, p.base_url);
  if (key === null) throw new AiSetupError(KEY_LOST);
  return { preset: p.preset, base_url: p.base_url, model: p.model, key };
}

/** ค่ายที่เลือกใช้อยู่ ; ปิดอยู่ ยังไม่ตั้ง หรือยังไม่รัน migration = AiSetupError */
export async function activeTarget(): Promise<Target> {
  let row: (ProviderRow & { enabled: boolean }) | undefined;
  try {
    [row] = await insightQuery<ProviderRow & { enabled: boolean }>(
      "SELECT s.enabled, p.preset, p.base_url, p.model, p.key_cipher FROM ai_setting s LEFT JOIN ai_provider p ON p.id = s.provider_id");
  } catch (e) {
    throw new AiSetupError(notMigrated(e) ? "ยังไม่ได้ตั้งค่า AI" : "อ่านการตั้งค่า AI ไม่สำเร็จ");
  }
  if (!row?.key_cipher) throw new AiSetupError("ยังไม่ได้ตั้งค่า AI");
  if (!row.enabled) throw new AiSetupError("ผู้ดูแลระบบปิดการใช้ AI อยู่");
  return targetOf(row);
}

/* ---------- เรียกค่าย ---------- */

const TIMEOUT_MS = 15_000;
const MAX_REPLY_BYTES = 256 * 1024;

function httpReason(status: number): string {
  if (status === 401 || status === 403) return `ค่าย AI ไม่รับ API key (HTTP ${status})`;
  if (status === 402) return "เครดิตของค่าย AI หมด (HTTP 402)";
  if (status === 429) return "ค่าย AI จำกัดการใช้งานอยู่ ลองอีกครั้งภายหลัง (HTTP 429)";
  if (status >= 500) return `ค่าย AI ขัดข้องชั่วคราว (HTTP ${status})`;
  return `ค่าย AI ไม่รับคำขอ ตรวจ Base URL และชื่อโมเดล (HTTP ${status})`;
}

async function readLimited(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_REPLY_BYTES) throw new AiError("คำตอบของค่าย AI ใหญ่เกินไป");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function call(t: Target, path: string, body: object | null, signal: AbortSignal): Promise<unknown> {
  let raw: string;
  try {
    const res = await fetch(t.base_url + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${t.key}`, ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
      redirect: "error", // ไม่ตามไป host อื่น เพราะข้อความคำสั่งจะไปด้วย
      cache: "no-store",
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new AiError(httpReason(res.status));
    }
    raw = await readLimited(res);
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(signal.aborted ? `ค่าย AI ไม่ตอบภายใน ${TIMEOUT_MS / 1000} วินาที` : "ติดต่อค่าย AI ไม่ได้");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new AiError("อ่านคำตอบของค่าย AI ไม่ได้");
  }
}

/** ข้อความตอบของโมเดล ; ว่าง = ลองใหม่หนึ่งครั้ง (JSON mode ของ DeepSeek ตอบว่างได้) ภายในเวลารวมเดียวกัน */
export async function complete(t: Target, system: string, user: string): Promise<string> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const messages = [{ role: "system", content: system }, { role: "user", content: user }];
  const body = { model: t.model, messages, ...PRESETS[t.preset].extra(t.model) };
  for (let i = 0; i < 2; i++) {
    const reply = (await call(t, "/chat/completions", body, signal)) as { choices?: { message?: { content?: unknown } }[] } | null;
    const content = reply?.choices?.[0]?.message?.content;
    if (typeof content === "string" && content.trim()) return content;
  }
  throw new AiError("ค่าย AI ตอบกลับว่าง");
}

/** ชื่อโมเดลจาก GET /models */
export async function listModels(t: Target): Promise<string[]> {
  const reply = (await call(t, "/models", null, AbortSignal.timeout(TIMEOUT_MS))) as { data?: unknown } | null;
  const data: unknown[] = Array.isArray(reply?.data) ? reply.data : [];
  const ids = data.flatMap((m) => (typeof (m as { id?: unknown } | null)?.id === "string" ? [(m as { id: string }).id] : []));
  if (!ids.length) throw new AiError("ค่ายนี้ไม่ส่งรายชื่อโมเดล ให้พิมพ์ชื่อโมเดลเอง");
  return ids.sort().slice(0, 300);
}
