import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../../wait-board/job";
import { loadSchedule } from "../job";
import { loadSettings, LOGS_SQL, MIGRATION, preview, sendNow, telegramConfig } from "./job";
import { nextSlot, plainText, timingError, type TelegramLog, type TelegramResponse } from "./message";

const forbidden = () => Response.json({ error: "ตั้งค่าและส่งได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });

async function load(): Promise<Pick<TelegramResponse, "settings" | "error" | "logs">> {
  try {
    const [set, logs] = await Promise.all([loadSettings(), insightQuery<TelegramLog>(LOGS_SQL)]);
    return set
      ? { settings: { enabled: set.enabled, times: set.times, every: set.every, updated_at: set.updated_at }, error: null, logs }
      : { settings: null, error: "ไม่พบแถวตั้งค่าใน opd_accident_schedule", logs };
  } catch (e) {
    if (isMissingTable(e)) return { settings: null, error: MIGRATION, logs: [] };
    console.error("opd/accident telegram", e);
    return { settings: null, error: "อ่านการตั้งส่ง Telegram ไม่สำเร็จ", logs: [] };
  }
}

/** การตั้งค่าและผลล่าสุด (ทุกคนที่ login) ; ?preview=1 = พร้อมข้อความ ณ ตอนนี้ (อ่าน HOSxP) */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return unauthorized();
  const [state, { s }, message] = await Promise.all([load(), loadSchedule(), request.nextUrl.searchParams.get("preview") === "1" ? preview() : null]);
  return Response.json({
    ...state,
    next: state.settings?.enabled && s ? nextSlot(s, state.settings, Date.now()) : null,
    target_error: telegramConfig().error,
    can_edit: session.user.role === "admin",
    preview: message && "text" in message ? { text: plainText(message.text) } : message,
  } satisfies TelegramResponse);
}

/** retry_at ของรอบเดิมล้างด้วย เพราะรอบก่อนเวลาที่บันทึกไม่ส่งอีก */
const SAVE_SQL = `WITH saved AS (
  UPDATE opd_accident_schedule SET telegram_enabled = $1, telegram_times = $2, telegram_every = $3, telegram_updated_at = now()
  WHERE id = 1 AND telegram_updated_at = $4::timestamptz RETURNING id
), dropped AS (
  UPDATE opd_accident_telegram SET retry_at = NULL WHERE slot IS NOT NULL AND retry_at IS NOT NULL AND EXISTS (SELECT 1 FROM saved)
)
SELECT id FROM saved`;

/** บันทึก { enabled, times, every, updated_at } ; updated_at = ค่าที่โหลดมา ไม่ตรง = มีคนแก้ก่อน (409) */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return forbidden();
  const { enabled, times, every, updated_at } = (await request.json().catch(() => null)) ?? {};
  // แท็บที่เปิดก่อนมีการตั้งเวลาส่งมาแค่ enabled ; null = ยังไม่ได้รัน migration ให้ SQL ตอบ
  if (updated_at !== null && (typeof updated_at !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}$/.test(updated_at))) {
    return badRequest("หน้านี้เก่าแล้ว โหลดหน้าใหม่ก่อนบันทึก");
  }
  if (typeof enabled !== "boolean") return badRequest("enabled ต้องเป็น true หรือ false");
  const invalid = timingError({ times, every });
  if (invalid) return badRequest(invalid);
  const { error } = telegramConfig();
  if (enabled && error) return Response.json({ error }, { status: 503 });
  try {
    const saved = await insightQuery(SAVE_SQL, [enabled, [...times].sort().join(","), every, updated_at]);
    if (!saved.length) return Response.json({ error: "การตั้งค่านี้ถูกเปลี่ยนก่อนหน้า ยังไม่ได้บันทึก" }, { status: 409 });
    return Response.json({ ok: true });
  } catch (e) {
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    console.error("opd/accident telegram save", e);
    return Response.json({ error: "บันทึกไม่สำเร็จ" }, { status: 500 });
  }
}

/** ส่งตอนนี้ ; เริ่มส่งแล้วตอบ 200 ทุกผล (ดู status) */
export async function POST() {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return forbidden();
  const cfg = telegramConfig();
  if (cfg.error !== null) return Response.json({ error: cfg.error }, { status: 503 });
  try {
    const r = await sendNow(cfg, session.user.name ?? "ไม่ทราบชื่อ", session.user.userId);
    return Response.json(r, { status: "error" in r ? 409 : 200 });
  } catch (e) {
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    console.error("opd/accident telegram send", e);
    return Response.json({ error: "บันทึกผลไม่ได้ ข้อความอาจส่งแล้ว ดูในกลุ่มก่อนส่งซ้ำ" }, { status: 500 });
  }
}
