// ตัดหนี้เหมาจ่ายสิ้นเดือน (/fund/ar-capitation) แบบ pure (import เฉพาะ lib/thai-date ซึ่งเป็น pure ด้วย ใช้ path สัมพัทธ์ไม่มีนามสกุล เทสต์ต้องเติม .ts ให้ผ่าน registerHooks) ทดสอบด้วย node ได้ตรง (capitation.test.mjs) ยอดคิดเป็นสตางค์
// หนี้ของบัญชีที่มี clear_code (.201/.209 และ STP .701) ที่คงเหลือ ตั้งหนี้ในปีงบถึงสิ้นเดือน เรียงวันที่ตั้งหนี้แล้ว ref ตัดเท่าที่ pool เหลือ ส่วนที่ไม่พอลง diff ทันที หนี้ทุกรายจึงเหลือ 0

import { formatThaiMonth } from "../../../../lib/thai-date";

type Num = string | number;
const cents = (v: Num | null | undefined) => Math.round(Number(v ?? 0) * 100);
const baht = (c: number) => (c / 100).toFixed(2);

/** แถว set ของหนี้ + คงเหลือทุก source */
export type CapDebt = {
  ref: string; vn: string | null; an: string | null; patient_type: "OP" | "IP"; ref_date: string | null; pttype: string | null; hipdata_code: string | null;
  hospmain: string | null; hospmain_chwpart: string | null; hospmain_type: string | null; account_code: string | null; balance: Num;
};
export type CapRow = { patient_type: "OP" | "IP"; account_code: string | null; ref: string; vn: string | null; an: string | null; ref_date: string; balance: number; settle: number; diff: number };
/** แถวที่จะลง ar_ledger (source capitation) amount เป็นบาท string ติดลบ */
export type CapEntry = Omit<CapDebt, "balance"> & { source: "capitation"; kind: "settle" | "diff"; entry_date: string; amount: string; note: string };
export type CapTotals = { n: number; balance: number; settle: number; diff: number; settle_n: number; diff_n: number };
export type CapPlan = { pool_before: number; pool_after: number; rows: CapRow[]; entries: CapEntry[]; totals: CapTotals };

/**
 * OP ANYWHERE (การเงินตอบ 3 ธ.ค. 2569 ข้อ 6): เงินโอน UC ที่เลขที่เอกสารมีคำว่า OP ANYWHERE ใช้ตัดลูกหนี้นอก CUP ทั้งสามบัญชีรวมกันตามวันที่ตั้งหนี้
 * เงินลงรับเข้า .214 ตาม mapping กองทุนผู้ป่วยนอก (fund_key เดียวกับเหมาจ่าย .201 และ GL ของการเงินก็ลง .214) จึงแยก pool จากเหมาจ่ายด้วยเลขที่เอกสาร ไม่ใช่บัญชี
 * ตัดเท่าที่มีเงิน ส่วนที่ไม่พอค้างไว้จนผู้ใช้กดลงส่วนต่าง clear_short_code เอง (ไม่ลงทุกเดือนแบบเหมาจ่าย เพราะเงินมาเป็นก้อนหลังบริการหลายเดือน)
 * code ไม่ใช่บัญชีจริง ชุดตัดหนี้ลงแยกต่อบัญชีลูกหนี้ของรายการ
 */
export const ANYWHERE = {
  code: "ANYWHERE", name: "ลูกหนี้ UC-OP นอก CUP (เงิน OP ANYWHERE)",
  accounts: ["1102050101.203", "1102050101.204", "1102050102.201"],
  clear_code: "4301020105.214", clear_short_code: "4301020105.239",
};
const ANYWHERE_TEXT = "OP ANYWHERE";
/** แถว ar_transfer ที่เป็นเงิน OP ANYWHERE (แถวเพิ่มเองไม่มี smt_key จึงไม่ใช่) ; ต้องตรงกับ anywhereSql */
export const isAnywhere = (r: { smt_key: string | null; ref_doc_no: string | null }) =>
  !!r.smt_key?.startsWith("UC|") && (r.ref_doc_no ?? "").toUpperCase().includes(ANYWHERE_TEXT);
/** isAnywhere ใน SQL ของ insight ; t = alias ของ ar_transfer (ค่าคงที่ในโค้ด ไม่มีค่าจากผู้ใช้) ; NULL เป็น false */
export const anywhereSql = (t: string) => `COALESCE(${t}.smt_key LIKE 'UC|%' AND upper(${t}.ref_doc_no) LIKE '%${ANYWHERE_TEXT}%', false)`;

/** ปีงบเริ่ม 1 ต.ค. : ต้นปีงบของเดือน YYYY-MM */
export const fyStartOf = (month: string) => `${+month.slice(0, 4) - (+month.slice(5, 7) >= 10 ? 0 : 1)}-10-01`;

/** pool คงเหลือ = รับโอนในปีงบถึงสิ้นเดือน − ที่ตัดไปแล้วในปีงบ (ทุกเดือน ตัดย้อนเดือนจึงใช้ pool ซ้ำไม่ได้) ไม่ติดลบ */
export const poolAvailable = (received: Num, used: Num) => Math.max(0, cents(received) - cents(used)) / 100;

/**
 * เหตุที่ยืนยันตัดหนี้ของ (เดือน, บัญชี) ไม่ได้ (null = ได้) ; เดือนที่ปิดงวดแล้วไม่ตัด เพราะรายได้/ส่วนต่างของงวดที่ปิดต้องไม่เปลี่ยน
 * มีเงินโอนที่จะเข้า clear_code เมื่อลงรับ (โอนถึงสิ้นเดือน) = pool ยังไม่ครบ ตัดตอนนี้หนี้จะลงส่วนต่างทั้งที่มีเงินแล้ว ; unknown_n = บัญชียังไม่แน่ชัดแต่อาจเป็น clear_code
 */
export function capBlock(x: {
  ended: boolean; month: string; through: string | null; code: string; clear_code: string; clear_short_code: string | null;
  pending_n: number; unknown_n: number; entries: number;
  /** หนี้คงเหลือในช่วง (แผนที่ไม่ลงส่วนต่าง มีหนี้ได้แม้ไม่มีรายการ) */
  debts?: number;
}): string | null {
  if (!x.ended) return "ยืนยันได้เมื่อจบเดือนแล้ว";
  if (x.through && x.month <= x.through) return `งวดถึงเดือน ${formatThaiMonth(x.through)} ปิดแล้ว ตัดหนี้ของเดือนที่ปิดไม่ได้`;
  // นับรายการ ไม่ใช่ยอด: ยอดรอรับติดลบ (ถูกหัก) ก็ทำให้ pool ไม่ตรง
  const waiting = [
    ...(x.pending_n > 0 ? [`มีเงินโอนที่จะเข้า ${x.clear_code} รอออกใบเสร็จ ${x.pending_n} รายการ ลงรับที่หน้าเงินโอนที่ได้รับก่อนตัดหนี้`] : []),
    ...(x.unknown_n > 0 ? [`บัญชีของรายการยังไม่แน่ชัด ${x.unknown_n} รายการ อาจเข้า ${x.clear_code} ให้ผู้ดูแลจับคู่กองทุนแล้วตรวจอีกครั้ง`] : []),
  ];
  if (waiting.length) return waiting.join(" · ");
  if (!x.clear_short_code) return `ยังไม่กำหนดบัญชีส่วนต่างของ ${x.code}`;
  if (!x.entries) return x.debts ? "ไม่มีเงินเหลือให้ตัด" : "ไม่มีหนี้คงเหลือที่ต้องตัด";
  return null;
}

/**
 * แผนตัดหนี้: หนี้ balance > 0 ที่ from ≤ ref_date ≤ end ตัด min(คงเหลือ, pool) ที่เหลือลง diff ; entry_date = end
 * short = false: ไม่ลง diff ส่วนที่ไม่พอค้างไว้ (OP ANYWHERE) ; money = ชื่อเงินในหมายเหตุของแถว
 */
export function planCapitation(debts: CapDebt[], pool: Num, from: string, end: string, short = true, money = "เงินเหมาจ่าย"): CapPlan {
  let left = Math.max(0, cents(pool));
  const before = left;
  const rows: CapRow[] = [], entries: CapEntry[] = [];
  const sorted = debts
    .map((d) => ({ d, bal: cents(d.balance) }))
    .filter((x) => x.bal > 0 && x.d.ref_date && x.d.ref_date >= from && x.d.ref_date <= end)
    .sort((a, b) => a.d.ref_date!.localeCompare(b.d.ref_date!) || a.d.ref.localeCompare(b.d.ref));
  for (const { d, bal } of sorted) {
    const settle = Math.min(bal, left);
    const diff = short ? bal - settle : 0;
    left -= settle;
    rows.push({ patient_type: d.patient_type, account_code: d.account_code, ref: d.ref, vn: d.vn, an: d.an, ref_date: d.ref_date!, balance: bal / 100, settle: settle / 100, diff: diff / 100 });
    const { balance, ...base } = d;
    void balance;
    if (settle) entries.push({ ...base, source: "capitation", kind: "settle", entry_date: end, amount: baht(-settle), note: `ตัดด้วย${money}` });
    if (diff) entries.push({ ...base, source: "capitation", kind: "diff", entry_date: end, amount: baht(-diff), note: `${money}ไม่พอ ลงส่วนต่าง` });
  }
  return { pool_before: before / 100, pool_after: left / 100, rows, entries, totals: planTotals(rows) };
}

export function planTotals(rows: CapRow[]): CapTotals {
  const sum = (k: "balance" | "settle" | "diff") => rows.reduce((s, r) => s + cents(r[k]), 0) / 100;
  return { n: rows.length, balance: sum("balance"), settle: sum("settle"), diff: sum("diff"), settle_n: rows.filter((r) => r.settle > 0).length, diff_n: rows.filter((r) => r.diff > 0).length };
}
