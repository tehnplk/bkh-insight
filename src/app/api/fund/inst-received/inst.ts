// ค่าอุปกรณ์ที่ได้รับจาก สปสช. ต่อรายการ (/fund/inst-received) แบบ pure: มีแค่ import type จึงรันทดสอบด้วย node ได้ตรง (inst.test.mjs)
import type { GridPage } from "@/lib/grid-query";
import type { RepStatus } from "@/app/api/ipd/admissions/admissions";

/** รหัสเบิก (nondrugitems.nhso_adp_code, income 02) ของอุปกรณ์ในรายงาน ; ใช้รหัสเบิกแทน icode ไซส์ใหม่ที่ผูกรหัสเดิมจึงเข้ามาเอง */
export const INST_CODES = ["8307", "8607", "8608", "8701", "8703", "8704", "8705", "8706", "8707", "8708", "8709", "8710", "8711", "8901", "8902"] as const;
/** รหัสที่สิทธิคนพิการต้องเบิกผ่านโปรแกรม Disability (e-Claim ตอบ C357) */
const DISABILITY_CODES = new Set(["8706", "8707", "8709", "8710", "8711", "8901", "8902"]);
export const channelOf = (adp: string) => (DISABILITY_CODES.has(adp) ? "Disability" : "e-Claim");

export const RIGHTS = [
  { key: "77", label: "ผู้สูงอายุ" },
  { key: "74", label: "คนพิการ" },
  { key: "D1", label: "ผู้ประกันตนคนพิการ" },
] as const;
export type Right = (typeof RIGHTS)[number]["key"];
export const RIGHT_KEYS = RIGHTS.map((r) => r.key);
export const DEFAULT_RIGHTS: Right[] = ["77", "74"];
export const rightText = (key: string) => `${RIGHTS.find((r) => r.key === key)?.label ?? key} (${key})`;

/** "77,74" -> สิทธิตามลำดับของ RIGHTS ; ว่าง = ค่าเริ่มต้น, ค่านอก allowlist = null */
export function parseRights(raw: string | null): Right[] | null {
  if (!raw) return DEFAULT_RIGHTS;
  const keys = raw.split(",");
  return keys.every((k) => (RIGHT_KEYS as string[]).includes(k)) ? RIGHT_KEYS.filter((k) => keys.includes(k)) : null;
}

/** เหตุที่ยอดรับไม่เท่ายอดเบิก (ลำดับที่แสดง) ; C357 อาจได้เงินทางโปรแกรม Disability จึงบอกได้แค่ "ไม่พบยอดรับ" */
export const REASONS = {
  c357: "ต้องเบิกผ่านโปรแกรม Disability (C357)",
  c_other: "ติด C อื่น",
  no_rep: "ไม่พบ REP",
  wait_stm: "REP อนุมัติแล้ว รอ STM",
  underpaid: "REP จ่ายไม่เต็ม",
} as const;
export type Reason = keyof typeof REASONS;

export type InstItem = { icode: string; name: string; price: number; unit: string | null; adp_code: string; active: boolean };
export type Line = { vn: string; vstdate: string; pttype: string; icode: string; qty: number; claim: number };
/** REP ล่าสุดของ VN (latestRepSql) ; inst_rep = ยอด INST ที่ REP อนุมัติ */
export type InstRep = { vn: string; rep_no: string | null; status: RepStatus; codes: string[]; inst_rep: number };

export type CaseRow = {
  id: string; vn: string; vstdate: string; pttype: string; icode: string; name: string; qty: number;
  claim: number; received: number; missing: number; rep_no: string | null; reason: Reason | null; codes: string[];
};

const satang = (n: number) => Math.round(n * 100);

/** แบ่ง total ตามสัดส่วน weights เป็นสตางค์ ผลรวมเท่า total เสมอ (ปัดจากยอดสะสม) ; น้ำหนักรวมเป็น 0 = ลงรายการแรก */
export function splitByWeight(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  const t = satang(total);
  let acc = 0, given = 0;
  return weights.map((w) => {
    acc += w;
    const upTo = sum > 0 ? Math.round((t * acc) / sum) : t;
    const part = upTo - given;
    given = upTo;
    return part / 100;
  });
}

function reasonOf(rep: InstRep | undefined, stm: number): Reason {
  if (!rep) return "no_rep";
  if (rep.codes.includes("357")) return "c357";
  if (rep.status !== "pass") return "c_other";
  return satang(rep.inst_rep) > satang(stm) ? "wait_stm" : "underpaid";
}

/**
 * หนึ่งแถวต่อรายการอุปกรณ์ของ VN ; STM จ่าย INST รวมทั้ง VN จึงแบ่งตามสัดส่วนยอดเบิก
 * lines ต้องเป็นทุกสิทธิของ VN (กรองสิทธิหลังแบ่ง) ; stm = ยอด INST ที่ STM จ่ายต่อ VN
 */
export function buildCases(items: InstItem[], lines: Line[], reps: InstRep[], stm: { vn: string; inst: number }[]): CaseRow[] {
  const nameOf = new Map(items.map((i) => [i.icode, i.name]));
  const repOf = new Map(reps.map((r) => [r.vn, r]));
  const stmOf = new Map(stm.map((s) => [s.vn, s.inst]));
  const byVn = Map.groupBy(lines, (l) => l.vn);
  return [...byVn].flatMap(([vn, ls]) => {
    const rep = repOf.get(vn);
    const paid = stmOf.get(vn) ?? 0;
    const parts = splitByWeight(paid, ls.map((l) => l.claim));
    return ls.map((l, i) => {
      const missing = (satang(l.claim) - satang(parts[i])) / 100;
      return {
        ...l, id: `${vn}:${i}`, name: nameOf.get(l.icode) ?? l.icode, received: parts[i], missing,
        rep_no: rep?.rep_no ?? null, reason: missing === 0 ? null : reasonOf(rep, paid), codes: rep?.codes ?? [],
      };
    });
  });
}

/** visits = จำนวน VN ไม่ซ้ำ */
export type Sum = { visits: number; qty: number; claim: number; received: number; missing: number };
export function sumOf(rows: CaseRow[]): Sum {
  const total = (k: "claim" | "received" | "missing") => rows.reduce((s, r) => s + satang(r[k]), 0) / 100;
  return { visits: new Set(rows.map((r) => r.vn)).size, qty: rows.reduce((s, r) => s + r.qty, 0), claim: total("claim"), received: total("received"), missing: total("missing") };
}

/** by เรียงตาม rights ของรายงาน */
export type ByRight = { by: Sum[]; total: Sum };
export type ItemRow = InstItem & ByRight;
export type Report = ByRight & { rights: Right[]; reasons: ({ key: Reason } & ByRight)[]; items: ItemRow[] };

/** cases ต้องกรองสิทธิตาม rights แล้ว ; reasons มีเฉพาะเหตุที่พบ, items มีทุกรายการ (ที่ไม่มีการใช้ qty = 0) */
export function buildReport(items: InstItem[], cases: CaseRow[], rights: Right[]): Report {
  const split = (rows: CaseRow[]): ByRight => ({ by: rights.map((k) => sumOf(rows.filter((r) => r.pttype === k))), total: sumOf(rows) });
  return {
    rights,
    ...split(cases),
    reasons: (Object.keys(REASONS) as Reason[]).flatMap((key) => {
      const rows = cases.filter((r) => r.reason === key);
      return rows.length ? [{ key, ...split(rows) }] : [];
    }),
    items: items.map((i) => ({ ...i, ...split(cases.filter((r) => r.icode === i.icode)) })),
  };
}

export type Transfer = { id: string; transfer_date: string; ref_doc_no: string | null; amount: number; receipt_no: string | null; receipt_date: string | null };

/** response ของ GET /api/fund/inst-received */
export type InstReport = Report & {
  fy: number;
  /** งวด STM UC OP ล่าสุดที่นำเข้า ; null = ยังไม่มี */
  stm_through: { period_month: string; run_no: number } | null;
  transfers: Transfer[];
};
export type CasePage = GridPage<CaseRow>;
