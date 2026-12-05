"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { copyable } from "@/components/copy-button/copy-button";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { DateRangeFilter, useDateRange } from "@/components/date-range-filter/date-range-filter";
import { PatientName } from "@/components/patient-name/patient-name";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { Money, btn, focusRing, num } from "@/app/(app)/fund/_components/ui";
import {
  KIND_RULES, LEVEL_LABEL, MAX_DAYS, MAX_EXPORT, RULES, SENT_LABEL, sentOf,
  type CheckLevel, type ChiKind, type ChiPage, type ChiRow, type Level, type RuleCode,
} from "@/app/api/fdh/chi/chi";

// ตารางส่งเบิก สกส. ของ /fdh/ssop (visit ผู้ป่วยนอก) และ /fdh/aipn (admission) ; ติ๊กรายที่ไม่ติดกฎ error แล้วส่งออก zip
const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;
const checkbox = `size-4 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`;
const nowrap = "whitespace-nowrap tabular-nums";
const dash = <span className="text-muted">–</span>;
const TONE: Record<CheckLevel, string> = {
  error: "border-danger-line bg-danger-soft text-danger",
  warn: "border-warning-line bg-warning-soft text-warning",
  ok: "border-success-line bg-success-soft text-success",
};
const chip = "inline-block rounded border px-1.5 py-0.5 whitespace-nowrap";
const canExport = (r: ChiRow) => r.level !== "error";

type Selection = { picked: Set<string>; toggle: (refs: string[], on: boolean) => void };
const SelectionContext = createContext<Selection>({ picked: new Set(), toggle: () => {} });

function SelectRow({ row }: { row: ChiRow }) {
  const { picked, toggle } = useContext(SelectionContext);
  return (
    <input
      type="checkbox"
      aria-label={`เลือก ${row.ref}`}
      disabled={!canExport(row)}
      checked={canExport(row) && picked.has(row.ref)}
      onChange={(e) => toggle([row.ref], e.target.checked)}
      className={checkbox}
    />
  );
}

function SelectPage({ rows }: { rows: ChiRow[] }) {
  const { picked, toggle } = useContext(SelectionContext);
  const refs = rows.filter(canExport).map((r) => r.ref);
  const n = refs.filter((r) => picked.has(r)).length;
  return (
    <input
      type="checkbox"
      aria-label="เลือกทุกรายที่ส่งออกได้ในหน้านี้"
      disabled={!refs.length}
      checked={refs.length > 0 && n === refs.length}
      ref={(el) => {
        if (el) el.indeterminate = n > 0 && n < refs.length;
      }}
      onChange={(e) => toggle(refs, e.target.checked)}
      className={checkbox}
    />
  );
}

const RULE_LEVEL: Record<Level, string> = { error: "ไม่ผ่าน", warn: "คำเตือน" };
const refLabel = (kind: ChiKind) => (kind === "ssop" ? "VN" : "AN");

/** กฎหนึ่งข้อ: ระดับ ข้อความ ค่าที่พบ (ถ้ามี) ตรวจจากไหน วิธีแก้ ; ใช้ทั้ง modal ผลตรวจรายแถวและรายการกติกาทั้งหมด */
function RuleItem({ code, detail }: { code: RuleCode; detail?: string }) {
  const r = RULES[code];
  const lines: [string, ReactNode][] = [
    ...(detail ? ([["ค่าที่พบ", detail]] as [string, ReactNode][]) : []),
    ["ตรวจจาก", r.source],
    ["วิธีแก้", r.fix],
  ];
  return (
    <li className="space-y-1.5 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0">
      <p className="font-medium text-foreground">
        <span className={`${chip} ${TONE[r.level]} mr-2 font-normal`}>{RULE_LEVEL[r.level]}</span>
        {r.text}
      </p>
      <dl className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1 text-sm">
        {lines.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

/** ผลตรวจ: ป้ายระดับ หรือรายการกฎที่ติด (สีตามระดับของกฎ) กดเปิด modal ตรวจจากไหนและวิธีแก้ */
function Checks({ row, kind }: { row: ChiRow; kind: ChiKind }) {
  const [open, setOpen] = useState(false);
  if (row.level === "ok") return <span className={`${chip} ${TONE.ok}`}>{LEVEL_LABEL.ok}</span>;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`ดูรายละเอียดผลตรวจและวิธีแก้ ${refLabel(kind)} ${row.ref}`}
        className={`block cursor-pointer space-y-0.5 text-left hover:underline ${focusRing}`}
      >
        {row.issues.map((i) => (
          <span key={i.code} className={`block ${RULES[i.code].level === "error" ? "text-danger" : "text-warning"}`}>
            {RULES[i.code].text}
            {i.detail && <span className="text-muted"> {i.detail}</span>}
          </span>
        ))}
      </button>
      <DetailModal
        open={open}
        onClose={() => setOpen(false)}
        size="medium"
        title={<>ผลตรวจ {refLabel(kind)} {copyable(row.ref, refLabel(kind))}</>}
      >
        {open && (
          <ul className="text-base">
            {row.issues.map((i) => (
              <RuleItem key={i.code} code={i.code} detail={i.detail} />
            ))}
          </ul>
        )}
      </DetailModal>
    </>
  );
}

/** ปุ่ม "กติกาการตรวจ" ในแถบสรุป: กฎทั้งหมดของช่องทางนี้ */
function RulesButton({ kind }: { kind: ChiKind }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={btn}>
        กติกาการตรวจ
      </button>
      <DetailModal open={open} onClose={() => setOpen(false)} size="medium" title={`กติกาการตรวจ ${kind === "ssop" ? "SSOP" : "AIPN"}`}>
        {open && (
          <>
            <ul className="text-base">
              {KIND_RULES[kind].map((code) => (
                <RuleItem key={code} code={code} />
              ))}
            </ul>
            <p className="mt-4 border-t border-line pt-3 text-sm text-muted">
              เป็นการตรวจของระบบนี้ก่อนส่ง ไม่ใช่รหัสตีกลับของ สกส. ผลตรวจผ่านจึงไม่ได้รับประกันว่า สกส. จะรับเคสนั้น
            </p>
          </>
        )}
      </DetailModal>
    </>
  );
}

function Sent({ row }: { row: ChiRow }) {
  const b = row.batch;
  if (!b) return dash;
  return (
    <span className="whitespace-nowrap tabular-nums" title={`${formatThaiDate(b.at)} ${b.at.slice(11, 16)}`}>
      {SENT_LABEL[sentOf(b)]} <span className="text-muted">ชุด #{b.id}{b.session_no != null && ` · session ${b.session_no}`}</span>
    </span>
  );
}

const col = gridColumnHelper<ChiRow>();
const columns = (kind: ChiKind) =>
  col.columns([
    col.display({
      id: "select",
      header: (h) => <SelectPage rows={h.table.getRowModel().rows.map((r) => r.original)} />,
      cell: (c) => <SelectRow row={c.row.original} />,
    }),
    col.accessor("date", { header: kind === "ssop" ? "วันที่รับบริการ" : "วันที่จำหน่าย", cell: (c) => formatThaiDate(c.getValue()) || dash, meta: { className: nowrap } }),
    col.accessor("ref", { header: kind === "ssop" ? "VN" : "AN", meta: { className: nowrap } }),
    col.accessor("hn", { header: "HN", meta: { className: nowrap } }),
    col.accessor("name", { header: "ชื่อ-สกุล", enableSorting: false, cell: (c) => <PatientName name={c.getValue()} />, meta: { className: "min-w-40" } }),
    col.accessor("pdx", { header: "PDx", enableSorting: false, cell: (c) => c.getValue() ?? dash, meta: { className: nowrap } }),
    col.accessor("amount", { header: "ยอดรวม (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
    col.accessor("paid", { header: "ผู้ป่วยจ่าย (บาท)", enableSorting: false, cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
    col.accessor("claim", { header: "ยอดเบิก (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
    col.accessor("level", {
      header: "ผลตรวจ",
      cell: (c) => <Checks row={c.row.original} kind={kind} />,
      meta: { className: "min-w-56", filter: { format: (v) => LEVEL_LABEL[v as CheckLevel] ?? v } },
    }),
    col.display({ id: "sent", header: "การส่งออก", cell: (c) => <Sent row={c.row.original} />, meta: { filter: { format: (v) => SENT_LABEL[v] ?? v } } }),
  ]);
const COLUMNS = { ssop: columns("ssop"), aipn: columns("aipn") };

const Value = ({ children }: { children: ReactNode }) => <span className="font-semibold text-foreground">{children}</span>;
const dot = <span aria-hidden="true"> · </span>;
const renderSummary = ({ summary: s }: ChiPage) => (
  <p className="text-muted tabular-nums">
    {LEVEL_LABEL.ok} <Value>{formatCount(s.ok)}</Value>
    {dot}
    {LEVEL_LABEL.warn} <Value>{formatCount(s.warn)}</Value>
    {dot}
    {LEVEL_LABEL.error} <Value>{formatCount(s.error)}</Value>
    {dot}
    ส่งออกแล้ว <Value>{formatCount(s.sent)}</Value>
  </p>
);

export function ChiGrid({ kind }: { kind: ChiKind }) {
  const { start, end } = useDateRange(MAX_DAYS);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const toggle = (refs: string[], on: boolean) => {
    const next = new Set(picked);
    for (const r of refs) {
      if (on) next.add(r);
      else next.delete(r);
    }
    setPicked(next);
  };
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  // เปลี่ยนค่านี้เพื่อให้ DataGrid โหลดใหม่หลังส่งออก (route ไม่อ่าน param นี้)
  const [version, setVersion] = useState(0);
  const n = picked.size;
  const label = kind === "ssop" ? "วันที่รับบริการ" : "วันที่จำหน่าย";

  // POST เพราะบันทึกชุดส่งออกและเลข session แล้วดาวน์โหลดจาก blob ; server ตรวจกฎซ้ำจาก HOSxP
  async function exportZip() {
    setBusy(true);
    setResult(undefined);
    const res = await fetch(`/api/fdh/${kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start, end, refs: [...picked] }),
    }).catch(() => null);
    const blob = res?.ok ? await res.blob().catch(() => null) : null;
    if (res && blob) {
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `${kind}.zip`;
      const url = URL.createObjectURL(blob);
      Object.assign(document.createElement("a"), { href: url, download: name }).click();
      URL.revokeObjectURL(url);
      setResult({ ok: true, text: `ส่งออก ${formatCount(n)} รายแล้ว ไฟล์ ${name} (ชุด #${res.headers.get("X-Batch-Id")}) ยืนยันส่งแล้วที่ประวัติส่งออกเคลม` });
      setPicked(new Set());
      setVersion((v) => v + 1);
    } else {
      const body = res && !res.ok ? await res.json().catch(() => null) : null;
      setResult({ ok: false, text: `ส่งออกไม่สำเร็จ: ${body?.error ?? (res ? `HTTP ${res.status}` : "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้")}` });
    }
    setBusy(false);
  }

  return (
    <SelectionContext.Provider value={{ picked, toggle }}>
      {result && (
        <p role={result.ok ? "status" : "alert"} className={`mb-3 text-base ${result.ok ? "text-success" : "text-danger"}`}>
          {result.text}
        </p>
      )}
      <DataGrid<ChiRow, ChiPage>
        endpoint={`/api/fdh/${kind}`}
        params={{ start, end, v: version ? String(version) : "" }}
        toolbar={<DateRangeFilter maxDays={MAX_DAYS} hideLabels labels={{ preset: `ช่วง${label}`, start: `${label} ตั้งแต่`, end: `${label} ถึง` }} />}
        columns={COLUMNS[kind]}
        getRowId={(r) => r.ref}
        renderSummary={renderSummary}
        exportPlacement="summary"
        summaryActions={
          <>
            <RulesButton kind={kind} />
            {n > 0 && (
              <button type="button" onClick={() => setPicked(new Set())} className={btn}>
                ล้างที่เลือก
              </button>
            )}
            <button
              type="button"
              disabled={!n || n > MAX_EXPORT || busy}
              onClick={exportZip}
              title={n > MAX_EXPORT ? `ส่งออกได้ครั้งละไม่เกิน ${formatCount(MAX_EXPORT)} ราย` : undefined}
              className={primary}
            >
              {busy ? "กำลังสร้างไฟล์…" : `ส่งออก ZIP${n ? ` ${formatCount(n)} ราย` : ""}`}
            </button>
          </>
        }
        searchSize="compact"
        fitScreen
        pinColumns={3}
        hideable
      />
    </SelectionContext.Provider>
  );
}
