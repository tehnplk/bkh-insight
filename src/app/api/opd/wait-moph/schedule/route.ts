import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../../wait-board/job";
import { sendConfig } from "../send";
import { loadSent, SCHEDULE_SQL } from "./runner";
import { incompleteDates, lastRun, nextRun, pausedUntil, settingsError, type Schedule, type ScheduleResponse } from "./schedule";

const MIGRATION = "ยังไม่ได้รัน migration ส่งอัตโนมัติ (202612221800_opd_wait_moph_schedule.sql)";

async function loadSchedule(): Promise<{ s: Schedule; error: null } | { s: null; error: string }> {
  try {
    const [s] = await insightQuery<Schedule>(SCHEDULE_SQL);
    return s ? { s, error: null } : { s: null, error: "ไม่พบแถวตั้งค่าใน opd_wait_moph_schedule" };
  } catch (e) {
    if (isMissingTable(e)) return { s: null, error: MIGRATION };
    console.error("opd/wait-moph schedule", e);
    return { s: null, error: "อ่านการตั้งเวลาส่งไม่สำเร็จ" };
  }
}

async function loadIncomplete(s: Schedule, now: number) {
  if (!s.first_enabled_on) return []; // ไม่เคยเปิด
  try {
    return incompleteDates(s, await loadSent(insightQuery, todayIso()), now);
  } catch (e) {
    console.error("opd/wait-moph schedule incomplete", e);
    return null;
  }
}

export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  const { s, error } = await loadSchedule();
  const now = Date.now();
  return Response.json({
    schedule: s && { enabled: s.enabled, send_time: s.send_time, paused_until: pausedUntil(s, now), updated_by: s.updated_by, updated_at: s.updated_at },
    error,
    next: s && nextRun(s, now),
    last: s && lastRun(s, now),
    incomplete: s && (await loadIncomplete(s, now)),
    target_error: sendConfig().error,
    can_edit: session.user.role === "admin",
  } satisfies ScheduleResponse);
}

const SAVE_SQL = `UPDATE opd_wait_moph_schedule
SET enabled = $1, send_time = $2, paused_until = $3::date,
  first_enabled_on = CASE WHEN $1 THEN COALESCE(first_enabled_on, (now() AT TIME ZONE 'Asia/Bangkok')::date) ELSE first_enabled_on END,
  updated_by = $4, updated_at = now()
WHERE id = 1 AND updated_at = $5::timestamptz RETURNING id`;

/** บันทึก { enabled, send_time, paused_until, his_connect_off, updated_at } ; updated_at = ค่าที่โหลดมา ไม่ตรง = มีคนแก้ก่อน (409) */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return Response.json({ error: "ตั้งเวลาส่งได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const error = settingsError(body, Date.now());
  if (error) return badRequest(error);
  if (typeof body.updated_at !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}$/.test(body.updated_at)) {
    return badRequest("updated_at ไม่ถูกต้อง โหลดหน้าใหม่");
  }
  try {
    const saved = await insightQuery(SAVE_SQL, [body.enabled, body.send_time, body.paused_until, session.user.name ?? "ไม่ทราบชื่อ", body.updated_at]);
    if (!saved.length) return Response.json({ error: "มีผู้แก้การตั้งเวลาส่งก่อนหน้านี้ ยังไม่ได้บันทึก" }, { status: 409 });
    return Response.json({ ok: true });
  } catch (e) {
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    console.error("opd/wait-moph schedule save", e);
    return Response.json({ error: "บันทึกไม่สำเร็จ" }, { status: 500 });
  }
}
