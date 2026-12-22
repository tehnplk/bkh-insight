import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { MAX_BYTES, type FailedRow, type MophVisit, type SendStatus } from "./moph";

// ติดต่อ API เวลารอคอยส่วนกลาง (ระบบจริงเท่านั้น ไม่มีระบบทดสอบ) ; key และ token ห้ามอยู่ในคำตอบ log หรือฐานข้อมูล

const HOST = "nrefer.moph.go.th";
const DEFAULT_URL = `https://${HOST}/api/his`;
const LOGIN_MS = 30_000;
/** 200 visit ใช้ 18–57 วินาทีหรือไม่ตอบเลย จึงส่งชุดเล็กและรอนาน */
const SEND_MS = 180_000;
const SAVE_MS = 10_000;
const MAX_VISITS = 50;
/** เวลาที่ต้องเหลือจึงคุ้มเริ่มส่ง: login + หนึ่งชุดเต็มเวลา + บันทึกผล */
export const START_MS = LOGIN_MS + SEND_MS + SAVE_MS;
const TEXT_MAX = 500;

export type SendConfig = { base: string; host: string; apiKey: string; secretKey: string; error: null };

/** ปลายทางและ key จาก env ; ไม่ครบหรือไม่ใช่ปลายทางที่อนุญาต = ปิดการส่ง (error บอกแค่ชื่อตัวแปร) */
export function sendConfig(env: Record<string, string | undefined> = process.env): SendConfig | { error: string } {
  const apiKey = env.MOPH_WAIT_API_KEY?.trim() ?? "";
  const secretKey = env.MOPH_WAIT_SECRET_KEY?.trim() ?? "";
  const missing = Object.entries({ MOPH_WAIT_API_KEY: apiKey, MOPH_WAIT_SECRET_KEY: secretKey, MOPH_WAIT_SEND_ENABLED: env.MOPH_WAIT_SEND_ENABLED })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) return { error: `ยังไม่ได้ตั้งค่า ${missing.join(", ")} จึงปิดการส่งไว้` };
  if (env.MOPH_WAIT_SEND_ENABLED !== "true") return { error: "MOPH_WAIT_SEND_ENABLED ไม่ใช่ true จึงปิดการส่งไว้" };
  const url = URL.parse(env.MOPH_WAIT_API_URL?.trim() || DEFAULT_URL);
  const real = url?.protocol === "https:" && url.host === HOST;
  const mock = url?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  if (!url || !(real || mock) || url.username || url.password || url.search || url.hash) {
    return { error: `MOPH_WAIT_API_URL ต้องเป็น https ของ ${HOST} จึงปิดการส่งไว้` };
  }
  return { base: url.href.replace(/\/+$/, ""), host: url.host, apiKey, secretKey, error: null };
}

export const fingerprintOf = (visits: MophVisit[]) => createHash("sha256").update(JSON.stringify(visits)).digest("hex");

/** แบ่งชุดตามลำดับเดิม ชุดละไม่เกิน 50 visit และ JSON ก่อนบีบอัดต่ำกว่า 5 MiB */
export function chunkVisits(visits: MophVisit[], maxBytes = MAX_BYTES): MophVisit[][] {
  const out: MophVisit[][] = [];
  const wrap = Buffer.byteLength('{"data":[]}');
  let bytes = 0;
  for (const v of visits) {
    const size = Buffer.byteLength(JSON.stringify(v)) + 1; // + comma
    if (wrap + size >= maxBytes) throw new Error(`VN ${v.vn} มีข้อมูลใหญ่เกินที่ส่วนกลางรับได้`);
    const last = out.at(-1);
    if (last && last.length < MAX_VISITS && bytes + size < maxBytes) {
      last.push(v);
      bytes += size;
    } else {
      out.push([v]);
      bytes = wrap + size;
    }
  }
  return out;
}

/** ข้อความก่อนเก็บหรือแสดง: ตัด key/token และ NUL (PostgreSQL เก็บไม่ได้) ปิดเลข 13 หลัก และตัดความยาว */
export function clean(text: string, secrets: string[] = []) {
  let s = text.replaceAll("\0", "");
  for (const x of secrets) if (x) s = s.replaceAll(x, "***");
  return s.replace(/\d-\d{4}-\d{5}-\d{2}-\d|\d{13,}/g, "*************").trim().slice(0, TEXT_MAX);
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
type Obj = Record<string, unknown>;
const NO_STATUS = "ไม่ระบุสถานะ";
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;
const show = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));
/** เอกสารสะกดทั้ง message และ messag */
const messageOf = (o: Obj) => show(o.message ?? o.messag ?? o.error);
/** หน้า error ของ gateway: เหลือแค่ชื่อหน้า */
export const plain = (text: string) => {
  if (!/<(!doctype html|html|head|title)\b/i.test(text)) return text;
  const title = /<title[^>]*>([^<]*)/i.exec(text)?.[1].replace(/\s+/g, " ").trim();
  return title ? `(หน้า HTML: ${title})` : "(หน้า HTML)";
};
/** ข้อความของ API: ช่อง message ถ้าเป็น JSON ไม่งั้นทั้งข้อความ */
function apiText(text: string, secrets: string[]) {
  const body = parseJson(text);
  return clean((isObj(body) && messageOf(body)) || plain(text), secrets);
}
/** คำตอบดิบไว้ตรวจรูปแบบ (ยังไม่ผ่าน clean) ; ยาวเกินที่เก็บ = ชื่อช่องนำหน้า เพราะท้าย JSON จะถูกตัด */
const raw = (o: Obj) => {
  const s = JSON.stringify(o);
  return s.length > TEXT_MAX ? `ช่อง ${Object.keys(o).join(", ")} ; ${s}` : s;
};
/** คำตอบทั้งก้อน ยกเว้นแถวราย VN ที่เหลือแค่จำนวน */
function replyText(text: string, secrets: string[]) {
  const body = parseJson(text);
  if (!isObj(body) || Array.isArray(body)) return clean(plain(text), secrets);
  const { result, ...top } = body;
  if (!isObj(result) || Array.isArray(result)) return clean(raw(body), secrets);
  const inner = Object.entries(result).map(([k, v]) => [`result.${k}`, k === "rows" && Array.isArray(v) ? `${v.length} แถว` : v]);
  return clean(raw({ ...top, ...Object.fromEntries(inner) }), secrets);
}
/** เอกสารไม่ระบุค่า status รายแถว จึงนับว่ารับเฉพาะค่าที่รู้แน่ */
const isOk = (s: unknown) => ["200", "201", "true", "success", "ok"].includes(show(s).trim().toLowerCase());

export type ChunkResult = { accepted: number; rejected: number; failed: FailedRow[]; complete: boolean };
/**
 * ผลราย VN ของหนึ่งชุด ; complete = มีผลตรงจำนวนและทุก VN ที่ส่งรู้ผล
 * คำตอบจริง: { status: 200, result: { "0": n, rows: [{ rowno, visit_id, hospcode, vn }] } } ไม่มี status รายแถว ; rowno = เลขแถวของ visit ที่ส่วนกลาง (ส่ง VN เดิมซ้ำได้เลขเดิม)
 */
export function parseReply(text: string, vns: string[], hospcode: string, secrets: string[] = []): ChunkResult {
  const body = parseJson(text);
  const result = isObj(body) && isObj(body.result) ? body.result.rows : null;
  const rows = (Array.isArray(result) ? result : []).filter(isObj);
  const hasStatus = (r: Obj) => !!show(r.status).trim();
  // ไม่มี status รายแถว: รับแล้วเมื่อทั้งคำตอบผ่าน ได้เลขแถว และเป็นของหน่วยบริการที่ส่ง (VN ตรงเพราะหาแถวด้วย VN) ; ไม่ครบ = ไม่ทราบผล ไม่นับว่าไม่รับ
  const accepted = (r: Obj) => (hasStatus(r) ? isOk(r.status) : isObj(body) && isOk(body.status) && /^[1-9]\d*$/.test(show(r.rowno)) && show(r.hospcode).trim() === hospcode);
  const byVn = new Map<string, Obj>();
  for (const r of rows) {
    const vn = show(r.vn).trim();
    if (!byVn.has(vn) || !accepted(r)) byVn.set(vn, r); // VN ซ้ำ: ผลที่ไม่ผ่านชนะ
  }
  const out: ChunkResult = { accepted: 0, rejected: 0, failed: [], complete: rows.length === vns.length };
  for (const [i, vn] of vns.entries()) {
    const r = byVn.get(vn);
    if (!r) {
      out.complete = false;
      // แถวลำดับเดียวกันที่ VN ไม่ตรง: เก็บไว้ดูว่าส่วนกลางตอบ VN รูปแบบใด
      const stray = rows[i] && !vns.includes(show(rows[i].vn).trim()) ? ` ; แถวที่ ${i + 1}: ${raw(rows[i])}` : "";
      if (rows.length) out.failed.push({ vn, status: null, message: clean(`คำตอบไม่มีผลของ VN นี้${stray}`, secrets) });
    } else if (accepted(r)) out.accepted++;
    else if (!hasStatus(r)) {
      out.complete = false;
      out.failed.push({ vn, status: NO_STATUS, message: clean(raw(r), secrets) });
    } else {
      out.rejected++;
      out.failed.push({ vn, status: clean(show(r.status), secrets).slice(0, 50), message: clean(messageOf(r) || raw(r), secrets) });
    }
  }
  return out;
}

const why = (e: unknown, ms: number) => {
  if ((e as Error).name === "TimeoutError") return `ไม่ตอบภายใน ${ms / 1000} วินาที`;
  return ((e as Error).cause as { code?: string } | undefined)?.code ?? (e as Error).message;
};

/** http null = ไม่ได้คำตอบ (text = เหตุ) */
export async function post(url: string, headers: Record<string, string>, body: BodyInit, ms: number): Promise<{ http: number | null; ok: boolean; text: string }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
      redirect: "manual", // ไม่พา key และข้อมูลไปที่อื่นนอกจาก URL ที่ตั้งไว้ ; 3xx = ไม่รับ
      cache: "no-store",
      signal: AbortSignal.timeout(ms),
    });
    // ได้ status แล้วแต่อ่านเนื้อหาไม่จบ = เนื้อหาว่าง (ชุดนั้นจะไม่ได้ผลราย VN)
    return { http: res.status, ok: res.ok, text: await res.text().catch(() => "") };
  } catch (e) {
    return { http: null, ok: false, text: why(e, ms) };
  }
}

export type Progress = { chunks_done: number; accepted_n: number; rejected_n: number };
export type Outcome = Progress & { status: Exclude<SendStatus, "pending">; http_status: number | null; message: string | null;
  /** เหตุที่หยุดก่อนครบ: late = ใกล้หมดเวลา, halted = keepGoing ให้หยุด, auth = key ใช้ไม่ได้, refused = ไม่รับทั้งชุด, error = ขัดข้องหรือไม่รู้ผล ; null = ส่งครบทุกชุด */
  stop: "late" | "halted" | "auth" | "refused" | "error" | null;
  /** VN ที่ส่วนกลางระบุว่าไม่รับ */
  rejected: string[];
};

/**
 * ขอ token ครั้งเดียว แล้วส่งทีละชุดตามลำดับ ไม่ลองซ้ำ ; หยุดที่ชุดแรกที่ไม่รับ ไม่ได้คำตอบ หรือไม่ได้ผลราย VN ครบ
 * ก่อนส่งแต่ละชุด ถ้าเวลาถึง deadline ไม่พอรอเต็มเวลาและบันทึกผล = หยุดก่อน (ไม่ใช่ความผิดพลาด ผลที่ส่งแล้วรู้ครบ)
 * onChunk เรียกทุกชุดที่ได้ HTTP 2xx ก่อนส่งชุดถัดไป (บันทึกไม่ได้ = throw จึงไม่ส่งต่อ)
 */
export async function sendChunks(cfg: SendConfig, hospcode: string, chunks: MophVisit[][], deadline: number, onChunk: (sum: Progress, failed: FailedRow[]) => Promise<void>, keepGoing?: () => Promise<boolean>): Promise<Outcome> {
  const sum: Progress = { chunks_done: 0, accepted_n: 0, rejected_n: 0 };
  const secrets = [cfg.apiKey, cfg.secretKey];
  const rejected: string[] = [];
  // เอกสารใช้ api_key/secret_key แต่ HIS Connect ส่ง apiKey/secretKey จึงส่งทั้งสองแบบ
  const keys = { api_key: cfg.apiKey, secret_key: cfg.secretKey, apiKey: cfg.apiKey, secretKey: cfg.secretKey, hospcode };
  const login = await post(`${cfg.base}/login/api-key`, {}, JSON.stringify(keys), LOGIN_MS);
  const auth = login.ok ? parseJson(login.text) : null;
  const token = isObj(auth) && typeof auth.token === "string" ? auth.token : "";
  if (!token) {
    // 2xx ที่ไม่มี token: ไม่แสดงเนื้อหา เพราะอาจมี token ในชื่อช่องอื่น
    const cause = login.http === null ? clean(login.text, secrets) : login.ok ? "คำตอบไม่มี token" : `HTTP ${login.http} ${apiText(login.text, secrets)}`.trim();
    return { ...sum, status: "rejected", http_status: login.http, message: `เข้าสู่ระบบส่วนกลางไม่สำเร็จ (${cause}) ยังไม่ได้ส่งข้อมูล`, stop: login.http === 401 || login.http === 403 ? "auth" : "error", rejected };
  }
  secrets.push(token);

  let http: number | null = null;
  let unsure = false;
  let stop: string | null = null;
  let late = false;
  let halted = false;
  let refused = false;
  let i = 0;
  for (; i < chunks.length && !stop; i++) {
    late = Date.now() + SEND_MS + SAVE_MS > deadline;
    if (late) break;
    halted = !!keepGoing && !(await keepGoing());
    if (halted) break;
    const body = gzipSync(JSON.stringify({ data: chunks[i] }));
    const res = await post(`${cfg.base}/service-time/save-service-time`, { Authorization: `Bearer ${token}`, "Content-Encoding": "gzip" }, body, SEND_MS);
    http = res.http;
    if (res.http === null) {
      unsure = true;
      stop = `ไม่ได้รับคำตอบ: ${clean(res.text, secrets)}`;
    } else if (!res.ok) {
      unsure = res.http >= 500; // gateway หมดเวลาหรือล้มหลังรับข้อมูลไปแล้วก็ได้
      stop = `HTTP ${res.http} ${replyText(res.text, secrets)}`.trim();
    } else {
      const r = parseReply(res.text, chunks[i].map((v) => v.vn), hospcode, secrets);
      sum.chunks_done++;
      sum.accepted_n += r.accepted;
      sum.rejected_n += r.rejected;
      rejected.push(...r.failed.filter((f) => f.status !== null && f.status !== NO_STATUS).map((f) => f.vn));
      await onChunk({ ...sum }, r.failed);
      if (!r.complete) {
        unsure = true;
        stop = "ส่วนกลางตอบกลับแล้วแต่ไม่ได้ระบุสถานะราย VN ครบ";
      } else if (!r.accepted) {
        refused = true;
        stop = "ไม่มีรายใดที่ส่วนกลางยืนยันว่ารับ";
      }
      if (stop) stop += ` คำตอบ: ${replyText(res.text, secrets) || "ว่าง"}`;
    }
  }
  const count = (list: MophVisit[][]) => list.reduce((n, c) => n + c.length, 0);
  const left = count(chunks.slice(i));
  const early = late ? "ใกล้ครบเวลาต่อครั้งจึงหยุดก่อน" : halted ? "การส่งอัตโนมัติถูกปิดหรือพักจึงหยุดก่อน" : null;
  return {
    ...sum,
    status: unsure ? "unknown" : sum.accepted_n === count(chunks) ? "sent" : sum.accepted_n ? "partial" : "rejected",
    http_status: http,
    message: early
      ? `ส่งแล้ว ${i} จาก ${chunks.length} ชุด ${early} เหลือ ${left} visit ที่ยังไม่ได้ส่ง ส่งต่อได้ด้วย "ส่งเฉพาะที่เหลือ"`
      : stop && `${chunks.length > 1 ? `ชุดที่ ${i} จาก ${chunks.length}: ` : ""}${stop}${left ? ` ; หยุดส่ง เหลือ ${left} visit ที่ยังไม่ได้ส่ง` : ""}`,
    stop: late ? "late" : halted ? "halted" : refused ? "refused" : stop ? "error" : null,
    rejected,
  };
}
