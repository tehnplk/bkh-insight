// ทะเบียนรายที่ระบบพักไว้ (/fund/ar-cases) แบบ pure: เหตุและคำแนะนำ (ใช้ข้อความเดิมของ ar-sync/ar-settle), รายที่เข้าทะเบียน และตรวจ body ของ PATCH
// ทดสอบด้วย cases.test.mjs ; หน้าเว็บ import ไฟล์นี้ได้
import type { GridPage } from "@/lib/grid-query";
import { HELD_ADVICE, HOLD_LABEL, isArrearsRef, type Held, type PatientType } from "../ar-sync/ledger";
import { HOLD_REASON, STATUS_LABEL, closeWarnText, type DebtRow, type PreviewRow } from "../ar-settle/settle";

export const CASE_STATUSES = ["open", "checking", "closed"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const CASE_STATUS_LABEL: Record<CaseStatus, string> = { open: "รอตรวจ", checking: "กำลังตรวจ", closed: "ปิดเรื่อง" };
export type CaseSource = "sync" | "settle";
export const SOURCE_LABEL: Record<CaseSource, string> = { sync: "ดึงยอด", settle: "ตัดลูกหนี้" };

/** เหตุจากตัดลูกหนี้ที่ไม่มีป้ายสั้นเดิม: ผู้ป่วยนอกที่ปิดส่วนต่างไม่ได้ (isLocked ของ settle.ts) ; mixed ใช้ STATUS_LABEL */
const LOCK_LABEL = { gone: "ปิดส่วนต่างไม่ได้ (ยอดที่ควรได้เป็น 0)", empty: "ปิดส่วนต่างไม่ได้ (หนี้ติดลบ)" } as const;
type LockReason = keyof typeof LOCK_LABEL;
const isSettleReason = (r: string): r is keyof typeof STATUS_LABEL => r.startsWith("hold_") || r === "mixed";

/** ป้ายของเหตุ (sync: HOLD_LABEL ของ ar-sync ; settle: STATUS_LABEL ของ ar-settle) ; ไม่รู้จัก = รหัสเดิม */
export function reasonLabel(source: CaseSource, reason: string): string {
  if (source === "sync") return HOLD_LABEL[reason as keyof typeof HOLD_LABEL] ?? reason;
  if (reason in LOCK_LABEL) return LOCK_LABEL[reason as LockReason];
  return isSettleReason(reason) ? STATUS_LABEL[reason] : reason;
}
/** ป้ายของทุกเหตุ (ตัวกรองหัวคอลัมน์) ; รหัสของสองแหล่งไม่ซ้ำกัน */
export const REASON_LABELS: Record<string, string> = {
  ...HOLD_LABEL,
  ...Object.fromEntries(Object.entries(STATUS_LABEL).filter(([k]) => isSettleReason(k))),
  ...LOCK_LABEL,
};

/** วิธีตรวจ/แก้ ทีละข้อ จากข้อความเดิมของแต่ละที่ */
export function reasonAdvice(source: CaseSource, reason: string): string[] {
  if (source === "sync") return HELD_ADVICE;
  if (reason in LOCK_LABEL) return [closeWarnText({ patient_type: "OP", closable: false, close_warn: reason as LockReason })!];
  const text = isSettleReason(reason) ? HOLD_REASON[reason] : undefined;
  return text ? [text] : [];
}

/** หนึ่งรายที่เข้าทะเบียน ; vn/an ว่างได้ (SQL เติมจากแถว set ของหนี้) ; amount = บาท */
export type CaseItem = { patient_type: PatientType; ref: string; vn: string | null; an: string | null; reason: string; doc: string | null; amount: number | null };

/** รายที่งานดึงยอดพัก (counts.held ของชุดที่ COMMIT แล้ว) ; ref = หนี้หลัก ไม่มียอด ; ค้างชำระ ref = PA-<vn|an> จึงตัด prefix ออกเป็น vn/an */
export const heldItems = (held: Iterable<Held>): CaseItem[] =>
  [...held].map((h) => {
    const pa = isArrearsRef(h.ref);
    const id = pa ? h.ref.slice(3) : h.ref;
    return { patient_type: h.patient_type, ref: h.ref, vn: pa && h.patient_type === "OP" ? id : null, an: h.patient_type === "IP" ? id : null, reason: h.reason, doc: null, amount: null };
  });

/**
 * รายของเอกสารที่ตัดลูกหนี้ที่ต้องมีคนตาม (แถวตัวอย่างที่คำนวณใน lock): พักไว้ทุกเหตุ (reason = status hold_*), ขาด/เกินคนละหนี้ทุกราย (mixed)
 * และผู้ป่วยนอกที่ปิดส่วนต่างไม่ได้ (gone/empty/mixed = isLocked) ; ref = หนี้หลักของ VN/AN (OP หลายใบ = เลขที่น้อยสุด ไม่มีหนี้ = VN)
 * amount = เงินที่ยังไม่ได้ตัด (พักไว้) หรือคงเหลือหลังตัด (ปิดไม่ได้)
 */
export function settleItems(rows: PreviewRow[], debts: DebtRow[], doc: string): CaseItem[] {
  const refs = new Map<string, string[]>();
  for (const d of debts) {
    const id = d.patient_type === "OP" ? d.vn : d.an;
    if (!id) continue;
    const k = `${d.patient_type}:${id}`;
    refs.set(k, [...(refs.get(k) ?? []), d.ref.split(":")[0]]);
  }
  return rows.flatMap((r) => {
    if (!r.ref) return [];
    const reasons = new Set<string>();
    if (r.group === "held") reasons.add(r.status);
    if (r.status === "mixed") reasons.add("mixed");
    if (r.patient_type === "OP" && !r.closable && r.close_warn && r.close_warn !== "left") reasons.add(r.close_warn);
    const main = [...new Set(refs.get(`${r.patient_type}:${r.ref}`) ?? [])].sort((a, b) => a.length - b.length || a.localeCompare(b))[0] ?? r.ref;
    const amount = r.group === "held" ? r.paid : r.remaining;
    return [...reasons].map((reason) => ({
      patient_type: r.patient_type, ref: main, vn: r.patient_type === "OP" ? r.ref : null, an: r.patient_type === "IP" ? r.ref : null,
      reason, doc, amount: amount ?? null,
    }));
  });
}

/** แถวของ GET /api/fund/ar-cases ; hn/patient_name อ่านสดจาก HOSxP ; เวลาเป็น string จาก PostgreSQL (updated_at ส่งกลับตามเดิมตอน PATCH) */
export type CaseRow = {
  id: string; patient_type: PatientType; ref: string; vn: string | null; an: string | null; hn: string | null; patient_name: string | null;
  reason: string; source: CaseSource; doc: string | null; amount: string | null;
  first_seen_at: string; last_seen_at: string; status: CaseStatus; owner_name: string | null;
  reviewed_at: string | null; reviewed_by: string | null; decision: string | null; closed_at: string | null; closed_by: string | null;
  updated_at: string; stale: boolean;
};
export type CasePage = GridPage<CaseRow> & { summary: { open: number; checking: number; stale: number } };
export type CaseLog = { id: string; at: string; by_name: string; action: "found" | "reopen" | "review" | "close"; status: CaseStatus; note: string | null };
export const ACTION_LABEL: Record<CaseLog["action"], string> = { found: "ระบบพัก", reopen: "ระบบพักซ้ำ", review: "บันทึกผลตรวจ", close: "ปิดเรื่อง" };

export const MAX_OWNER = 100;
export const MAX_DECISION = 2000;
const ID = /^[1-9]\d{0,17}$/;
export type CasePatch = { id: string; updated_at: string; status: CaseStatus; owner_name: string | null; decision: string | null };

/**
 * PATCH { id, updated_at (ค่าที่ฟอร์มเห็น), status, owner_name, decision } ; ปิดเรื่องต้องมีผลตรวจ/คำตัดสิน
 * ข้อความตัดช่องว่างหัวท้าย ค่าว่าง = null ; updated_at ตรวจแค่รูปแบบ ฐานเทียบเอง
 */
export function parseCasePatch(raw: unknown): CasePatch | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (typeof b.id !== "string" || !ID.test(b.id)) return { error: "id ต้องเป็นจำนวนเต็มบวก" };
  if (typeof b.updated_at !== "string" || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)$/.test(b.updated_at))
    return { error: "ไม่พบค่าเดิมของรายการ (updated_at) โหลดหน้าใหม่แล้วลองอีกครั้ง" };
  if (!CASE_STATUSES.includes(b.status as CaseStatus)) return { error: "สถานะไม่ถูกต้อง" };
  const text = (v: unknown, max: number, label: string) => {
    if (v == null) return { v: null };
    if (typeof v !== "string") return { error: `${label}ต้องเป็นข้อความ` };
    const t = v.trim();
    return t.length > max ? { error: `${label}ยาวเกิน ${max} ตัวอักษร` } : { v: t || null };
  };
  const owner = text(b.owner_name, MAX_OWNER, "ผู้รับผิดชอบ");
  if ("error" in owner) return { error: owner.error! };
  const decision = text(b.decision, MAX_DECISION, "ผลตรวจ/คำตัดสิน");
  if ("error" in decision) return { error: decision.error! };
  if (b.status === "closed" && !decision.v) return { error: "ปิดเรื่องต้องบันทึกผลตรวจหรือคำตัดสิน" };
  return { id: b.id, updated_at: b.updated_at, status: b.status as CaseStatus, owner_name: owner.v ?? null, decision: decision.v ?? null };
}
