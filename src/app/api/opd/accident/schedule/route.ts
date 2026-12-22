import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../../wait-board/job";
import { nextRun, settingsError, type RunLog, type Schedule, type ScheduleResponse } from "../accident";
import { MIGRATION, SCHEDULE_SQL } from "../job";
import { tokenConfig } from "../send";

const RUNS_SQL = `SELECT s.id, s.auto, s.start_date, s.end_date, s.status, s.total_n, s.sync_ok, s.message, s.sent_by, s.started_at,
  s.status = 'pending' AND s.started_at > now() - interval '11 minutes' AS running, n.sent_n, n.failed_n, n.skipped_n,
  COALESCE((SELECT json_agg(p) FROM (
    SELECT r.vn, r.visit_date, r.result, r.http_status, r.message FROM opd_accident_send_row r
    WHERE r.send_id = s.id AND r.result <> 'sent' ORDER BY r.vn LIMIT 50) p), '[]') AS problems
FROM (SELECT * FROM opd_accident_send ORDER BY id DESC LIMIT 24) s
CROSS JOIN LATERAL (
  SELECT (count(*) FILTER (WHERE r.result = 'sent'))::int AS sent_n, (count(*) FILTER (WHERE r.result = 'failed'))::int AS failed_n,
    (count(*) FILTER (WHERE r.result = 'skipped'))::int AS skipped_n
  FROM opd_accident_send_row r WHERE r.send_id = s.id
) n
ORDER BY s.id DESC`;

async function load(): Promise<{ s: Schedule | null; runs: RunLog[]; error: string | null }> {
  try {
    const [[s], runs] = await Promise.all([insightQuery<Schedule>(SCHEDULE_SQL), insightQuery<RunLog>(RUNS_SQL)]);
    return { s: s ?? null, runs, error: s ? null : "ไม่พบแถวตั้งค่าใน opd_accident_schedule" };
  } catch (e) {
    if (isMissingTable(e)) return { s: null, runs: [], error: MIGRATION };
    console.error("opd/accident schedule", e);
    return { s: null, runs: [], error: "อ่านการตั้งส่งอัตโนมัติและประวัติไม่สำเร็จ" };
  }
}

/** การตั้งส่งอัตโนมัติและ 24 รอบล่าสุด (ทุกคนที่ login) */
export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  const { s, runs, error } = await load();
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
