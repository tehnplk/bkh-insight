// ตัดหนี้ประกันสังคมรายเดือนแบบเหมาก้อน (/fund/ar-sss) แบบ pure ทดสอบด้วย node ได้ตรง (sss.test.mjs) ; ห้าม import ค่าข้ามไฟล์ (node รัน .ts ตรง)
//   รพ.พุทธชินราช (คู่สัญญาหลัก) โอนเดือนละก้อนต่อเดือนบริการ พร้อมหนังสือจัดสรร: OP = ยอดเงิน + จำนวนครั้ง, IP = จำนวนราย + ΣAdjRW × บาทต่อ AdjRW
//   แบ่งเงินแบบโปรแกรม Claim: OP ตามสัดส่วนค่ารักษาเต็ม (ROUND 2 ตำแหน่ง เศษสตางค์ลงรายเดียว), IP = ROUND(AdjRW × อัตรา, 2) ปรับเศษสตางค์ให้รวมเท่ายอด IP
//   ทุกรายที่เลือกปิดเป็น 0 ด้วยเงินที่ได้รับ: ได้น้อยกว่าคงเหลือ = diff ติดลบ (diff_under_code) ; ได้มากกว่า = diff บวก (diff_over_code) แม้เกินค่ารักษาเต็ม (ผู้ใช้ตัดสิน 4 ธ.ค. 2569)

/** บัญชีลูกหนี้ประกันสังคมเครือข่าย (คู่สัญญาหลัก 10676) */
export const SSS_ACCOUNTS = { OP: "1102050101.301", IP: "1102050101.302" } as const;
/** เดือนบริการแรกที่ตัดได้ (ปีงบ 2570) */
export const SSS_START_MONTH = "2026-10";
/** เศษปัดของ IP (ยอด IP − Σ ROUND(AdjRW × อัตรา)) ปรับได้ไม่เกินเท่านี้ (สตางค์) */
export const MAX_GAP_CENTS = 100;
/** หมายเหตุของแถวที่ลง ar_ledger: ต้องลงท้ายด้วย "ใบเสร็จ <เลขที่>" เพราะสมุดเงินรับ GL (MANUAL_SQL ของ ar-gl/receipt) อ่านเลขที่ใบเสร็จจากตรงนี้ */
export const sssNote = (kind: "settle" | "diff", month: string, receiptNo: string) =>
  `${kind === "settle" ? "ตัดหนี้ประกันสังคม" : "ปิดส่วนต่างประกันสังคม"} เดือนบริการ ${month} ใบเสร็จ ${receiptNo.trim()}`;

export type SssSide = "OP" | "IP";
/** หนี้ .301/.302 ที่คงเหลือ > 0 ; charge = ค่ารักษาเต็มของ source หนี้ (ไม่รวม diff เพดาน/สัดส่วน), balance = คงเหลือทุก source, settled = เคยรับเงิน/ปิดส่วนต่างแล้ว */
export type SssDebt = {
  patient_type: SssSide; ref: string; vn: string | null; an: string | null; ref_date: string; account_code: string;
  charge: string | number; balance: string | number; settled: boolean;
  /** AdjRW จาก HOSxP (IP เท่านั้น ; null = ไม่พบ AN) */
  adjrw?: number | string | null;
  hn?: string | null; name?: string | null;
};
/** ตัวเลขในหนังสือจัดสรร (บาท) */
export type SssLetter = { op_amount: number; op_visits: number; ip_amount: number; ip_cases: number; ip_adjrw: number; ip_rate: number };
export type SssRow = SssDebt & {
  key: string;
  /** เหตุที่เลือกไม่ได้ (null = เลือกได้) */
  locked: string | null;
  included: boolean;
  /** สตางค์: เงินที่ได้รับ และ diff ที่ลง (= received − balance ; ลบ = ได้รับต่ำกว่า, บวก = ได้รับสูงกว่า) */
  received: number; diff: number;
  /** ได้รับมากกว่าค่ารักษาเต็ม (เตือน แต่ยังลงได้) */
  over_charge: boolean;
};
export type SssPlan = {
  rows: SssRow[];
  /** เหตุที่ยืนยันไม่ได้ (ว่าง = ยืนยันได้) ; warnings = เตือนแต่ยืนยันได้ */
  blocks: string[]; warnings: string[];
  /** สตางค์ ยกเว้น n/adjrw */
  totals: {
    op_n: number; ip_n: number; op_charge: number; op_received: number; ip_received: number; ip_adjrw: number; ip_gap: number;
    under: number; over: number; under_n: number; over_n: number;
  };
};

export const debtKey = (d: Pick<SssDebt, "patient_type" | "ref">) => `${d.patient_type}:${d.ref}`;
const cents = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);
const adj4 = (v: string | number | null | undefined) => (v == null || v === "" ? 0 : Math.round(Number(v) * 10000));
const baht = (c: number) => (c / 100).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ROUND(a × b ÷ c) ปัดครึ่งขึ้น ด้วย BigInt (a, b ≥ 0, c > 0) เพราะ สตางค์ × สตางค์ เกิน 2^53 ได้ */
function mulDivRound(a: number, b: number, c: number) {
  const n = BigInt(a) * BigInt(b);
  return Number((BigInt(2) * n + BigInt(c)) / (BigInt(2) * BigInt(c)));
}

/** เศษสตางค์ลงรายที่ฐาน (ค่ารักษา/AdjRW) มากที่สุด รายแรกเมื่อเท่ากัน (ลำดับตาม ref_date, ref จาก SQL) */
function addGap(rows: SssRow[], base: (r: SssRow) => number, gap: number) {
  if (!gap || !rows.length) return;
  const top = rows.reduce((a, r) => (base(r) > base(a) ? r : a));
  top.received += gap;
}

/**
 * แผนตัดหนี้ของเดือน: debts = หนี้ .301/.302 ของเดือน (OP ตามวันรับบริการ, IP ตามวันจำหน่าย) ; exclude = key ที่ผู้ใช้เอาออก (คงค้างไว้)
 * หน้าเว็บและ POST (ใน lock) เรียกฟังก์ชันนี้ด้วยข้อมูลชุดเดียวกัน (ลายนิ้วมือ sssFingerprintInput) ผลจึงตรงกัน
 */
export function planSss(debts: SssDebt[], letter: SssLetter, exclude: ReadonlySet<string>): SssPlan {
  const blocks: string[] = [], warnings: string[] = [];
  const rows: SssRow[] = debts.map((d) => {
    const locked = d.settled ? "เคยรับเงินหรือปิดส่วนต่างแล้ว ตรวจที่สมุดลูกหนี้" : cents(d.charge) <= 0 ? "ไม่มีค่ารักษาของหนี้" : null;
    const key = debtKey(d);
    return { ...d, key, locked, included: !locked && !exclude.has(key), received: 0, diff: 0, over_charge: false };
  });
  const op = rows.filter((r) => r.included && r.patient_type === "OP");
  const ip = rows.filter((r) => r.included && r.patient_type === "IP");
  const opAmount = cents(letter.op_amount), ipAmount = cents(letter.ip_amount), rate = cents(letter.ip_rate);

  // OP: สัดส่วนค่ารักษาเต็มของรายที่เลือก
  const opCharge = op.reduce((s, r) => s + cents(r.charge), 0);
  if (op.length && opAmount > 0) {
    for (const r of op) r.received = mulDivRound(cents(r.charge), opAmount, opCharge);
    addGap(op, (r) => cents(r.charge), opAmount - op.reduce((s, r) => s + r.received, 0));
  }
  if (opAmount > 0 && !op.length) blocks.push("ยอด OP มากกว่า 0 แต่ไม่ได้เลือกหนี้ผู้ป่วยนอก");
  if (opAmount === 0 && op.length) blocks.push(`ยอด OP เป็น 0 แต่เลือกหนี้ผู้ป่วยนอกไว้ ${op.length} ราย (เอาออกก่อน ไม่งั้นทุกรายปิดเป็นส่วนต่างทั้งยอด)`);
  if (op.length !== letter.op_visits) warnings.push(`ผู้ป่วยนอกที่เลือก ${op.length} ราย ไม่เท่าจำนวนครั้งในหนังสือ ${letter.op_visits} ครั้ง`);

  // IP: ROUND(AdjRW × อัตรา, 2) แล้วปรับเศษให้รวมเท่ายอด IP
  const noAdj = ip.filter((r) => adj4(r.adjrw) <= 0);
  const ipAdj = ip.reduce((s, r) => s + adj4(r.adjrw), 0);
  for (const r of ip) r.received = mulDivRound(adj4(r.adjrw), rate, 10000);
  const gap = ipAmount - ip.reduce((s, r) => s + r.received, 0);
  if (ip.length || ipAmount > 0 || letter.ip_cases > 0 || letter.ip_adjrw > 0) {
    if (ip.length !== letter.ip_cases) blocks.push(`ผู้ป่วยในที่เลือก ${ip.length} ราย ไม่เท่าหนังสือ ${letter.ip_cases} ราย`);
    if (ipAdj !== adj4(letter.ip_adjrw)) blocks.push(`ΣAdjRW ของรายที่เลือก ${(ipAdj / 10000).toFixed(4)} ไม่เท่าหนังสือ ${Number(letter.ip_adjrw).toFixed(4)}`);
    if (noAdj.length) blocks.push(`ผู้ป่วยในไม่มี AdjRW ใน HOSxP ${noAdj.length} ราย: ${noAdj.map((r) => r.an ?? r.ref).join(", ")}`);
    if (ip.length && rate <= 0) blocks.push("กรอกบาทต่อ AdjRW");
    if (Math.abs(gap) > MAX_GAP_CENTS) blocks.push(`ยอด IP ต่างจาก Σ AdjRW × อัตรา ${baht(gap)} บาท เกิน ${baht(MAX_GAP_CENTS)} บาท`);
    else addGap(ip, (r) => adj4(r.adjrw), gap);
  }

  if (!op.length && !ip.length) blocks.push("ยังไม่ได้เลือกหนี้");
  const t = { under: 0, over: 0, under_n: 0, over_n: 0 };
  for (const r of rows.filter((x) => x.included)) {
    r.diff = r.received - cents(r.balance);
    r.over_charge = r.received > cents(r.charge);
    if (r.diff < 0) {
      t.under -= r.diff;
      t.under_n++;
    }
    if (r.diff > 0) {
      t.over += r.diff;
      t.over_n++;
    }
  }
  const overCharge = rows.filter((r) => r.over_charge).length;
  if (overCharge) warnings.push(`ได้รับมากกว่าค่ารักษาเต็ม ${overCharge} ราย`);
  return {
    rows, blocks, warnings,
    totals: {
      op_n: op.length, ip_n: ip.length, op_charge: opCharge, op_received: op.reduce((s, r) => s + r.received, 0), ip_received: ip.reduce((s, r) => s + r.received, 0),
      ip_adjrw: ipAdj / 10000, ip_gap: gap, ...t,
    },
  };
}

/** แถวที่จะลง ar_ledger (amount เป็นบาทข้อความ 2 ตำแหน่ง ; settle ติดลบ = ลดหนี้) ไม่ลงแถวยอด 0 */
export function sssEntries(plan: SssPlan): { patient_type: SssSide; ref: string; kind: "settle" | "diff"; amount: string }[] {
  return plan.rows.filter((r) => r.included).flatMap((r) => [
    ...(r.received ? [{ patient_type: r.patient_type, ref: r.ref, kind: "settle" as const, amount: (-r.received / 100).toFixed(2) }] : []),
    ...(r.diff ? [{ patient_type: r.patient_type, ref: r.ref, kind: "diff" as const, amount: (r.diff / 100).toFixed(2) }] : []),
  ]);
}

/**
 * ข้อความที่ hash เป็นลายนิ้วมือ: ข้อมูลทุกตัวที่ planSss ใช้ (หนี้ทุกราย AdjRW และบัญชีส่วนต่าง) เรียงคงที่
 * แผนเป็นฟังก์ชันของข้อมูลนี้กับตัวเลขในหนังสือและรายที่เอาออก (ส่งมาจาก client) ข้อมูลตรง = แผนตรงกับที่ผู้ใช้เห็น
 */
export function sssFingerprintInput(month: string, debts: SssDebt[], accounts: { code: string; diff_under_code: string | null; diff_over_code: string | null }[]) {
  return JSON.stringify([
    month,
    debts.map((d) => [d.patient_type, d.ref, d.account_code, d.ref_date, cents(d.charge), cents(d.balance), d.settled, d.patient_type === "IP" ? adj4(d.adjrw) : null])
      .map((x) => JSON.stringify(x)).sort(),
    accounts.map((a) => [a.code, a.diff_under_code, a.diff_over_code]).map((x) => JSON.stringify(x)).sort(),
  ]);
}

/** ตรวจตัวเลขในหนังสือ (ขอบเขตความเชื่อถือ): เงิน/อัตรา ≥ 0 ทศนิยม ≤ 2, จำนวน = จำนวนเต็ม ≥ 0, ΣAdjRW ≥ 0 ทศนิยม ≤ 4 */
export function parseLetter(raw: unknown): SssLetter | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const dec = (k: string, places: number, label: string) => {
    const v = typeof b[k] === "string" ? Number(String(b[k]).replace(/,/g, "")) : Number(b[k]);
    const scale = 10 ** places;
    return Number.isFinite(v) && v >= 0 && v < 1e10 && Math.abs(Math.round(v * scale) - v * scale) < 1e-6 ? v : `${label}ต้องเป็นตัวเลขไม่ติดลบ ทศนิยมไม่เกิน ${places} ตำแหน่ง`;
  };
  const out = {
    op_amount: dec("op_amount", 2, "ยอด OP "), op_visits: dec("op_visits", 0, "จำนวนครั้ง OP "),
    ip_amount: dec("ip_amount", 2, "ยอด IP "), ip_cases: dec("ip_cases", 0, "จำนวนราย IP "), ip_adjrw: dec("ip_adjrw", 4, "ΣAdjRW "), ip_rate: dec("ip_rate", 2, "บาทต่อ AdjRW "),
  };
  const error = Object.values(out).find((v) => typeof v === "string");
  if (error) return { error: error as string };
  const l = out as SssLetter;
  if (l.op_amount + l.ip_amount <= 0) return { error: "ยอดรวมในหนังสือต้องมากกว่า 0" };
  return l;
}

/** เดือนบริการ YYYY-MM ตั้งแต่ SSS_START_MONTH ถึงเดือนของ today ; ยืนยันได้เฉพาะเดือนที่จบแล้ว (m < เดือนของ today) */
export const validMonth = (m: unknown, today: string): m is string =>
  typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m >= SSS_START_MONTH && m <= today.slice(0, 7);
