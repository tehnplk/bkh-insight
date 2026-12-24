// ประวัติส่งออกสมุดเงินรับ (gl_receipt_export) กันนำเข้า GL ซ้ำ แบบ pure (test: ../receipt.test.mjs) ใช้ฝั่ง server เท่านั้นเพราะมี node:crypto
import { createHash } from "node:crypto";
import { formatBaht } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { MAX_DECIDE_IDS } from "../../ar-adjust/adjust";
import { MAX_NOTE } from "../../ar-transfer/transfer";
import type { GlLine } from "../gl";

/**
 * receipt = ใบเสร็จเงินโอน, diff = ไฟล์ปิดส่วนต่าง, manual = รับเงินที่บันทึกเอง (สมุดเงินรับทั้งสามชนิด) ; sales/general = สมุดขาย/สมุดทั่วไป (GlBook)
 * (migration 202612041200 เพิ่ม manual/sales/general, 202612241010 เพิ่ม arrears = กลับรายการค้างชำระสิ้นเดือน)
 */
export type GlExportKind = "receipt" | "diff" | "manual" | "sales" | "general" | "arrears";
/** new = ปล่อยครั้งแรก, again = เคยส่งออกยอดเดิมและยังไม่ยืนยันนำเข้า (โหลดซ้ำได้), imported = ยืนยันนำเข้าแล้ว, held = ไม่ปล่อย */
export type GlState = "new" | "again" | "imported" | "held";
/** record ที่ยังไม่ยกเลิก ; key = เลขที่ใบเสร็จ หรือวันที่ของไฟล์ปิดส่วนต่าง/สมุดขาย/สมุดทั่วไป ; smt_batch = ชุดโอนเดิมของ SMT (เฉพาะใบเสร็จ) ; เวลาเป็น "YYYY-MM-DD HH24:MI" เวลาไทย */
export type GlExport = {
  id: string; kind: GlExportKind; key: string; smt_batch: string | null; doc_date: string; hash: string; lines: Omit<GlLine, "name">[];
  exported_by: string; exported_at: string; confirmed_by: string | null; confirmed_at: string | null;
};
/** แถวของ GET history (รวมที่ยกเลิกแล้ว) ; money = เงินฝากสุทธิ (ไฟล์ปิดส่วนต่าง = null) */
export type GlExportRow = Omit<GlExport, "hash" | "lines" | "smt_batch"> & {
  money: number | null; dr: number; file_name: string; void_by: string | null; void_at: string | null; void_reason: string | null;
};
export type GlExportPage = { rows: GlExportRow[]; admin: boolean };

const cents = (n: number) => Math.round(n * 100);
export const thaiTime = (at: string) => `${formatThaiDate(at)} ${at.slice(11, 16)} น.`;

/** sha256 ของบรรทัดบัญชี (code|dr|cr เป็นสตางค์ เรียงคงที่) ไม่ขึ้นกับชื่อบัญชี ลำดับบรรทัด หรือไฟล์ xlsx */
export const glHash = (lines: Omit<GlLine, "name">[]) =>
  createHash("sha256").update(lines.map((l) => `${l.code}|${cents(l.dr)}|${cents(l.cr)}`).sort().join("\n")).digest("hex");

/** บัญชีที่ยอดต่างจากที่ส่งออกไว้ เช่น "1102050101.202 Cr 100.00 → 120.00" ; "" = เท่ากันทุกบัญชี */
export function lineChanges(old: Omit<GlLine, "name">[], now: Omit<GlLine, "name">[]): string {
  const sums = (lines: Omit<GlLine, "name">[]) => {
    const m = new Map<string, number>();
    for (const l of lines) for (const side of ["dr", "cr"] as const) if (l[side]) m.set(`${l.code} ${side === "dr" ? "Dr" : "Cr"}`, (m.get(`${l.code} ${side === "dr" ? "Dr" : "Cr"}`) ?? 0) + cents(l[side]));
    return m;
  };
  const a = sums(old), b = sums(now);
  return [...new Set([...a.keys(), ...b.keys()])].sort().filter((k) => a.get(k) !== b.get(k))
    .map((k) => `${k} ${formatBaht((a.get(k) ?? 0) / 100)} → ${formatBaht((b.get(k) ?? 0) / 100)}`).join(", ");
}

/** เหตุที่ไม่ปล่อยเพราะต่างจากที่ส่งออกไว้ (null = เหมือนเดิม) ; changes = สิ่งที่ต่างนอกจากบรรทัดบัญชี (เช่น วันที่ ชุดโอน) */
export function changeReason(prev: GlExport, v: { hash: string; lines: Omit<GlLine, "name">[] }, changes: string[] = []): string | null {
  if (!changes.some(Boolean) && prev.hash === v.hash) return null;
  const what = [...changes, lineChanges(prev.lines, v.lines)].filter(Boolean).join(", ");
  return prev.confirmed_at
    ? `ข้อมูลเปลี่ยนหลังนำเข้า GL แล้ว (${what}) ให้การเงินทำใบปรับใน GL เอง ระบบไม่สร้างไฟล์ใหม่`
    : `ข้อมูลเปลี่ยนจากที่ส่งออกเมื่อ ${thaiTime(prev.exported_at)} โดย ${prev.exported_by} (${what}) ถ้ายังไม่นำเข้า GL ให้ยกเลิกประวัติแล้วส่งออกใหม่ ถ้านำเข้าแล้วให้ยืนยันนำเข้าและทำใบปรับใน GL เอง`;
}

/** ยืนยันนำเข้าแล้วและไม่เปลี่ยน = imported (เหตุอื่นยังแสดงเป็นตรวจพบภายหลัง) ; มีเหตุ = held ; เคยส่งออก = again */
export const exportState = (prev: GlExport | null, changed: boolean, reasons: string[]): GlState =>
  prev?.confirmed_at && !changed ? "imported" : reasons.length ? "held" : prev ? "again" : "new";

export type HistoryAction = { action: "confirm"; ids: string[] } | { action: "void"; ids: string[]; reason: string; notInGl: boolean; reversed: boolean };

/**
 * { action: "confirm", ids } หรือ { action: "void", ids, reason, not_in_gl?, reversed? }
 * not_in_gl = ค้นใน GL แล้วไม่พบใบนี้ (ต้องมีเมื่อยกเลิกรายการที่ยังไม่ยืนยัน) ; reversed = ลบหรือกลับใบใน GL แล้ว (ต้องมีเมื่อยกเลิกรายการที่ยืนยันแล้ว)
 */
export function parseHistoryAction(body: unknown): HistoryAction | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const ids = Array.isArray(b.ids) ? b.ids : [];
  if (!ids.length || ids.length > MAX_DECIDE_IDS || !ids.every((id): id is string => typeof id === "string" && /^[1-9]\d{0,17}$/.test(id)) || new Set(ids).size !== ids.length)
    return { error: `เลือกรายการที่ไม่ซ้ำกัน 1–${MAX_DECIDE_IDS} รายการ` };
  if (b.action === "confirm") return { action: "confirm", ids };
  if (b.action !== "void") return { error: "action ต้องเป็น confirm หรือ void" };
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (!reason || reason.length > MAX_NOTE) return { error: `กรอกเหตุผลที่ยกเลิก ไม่เกิน ${MAX_NOTE} ตัวอักษร` };
  return { action: "void", ids, reason, notInGl: b.not_in_gl === true, reversed: b.reversed === true };
}

/** สถานะปัจจุบันของ record ที่เลือก (อ่านภายใต้ lock) */
export type ExportState = { id: string; key: string; confirmed: boolean; voided: boolean };
/** เหตุที่ทำไม่ได้ (null = ได้) ; ตรวจครบก่อนแล้วทำทั้งชุดหรือไม่ทำเลย */
export function actionError(a: HistoryAction, rows: ExportState[], admin: boolean): { error: string; status: 403 | 404 | 409 } | null {
  if (rows.length !== a.ids.length) return { error: "ไม่พบบางรายการ โหลดประวัติใหม่แล้วเลือกอีกครั้ง", status: 404 };
  const keys = (rs: ExportState[]) => rs.map((r) => r.key).join(", ");
  const voided = rows.filter((r) => r.voided), confirmed = rows.filter((r) => r.confirmed), waiting = rows.filter((r) => !r.confirmed);
  if (voided.length) return { error: `รายการนี้ยกเลิกไปแล้ว: ${keys(voided)}`, status: 409 };
  if (a.action === "confirm") return confirmed.length ? { error: `รายการนี้ยืนยันนำเข้าไปแล้ว: ${keys(confirmed)}`, status: 409 } : null;
  if (confirmed.length && !admin) return { error: `ยืนยันนำเข้าแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ: ${keys(confirmed)}`, status: 403 };
  if (confirmed.length && !a.reversed) return { error: `ยืนยันนำเข้าแล้ว ต้องลบหรือกลับใบสำคัญใน GL ก่อนยกเลิก: ${keys(confirmed)}`, status: 409 };
  return waiting.length && !a.notInGl ? { error: `ต้องค้นใน GL และยืนยันว่าไม่พบใบนี้ก่อนยกเลิก: ${keys(waiting)}`, status: 409 } : null;
}
