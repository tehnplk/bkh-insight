import { createHash } from "node:crypto";
import JSZip from "jszip";
import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { insightTransaction } from "@/lib/db";
import { facetRows, filterRows, parseColumnFilters, parseGridQuery, type RowGetters } from "@/lib/grid-query";
import { xlsxResponse, type XlsxColumn } from "@/lib/xlsx";
import { badRequest, parseRange, unauthorized } from "@/app/api/fund/_lib/fund";
import pkg from "../../../../../package.json";
import { buildAipn, buildSsop } from "./build";
import {
  KIND_TYPE, LEVEL_LABEL, MAX_DAYS, RULES, SENT_LABEL, SORTABLE, matches, parseExport, sentOf, sortRows, summarize, toRow,
  type AipnCase, type ChiKind, type ChiPage, type ChiRow, type SsopCase,
} from "./chi";
import { loadBatches, loadCases, loadHospital } from "./load";

// GET = ตาราง (สัญญา DataGrid + start/end) ; POST = ส่งออก zip และบันทึกชุดใน claim_batch (ช่องทาง ssop/aipn)
// shortcut: ทุกคำขอของตารางอ่าน HOSxP ทั้งช่วง (SSOP ราว 700 visit/เดือน รายการตาม VN ชุดละ 1,000) แล้วกรอง/เรียงในหน่วยความจำ ; ถ้าช้าให้ cache ต่อช่วง
const FILTER_GET = { level: (r) => r.level, sent: (r) => sentOf(r.batch) } satisfies RowGetters<ChiRow, string>;
type FilterKey = keyof typeof FILTER_GET;
const FILTERABLE = Object.keys(FILTER_GET) as FilterKey[];
const LABELS: Record<FilterKey, Record<string, string>> = { level: LEVEL_LABEL, sent: SENT_LABEL };
const SESSION_SEQ: Record<ChiKind, string> = { ssop: "chi_ssop_session", aipn: "chi_aipn_session" };

type XlsxRow = ChiRow & { level_label: string; issues_text: string; fix_text: string; sent_label: string };
const XLSX_COLUMNS = (kind: ChiKind): XlsxColumn<XlsxRow>[] => [
  { key: "date", header: kind === "ssop" ? "วันที่รับบริการ" : "วันที่จำหน่าย", width: 12 },
  { key: "ref", header: kind === "ssop" ? "VN" : "AN", width: 14 },
  { key: "hn", header: "HN", width: 10 },
  { key: "name", header: "ชื่อ-สกุล", width: 28 },
  { key: "pdx", header: "PDx", width: 8 },
  { key: "amount", header: "ยอดรวม (บาท)", width: 14, type: "money" },
  { key: "paid", header: "ผู้ป่วยจ่าย (บาท)", width: 14, type: "money" },
  { key: "claim", header: "ยอดเบิก (บาท)", width: 14, type: "money" },
  { key: "level_label", header: "ผลตรวจ", width: 10 },
  { key: "issues_text", header: "รายละเอียดผลตรวจ", width: 50 },
  { key: "fix_text", header: "วิธีแก้ไข", width: 60 },
  { key: "sent_label", header: "การส่งออก", width: 18 },
];

async function rowsFor(kind: ChiKind, start: string, end: string) {
  const cases: (SsopCase | AipnCase)[] = await loadCases(kind, start, end);
  const refs = cases.map((c) => (kind === "ssop" ? (c as SsopCase).vn : (c as AipnCase).an));
  const batches = await loadBatches(kind, refs);
  return { cases, refs, rows: cases.map((c, i) => toRow(kind, c, batches.get(refs[i]) ?? null)) };
}

export function chiHandlers(kind: ChiKind) {
  async function GET(request: NextRequest) {
    if (!(await auth())) return unauthorized();
    const params = request.nextUrl.searchParams;
    const range = parseRange(params, MAX_DAYS);
    if (!range.ok) return badRequest(range.error);
    const grid = parseGridQuery(params, SORTABLE);
    if (!grid.ok) return badRequest(grid.error);
    const cf = parseColumnFilters<FilterKey>(params, FILTERABLE);
    if (!cf.ok) return badRequest(cf.error);
    const { page, pageSize, sort, dir, q, format } = grid.query;
    const { filters, facet, facetQ } = cf.query;

    const { rows: all } = await rowsFor(kind, range.range.start, range.range.end);
    const searched = q ? all.filter((r) => matches(r, q)) : all;
    if (facet) return Response.json(facetRows(filterRows(searched, filters, FILTER_GET, facet), FILTER_GET[facet], facetQ, (v) => LABELS[facet][v] ?? v));
    const rows = sortRows(filterRows(searched, filters, FILTER_GET), sort ?? "date", dir);
    if (format === "xlsx")
      return xlsxResponse<XlsxRow>(
        `${kind}-${range.range.start}_${range.range.end}.xlsx`,
        XLSX_COLUMNS(kind),
        rows.map((r) => ({
          ...r,
          level_label: LEVEL_LABEL[r.level],
          issues_text: r.issues.map((i) => RULES[i.code].text + (i.detail ? ` (${i.detail})` : "")).join(" ; "),
          fix_text: r.issues.map((i) => RULES[i.code].fix).join(" ; "),
          sent_label: SENT_LABEL[sentOf(r.batch)] + (r.batch ? ` ชุด #${r.batch.id}` : ""),
        })),
      );
    const body: ChiPage = { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, summary: summarize(searched) };
    return Response.json(body);
  }

  /** POST { start, end, refs } → zip ; ทุกรายต้องอยู่ในช่วงและไม่ติดกฎระดับ error (ตรวจใหม่จาก HOSxP ไม่เชื่อผลของหน้า) */
  async function POST(request: Request) {
    const session = await auth();
    if (!session) return unauthorized();
    const parsed = parseExport(await request.json().catch(() => null));
    if (!parsed.ok) return badRequest(parsed.error);
    const { start, end, refs } = parsed.value;
    const range = parseRange(new URLSearchParams({ start, end }), MAX_DAYS);
    if (!range.ok) return badRequest(range.error);

    const { cases, refs: all, rows } = await rowsFor(kind, range.range.start, range.range.end);
    const at = new Map(all.map((r, i) => [r, i]));
    const unknown = refs.filter((r) => !at.has(r));
    if (unknown.length) return badRequest(`${unknown.length} รายไม่อยู่ในช่วงวันที่หรือไม่ใช่สิทธิประกันสังคม: ${unknown.slice(0, 5).join(", ")}`);
    const picked = refs.map((r) => at.get(r)!).sort((a, b) => a - b);
    const failed = picked.filter((i) => rows[i].level === "error").map((i) => all[i]);
    if (failed.length) return Response.json({ error: `${failed.length} รายไม่ผ่านการตรวจ ส่งออกไม่ได้: ${failed.slice(0, 5).join(", ")}` }, { status: 409 });
    const hospital = await loadHospital();

    try {
      const out = await insightTransaction(async (tx) => {
        // nextval ไม่ย้อนเมื่อ ROLLBACK เลข session จึงข้ามได้ แต่ไม่ซ้ำ
        const [{ n }] = await tx<{ n: string }>(`SELECT nextval('${SESSION_SEQ[kind]}')::text AS n`);
        const now = new Date();
        const built =
          kind === "ssop"
            ? buildSsop(picked.map((i) => cases[i] as SsopCase), hospital, Number(n), now)
            : buildAipn(picked.map((i) => cases[i] as AipnCase), hospital, Number(n), now, pkg.version);
        const zip = new JSZip();
        for (const f of built.files) zip.file(f.name, f.data);
        const data = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
        const sha = createHash("sha256").update(data).digest("hex");
        const items = picked.map((i) => rows[i]);
        const col = <T>(f: (r: ChiRow) => T) => items.map(f);
        const scheme = picked.map((i) => cases[i].inscl);
        const subtype = picked.map((i) => cases[i].pttype);
        const hmain = picked.map((i) => cases[i].hmain);
        const [{ id }] = await tx<{ id: string }>(
          `WITH b AS (
             INSERT INTO claim_batch (channel, patient_type, created_by, user_id, item_count, total_amount, file_sha256, session_no, file_name)
             VALUES ($1, $2, $3, $4, $5, round($6::numeric, 2), $7, $8, $9) RETURNING id
           ), i AS (
             INSERT INTO claim_batch_item (batch_id, patient_type, ref, hn, service_date, scheme, subtype, hospmain, cht_total, pdx)
             SELECT b.id, $2, u.* FROM b,
               unnest($10::text[], $11::text[], $12::date[], $13::text[], $14::text[], $15::text[], $16::numeric[], $17::text[])
                 AS u(ref, hn, service_date, scheme, subtype, hospmain, cht_total, pdx)
           )
           SELECT id::text FROM b`,
          [
            kind, KIND_TYPE[kind], session.user.name ?? "ไม่ทราบชื่อ", session.user.userId ?? null, items.length,
            items.reduce((s, r) => s + r.amount, 0), sha, Number(n), built.zipName,
            col((r) => r.ref), col((r) => r.hn), col((r) => r.date || null), scheme, subtype, hmain, col((r) => r.amount), col((r) => r.pdx),
          ],
        );
        return { id, data, zipName: built.zipName, session: n };
      });
      return new Response(out.data as BodyInit, {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${out.zipName}"`,
          "X-Batch-Id": out.id,
          "X-Session-No": out.session,
        },
      });
    } catch (e) {
      console.error(`fdh/${kind}`, e);
      return Response.json({ error: `ส่งออกไม่สำเร็จ: ${(e as Error).message}` }, { status: 500 });
    }
  }

  return { GET, POST };
}
