import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../wait-board/job";
import { dayBefore, isIsoDate } from "../wait-board/wait-board";
import { loadPayload, MIGRATION, NO_HOSPCODE, NO_ROWS, runSend, validHospcode } from "./job";
import { countStages, type MophSend, type SendReply, type WaitMophResponse } from "./moph";
import { fingerprintOf, sendConfig } from "./send";

// เวลารอคอยราย visit ของส่วนกลาง: ดู (ทุกคนที่ login) และส่งเอง (admin, ทั้งวันหรือ 1 visit ของวันที่จบแล้ว) ; ไม่มีส่งอัตโนมัติ

const HISTORY_SQL = `SELECT l.id, l.scope, l.vn, l.visits_n, l.chunks_n, l.chunks_done, l.accepted_n, l.rejected_n, l.status, l.http_status, l.message, l.sent_by, l.sent_at, l.payload IS NOT NULL AS has_payload,
  COALESCE((SELECT json_agg(json_build_object('vn', r.vn, 'status', r.status, 'message', r.message) ORDER BY r.vn) FROM opd_wait_moph_send_row r WHERE r.send_id = l.id), '[]') AS failed
FROM opd_wait_moph_send l WHERE l.visit_date = $1 ORDER BY l.id DESC LIMIT 20`;
async function loadHistory(date: string): Promise<{ rows: MophSend[]; error: null } | { rows: null; error: string }> {
  try {
    return { rows: await insightQuery<MophSend>(HISTORY_SQL, [date]), error: null };
  } catch (e) {
    console.error("opd/wait-moph history", e);
    return { rows: null, error: isMissingTable(e) ? MIGRATION : "อ่านประวัติการส่งไม่สำเร็จ จึงส่งไม่ได้" };
  }
}

/** GET ?date=YYYY-MM-DD (ไม่ส่ง = เมื่อวาน) [&download=1 = ไฟล์ JSON { data }] */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session) return unauthorized();
  const sp = request.nextUrl.searchParams;
  const today = todayIso();
  const date = sp.get("date") ?? dayBefore(today);
  if (!isIsoDate(date) || date > today) return badRequest("date ต้องเป็นวันที่รูปแบบ YYYY-MM-DD ไม่เกินวันนี้");
  try {
    if (sp.get("download") === "1") {
      const { data } = await loadPayload(date);
      return new Response(JSON.stringify({ data }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="moph-wait-${date}.json"` },
      });
    }
    const [{ data, diagnoses }, history] = await Promise.all([loadPayload(date), loadHistory(date)]);
    const cfg = sendConfig();
    const reason =
      cfg.error ??
      (date >= today ? "ส่งได้เฉพาะวันที่ผ่านมาแล้ว"
      : !data.length ? NO_ROWS
      : !validHospcode(data[0].hospcode) ? NO_HOSPCODE
      : history.error);
    return Response.json({
      date,
      hospcode: data[0]?.hospcode ?? null,
      visits: data.length,
      stages: countStages(data),
      diagnoses,
      bytes: Buffer.byteLength(JSON.stringify({ data })), // body ก่อนบีบอัด
      data,
      fingerprint: fingerprintOf(data),
      visit_fingerprints: data.map((v) => fingerprintOf([v])),
      send: session.user.role === "admin" ? { reason, target: cfg.error === null ? cfg.host : null } : null,
      history: history.rows,
    } satisfies WaitMophResponse);
  } catch (e) {
    console.error("opd/wait-moph", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}

/**
 * ส่งเข้าส่วนกลาง { date, vn?, fingerprint, seen } ; สร้างข้อมูลใหม่จาก HOSxP เสมอ ไม่ตรงกับที่เห็น = 409 ไม่ส่ง
 * เริ่มส่งแล้วตอบ 200 ทุกผล (ดู status) เพราะ Cloudflare แทนเนื้อหาของ 502/504 ด้วยหน้าของตัวเอง
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "admin") return Response.json({ error: "ส่งได้เฉพาะผู้ดูแลระบบ" }, { status: 403 });
  const { date, vn, fingerprint, seen = null } = (await request.json().catch(() => null)) ?? {};
  if (!isIsoDate(date)) return badRequest("date ต้องเป็นวันที่รูปแบบ YYYY-MM-DD");
  if (date >= todayIso()) return badRequest("ส่งได้เฉพาะวันที่ผ่านมาแล้ว");
  if (vn !== undefined && (typeof vn !== "string" || !/^\d{1,20}$/.test(vn))) return badRequest("vn ไม่ถูกต้อง");
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint)) return badRequest("fingerprint ไม่ถูกต้อง โหลดหน้าใหม่");
  if (seen !== null && (typeof seen !== "string" || !/^\d{1,19}$/.test(seen))) return badRequest("seen ไม่ถูกต้อง โหลดหน้าใหม่");
  const cfg = sendConfig();
  if (cfg.error !== null) return Response.json({ error: cfg.error }, { status: 503 });

  const r = await runSend(cfg, { date, vn, fingerprint, seen, by: session.user.name ?? "ไม่ทราบชื่อ", userId: session.user.userId });
  if (!r.sent) return Response.json({ error: r.error }, { status: r.status });
  const { status, message, accepted_n, rejected_n } = r.outcome;
  return Response.json({ status, message, accepted_n, rejected_n, visits_n: r.visits_n, logged: r.logged } satisfies SendReply);
}
