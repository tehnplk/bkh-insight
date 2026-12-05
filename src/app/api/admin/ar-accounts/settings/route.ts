import { auth } from "@/auth";
import { insightQuery } from "@/lib/db";
import { formatCount } from "@/lib/number-format";
import { locked } from "@/app/api/fund/ar-sync/sync";

const ACCOUNT_RE = /^\d{10}\.(\d{3}|\d{5})$/;

const CURRENT_SQL = "SELECT settles_by_stm FROM ar_account WHERE code = $1 FOR UPDATE";
// จำนวนเท่านั้น ($1 = รหัสบัญชี): เงินโอนที่รับแล้ว (ไม่ยกเลิก ทั้ง SMT และเพิ่มเอง) และแถวที่ตัดด้วย STM/REP (ทุก kind)
const USED_SQL = `SELECT (SELECT count(*)::int FROM ar_transfer WHERE account_code = $1 AND receipt_date IS NOT NULL AND cancelled_at IS NULL) AS transfers,
  (SELECT count(*)::int FROM ar_ledger WHERE account_code = $1 AND source = 'stm') AS settled`;

// ตั้งบัญชีคู่ของลูกหนี้หนึ่งบัญชี: { code, revenue_code, diff_under_code, diff_over_code, clear_code, settles_by_stm, collect_group }
// บัญชีรายได้/ส่วนต่างเป็นรหัสผังบัญชีหมวด 4 ที่ไม่ได้อยู่ใน ar_account จึงตรวจแค่รูปแบบ ; ค่าว่าง = ยังไม่กำหนด
// settles_by_stm เปลี่ยนไม่ได้เมื่อบัญชีมีเงินโอนที่รับแล้วหรือแถวที่ตัดด้วย STM/REP เพราะสมุดรายวันคำนวณสดจากค่านี้
//   เปิด = เงินโอนที่รับแล้วหายจากสมุด, ปิด = เงินที่ชุดตัดหนี้ลงแล้วลงซ้ำ ; ตรวจใต้ lock เดียวกับการลงรับและตัดหนี้ ค่าอื่นบันทึกได้ตามปกติ
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (session.user.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });
  const b = await request.json().catch(() => null);
  if (!b || typeof b.code !== "string") return Response.json({ error: "ต้องระบุ code" }, { status: 400 });
  const codes: Record<string, string | null> = {};
  for (const k of ["revenue_code", "diff_under_code", "diff_over_code", "clear_code"]) {
    const v = typeof b[k] === "string" ? b[k].trim() : "";
    if (v && !ACCOUNT_RE.test(v)) return Response.json({ error: `${v} ไม่ใช่รหัสบัญชีรูปแบบ 0000000000.000` }, { status: 400 });
    codes[k] = v || null;
  }
  if (typeof b.settles_by_stm !== "boolean") return Response.json({ error: "settles_by_stm ต้องเป็น true/false" }, { status: 400 });
  const group = b.collect_group ?? null;
  if (group !== null) {
    const [known] = Number.isInteger(group) && group > 0 && group < 32768 ? await insightQuery("SELECT 1 FROM ar_collect_group WHERE id = $1", [group]) : [];
    if (!known) return Response.json({ error: "ไม่พบกลุ่มเรียกเก็บนี้" }, { status: 400 });
  }
  return locked(async (tx) => {
    const [cur] = await tx<{ settles_by_stm: boolean }>(CURRENT_SQL, [b.code]);
    if (!cur) return Response.json({ error: "ไม่พบบัญชีนี้ในผังบัญชี" }, { status: 404 });
    if (cur.settles_by_stm !== b.settles_by_stm) {
      const [used] = await tx<{ transfers: number; settled: number }>(USED_SQL, [b.code]);
      const why = [
        ...(used.transfers ? [`เงินโอนที่ลงรับแล้ว ${formatCount(used.transfers)} รายการ`] : []),
        ...(used.settled ? [`แถวที่ตัดด้วย STM หรือ REP ${formatCount(used.settled)} แถว`] : []),
      ];
      if (why.length)
        return Response.json({
          error: `ยังไม่ได้บันทึก: เปลี่ยน "ตัดรายตัว (STM/REP)" ของ ${b.code} ไม่ได้ เพราะมี${why.join(" และ")} ถ้าเปลี่ยน เงินในสมุดรายวันจะ${b.settles_by_stm ? "หายไป" : "ถูกนับสองครั้ง"} ค่าอื่นบันทึกได้ถ้าคงช่องนี้ไว้ ถ้าจำเป็นต้องเปลี่ยน ให้ถามหัวหน้าการเงินและทีมพัฒนา`,
        }, { status: 409 });
    }
    const [row] = await tx<{ code: string }>(
      "UPDATE ar_account SET revenue_code = $2, diff_under_code = $3, diff_over_code = $4, settles_by_stm = $5, collect_group = $6, clear_code = $7 WHERE code = $1 RETURNING code",
      [b.code, codes.revenue_code, codes.diff_under_code, codes.diff_over_code, b.settles_by_stm, group, codes.clear_code],
    );
    return Response.json(row);
  });
}
