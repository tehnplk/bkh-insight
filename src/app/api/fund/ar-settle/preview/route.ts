import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { escapeLike, insightQuery } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type RowGetters } from "@/lib/grid-query";
import { formatBaht } from "@/lib/number-format";
import { xlsxResponse } from "@/lib/xlsx";
import { settleFingerprint } from "../fingerprint";
import {
  GROUP_LABEL, HOLD_REASON, REP_DISABLED_MSG, REP_NO_RE, REP_SETTLE_ENABLED, SMT_BATCH_RE, STATUS_LABEL, SETTLE_GROUPS, closeWarnText, cutOf, cutSummary, keyLabels, pickReceipt, ppTotals, previewRows, summarize, bulkClose,
  type PreviewRow, type SettleGroup, type SettlePreviewPage, type SettleStatus, type SettleSummary,
} from "../settle";
import { periodKey, stmKey } from "../../smt-reconcile/reconcile";
import { REP_BATCHES_SQL, loadBatches, loadFile, loadMissing, loadOpenFrom, loadRep, notMigrated, receiptNotFound } from "../sql";

// ตัวอย่างการตัดของไฟล์ STM หนึ่งไฟล์ (GET ?id=) หรือ REP หนึ่งเลขที่ (GET ?rep=, scheme ที่ไม่มี STM เช่น LGO) หนึ่งแถวต่อหนี้ของ VN/AN กรอง/เรียง/แบ่งหน้าในหน่วยความจำ (ไฟล์ละไม่กี่พันบรรทัด)
// STM UC ผู้ป่วยใน: &batch=<smt_batch> = ใบเสร็จที่ดู (ไม่ส่ง = pickReceipt เลือกให้) แสดงเฉพาะส่วนของใบนั้น summary.receipts = ใบเสร็จทั้งหมดของไฟล์
// &load=<เลข> ส่งกลับใน summary.load ให้หน้ารู้ว่าตัวอย่างเป็นผลของคำขอไหน
// summary คิดจากทั้งไฟล์ (ไม่ขึ้นกับตัวกรอง) ให้แถบกลุ่ม ยอดรับชำระ และช่องติ๊กทุกรายของเอกสารผู้ป่วยใน

const SORTABLE = ["group", "ref", "hn", "rep_no", "account_code", "balance", "paid", "remaining"] as const;
const FILTER_GET = {
  group: (r) => r.group,
  status: (r) => r.status,
  account_code: (r) => r.account_code,
} satisfies RowGetters<PreviewRow, string>;
const FILTERABLE = Object.keys(FILTER_GET) as (keyof typeof FILTER_GET)[];
const LABEL: Record<string, (v: string) => string> = {
  group: (v) => GROUP_LABEL[v as SettleGroup] ?? v,
  status: (v) => STATUS_LABEL[v as SettleStatus] ?? v,
};

// ใบเสร็จของเงินโอน SMT ที่ลงรับแล้ว ต้น ref_doc_no = งวดของ STM ("6910_IP_01", "6910_IP_01_อุทธรณ์") ; กรองตรงงวดด้วย periodKey อีกชั้น
const TRANSFER_RECEIPT_SQL = `SELECT DISTINCT ref_doc_no, receipt_no, receipt_date FROM ar_transfer
WHERE source = 'smt' AND cancelled_at IS NULL AND receipt_no IS NOT NULL AND ref_doc_no LIKE $1`;

/** ค่าเริ่มต้นใบเสร็จของ STM UC: ใช้เมื่อพบใบเดียวของงวด ; ก่อนรัน migration 202611271500 (ไม่มีคอลัมน์) = null */
async function transferReceipt(file: SettleSummary["file"]): Promise<SettleSummary["transfer_receipt"]> {
  if (file.scheme !== "UCS") return null;
  const period = stmKey(file);
  const rows = await insightQuery<{ ref_doc_no: string; receipt_no: string; receipt_date: string }>(TRANSFER_RECEIPT_SQL, [`${escapeLike(period)}%`]).catch((e) => {
    if ((e as { code?: string }).code === "42703") return [];
    throw e;
  });
  const receipts = new Map(rows.filter((r) => periodKey(r.ref_doc_no) === period).map((r) => [`${r.receipt_no}|${r.receipt_date}`, r]));
  const [only] = receipts.values();
  return receipts.size === 1 ? { period, receipt_no: only.receipt_no, receipt_date: only.receipt_date } : null;
}

export async function GET(request: NextRequest) {
  if (!(await auth())) return Response.json({ error: "unauthorized" }, { status: 401 });
  const params = request.nextUrl.searchParams;
  const id = params.get("id") ?? "";
  const repNo = params.get("rep");
  if (repNo !== null && !REP_SETTLE_ENABLED) return Response.json({ error: REP_DISABLED_MSG }, { status: 404 });
  if (repNo !== null ? !REP_NO_RE.test(repNo) : !/^\d{1,15}$/.test(id)) return Response.json({ error: "id ของไฟล์หรือเลขที่ REP ไม่ถูกต้อง" }, { status: 400 });
  const batch = params.get("batch");
  if (batch !== null && (repNo !== null || !SMT_BATCH_RE.test(batch))) return Response.json({ error: "batch ไม่ถูกต้อง" }, { status: 400 });
  const load = params.get("load");
  if (load !== null && !/^\d{1,9}$/.test(load)) return Response.json({ error: "load ไม่ถูกต้อง" }, { status: 400 });
  const parsed = parseGridQuery(params, SORTABLE);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const cf = parseColumnFilters(params, FILTERABLE);
  if (!cf.ok) return Response.json({ error: cf.error }, { status: 400 });
  const { page, pageSize, sort, dir, q, format } = parsed.query;

  const doc = repNo !== null ? "rep" : "stm";
  const data = await (repNo !== null ? loadRep(insightQuery, repNo) : loadFile(insightQuery, id)).catch(notMigrated);
  if (data instanceof Response) return data;
  if (!data) return Response.json({ error: repNo !== null ? "ไม่พบ REP นี้ในสิทธิที่ตัดด้วย REP ได้" : "ไม่พบไฟล์ STM นี้" }, { status: 404 });
  const receipts = "receipts" in data ? data.receipts : undefined;
  const receipt = receipts && pickReceipt(receipts, batch);
  if (batch !== null && !receipt) return receiptNotFound(receipts);
  // REP: ไม่มีกลุ่ม "REP งวดนี้ STM ไม่จ่าย" ; ใบเสร็จมาจากเงินโอน SMT ของ REP (rep_gate)
  const [missing, batches, open_from, transfer_receipt] = await Promise.all([
    doc === "rep" ? [] : loadMissing(insightQuery, data.file),
    doc === "rep" ? insightQuery<SettleSummary["batches"][number]>(REP_BATCHES_SQL, [data.file.id, data.file.scheme]) : loadBatches(insightQuery, id),
    loadOpenFrom(insightQuery),
    doc === "rep" || receipts ? null : transferReceipt(data.file),
  ]);
  const cut = receipts && cutOf(receipts, receipt);
  const rows = previewRows(data.lines, data.debts, missing, data.file.patient_type, cut);
  const pp = ppTotals(data.lines);

  const needle = q.toLowerCase();
  const searched = needle ? rows.filter((r) => [r.ref, r.hn, r.rep_no, r.tran_id].some((v) => v?.toLowerCase().includes(needle))) : rows;
  if (cf.query.facet) {
    const f = cf.query.facet;
    return Response.json(facetRows(filterRows(searched, cf.query.filters, FILTER_GET, f), FILTER_GET[f], cf.query.facetQ, LABEL[f]));
  }
  const filtered = filterRows(searched, cf.query.filters, FILTER_GET);
  if (sort) {
    const val = (r: PreviewRow) => (sort === "group" ? SETTLE_GROUPS.indexOf(r.group) : r[sort]);
    const sign = dir === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // ว่างไว้ท้ายเสมอ
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "th")) * sign;
    });
  }
  if (format === "xlsx") {
    const ref = data.file.patient_type === "OP" ? "VN" : "AN";
    const left = (r: PreviewRow, f: (ref: string) => boolean) => r.refs?.find((x) => f(x.ref))?.remaining ?? null;
    // UC ผู้ป่วยในมีคอลัมน์คงเหลือต่อหนี้อยู่แล้ว
    const reason = (r: PreviewRow) =>
      [HOLD_REASON[r.status], closeWarnText(r), receipts ? null : r.refs?.map((x) => `${x.ref} ${formatBaht(x.remaining)}`).join(", ")].filter(Boolean).join(" · ");
    return xlsxResponse(`ar-settle-${data.file.doc_no}.xlsx`, [
      { key: "group_label", header: "กลุ่ม", width: 22 },
      { key: "status_label", header: "สถานะ", width: 18 },
      { key: "ref", header: ref, width: 14 },
      { key: "hn", header: "HN", width: 10 },
      { key: "rep_no", header: "REP", width: 14 },
      { key: "tran_id", header: "TRAN_ID", width: 14 },
      { key: "account_code", header: "บัญชี", width: 16 },
      { key: "balance", header: "หนี้คงเหลือ (บาท)", width: 16, type: "money" },
      { key: "paid", header: pp ? "STM จ่าย ไม่รวม PP (บาท)" : `${doc === "rep" ? "REP" : "STM"} จ่าย (บาท)`, width: 16, type: "money" },
      ...(pp ? [{ key: "pp", header: "เงิน PP ที่กันไว้ (บาท)", width: 16, type: "money" } as const] : []),
      { key: "remaining", header: "คงเหลือหลังตัด (บาท)", width: 16, type: "money" },
      ...(pp ? [{ key: "close_if", header: "ส่วนต่างถ้าปิด (บาท)", width: 16, type: "money" } as const] : []),
      ...(receipts ? ([
        { key: "left_main", header: "คงเหลือหนี้หลัก (บาท)", width: 16, type: "money" },
        { key: "left_cr", header: "คงเหลือค่าพาหนะ CR (บาท)", width: 16, type: "money" },
        { key: "left_lens", header: "คงเหลือเลนส์ LENS (บาท)", width: 16, type: "money" },
        { key: "waiting_label", header: "ส่วนที่ยังไม่ตัด", width: 24 },
      ] as const) : []),
      ...(receipts || rows.some((r) => HOLD_REASON[r.status] || r.close_warn) ? [{ key: "reason", header: "เหตุผลที่พัก/คำเตือน/สิ่งที่ต้องตรวจ", width: 60 } as const] : []),
    ], filtered.map((r) => ({
      ...r, group_label: GROUP_LABEL[r.group], status_label: STATUS_LABEL[r.status], reason: reason(r), waiting_label: keyLabels(r.waiting ?? []),
      close_if: r.closable ? r.close_amount : null,
      left_main: left(r, (x) => !x.includes(":")), left_cr: left(r, (x) => x.endsWith(":CR")), left_lens: left(r, (x) => x.endsWith(":LENS")),
    })));
  }
  const gate = "gate" in data ? data.gate : undefined;
  const summary = cut && cutSummary(data.lines, data.debts, cut, data.file.deduction ?? 0, batches);
  const body: SettlePreviewPage = {
    rows: filtered.slice((page - 1) * pageSize, page * pageSize),
    total: filtered.length,
    summary: {
      doc, load, rep_gate: gate, file: data.file, open_from, batches, transfer_receipt, receipts, receipt, pp,
      cut: summary, ...summarize(rows), bulk: bulkClose(rows, data.file.patient_type),
      fingerprint: settleFingerprint({ ...data, cut, receipt, gate, labor: summary?.labor ?? 0, open_from }),
    },
  };
  return Response.json(body);
}
