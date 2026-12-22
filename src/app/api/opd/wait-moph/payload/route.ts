import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { isMissingTable } from "../../wait-board/job";
import { MIGRATION } from "../job";
import type { MophVisit } from "../moph";

// ข้อมูลที่ส่งเข้าส่วนกลางของการส่งหนึ่งครั้ง (ไม่รวมในประวัติของหน้า เพราะทั้งวันราว 1 MB)

const LIST_SQL = `SELECT (SELECT json_agg(e.v->>'vn' ORDER BY e.i) FROM json_array_elements(l.payload) WITH ORDINALITY AS e(v, i)) AS vns, l.payload IS NOT NULL AS stored
FROM opd_wait_moph_send l WHERE l.id = $1`;
const VISIT_SQL = `SELECT (SELECT e.v FROM json_array_elements(l.payload) AS e(v) WHERE e.v->>'vn' = $2 LIMIT 1) AS visit, l.payload IS NOT NULL AS stored
FROM opd_wait_moph_send l WHERE l.id = $1`;

/** GET ?id=<การส่ง> = { vns } ; &vn=<VN> = { visit } */
export async function GET(request: NextRequest) {
  if (!(await auth())) return unauthorized();
  const sp = request.nextUrl.searchParams;
  const id = sp.get("id") ?? "";
  const vn = sp.get("vn");
  if (!/^\d{1,18}$/.test(id)) return badRequest("id ไม่ถูกต้อง"); // 18 หลัก: ไม่เกิน bigint
  if (vn !== null && !/^\d{1,20}$/.test(vn)) return badRequest("vn ไม่ถูกต้อง");
  const missing = (error: string) => Response.json({ error }, { status: 404 });
  try {
    const [row] = await insightQuery<{ stored: boolean; vns?: string[]; visit?: MophVisit | null }>(vn === null ? LIST_SQL : VISIT_SQL, vn === null ? [id] : [id, vn]);
    if (!row) return missing("ไม่พบการส่งครั้งนี้");
    if (!row.stored) return missing("ไม่ได้เก็บข้อมูลที่ส่งของครั้งนี้");
    if (vn === null) return Response.json({ vns: row.vns });
    return row.visit ? Response.json({ visit: row.visit }) : missing(`ไม่พบ VN ${vn} ในการส่งครั้งนี้`);
  } catch (e) {
    console.error("opd/wait-moph payload", e);
    if (isMissingTable(e)) return Response.json({ error: MIGRATION }, { status: 503 });
    return Response.json({ error: "อ่านข้อมูลที่ส่งไม่สำเร็จ" }, { status: 500 });
  }
}
