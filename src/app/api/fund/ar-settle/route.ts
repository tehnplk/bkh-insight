import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { escapeLike, insightQuery, type InsightTx } from "@/lib/db";
import { parseColumnFilters, parseGridQuery, type GridPage } from "@/lib/grid-query";
import { columnFilterWhere, loadFacet, type ColumnFilterDefs, type SqlValue } from "@/lib/column-filter-sql";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { xlsxResponse } from "@/lib/xlsx";
import { LEDGER_START } from "../ar-sync/ledger";
import { locked } from "../ar-sync/sync";
import { settleFingerprint } from "./fingerprint";
import { settleItems, type CaseItem } from "../ar-cases/cases";
import { registerCases } from "../ar-cases/sql";
import {
  REP_DISABLED_MSG, REP_SETTLE_ENABLED, cutOf, cutSummary, parseSettleBody, planSettle, postReceipt, previewRows, receiptChanged, repGateReason, shouldClose,
  type SettleCounts, type SettleFileRow, type SettleResult,
} from "./settle";
import {
  BATCH_COUNTS_SQL, BATCH_INSERT_SQL, CUT_BATCH_INSERT_SQL, REP_BATCH_INSERT_SQL, REP_SETTLE_INSERT_SQL, SETTLE_INSERT_SQL, CASE_NOT_MIGRATED, loadBatches, loadFile, loadOpenFrom, loadRep, notMigrated,
} from "./sql";

// ตัดลูกหนี้ด้วย STM แบบ manual ทีละไฟล์ STM: GET รายการไฟล์ + สถานะการตัด (สัญญา DataGrid), POST ตัดหนี้ของไฟล์หนึ่งไฟล์
// ผู้ที่ login ทุกคนตัดได้ (รวม super user) บันทึกชื่อผู้ตัดใน ar_settle_batch ; ไม่มียกเลิกชุด ; ตัดผิดชุด/ใบเสร็จ/วันที่ให้แจ้งหัวหน้าการเงินและทีมพัฒนา ห้ามใช้คำขอปรับปรุง (เปลี่ยนแค่ลูกหนี้กับรายได้)

const SORTABLE = ["period_month", "scheme", "patient_type", "doc_no", "transfer_date", "row_count", "net_total", "settled_rows", "settled_amount"] as const;
// S1: settled_rows นับบรรทัดที่ตัดทั้งบรรทัดแล้ว (มีแถวแบบเดิม settle_key NULL หรือผลรวม settle เท่ายอดจ่าย) บรรทัดที่ตัดแล้วบางกองทุนไม่นับ ; UC OP: บรรทัดที่เหลือ 0 หลังกัน PP (payCents) ไม่นับทั้งสองช่อง ; บรรทัด D1 ไม่นับทั้งสองช่องเพราะเงินมาทาง DSS (isDss) แต่ settled_amount ยังรวมที่ตัดไปแล้ว ; settled_amount = ยอดรับชำระที่ตัดแล้ว (บวก) ; $1 = คำค้น (null หรือ LIKE pattern)
// $2 = คำค้นตรงตัว: ไฟล์ที่มีบรรทัดของ REP/TRAN_ID/VN/AN นั้น ; ARRAY(...) รันครั้งเดียวผ่าน index ของ stm_row และไม่ทำให้ planner ประเมินแถวเกิน (IN (SELECT) ประเมินเกินจนเปิด JIT ช้าขึ้น ~0.7 วินาที)
const WHERE = `WHERE ($1::text IS NULL OR f.doc_no ILIKE $1 OR f.scheme ILIKE $1
  OR f.id = ANY(ARRAY(SELECT x.stm_file_id FROM stm_row x WHERE x.rep_no = $2::text OR x.tran_id = $2::text OR x.seq_no = $2::text OR x.an = $2::text)))`;
const LIST_SQL = `SELECT f.id::text AS id, f.period_month::text AS period_month, f.run_no, f.scheme, f.patient_type, f.doc_no,
  f.transfer_date::text AS transfer_date, f.row_count, f.net_total, s.paid_rows, s.settled_rows, s.settled_amount,
  b.receipt_no AS last_receipt_no, b.receipt_date::text AS last_receipt_date
FROM stm_file f
CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE x.pay <> 0)::int AS paid_rows,
         count(*) FILTER (WHERE (x.pay <> 0 OR r.paid_total = 0) AND (SELECT bool_or(l.settle_key IS NULL) OR -SUM(l.amount) FILTER (WHERE l.kind = 'settle') = r.paid_total
                                 FROM ar_ledger l WHERE l.stm_row_id = r.id))::int AS settled_rows,
         COALESCE((SELECT -SUM(l.amount) FROM ar_ledger l JOIN stm_row r2 ON r2.id = l.stm_row_id
                   WHERE r2.stm_file_id = f.id AND l.kind = 'settle'), 0) AS settled_amount
  FROM stm_row r
  CROSS JOIN LATERAL (SELECT r.paid_total - CASE WHEN f.scheme = 'UCS' AND f.patient_type = 'OP' THEN COALESCE((r.fund_amounts->>'PP')::numeric, 0) ELSE 0 END AS pay) x
  WHERE r.stm_file_id = f.id AND r.section NOT IN ('d1_normal', 'd1_appeal')) s
LEFT JOIN LATERAL (SELECT receipt_no, receipt_date FROM ar_settle_batch WHERE stm_file_id = f.id ORDER BY id DESC LIMIT 1) b ON true`;
const FILTER_DEFS: ColumnFilterDefs = { scheme: { expr: "f.scheme" }, patient_type: { expr: "f.patient_type" } };
const FILTERABLE = Object.keys(FILTER_DEFS);

export async function GET(request: NextRequest) {
  if (!(await auth())) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = parseGridQuery(request.nextUrl.searchParams, SORTABLE);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const { page, pageSize, sort, dir, q, format } = parsed.query;
  const cf = parseColumnFilters(request.nextUrl.searchParams, FILTERABLE);
  if (!cf.ok) return Response.json({ error: cf.error }, { status: 400 });
  const cfw = columnFilterWhere(FILTER_DEFS, cf.query.filters, cf.query.facet, "pg", 3);
  const where = `${WHERE}${cfw.parts.map((p) => ` AND ${p}`).join("")}`;
  const args = [q ? `%${escapeLike(q)}%` : null, q || null, ...cfw.params] as SqlValue[];
  if (cf.query.facet) return Response.json(await loadFacet(insightQuery, FILTER_DEFS, cf.query.facet, cf.query.facetQ, "FROM stm_file f", { sql: where, params: args }, "pg"));
  // sort มาจาก allowlist (ชื่อคอลัมน์ผลลัพธ์) ค่าเริ่มต้นงวดล่าสุดก่อน
  const select = `${LIST_SQL} ${where}
ORDER BY ${sort ?? "period_month"} ${dir === "desc" || !sort ? "DESC" : "ASC"} NULLS LAST, period_month DESC, scheme, patient_type, run_no DESC, f.id DESC`;

  if (format === "xlsx") {
    const rows = await insightQuery<SettleFileRow>(select, args).catch(notMigrated);
    if (rows instanceof Response) return rows;
    return xlsxResponse<SettleFileRow>("ar-settle-files.xlsx", [
      { key: "period_month", header: "งวด", width: 12 },
      { key: "run_no", header: "ครั้งที่", width: 8, type: "count" },
      { key: "scheme", header: "สิทธิ", width: 8 },
      { key: "patient_type", header: "OP/IP", width: 8 },
      { key: "doc_no", header: "เลขที่เอกสาร", width: 24 },
      { key: "transfer_date", header: "วันที่ออก STM", width: 12 },
      { key: "row_count", header: "รายการ", width: 10, type: "count" },
      { key: "net_total", header: "ยอดโอนสุทธิ (บาท)", width: 16, type: "money" },
      { key: "paid_rows", header: "รายการที่จ่าย", width: 12, type: "count" },
      { key: "settled_rows", header: "ตัดแล้ว (รายการ)", width: 12, type: "count" },
      { key: "settled_amount", header: "รับชำระแล้ว (บาท)", width: 16, type: "money" },
      { key: "last_receipt_no", header: "ใบเสร็จล่าสุด", width: 16 },
      { key: "last_receipt_date", header: "วันที่ใบเสร็จล่าสุด", width: 14 },
    ], rows);
  }
  const [rows, [{ total }]] = await Promise.all([
    insightQuery<SettleFileRow>(`${select}
LIMIT $${args.length + 1} OFFSET $${args.length + 2}`, [...args, pageSize, (page - 1) * pageSize]).catch(notMigrated),
    insightQuery<{ total: number }>(`SELECT count(*)::int AS total FROM stm_file f ${where}`, args),
  ]);
  if (rows instanceof Response) return rows;
  const body: GridPage<SettleFileRow> = { rows, total };
  return Response.json(body);
}

class SettleError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
const cents = (v: string | number) => Math.round(Number(v) * 100);
/** เข้าทะเบียนรายที่พักใน transaction ของการตัด ; ยังไม่มีตาราง = ROLLBACK ทั้งชุด จึงตอบ 409 (หน้าเว็บรู้ว่าไม่ได้บันทึก ; 5xx = ไม่ทราบผล) */
const register = (tx: InsightTx, cases: CaseItem[]) =>
  registerCases(tx, cases, "settle").catch((e: { code?: string; message?: string }) => {
    if (e?.code === "42P01" && /ar_case/.test(e.message ?? "")) throw new SettleError(CASE_NOT_MIGRATED, 409);
    throw e;
  });
const STALE = "คำขอนี้ยังไม่ได้บันทึกรายการใด: ข้อมูลไม่ตรงกับตัวอย่างที่ยืนยัน ถ้าคำขอก่อนหน้าขาดการเชื่อมต่อหรือไม่ได้รับคำตอบ ให้ตรวจ \"ประวัติการตัด\" ก่อน เพราะอาจบันทึกไปแล้ว จากนั้นตรวจตัวอย่างใหม่ ทั้งยอดและช่องติ๊ก แล้วยืนยันอีกครั้ง ถ้ายังขึ้นข้อความนี้ ให้โหลดหน้าใหม่";

/**
 * POST { stm_file_id | rep_no, receipt_date, receipt_no, close?: key[], warned?: { key: close_warn }, fingerprint } (key = "OP:<vn>" | "IP:<an>")
 * STM UC ผู้ป่วยใน: เพิ่ม smt_batch ตัดทีละใบเสร็จ (receiptParts) เฉพาะกองทุนของใบนั้น ใบยังไม่พร้อม = 409 ; ใบเสร็จ/entry_date = ของเงินโอน
 * คำนวณแผนใหม่จากฐานภายใต้ lock ของ ar_ledger (ไม่เชื่อยอดจาก client) รับชำระทุกรายที่จับคู่ได้ของไฟล์
 * fingerprint = ของตัวอย่างที่ยืนยัน (settleFingerprint) ไม่ตรงกับที่คำนวณใน lock หรือไม่ส่ง = 409 ไม่เขียน เพราะแผนเปลี่ยนได้แม้ไม่ได้ติ๊กอะไร (เช่น หนี้ลดจนกลายเป็นรับเกินที่ปิดเอง)
 * ปิดส่วนต่างเฉพาะ key ใน close (ไม่มีค่าเริ่มต้น ; keep ของแท็บเก่าไม่มีผล ; มีแถวที่ปิดไม่ได้ = 409 ทั้งคำขอ) ; แถวที่มีคำเตือน (close_warn) ต้องติ๊กเองและส่งคำเตือนที่เห็นใน warned ถ้าไม่ตรงกับที่คำนวณใน lock = 409 ไม่เขียน ; กดซ้ำไม่ลงซ้ำ (unique ของ stm_row_id / rep_tran_id + ไม่มีบรรทัดที่ยังไม่ตัดแล้ว)
 * rep_no = ตัดด้วย REP ของสิทธิที่ไม่มี STM (REP_ACCOUNTS) แถว source stm อ้าง rep_tran_id แทน stm_row_id
 *   ต้องผ่าน repGate (เงินโอน SMT ของ REP ลงรับแล้วและยอดตรง) ไม่งั้น 409 ; ใบเสร็จ/entry_date = ใบเสร็จของเงินโอน (ไม่ใช้ค่าจาก client)
 * smt_batch และ rep_no: receipt_date/receipt_no = ใบที่ผู้ใช้ยืนยัน เทียบใน lock กับใบของเงินโอน ต่างกัน = 409 ไม่เขียน (receiptChanged) เพราะตัดแล้วแก้ใบเสร็จไม่ได้
 */
export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = parseSettleBody(await request.json().catch(() => null), todayIso(), LEDGER_START);
  if ("error" in body) return Response.json({ error: body.error }, { status: 400 });
  if (body.rep_no && !REP_SETTLE_ENABLED) return Response.json({ error: REP_DISABLED_MSG }, { status: 409 });
  const by = session.user.name ?? "";
  if (!by) return Response.json({ error: "ไม่พบชื่อผู้ใช้ใน session" }, { status: 400 });
  try {
    const result = await locked(async (tx): Promise<SettleResult | { registered: number }> => {
      const rep = body.rep_no;
      const repData = rep ? await loadRep(tx, rep) : null;
      const stmData = rep ? null : await loadFile(tx, body.stm_file_id!);
      const data = repData ?? stmData;
      if (!data) throw new SettleError(rep ? "ไม่พบ REP นี้ในสิทธิที่ตัดด้วย REP ได้" : "ไม่พบไฟล์ STM นี้", 404);
      const receipts = stmData?.receipts;
      const target = postReceipt(receipts, body.smt_batch, formatBaht);
      if (target.error !== undefined) throw new SettleError(target.error, target.status);
      const { part } = target;
      const gateReason = repData && repGateReason(repData.gate, formatBaht);
      if (gateReason) throw new SettleError(gateReason, 409);
      const sent = { receipt_date: body.receipt_date, receipt_no: body.receipt_no };
      const receipt = part ? part.receipt : repData ? repData.gate.receipt : sent;
      if (!receipt) throw new SettleError("ไม่พบใบเสร็จของเงินโอน", 409);
      const changed = receiptChanged(sent, receipt, (d) => formatThaiDate(d, "long"));
      if (changed) throw new SettleError(changed, 409);
      const cut = receipts && cutOf(receipts, part);
      const labor = cut ? cutSummary(data.lines, data.debts, cut, data.file.deduction ?? 0, await loadBatches(tx, body.stm_file_id!)).labor : 0;
      const shown = previewRows(data.lines, data.debts, [], data.file.patient_type, cut);
      const now = settleFingerprint({ ...data, cut, receipt: part, gate: repData?.gate, labor, open_from: await loadOpenFrom(tx), rows: shown });
      if (body.fingerprint !== now) throw new SettleError(STALE, 409);
      // ทะเบียนรายที่พัก: รายพัก, ผู้ป่วยนอกที่ปิดส่วนต่างไม่ได้ และขาด/เกินคนละหนี้ ของเอกสารนี้ (เขียนหลังเทียบลายนิ้วมือผ่านเท่านั้น)
      const doc = rep ? `REP ${data.file.scheme} ${rep}` : `STM ${data.file.doc_no}${part ? ` · ชุดโอน ${part.smt_batch}` : ""}`;
      const cases = settleItems(shown, data.debts, doc);
      let unseen = 0;
      const closed = new Set<string>();
      const entries = planSettle(data.lines, data.debts, {
        entryDate: receipt.receipt_date, cut,
        close: (r) => {
          const on = shouldClose(r, body.close);
          if (on) closed.add(r.key);
          if (on && r.close_warn && body.warned.get(r.key) !== r.close_warn) unseen++;
          return on;
        },
      });
      if (unseen) throw new SettleError(`ยังไม่ได้ตัดลูกหนี้: มี ${formatCount(unseen)} รายที่เลือกปิดส่วนต่าง แต่คำเตือนไม่ตรงกับที่แสดง โหลดตัวอย่างใหม่ อ่านคำเตือน แล้วตรวจและเลือกอีกครั้ง`, 409);
      // ไม่มีอะไรให้ลงสมุด (เช่น ทุกรายพัก): COMMIT เฉพาะทะเบียน แล้วตอบ 409 เดิม
      if (!entries.length) return (await register(tx, cases), { registered: cases.length });
      const refused = [...body.close].filter((k) => !closed.has(k)).length;
      if (refused) throw new SettleError(`ยังไม่ได้ตัดลูกหนี้: มี ${formatCount(refused)} รายที่เลือกปิดส่วนต่าง แต่ยังปิดไม่ได้ โหลดตัวอย่างใหม่แล้วอ่านเหตุผลของแต่ละราย`, 409);
      // REP และ UC ผู้ป่วยใน: ใบเสร็จอยู่ที่เงินโอน (แถวที่ migration ถือว่ารับแล้วไม่มีเลขที่ได้)
      if (!rep && !receipts && !receipt.receipt_no && entries.some((e) => e.kind === "settle")) throw new SettleError("กรอกเลขที่ใบเสร็จ", 400);
      const user = [receipt.receipt_date, receipt.receipt_no, by, session.user.userId ?? null];
      const [{ id }] = rep
        ? await tx<{ id: string }>(REP_BATCH_INSERT_SQL, [rep, data.file.scheme, ...user])
        : part
        ? await tx<{ id: string }>(CUT_BATCH_INSERT_SQL, [body.stm_file_id, ...user, part.smt_batch, [...new Set(entries.flatMap((e) => e.settle_key ?? []))]])
        : await tx<{ id: string }>(BATCH_INSERT_SQL, [body.stm_file_id, ...user]);
      // planSettle อ้างบรรทัดใน stm_row_id ; บรรทัดของ REP คือ tran_id -> rep_tran_id
      const rows = await tx<{ kind: "settle" | "diff"; amount: string; shifted: boolean }>(
        rep ? REP_SETTLE_INSERT_SQL : SETTLE_INSERT_SQL,
        [JSON.stringify(rep ? entries.map(({ stm_row_id, ...e }) => ({ ...e, rep_tran_id: stm_row_id })) : entries), id],
      );
      // ถือ lock อยู่จึงไม่ควรชน ถ้าชนทั้งหมดให้ ROLLBACK ไม่ทิ้งชุดว่างไว้
      if (!rows.length) throw new SettleError("รายการถูกตัดไปแล้ว", 409);
      const sum = (k: "settle" | "diff") => rows.filter((r) => r.kind === k).reduce((s, r) => s + cents(r.amount), 0) / 100;
      const counts: SettleCounts = {
        settle: rows.filter((r) => r.kind === "settle").length, diff: rows.filter((r) => r.kind === "diff").length,
        settle_amount: -sum("settle"), diff_amount: sum("diff"), shifted: rows.filter((r) => r.shifted).length, skipped: entries.length - rows.length,
      };
      await tx(BATCH_COUNTS_SQL, [id, JSON.stringify(counts)]);
      await register(tx, cases); // transaction เดียวกับการตัด (ล้ม = ไม่บันทึกทั้งชุด)
      return { batch_id: id, ...counts };
    });
    if ("registered" in result) {
      const note = result.registered ? ` · เข้าทะเบียนรายที่พักแล้ว ${formatCount(result.registered)} รายการ` : "";
      return Response.json({ error: `ไม่มีรายการที่ตัดหรือปิดส่วนต่างได้ (ตัดไปแล้ว พักไว้ หรือยังไม่พบหนี้)${note}` }, { status: 409 });
    }
    return Response.json(result);
  } catch (e) {
    if (e instanceof SettleError) return Response.json({ error: e.message }, { status: e.status });
    return notMigrated(e);
  }
}
