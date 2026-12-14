import { auth } from "@/auth";
import { hisQuery, insightQuery } from "@/lib/db";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../job";
import { sendUrl } from "../send";
import { parseSkip } from "../wait-board";
import { SCHEDULE_SQL } from "./runner";
import { nextRun, parseSettings, type Schedule, type ScheduleResponse } from "./schedule";

const MIGRATION = "ยังไม่ได้รัน migration รอบส่งอัตโนมัติ (202612142000_opd_wait_schedule.sql)";

async function loadSchedule(): Promise<{ schedule: Schedule; error: null } | { schedule: null; error: string }> {
  try {
    const [schedule] = await insightQuery<Schedule>(SCHEDULE_SQL);
    return schedule ? { schedule, error: null } : { schedule: null, error: "ไม่พบแถวตั้งค่าใน opd_wait_schedule" };
  } catch (e) {
    if (isMissingTable(e)) return { schedule: null, error: MIGRATION };
    console.error("opd/wait-board schedule", e);
    return { schedule: null, error: "อ่านรอบส่งอัตโนมัติไม่สำเร็จ" };
  }
}

/** HOSxP ล่มก็ยังดูและปิดรอบได้ */
const loadDepartments = () =>
  hisQuery<{ code: string; name: string }>("SELECT spclty AS code, name FROM spclty ORDER BY spclty").catch((e) => {
    console.error("opd/wait-board schedule departments", e);
    return null;
  });

export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  const [{ schedule, error }, departments] = await Promise.all([loadSchedule(), loadDepartments()]);
  return Response.json({
    schedule,
    error,
    next: schedule && nextRun(schedule, Date.now()),
    target_error: sendUrl().error,
    can_edit: session.user.role === "admin",
    departments,
  } satisfies ScheduleResponse);
}

const SAVE_SQL = `UPDATE opd_wait_schedule
SET enabled = $1, rounds = $2::jsonb, skip = $3::text[], skip_weekend = $4, updated_by = $5, updated_at = now()
WHERE id = 1 AND updated_at = $6::timestamptz RETURNING id`;

/** บันทึกทั้งชุด { enabled, rounds, skip, skip_weekend, updated_at } ; updated_at = ค่าที่โหลดมา ไม่ตรง = มีคนแก้ก่อน (409) */
export async function PUT(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return Response.json({ error: "ตั้งเวลาส่งได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const { value, error } = parseSettings(body);
  if (error !== null) return badRequest(error);
  const skip = Array.isArray(body.skip) && parseSkip(body.skip);
  if (!skip) return badRequest("skip ต้องเป็นรายการรหัสแผนก");
  if (typeof body.updated_at !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}$/.test(body.updated_at)) {
    return badRequest("updated_at ไม่ถูกต้อง โหลดหน้าใหม่");
  }
  try {
    const saved = await insightQuery(SAVE_SQL, [value.enabled, JSON.stringify(value.rounds), skip, value.skip_weekend, session.user.name ?? "ไม่ทราบชื่อ", body.updated_at]);
    if (!saved.length) return Response.json({ error: "มีผู้แก้การตั้งเวลาส่งก่อนหน้านี้ ยังไม่ได้บันทึก" }, { status: 409 });
    return Response.json({ ok: true });
  } catch (e) {
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    console.error("opd/wait-board schedule save", e);
    return Response.json({ error: "บันทึกไม่สำเร็จ" }, { status: 500 });
  }
}
