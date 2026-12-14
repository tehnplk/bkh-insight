import "server-only";
import { hisQuery } from "@/lib/db";
import { inList } from "../_lib/fund";
import { isMovedCandidate, type PrecheckSource, type RxSum } from "./precheck";

// HOSxP ย้ายรายการไป AN แล้วล้าง opitemrece.vn แต่คง vstdate + vsttime ของ visit เดิม จึงสืบกลับได้
// ห้ามใช้ rxtime: รายการที่คีย์ใน VN ถัดไปได้ rxtime ของ visit แรกมาด้วย ; 00:00:00 คือรายการของ ward
// visit อื่นเวลาเดียวกัน หรือพบหลาย AN = ไม่แน่ชัด ไม่คืนแถว
const movedSql = (n: number) => `SELECT STRAIGHT_JOIN o.vn, MIN(i.an) AS an
FROM ovst o
JOIN ipt i FORCE INDEX (hn) ON i.hn = o.hn AND i.regdate BETWEEN o.vstdate AND o.vstdate + INTERVAL 1 DAY
  AND TIMESTAMP(i.regdate, i.regtime) > TIMESTAMP(o.vstdate, o.vsttime)
JOIN opitemrece r FORCE INDEX (ix_an) ON r.an = i.an AND r.vstdate = o.vstdate AND r.vsttime = o.vsttime
WHERE ${inList("o.vn", n)} AND o.vsttime <> '00:00:00'
  AND NOT EXISTS (SELECT 1 FROM opitemrece x FORCE INDEX (ix_vn) WHERE x.vn = o.vn)
  AND NOT EXISTS (SELECT 1 FROM ovst d WHERE d.hn = o.hn AND d.vstdate = o.vstdate AND d.vsttime = o.vsttime AND d.vn <> o.vn)
GROUP BY o.vn HAVING COUNT(DISTINCT i.an) = 1`;

/** เติม moved_an ให้ visit OPD ที่เข้าเงื่อนไข (ราวเดือนละ 0–1 ราย) ไม่มีราย = ไม่ยิง query */
export async function withMovedAn(sources: PrecheckSource[], rx: RxSum[]): Promise<PrecheckSource[]> {
  const items = new Map(rx.map((r) => [r.key, r.n_items]));
  const vns = sources.filter((s) => isMovedCandidate(s, items.get(s.key))).map((s) => s.key);
  if (!vns.length) return sources;
  const an = new Map((await hisQuery<{ vn: string; an: string }>(movedSql(vns.length), vns)).map((r) => [r.vn, r.an]));
  return sources.map((s) => (an.has(s.key) ? { ...s, moved_an: an.get(s.key) } : s));
}
