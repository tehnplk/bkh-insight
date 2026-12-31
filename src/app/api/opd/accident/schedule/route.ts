import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../../wait-board/job";
import { nextRun, settingsError, type ScheduleResponse } from "../accident";
import { loadSchedule, MIGRATION } from "../job";
import { tokenConfig } from "../send";

/** การตั้งส่งอัตโนมัติและ 24 รอบล่าสุด (ทุกคนที่ login) */
export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  const { s, runs, error } = await loadSchedule();
  return Response.json({
    schedule: s && { enabled: s.enabled, start_date: s.start_date, end_date: s.end_date, off_reason: s.off_reason, updated_by: s.updated_by, updated_at: s.updated_at, last_at: s.last_at },
    runs,
    error,
    next: s && nextRun(s, Date.now()),
    target_error: tokenConfig().error,
    can_edit: session.user.role === "admin",
  } satisfies ScheduleResponse);
}

const SAVE_SQL = `UPDATE opd_accident_schedule
SET enabled = $1, start_date = $2, end_date = $3, off_reason = CASE WHEN $1 THEN NULL ELSE off_reason END, updated_by = $4, updated_at = now()
WHERE id = 1 AND updated_at = $5::timestamptz RETURNING id`;

/** บันทึก { enabled, start_date, end_date, updated_at } ; updated_at = ค่าที่โหลดมา ไม่ตรง = มีคนแก้ก่อน (409) */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return Response.json({ error: "ตั้งส่งอัตโนมัติได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const error = settingsError(body, Date.now());
  if (error) return badRequest(error);
  if (typeof body.updated_at !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}$/.test(body.updated_at)) {
    return badRequest("updated_at ไม่ถูกต้อง โหลดหน้าใหม่");
  }
  const cfg = tokenConfig();
  if (body.enabled && cfg.error !== null) return Response.json({ error: cfg.error }, { status: 503 });
  try {
    const saved = await insightQuery(SAVE_SQL, [body.enabled, body.start_date, body.end_date, session.user.name ?? "ไม่ทราบชื่อ", body.updated_at]);
    if (!saved.length) return Response.json({ error: "การตั้งค่านี้ถูกเปลี่ยนก่อนหน้า ยังไม่ได้บันทึก" }, { status: 409 });
    return Response.json({ ok: true });
  } catch (e) {
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    console.error("opd/accident schedule save", e);
    return Response.json({ error: "บันทึกไม่สำเร็จ" }, { status: 500 });
  }
}
