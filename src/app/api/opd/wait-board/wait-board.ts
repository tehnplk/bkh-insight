// เวลารอคอย OPD รายวันที่ส่งให้ Digital Board ของจังหวัด (pure, หน้า import ได้ จึงห้ามใส่ความลับ)
// สเปก: https://datacenter.plkhealth.go.th/opd-wait/llm.txt

/** ที่อ่านข้อมูลบนกระดาน ; การส่งใช้ env PLK_OPD_WAIT_URL เท่านั้น */
export const BOARD_URL = "https://datacenter.plkhealth.go.th/opd-wait/api/data";

export const GROUPS = ["A1", "A2", "A3", "A4", "W1", "W2", "W3", "W4"] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_LABEL: Record<Group, string> = {
  A1: "นัด ก่อน 12:00 ไม่มีตรวจเพิ่ม",
  A2: "นัด หลัง 12:00 ไม่มีตรวจเพิ่ม",
  A3: "นัด ก่อน 12:00 มี Lab/X-ray",
  A4: "นัด หลัง 12:00 มี Lab/X-ray",
  W1: "มาเอง ก่อน 12:00 ไม่มีตรวจเพิ่ม",
  W2: "มาเอง หลัง 12:00 ไม่มีตรวจเพิ่ม",
  W3: "มาเอง ก่อน 12:00 มี Lab/X-ray",
  W4: "มาเอง หลัง 12:00 มี Lab/X-ray",
};
export const WAITS = ["screen", "doctor", "drug"] as const;
export type Wait = (typeof WAITS)[number];
export const WAIT_LABEL: Record<Wait, string> = { screen: "รอคัดกรอง", doctor: "รอพบแพทย์", drug: "รอรับยา" };
const SQL_COL: Record<Wait, "ws" | "wd" | "wdr"> = { screen: "ws", doctor: "wd", drug: "wdr" };

type Num = number | string | null;
/** แถวจาก DAY_SQL (SUM ของ MySQL คืนเป็น string) */
export type RawRow = { opd_code: string | null; opd_name: string | null; grp: string; patient_count: Num } & Record<`${"ws" | "wd" | "wdr"}_${"n" | "sum"}`, Num>;

/** n = ครั้งที่วัดได้, sum = ผลรวมวินาที */
export type Cell = { patients: number; n: Record<Wait, number>; sum: Record<Wait, number> };
export type DepRow = Cell & { opd_code: string; opd_name: string; group: Group };

const emptyCell = (): Cell => ({ patients: 0, n: { screen: 0, doctor: 0, drug: 0 }, sum: { screen: 0, doctor: 0, drug: 0 } });
function add(to: Cell, c: Cell) {
  to.patients += c.patients;
  for (const w of WAITS) {
    to.n[w] += c.n[w];
    to.sum[w] += c.sum[w];
  }
}

/** นาทีเฉลี่ยจำนวนเต็ม ; ไม่มีครั้งที่วัดได้ = null */
export const avgMin = (c: Cell, w: Wait) => (c.n[w] ? Math.round(c.sum[w] / c.n[w] / 60) : null);

/** ทุกแผนกที่มีผู้ป่วย × ครบ 8 กลุ่ม (กลุ่ม 0 รายต้องส่งด้วย เพื่อทับค่าเก่าบนกระดาน) ; skipped = ผู้ป่วยที่ไม่มีรหัสแผนก ส่งไม่ได้ */
export function buildDay(raws: RawRow[]): { rows: DepRow[]; skipped: number } {
  const deps = new Map<string, DepRow[]>();
  let skipped = 0;
  for (const r of raws) {
    const opd_code = (r.opd_code ?? "").trim();
    const cell = emptyCell();
    cell.patients = Number(r.patient_count);
    for (const w of WAITS) {
      cell.n[w] = Number(r[`${SQL_COL[w]}_n`]);
      cell.sum[w] = Number(r[`${SQL_COL[w]}_sum`]);
    }
    if (!opd_code) {
      skipped += cell.patients;
      continue;
    }
    if (!deps.has(opd_code)) deps.set(opd_code, GROUPS.map((group) => ({ opd_code, opd_name: r.opd_name?.trim() || opd_code, group, ...emptyCell() })));
    const row = deps.get(opd_code)!.find((d) => d.group === r.grp);
    if (!row) throw new Error(`กลุ่มผู้ป่วยไม่ถูกต้อง: ${r.grp}`);
    add(row, cell);
  }
  return { rows: [...deps.keys()].sort().flatMap((code) => deps.get(code)!), skipped };
}

/* ---------- แผนกที่ไม่ส่ง ---------- */

const CODE = /^[0-9A-Za-z]{1,10}$/;
const MAX_SKIP = 200;
/** รายการรหัสแผนกที่ไม่ส่ง (ไม่ส่ง field = ส่งทุกแผนก) ; รหัสที่วันนั้นไม่มีผู้ป่วยใช้ได้ ; รูปแบบผิด = null */
export function parseSkip(v: unknown): string[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_SKIP || !v.every((c) => typeof c === "string" && CODE.test(c))) return null;
  return [...new Set(v as string[])];
}
/** ค่า `skip` ใน URL (รหัสคั่นจุลภาค) ; ตัดส่วนที่ผิดรูปแบบออก */
export const skipFromUrl = (raw: string | null) => parseSkip((raw ?? "").split(",").filter((c) => CODE.test(c)).slice(0, MAX_SKIP))!;
export const sendRows = (rows: DepRow[], skip: string[]) => rows.filter((r) => !skip.includes(r.opd_code));

export type SendRecord = {
  hospcode: string;
  opd_code: string;
  opd_name: string;
  record_date: string;
  patient_group: Group;
  patient_count: number;
  avg_wait_screen: number | null;
  avg_wait_doctor: number | null;
  avg_wait_drug: number | null;
};
export const toRecords = (rows: DepRow[], hospcode: string, record_date: string): SendRecord[] =>
  rows.map((r) => ({
    hospcode,
    opd_code: r.opd_code,
    opd_name: r.opd_name,
    record_date,
    patient_group: r.group,
    patient_count: r.patients,
    avg_wait_screen: avgMin(r, "screen"),
    avg_wait_doctor: avgMin(r, "doctor"),
    avg_wait_drug: avgMin(r, "drug"),
  }));

export type Summary = { groups: Record<Group, Cell>; total: Cell };
/** รวมทุกแผนกจาก sum/n (ไม่ใช่เฉลี่ยของเฉลี่ย) */
export function summarize(rows: DepRow[]): Summary {
  const groups = Object.fromEntries(GROUPS.map((g) => [g, emptyCell()])) as Record<Group, Cell>;
  const total = emptyCell();
  for (const r of rows) {
    add(groups[r.group], r);
    add(total, r);
  }
  return { groups, total };
}

/* ---------- กระดานจังหวัด ---------- */

export type BoardRow = SendRecord & { sent_at: string };
const isMin = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);

/** แถวของโรงพยาบาลและวันที่นี้จาก GET ของจังหวัด ; รูปแบบไม่ตรงที่รู้จัก = throw (ไม่แสดงค่าที่อ่านผิด) */
export function parseBoard(body: unknown, hospcode: string, date: string): BoardRow[] {
  const bad = () => new Error("รูปแบบข้อมูลของกระดานไม่ตรงที่รู้จัก");
  const rows = (body as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) throw bad();
  const mine = rows.filter((r) => r?.hospcode === hospcode && r.record_date === date) as BoardRow[];
  for (const r of mine) {
    const ok =
      typeof r.opd_code === "string" && typeof r.opd_name === "string" && GROUPS.includes(r.patient_group) &&
      Number.isInteger(r.patient_count) && r.patient_count >= 0 && WAITS.every((w) => isMin(r[`avg_wait_${w}`])) &&
      typeof r.sent_at === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(r.sent_at);
    if (!ok) throw bad();
  }
  return mine;
}

export type BoardAgg = { patients: number } & Record<Wait, number | null>;
/** วิธีเดียวกับหน้ากระดาน: ถ่วงน้ำหนักด้วย patient_count ของแถวที่มีค่า แล้วปัดเป็นนาทีเต็ม */
export function boardAgg(rows: BoardRow[]): BoardAgg {
  const avg = (w: Wait) => {
    const known = rows.filter((r) => r[`avg_wait_${w}`] !== null && r.patient_count > 0);
    const n = known.reduce((s, r) => s + r.patient_count, 0);
    return n ? Math.round(known.reduce((s, r) => s + r[`avg_wait_${w}`]! * r.patient_count, 0) / n) : null;
  };
  return { patients: rows.reduce((s, r) => s + r.patient_count, 0), screen: avg("screen"), doctor: avg("doctor"), drug: avg("drug") };
}

export type Board = {
  /** เวลาที่จังหวัดรับล่าสุด (เวลาไทย) ; null = ยังไม่มีแถว */
  sent_at: string | null;
  groups: Record<Group, BoardAgg>;
  total: BoardAgg;
  /** แถวที่จะส่งซึ่งบนกระดานยังไม่มีหรือค่าต่างไป */
  differs: number;
  /** แผนกที่มีผู้ป่วยบนกระดานแต่ไม่อยู่ในชุดนี้ การส่งจึงไม่ทับ */
  extra: { code: string; name: string }[];
};
/** เทียบเฉพาะแผนกที่อยู่ใน records (ขอบเขตเดียวกับชุดที่จะส่ง) แผนกอื่นบนกระดานอยู่ใน extra */
export function buildBoard(all: BoardRow[], records: SendRecord[]): Board {
  const key = (r: SendRecord) => `${r.opd_code}|${r.patient_group}`;
  const codes = new Set(records.map((r) => r.opd_code));
  const rows = all.filter((r) => codes.has(r.opd_code));
  const on = new Map(rows.map((r) => [key(r), r]));
  const extra = new Map(all.filter((r) => r.patient_count > 0 && !codes.has(r.opd_code)).map((r) => [r.opd_code, r.opd_name]));
  return {
    sent_at: rows.reduce<string | null>((s, r) => (!s || r.sent_at > s ? r.sent_at : s), null),
    groups: Object.fromEntries(GROUPS.map((g) => [g, boardAgg(rows.filter((r) => r.patient_group === g))])) as Record<Group, BoardAgg>,
    total: boardAgg(rows),
    differs: records.filter((r) => {
      const b = on.get(key(r));
      return !b || b.patient_count !== r.patient_count || WAITS.some((w) => b[`avg_wait_${w}`] !== r[`avg_wait_${w}`]);
    }).length,
    extra: [...extra].map(([code, name]) => ({ code, name })),
  };
}

/* ---------- วันที่ ---------- */

/** YYYY-MM-DD ที่มีจริงในปฏิทิน */
export function isIsoDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}
export const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/* ---------- API ---------- */

/** pending = บันทึกก่อนส่งแล้วแต่ไม่มีผล (กำลังส่งอยู่ หรือ process หยุดกลางทาง) */
export type SendStatus = "pending" | "sent" | "rejected" | "unknown";
export type SendLog = {
  id: string;
  rows_n: number;
  patients_n: number;
  status: SendStatus;
  http_status: number | null;
  response: string | null;
  sent_by: string;
  sent_at: string;
  finished_at: string | null;
  /** รอบอัตโนมัติ "YYYY-MM-DD HH:MM" ; null = ส่งเอง */
  run_key: string | null;
};
export type WaitBoardResponse = {
  date: string;
  hospcode: string;
  /** ทุกแผนกของวัน หน้าเป็นคนกรองแผนกที่ไม่ส่งและสรุปเอง */
  rows: DepRow[];
  /** ผู้ป่วยที่ไม่มีรหัสแผนก (ไม่ส่ง) */
  skipped: number;
  /** ของทั้งวันก่อนกรองแผนก */
  fingerprint: string;
  can_send: boolean;
  /** เหตุที่ส่งไม่ได้ (null = ส่งได้) */
  reason: string | null;
  /** ปลายทางที่จะส่ง (null = ยังไม่ตั้งค่า) */
  target: string | null;
  /** null = อ่านไม่ได้ (เหตุอยู่ใน reason) */
  history: SendLog[] | null;
  /** null = โหลดจากจังหวัดไม่ได้ (เหตุอยู่ใน board_error) */
  board: BoardRow[] | null;
  board_error: string | null;
};
