import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../../wait-board/job";
import { loadSchedule } from "../job";
import { ENABLED_SQL, LOGS_SQL, MIGRATION, preview, sendNow, telegramConfig } from "./job";
import { nextSlot, plainText, type TelegramLog, type TelegramResponse } from "./message";

const forbidden = () => Response.json({ error: "ตั้งค่าและส่งได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });

async function load(): Promise<Pick<TelegramResponse, "enabled" | "error" | "logs">> {
  try {
    const [[row], logs] = await Promise.all([insightQuery<{ telegram_enabled: boolean }>(ENABLED_SQL), insightQuery<TelegramLog>(LOGS_SQL)]);
    return row ? { enabled: row.telegram_enabled, error: null, logs } : { enabled: null, error: "ไม่พบแถวตั้งค่าใน opd_accident_schedule", logs };
  } catch (e) {
    if (isMissingTable(e)) return { enabled: null, error: MIGRATION, logs: [] };
    console.error("opd/accident telegram", e);
    return { enabled: null, error: "อ่านการตั้งส่ง Telegram ไม่สำเร็จ", logs: [] };
  }
}

/** การตั้งค่าและผลล่าสุด (ทุกคนที่ login) ; ?preview=1 = พร้อมข้อความ ณ ตอนนี้ (อ่าน HOSxP) */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return unauthorized();
  const [state, { s }, message] = await Promise.all([load(), loadSchedule(), request.nextUrl.searchParams.get("preview") === "1" ? preview() : null]);
  return Response.json({
    ...state,
    next: state.enabled && s ? nextSlot(s, Date.now()) : null,
    target_error: telegramConfig().error,
    can_edit: session.user.role === "admin",
    preview: message && "text" in message ? { text: plainText(message.text) } : message,
  } satisfies TelegramResponse);
}

/** เปิดหรือปิดรอบอัตโนมัติ { enabled } */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return forbidden();
  const enabled = (await request.json().catch(() => null))?.enabled;
  if (typeof enabled !== "boolean") return badRequest("enabled ต้องเป็น true หรือ false");
  const { error } = telegramConfig();
  if (enabled && error) return Response.json({ error }, { status: 503 });
  try {
    const saved = await insightQuery("UPDATE opd_accident_schedule SET telegram_enabled = $1 WHERE id = 1 RETURNING id", [enabled]);
    if (!saved.length) throw new Error("no opd_accident_schedule row");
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
