import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { hisQuery, insightExclusive, insightQuery, InsightBusyError } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { fingerprintOf, postRecords, readBoard, sendUrl, type Outcome } from "./send";
import { DAY_SQL } from "./sql";
import { buildDay, dayBefore, isIsoDate, parseSkip, sendRows, summarize, toRecords, type RawRow, type SendLog, type WaitBoardResponse } from "./wait-board";

// เวลารอคอย OPD รายวัน: ดู (ทุกคนที่ login) และส่งให้ Digital Board ของจังหวัด (admin, ส่งเองทีละวัน ยังไม่มีส่งอัตโนมัติ)
// ผลไม่ย้อนเข้า HOSxP จึงบันทึกทุกครั้งที่ส่งใน opd_wait_send_log

/** นานกว่า timeout ของการส่ง (30 วินาที) + อ่าน HOSxP */
const JOB_MS = 90_000;
const MIGRATION = "ยังไม่ได้รัน migration บันทึกการส่ง (202612141800_opd_wait_send_log.sql)";
const NO_HOSPCODE = "ไม่พบรหัสหน่วยบริการ 5 หลักใน HOSxP (opdconfig)";
const NO_ROWS = "ไม่มีข้อมูลผู้ป่วยของวันนี้ให้ส่ง";

const isMissingTable = (e: unknown) => (e as { code?: string }).code === "42P01";

async function loadDay(date: string) {
  const [[cfg], raws] = await Promise.all([
    hisQuery<{ hospitalcode: string | null }>("SELECT hospitalcode FROM opdconfig LIMIT 1"),
    hisQuery<RawRow>(DAY_SQL, [date]),
  ]);
  const hospcode = String(cfg?.hospitalcode ?? "").trim();
  const day = buildDay(raws);
  return { ...day, hospcode, records: toRecords(day.rows, hospcode, date), validHospcode: /^\d{5}$/.test(hospcode) };
}

const HISTORY_SQL = `SELECT id, rows_n, patients_n, status, http_status, response, sent_by, sent_at, finished_at
FROM opd_wait_send_log WHERE record_date = $1 ORDER BY id DESC LIMIT 50`;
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
      : target.error ?? (date >= today ? "วันนี้ยังไม่จบ ส่งได้ตั้งแต่พรุ่งนี้"
      : !day.validHospcode ? NO_HOSPCODE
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

const INSERT_SQL = `INSERT INTO opd_wait_send_log (record_date, hospcode, rows_n, patients_n, payload, sent_by, sent_user_id)
VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) RETURNING id`;
const UPDATE_SQL = "UPDATE opd_wait_send_log SET status = $2, http_status = $3, response = $4, finished_at = now() WHERE id = $1";

/** คำตอบตามผลที่จังหวัดตอบ ; logged = false : ส่งแล้วแต่บันทึกผลไม่ได้ (แถวใน log ค้างเป็น pending) */
function reply(o: Outcome, logged: boolean) {
  const note = logged ? "" : " ; บันทึกผลลงประวัติไม่สำเร็จ";
  const { status, http_status } = o;
  if (status === "sent") return Response.json({ status, http_status, note });
  if (status === "unknown") {
    return Response.json({ status, error: `ไม่ทราบผลการส่ง (${o.response}) จังหวัดอาจรับข้อมูลแล้ว ตรวจกระดานก่อนส่งซ้ำ${note}` }, { status: 504 });
  }
  const check = http_status! >= 500 ? " ตรวจกระดานก่อนส่งซ้ำ" : "";
  return Response.json({ status, http_status, error: `จังหวัดไม่รับข้อมูล (HTTP ${http_status})${check}${note}` }, { status: 502 });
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
  if (date >= todayIso()) return badRequest("ส่งได้เฉพาะวันก่อนวันนี้");
  const target = sendUrl();
  if (target.url === null) return Response.json({ error: target.error }, { status: 503 });

  // อยู่นอก lock: connection ของ lock หลุดหลังส่งแล้ว ยังต้องบอกผลที่จังหวัดตอบ
  const run: { sending: boolean; outcome?: Outcome } = { sending: false };
  try {
    return await insightExclusive("opd_wait_send", JOB_MS, async (db) => {
      const day = await loadDay(date);
      if (!day.validHospcode) return Response.json({ error: NO_HOSPCODE }, { status: 500 });
      if (!day.records.length) return badRequest(NO_ROWS);
      if (fingerprintOf(day.records) !== fingerprint) {
        return Response.json({ error: "ข้อมูลใน HOSxP เปลี่ยนจากที่แสดง ยังไม่ได้ส่ง ตรวจตัวเลขใหม่แล้วยืนยันอีกครั้ง" }, { status: 409 });
      }
      const rows = sendRows(day.rows, skip);
      if (!rows.length) return badRequest("ไม่ได้เลือกแผนกที่จะส่ง");
      const records = toRecords(rows, day.hospcode, date);
      // บันทึกก่อนส่ง: process ตายระหว่างส่งก็ยังเหลือแถว pending
      const [log] = await db.query<{ id: string }>(INSERT_SQL, [
        date, day.hospcode, records.length, summarize(rows).total.patients, JSON.stringify(records), session.user.name ?? "ไม่ทราบชื่อ", session.user.userId ?? null,
      ]);
      run.sending = true;
      run.outcome = await postRecords(target.url, records);
      await db.query(UPDATE_SQL, [log.id, run.outcome.status, run.outcome.http_status, run.outcome.response]);
      return reply(run.outcome, true);
    });
  } catch (e) {
    if (e instanceof InsightBusyError) return Response.json({ error: "มีการส่งข้อมูลทำอยู่ รอให้เสร็จแล้วดูประวัติการส่งก่อนลองใหม่" }, { status: 409 });
    console.error("opd/wait-board send", e);
    if (run.sending) return reply(run.outcome ?? { status: "unknown", http_status: null, response: "การเชื่อมต่อฐานข้อมูลหลุด" }, false);
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    return Response.json({ error: `ยังไม่ได้ส่ง: ${(e as Error).message}` }, { status: 500 });
  }
}
