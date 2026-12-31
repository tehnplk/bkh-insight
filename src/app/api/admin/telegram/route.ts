import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { isStamp, type TelegramLog } from "@/app/api/opd/_lib/telegram";
import { telegramConfig } from "@/app/api/opd/_lib/telegram-send";
import { isMissingTable } from "@/app/api/opd/wait-board/job";
import { accidentPicture, loadSettings, LOGS_SQL, MIGRATION, NO_ROW, picture, sendNow } from "./job";
import { dateOf, isDay, nextRound, roundsError, sortRounds, type DashboardResponse } from "./picture";

// proxy.ts กันไว้แล้ว แต่ route ใต้ /api/admin ต้องเช็คเองซ้ำ (เหมือน /api/admin/ai)
async function adminSession() {
  const session = await auth();
  if (!session) return { error: Response.json({ error: "unauthorized" }, { status: 401 }) };
  if (session.user.role !== "admin") return { error: Response.json({ error: "forbidden" }, { status: 403 }) };
  return { user: session.user };
}
const fail = (error: string, status = 400) => Response.json({ error }, { status });
const BAD_DAY = "day ต้องเป็น today หรือ yesterday";

async function load(): Promise<Pick<DashboardResponse, "settings" | "error" | "logs">> {
  try {
    const [set, logs] = await Promise.all([loadSettings(), insightQuery<TelegramLog>(LOGS_SQL)]);
    return set
      ? { settings: { enabled: set.enabled, rounds: set.rounds, accident: set.accident, updated_at: set.updated_at }, error: null, logs }
      : { settings: null, error: NO_ROW, logs };
  } catch (e) {
    if (isMissingTable(e)) return { settings: null, error: MIGRATION, logs: [] };
    console.error("admin/telegram", e);
    return { settings: null, error: "อ่านการตั้งส่งไม่สำเร็จ", logs: [] };
  }
}

const image = (png: Buffer) => new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "no-store" } });

/** การตั้งค่าและผลล่าสุด ; ?preview=today|yesterday|accident = ภาพ PNG ณ ตอนนี้ (อ่าน HOSxP) ; accident นอกช่วง = 404 */
export async function GET(request: NextRequest) {
  const { error } = await adminSession();
  if (error) return error;
  const day = request.nextUrl.searchParams.get("preview");
  if (day === "accident") {
    const p = await accidentPicture(Date.now());
    if (p.error !== null) return fail(p.error, 503);
    return p.png ? image(p.png) : fail("วันนี้อยู่นอกช่วงที่ตั้งไว้ที่ /opd/accident จึงไม่แนบภาพนี้", 404);
  }
  if (day !== null) {
    if (!isDay(day)) return fail(BAD_DAY);
    const p = await picture(dateOf(day, Date.now()));
    return p.error !== null ? fail(p.error, 503) : image(p.png);
  }
  const state = await load();
  return Response.json({
    ...state,
    next: state.settings?.enabled ? nextRound(state.settings.rounds, Date.now()) : null,
    target_error: telegramConfig().error,
  } satisfies DashboardResponse);
}

/** retry_at ของรอบเดิมล้างด้วย เพราะรอบก่อนเวลาที่บันทึกไม่ส่งอีก */
const SAVE_SQL = `WITH saved AS (
  UPDATE telegram_dashboard SET enabled = $1, rounds = $2::jsonb, accident = $3, updated_by = $4, updated_at = now()
  WHERE id = 1 AND updated_at = $5::timestamptz RETURNING id
), dropped AS (
  UPDATE telegram_dashboard_log SET retry_at = NULL WHERE slot IS NOT NULL AND retry_at IS NOT NULL AND EXISTS (SELECT 1 FROM saved)
)
SELECT id FROM saved`;

/** บันทึก { enabled, rounds: { time, day }[], accident, updated_at } ; updated_at = ค่าที่โหลดมา ไม่ตรง = มีคนแก้ก่อน (409) */
export async function PUT(request: Request) {
  const { error: denied, user } = await adminSession();
  if (denied) return denied;
  const { enabled, rounds, accident, updated_at } = (await request.json().catch(() => null)) ?? {};
  if (!isStamp(updated_at)) return fail("ไม่มี updated_at โหลดหน้าใหม่ก่อนบันทึก");
  if (typeof enabled !== "boolean") return fail("enabled ต้องเป็น true หรือ false");
  if (typeof accident !== "boolean") return fail("accident ต้องเป็น true หรือ false");
  const invalid = roundsError(rounds);
  if (invalid) return fail(invalid);
  const { error } = telegramConfig();
  if (enabled && error) return fail(error, 503);
  try {
    const saved = await insightQuery(SAVE_SQL, [enabled, JSON.stringify(sortRounds(rounds)), accident, user.name ?? "ไม่ทราบชื่อ", updated_at]);
    return saved.length ? Response.json({ ok: true }) : fail("การตั้งค่านี้ถูกเปลี่ยนก่อนหน้า ยังไม่ได้บันทึก", 409);
  } catch (e) {
    if (isMissingTable(e)) return fail(MIGRATION, 503);
    console.error("admin/telegram save", e);
    return fail("บันทึกไม่สำเร็จ", 500);
  }
}

/** ส่งตอนนี้ { day } ตามการตั้งค่าที่บันทึกไว้ ; เริ่มส่งแล้วตอบ 200 ทุกผล (ดู status) */
export async function POST(request: Request) {
  const { error: denied, user } = await adminSession();
  if (denied) return denied;
  const day = (await request.json().catch(() => null))?.day;
  if (!isDay(day)) return fail(BAD_DAY);
  const cfg = telegramConfig();
  if (cfg.error !== null) return fail(cfg.error, 503);
  try {
    const reply = await sendNow(cfg, day, user.name ?? "ไม่ทราบชื่อ", user.userId);
    return "error" in reply ? fail(reply.error, 503) : Response.json(reply);
  } catch (e) {
    if (isMissingTable(e)) return fail(MIGRATION, 503);
    console.error("admin/telegram send", e);
    return fail("บันทึกผลไม่ได้ ภาพอาจส่งแล้ว ดูในกลุ่มก่อนส่งซ้ำ", 500);
  }
}
