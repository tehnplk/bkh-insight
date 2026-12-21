import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { hisQuery } from "@/lib/db";
import { todayIso } from "@/lib/thai-date";
import { badRequest, unauthorized } from "@/app/api/fund/_lib/fund";
import { dayBefore, isIsoDate } from "../wait-board/wait-board";
import { DIAG_SQL, STAGE_SQL, VISIT_SQL, buildPayload, countStages, type DiagRow, type StageRow, type VisitRow, type WaitMophResponse } from "./moph";

// ตัวอย่างข้อมูลเวลารอคอยราย visit ที่จะส่งเข้าส่วนกลาง: อ่าน HOSxP อย่างเดียว ไม่ส่งออกไปที่ใด

/** GET ?date=YYYY-MM-DD (ไม่ส่ง = เมื่อวาน) [&download=1 = ไฟล์ JSON { data }] */
export async function GET(request: NextRequest) {
  if (!(await auth())) return unauthorized();
  const sp = request.nextUrl.searchParams;
  const today = todayIso();
  const date = sp.get("date") ?? dayBefore(today);
  if (!isIsoDate(date) || date > today) return badRequest("date ต้องเป็นวันที่รูปแบบ YYYY-MM-DD ไม่เกินวันนี้");
  try {
    const [visits, stages, diags] = await Promise.all([
      hisQuery<VisitRow>(VISIT_SQL, [date]),
      hisQuery<StageRow>(STAGE_SQL, [date]),
      hisQuery<DiagRow>(DIAG_SQL, [date]),
    ]);
    const data = buildPayload(visits, stages, diags);
    const json = JSON.stringify({ data }); // body ที่ส่งจริง (ยืนยันจากซอร์ส HIS Connect)
    if (sp.get("download") === "1") {
      return new Response(json, {
        headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="moph-wait-${date}.json"` },
      });
    }
    return Response.json({
      date,
      hospcode: data[0]?.hospcode ?? null,
      visits: data.length,
      stages: countStages(data),
      diagnoses: diags.length,
      bytes: Buffer.byteLength(json),
      data,
    } satisfies WaitMophResponse);
  } catch (e) {
    console.error("opd/wait-moph", e);
    return Response.json({ error: `อ่านข้อมูลไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
  }
}
