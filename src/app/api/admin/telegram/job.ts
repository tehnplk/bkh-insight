import "server-only";
import { hisQuery, insightQuery } from "@/lib/db";
import { dueSlot, type TelegramReply } from "@/app/api/opd/_lib/telegram";
import { callTelegram, canRetry, claimSql, finish, hisInTime, manualSql, MAX_TRIES, notSent, RETRY_S, telegramConfig, type Claim, type Config, type Sent } from "@/app/api/opd/_lib/telegram-send";
import { isMissingTable } from "@/app/api/opd/wait-board/job";
import { loadReport } from "@/app/api/opd/accident/telegram/job";
import { accidentSvg } from "./accident-picture";
import { captionOf, dateOf, roundAt, svgOf, timingOf, toCounts, type Day, type Settings } from "./picture";
import { renderPng } from "./render";

// ภาพสรุปผู้รับบริการรายวันเข้ากลุ่ม Telegram ; แยกจากสรุปอุบัติเหตุของ /opd/accident ใช้แค่ bot กลุ่ม และกติกาจองรอบร่วมกัน

export const MIGRATION = "ยังไม่ได้รัน migration 202612311200_telegram_dashboard.sql";
export const NO_ROW = "ไม่พบแถวตั้งค่าใน telegram_dashboard";
const LOG = "telegram_dashboard_log";
const PHOTO_MS = 60_000;

const SETTINGS_SQL = `SELECT enabled, rounds, accident, updated_at, (EXTRACT(EPOCH FROM updated_at) * 1000)::float8 AS updated_ms
FROM telegram_dashboard WHERE id = 1`;
export const loadSettings = async (): Promise<(Settings & { updated_ms: number }) | undefined> => (await insightQuery<Settings & { updated_ms: number }>(SETTINGS_SQL))[0];
export const LOGS_SQL = `SELECT id, slot, status, tries, retry_at, http_status, message, sent_by, started_at
FROM telegram_dashboard_log ORDER BY started_at DESC LIMIT 5`;

/** จราจร: ER บันทึกว่าเป็นอุบัติเหตุจราจร หรือมีรหัส V ; รหัสลงทีหลังได้ ยอดของวันนี้จึงเพิ่มได้ภายหลัง */
const ROAD = `(IFNULL(nd.er_accident_type_id, 0) = 1
    OR EXISTS (SELECT 1 FROM ovstdiag x FORCE INDEX (ix_vn_icd_unique) WHERE x.vn = er.vn AND x.icd10 LIKE 'V%'))`;
/**
 * params [วันที่, วันที่] ; อุบัติเหตุ = ER ลงประเภทเป็นอุบัติเหตุ หรือจราจร
 * ไม่นับรหัส W/X/Y ทั้งหมด เพราะที่อยู่นอกประเภทของ ER ส่วนใหญ่เป็นการนัดมาดูแผลเดิม (X59, W54)
 */
export const DAY_SQL = `SELECT COUNT(*) AS total, COALESCE(SUM(er.vn IS NOT NULL), 0) AS er,
  COALESCE(SUM(er.er_emergency_type = 1), 0) AS t1, COALESCE(SUM(er.er_emergency_type = 2), 0) AS t2,
  COALESCE(SUM(er.er_emergency_type = 3), 0) AS t3, COALESCE(SUM(er.er_emergency_type = 4), 0) AS t4,
  COALESCE(SUM(er.er_emergency_type = 5), 0) AS t5,
  COALESCE(SUM(er.vn IS NOT NULL AND (er.er_emergency_type IS NULL OR er.er_emergency_type NOT IN (1,2,3,4,5))), 0) AS er_nolevel,
  COALESCE(SUM(v.an <> ''), 0) AS admitted,
  (SELECT COUNT(DISTINCT r.vn) FROM referout r WHERE r.refer_date = ? AND IFNULL(r.cancel_status, '') <> 'Y') AS refer,
  COALESCE(SUM(er.vn IS NOT NULL AND (IFNULL(pt.accident_code, '') = 'Y' OR ${ROAD})), 0) AS acc,
  COALESCE(SUM(er.vn IS NOT NULL AND ${ROAD}), 0) AS road
FROM ovst v
LEFT JOIN er_regist er ON er.vn = v.vn
LEFT JOIN er_pt_type pt ON pt.er_pt_type = er.er_pt_type
LEFT JOIN er_nursing_detail nd ON nd.vn = er.vn
WHERE v.vstdate = ?`;
/** ผู้ป่วยในขณะนี้ แยก Home ward แบบเดียวกับหน้าแรก */
export const WARD_SQL = `SELECT COALESCE(SUM(IFNULL(w.name, '') NOT REGEXP 'home[[:space:]]*ward'), 0) AS ip_ward,
  COALESCE(SUM(IFNULL(w.name, '') REGEXP 'home[[:space:]]*ward'), 0) AS ip_home
FROM ipt i JOIN ward w ON w.ward = i.ward AND w.ward_active = 'Y' WHERE i.dchdate IS NULL`;
const HOSP_SQL = "SELECT hospitalname AS hosname FROM opdconfig LIMIT 1";

async function read(date: string) {
  const now = Date.now();
  const [[day], [ward], [hosp]] = await hisInTime(Promise.all([hisQuery<Record<string, unknown>>(DAY_SQL, [date, date]), hisQuery<Record<string, unknown>>(WARD_SQL), hisQuery<{ hosname: string | null }>(HOSP_SQL)]));
  return { counts: toCounts({ ...day, ...ward }), hosname: hosp?.hosname ?? "", date, now };
}

type Picture = { png: Buffer; caption: string; error: null };
/** ภาพของวันรับบริการ date ; อ่าน HOSxP หรือสร้างภาพไม่ได้ = ไม่มีภาพ */
export async function picture(date: string): Promise<Picture | { error: string }> {
  let error = "อ่านข้อมูลจาก HOSxP ไม่สำเร็จ";
  try {
    const board = await read(date);
    error = "สร้างภาพไม่สำเร็จ";
    return { png: await renderPng(svgOf(board)), caption: captionOf(board), error: null };
  } catch (e) {
    console.error("admin/telegram", e);
    return { error };
  }
}

const NO_ACCIDENT = "สร้างภาพอุบัติเหตุช่วงปีใหม่ไม่สำเร็จ";
/** ภาพอุบัติเหตุช่วงปีใหม่ ณ ตอนนี้ ; at = เวลาของรอบ ; png null = นอกช่วง */
export async function accidentPicture(at: number): Promise<{ png: Buffer | null; error: null } | { error: string }> {
  try {
    const report = await loadReport(at);
    return { png: report && (await renderPng(accidentSvg(report))), error: null };
  } catch (e) {
    console.error("admin/telegram accident", e);
    return { error: NO_ACCIDENT };
  }
}

/** at = เวลาของรอบ ; again = ยังลองใหม่ได้ไหม: ภาพอุบัติเหตุไม่สำเร็จในครั้งสุดท้าย = ส่งภาพแรกภาพเดียวและบอกในข้อความ */
async function send(cfg: Config, { accident }: Settings, day: Day, at: number, again: () => boolean): Promise<Sent> {
  const p = await picture(dateOf(day, at));
  if (p.error !== null) return notSent(p.error);
  const second = accident ? await accidentPicture(at) : { png: null, error: null };
  if (second.error !== null && again()) return notSent(second.error);
  const caption = second.error === null ? p.caption : `${p.caption}\n\n${second.error}`;
  const album = second.error === null ? second.png : null;
  const form = new FormData();
  const photo = (name: string, png: Buffer) => form.set(name, new Blob([new Uint8Array(png)], { type: "image/png" }), `${name}.png`);
  form.set("chat_id", cfg.chat);
  photo("photo", p.png);
  if (album) {
    photo("accident", album);
    form.set("media", JSON.stringify([{ type: "photo", media: "attach://photo", caption }, { type: "photo", media: "attach://accident" }]));
  } else form.set("caption", caption);
  const body = new Response(form); // ให้ Content-Type มี boundary ตรงกับเนื้อหา
  return callTelegram(cfg, album ? "sendMediaGroup" : "sendPhoto", { "Content-Type": body.headers.get("content-type")! }, await body.arrayBuffer(), PHOTO_MS);
}

/** ทุกนาทีจาก runner.ts */
export async function tick() {
  const cfg = telegramConfig();
  if (cfg.error !== null) return;
  try {
    const set = await loadSettings();
    const slot = set?.enabled ? dueSlot(timingOf(set.rounds), Date.now(), set.updated_ms) : null;
    if (!set || !slot) return;
    const [claim] = await insightQuery<Claim>(claimSql(LOG, "slot"), [new Date(slot.at).toISOString(), MAX_TRIES]);
    if (claim) await finish(LOG, claim, await send(cfg, set, roundAt(set.rounds, slot.at).day, slot.at, () => canRetry(claim.tries, RETRY_S, slot.until)), slot.until);
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

/** ส่งเอง ไม่ลองใหม่ ; ภาพใดไม่สำเร็จ = ไม่ส่ง ให้คนกดใหม่หรือเอาภาพอุบัติเหตุออกเอง ; error = ยังไม่ได้ส่ง */
export async function sendNow(cfg: Config, day: Day, by: string, userId?: string): Promise<TelegramReply | { error: string }> {
  const at = Date.now();
  const set = await loadSettings();
  if (!set) return { error: NO_ROW };
  const [claim] = await insightQuery<Claim>(manualSql(LOG), [by, userId ?? null]);
  return finish(LOG, claim, await send(cfg, set, day, at, () => true), null);
}
