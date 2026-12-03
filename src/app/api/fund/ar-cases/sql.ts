import "server-only";
import { insightQuery, type InsightTx } from "@/lib/db";
import { STALE_DAYS } from "@/lib/ar-case-access";
import type { CaseItem, CaseSource } from "./cases";

/**
 * เข้าทะเบียน ar_case ทีละชุด ($1 = JSON ของ CaseItem[], $2 = source) ใน statement เดียว (vn/an ที่ไม่ส่งมาเติมจากแถว set ของหนี้):
 *   ins   = รายใหม่ (ON CONFLICT DO NOTHING) -> log "ระบบพัก"
 *   re    = รายที่ปิดเรื่องแล้ว -> เปิดใหม่ (open, ล้าง closed_*) + log "ระบบพักซ้ำ" จาก RETURNING ของ UPDATE นี้เท่านั้น
 *   touch = รายที่ยังไม่ปิด -> last_seen_at ใหม่ (ยอดใหม่ถ้าส่งมา)
 * re กับ touch แยกกันด้วยสถานะใน snapshot จึงไม่แก้แถวเดียวกันซ้ำ ; ถ้ามีคนปิดหรือเปิดเรื่องหลัง snapshot UPDATE จะรอแล้วตรวจ WHERE กับแถวล่าสุด
 * (READ COMMITTED) แถวที่สถานะไม่ตรงแล้วถูกข้ามทั้งสองทาง: ไม่เปิดใหม่โดยไม่มี log และรอบถัดไปพบใหม่ตามปกติ ; ins ไม่อยู่ใน snapshot ของ re/touch
 */
export const CASE_UPSERT_SQL = `WITH input AS (
  SELECT DISTINCT ON (x.patient_type, x.ref, x.reason, COALESCE(x.doc, ''))
    x.patient_type, x.ref, COALESCE(x.vn, l.vn) AS vn, COALESCE(x.an, l.an) AS an, x.reason, x.doc, x.amount
  FROM jsonb_to_recordset($1::jsonb) AS x(patient_type text, ref text, vn text, an text, reason text, doc text, amount numeric)
  LEFT JOIN LATERAL (SELECT s.vn, s.an FROM ar_ledger s WHERE s.patient_type = x.patient_type AND s.ref = x.ref AND s.kind = 'set' ORDER BY s.id LIMIT 1) l ON true
  ORDER BY x.patient_type, x.ref, x.reason, COALESCE(x.doc, '')
), ins AS (
  INSERT INTO ar_case (patient_type, ref, vn, an, reason, source, doc, amount)
  SELECT i.patient_type, i.ref, i.vn, i.an, i.reason, $2, i.doc, i.amount FROM input i
  ON CONFLICT (patient_type, ref, reason, (COALESCE(doc, ''))) DO NOTHING
  RETURNING id
), re AS (
  UPDATE ar_case c SET status = 'open', closed_at = NULL, closed_by = NULL, updated_at = now(), last_seen_at = now(),
    amount = COALESCE(i.amount, c.amount), vn = COALESCE(c.vn, i.vn), an = COALESCE(c.an, i.an)
  FROM input i
  WHERE c.patient_type = i.patient_type AND c.ref = i.ref AND c.reason = i.reason AND COALESCE(c.doc, '') = COALESCE(i.doc, '') AND c.status = 'closed'
  RETURNING c.id
), touch AS (
  UPDATE ar_case c SET last_seen_at = now(), amount = COALESCE(i.amount, c.amount), vn = COALESCE(c.vn, i.vn), an = COALESCE(c.an, i.an)
  FROM input i
  WHERE c.patient_type = i.patient_type AND c.ref = i.ref AND c.reason = i.reason AND COALESCE(c.doc, '') = COALESCE(i.doc, '') AND c.status <> 'closed'
  RETURNING c.id
)
INSERT INTO ar_case_log (case_id, by_name, action, status)
SELECT id, 'ระบบ', 'found', 'open' FROM ins
UNION ALL SELECT id, 'ระบบ', 'reopen', 'open' FROM re`;

/** เข้าทะเบียนด้วย connection ที่ส่งมา (transaction หรือ session ของงานในคิว ห้ามใช้ pool) ; ไม่มีรายการ = ไม่เขียน */
export async function registerCases(q: InsightTx, items: CaseItem[], source: CaseSource): Promise<void> {
  if (items.length) await q(CASE_UPSERT_SQL, [JSON.stringify(items), source]);
}

/** ค้างตรวจ: ยังไม่ปิดและไม่ได้ตรวจ (หรือพบแล้วยังไม่เคยตรวจ) เกิน STALE_DAYS วัน ; ใช้ใน WHERE ของตาราง alias c */
export const STALE_SQL = `(c.status <> 'closed' AND COALESCE(c.reviewed_at, c.first_seen_at) < now() - interval '${STALE_DAYS} days')`;

/** จำนวนรายค้างตรวจ สำหรับจุดแจ้งเตือนที่เมนู ; ตารางยังไม่มี (ยังไม่รัน migration) หรือฐานล่ม = 0 ไม่ทำให้หน้าล้ม */
export async function staleCases(): Promise<number> {
  const [row] = await insightQuery<{ n: number }>(`SELECT count(*)::int AS n FROM ar_case c WHERE ${STALE_SQL}`).catch(() => [{ n: 0 }]);
  return row?.n ?? 0;
}
