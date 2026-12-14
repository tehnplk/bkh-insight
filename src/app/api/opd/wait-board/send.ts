import { createHash } from "node:crypto";
import { BOARD_URL, parseBoard, type BoardRow, type SendRecord, type SendStatus } from "./wait-board";

// ติดต่อกระดานจังหวัด: GET อ่าน และ POST ส่งเท่านั้น ห้ามใช้ DELETE ของจังหวัด (ระบุแค่ hospcode = ลบข้อมูลทั้งโรงพยาบาล)

const READ_MS = 10_000;
const SEND_MS = 30_000;
const RESPONSE_MAX = 2_000;

/** ปลายทางการส่งจาก env PLK_OPD_WAIT_URL ; ไม่ตั้งหรือไม่ใช่ https = ปิดการส่ง */
export function sendUrl(raw = process.env.PLK_OPD_WAIT_URL): { url: string; error: null } | { url: null; error: string } {
  if (!raw?.trim()) return { url: null, error: "ยังไม่ได้ตั้งค่า PLK_OPD_WAIT_URL จึงปิดการส่งไว้" };
  const url = URL.parse(raw.trim());
  if (url?.protocol !== "https:") return { url: null, error: "PLK_OPD_WAIT_URL ต้องเป็น URL แบบ https" };
  return { url: url.href, error: null };
}

export const fingerprintOf = (records: SendRecord[]) => createHash("sha256").update(JSON.stringify(records)).digest("hex");

const why = (e: unknown, ms: number) => {
  if ((e as Error).name === "TimeoutError") return `ไม่ตอบภายใน ${ms / 1000} วินาที`;
  return ((e as Error).cause as { code?: string } | undefined)?.code ?? (e as Error).message;
};

/** GET ของจังหวัดคืนทุกโรงพยาบาลทุกวัน (กรองด้วย query ไม่ได้) จึงกรองเอง */
export async function readBoard(hospcode: string, date: string): Promise<{ rows: BoardRow[]; error: null } | { rows: null; error: string }> {
  try {
    const res = await fetch(sendUrl().url ?? BOARD_URL, { cache: "no-store", signal: AbortSignal.timeout(READ_MS) });
    if (!res.ok) return { rows: null, error: `HTTP ${res.status}` };
    return { rows: parseBoard(await res.json(), hospcode, date), error: null };
  } catch (e) {
    return { rows: null, error: why(e, READ_MS) };
  }
}

export type Outcome = { status: Exclude<SendStatus, "pending">; http_status: number | null; response: string | null };

/** ส่งทั้งวันในคำขอเดียว ไม่ลองซ้ำ ; ไม่ได้คำตอบ = unknown เพราะจังหวัดอาจรับไปแล้ว */
export async function postRecords(url: string, records: SendRecord[]): Promise<Outcome> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(records),
      redirect: "manual", // ไม่ตามไปที่อื่นนอกจาก URL ที่ตั้งไว้ ; 3xx = ไม่สำเร็จ
      cache: "no-store",
      signal: AbortSignal.timeout(SEND_MS),
    });
    // ได้ status แล้วถือว่ารู้ผล แม้อ่านเนื้อหาไม่จบ ; PostgreSQL text เก็บ NUL ไม่ได้
    const text = (await res.text().catch(() => "")).replaceAll("\0", "").slice(0, RESPONSE_MAX);
    return { status: res.ok ? "sent" : "rejected", http_status: res.status, response: text || null };
  } catch (e) {
    return { status: "unknown", http_status: null, response: why(e, SEND_MS) };
  }
}
