import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable, loadDay, MIGRATION, NO_HOSPCODE, NO_ROWS, outcomeError, runSend } from "./job";
import { fingerprintOf, readBoard, sendUrl } from "./send";
import { dayBefore, isIsoDate, parseSkip, type SendLog, type WaitBoardResponse } from "./wait-board";

// เวลารอคอย OPD รายวัน: ดู (ทุกคนที่ login) และส่งเองให้ Digital Board ของจังหวัด (admin, ทีละวัน) ; รอบอัตโนมัติอยู่ใน schedule/

// run_key ผ่าน to_jsonb: ยังไม่รัน migration ของตารางรอบ = null ไม่ทำให้ประวัติและการส่งเองใช้ไม่ได้
const HISTORY_SQL = `SELECT id, rows_n, patients_n, status, http_status, response, sent_by, sent_at, finished_at, to_jsonb(l)->>'run_key' AS run_key
FROM opd_wait_send_log l WHERE record_date = $1 ORDER BY id DESC LIMIT 50`;
async function loadHistory(date: string): Promise<{ rows: SendLog[]; error: null } | { rows: null; error: string }> {
  try {
    return { rows: await insightQuery<SendLog>(HISTORY_SQL, [date]), error: null };
  } catch (e) {
    console.error("opd/wait-board history", e);
    return { rows: null, error: isMissingTable(e) ? MIGRATION : "อ่านประวัติการส่งไม่สำเร็จ จึงส่งไม่ได้" };
  }
}

/** GET ?date=YYYY-MM-DD (ไม่ส่ง = เมื่อวาน) */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return unauthorized();
  const today = todayIso();
  const date = request.nextUrl.searchParams.get("date") ?? dayBefore(today);
  if (!isIsoDate(date) || date > today) return badRequest("date ต้องเป็นวันที่รูปแบบ YYYY-MM-DD ไม่เกินวันนี้");
  try {
    const [day, history] = await Promise.all([loadDay(date), loadHistory(date)]);
    const board = await readBoard(day.hospcode, date);
    const target = sendUrl();
    const reason =
      session.user.role !== "admin" ? "ส่งได้เฉพาะผู้ดูแลระบบ"
      : target.error ?? (!day.validHospcode ? NO_HOSPCODE
      : !day.records.length ? NO_ROWS
      : history.error);
    return Response.json({
      date,
      hospcode: day.hospcode,
      rows: day.rows,
      skipped: day.skipped,
      fingerprint: fingerprintOf(day.records),
      can_send: !reason,
      reason,
      target: target.url,
      history: history.rows,
      board: board.rows,
      board_error: board.error,
    } satisfies WaitBoardResponse);
  } catch (e) {
    console.error("opd/wait-board", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}

/** ส่งข้อมูลทั้งวัน { date, fingerprint, skip? } (skip = รหัสแผนกที่ไม่ส่ง ส่วน fingerprint เป็นของทุกแผนก) ; คำนวณใหม่จาก HOSxP เสมอ ไม่ตรงกับที่ผู้ใช้เห็น = 409 ไม่ส่ง */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return Response.json({ error: "ส่งได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const { date, fingerprint } = body ?? {};
  const skip = parseSkip(body?.skip);
  if (!isIsoDate(date)) return badRequest("date ต้องเป็นวันที่รูปแบบ YYYY-MM-DD");
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint)) return badRequest("fingerprint ไม่ถูกต้อง โหลดหน้าใหม่");
  if (!skip) return badRequest("skip ต้องเป็นรายการรหัสแผนก");
  const today = todayIso();
  if (date > today) return badRequest("ส่งได้ไม่เกินวันนี้");
  const target = sendUrl();
  if (target.url === null) return Response.json({ error: target.error }, { status: 503 });

  const r = await runSend(target.url, {
    date,
    skip,
    by: session.user.name ?? "ไม่ทราบชื่อ",
    userId: session.user.userId,
    // ข้อมูลของวันนี้เปลี่ยนตลอดวัน ถ้าเทียบจะส่งแทบไม่ได้ ; modal บอกว่าส่งตัวเลขล่าสุดตอนกดยืนยัน
    fingerprint: date < today ? fingerprint : undefined,
  });
  if (!r.sent) return Response.json({ error: r.error }, { status: r.status });
  const { status, http_status } = r.outcome;
  const note = r.logged ? "" : " ; บันทึกผลลงประวัติไม่สำเร็จ";
  const error = outcomeError(r.outcome);
  if (!error) return Response.json({ status, http_status, note });
  return Response.json({ status, http_status, error: error + note }, { status: status === "unknown" ? 504 : 502 });
}
