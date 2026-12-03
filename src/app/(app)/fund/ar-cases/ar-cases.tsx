"use client";

import { useState, type ReactNode } from "react";
import { DataGrid, gridColumnHelper, type SummaryGrid } from "@/components/data-grid/data-grid";
import { CopyButton, copyable } from "@/components/copy-button/copy-button";
import { PatientName } from "@/components/patient-name/patient-name";
import { STALE_DAYS } from "@/lib/ar-case-access";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { Money, focusRing, num, useJson } from "../_components/ui";
import { CaseResync } from "../_components/case-resync";
import { FilterStat } from "@/app/(app)/ipd/admissions/admissions-grid";
import {
  ACTION_LABEL, CASE_STATUSES, CASE_STATUS_LABEL, MAX_DECISION, MAX_OWNER, REASON_LABELS, SOURCE_LABEL, reasonAdvice, reasonLabel,
  type CaseLog, type CasePage, type CaseRow, type CaseStatus,
} from "@/app/api/fund/ar-cases/cases";

const nowrap = "whitespace-nowrap tabular-nums";
const dash = <span className="text-muted">–</span>;
const field = `h-9 w-full rounded-md border border-line bg-surface px-3 ${focusRing}`;
const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-wait disabled:opacity-60 ${focusRing}`;
const TONE: Record<CaseStatus, string> = {
  open: "border-warning-line bg-warning-soft text-warning",
  checking: "border-info-line bg-info-soft text-info-text",
  closed: "border-line bg-surface-sunken text-muted",
};
const StatusChip = ({ status }: { status: CaseStatus }) => (
  <span className={`inline-block rounded border px-1.5 py-0.5 whitespace-nowrap ${TONE[status]}`}>{CASE_STATUS_LABEL[status]}</span>
);
/** "2026-12-03 10:15:00.123+07" เป็น "3 ธ.ค. 2569 10:15" */
const dateTime = (ts: string) => `${formatThaiDate(ts)} ${ts.slice(11, 16)}`;
const keyOf = (r: CaseRow) => (r.patient_type === "OP" ? r.vn : r.an) ?? r.ref;
const money = (v: string | null) => <Money value={v == null ? null : Number(v)} />;

const col = gridColumnHelper<CaseRow>();
const COLUMNS = col.columns([
  col.accessor("first_seen_at", { header: "วันที่พบ", cell: (c) => formatThaiDate(c.getValue()), meta: { className: nowrap } }),
  col.accessor("patient_type", { header: "OP/IP", meta: { filter: true } }),
  col.display({ id: "key", header: "VN/AN", cell: (c) => keyOf(c.row.original), meta: { className: nowrap } }),
  col.accessor("hn", { header: "HN", enableSorting: false, cell: (c) => c.getValue() ?? dash, meta: { className: nowrap } }),
  col.accessor("patient_name", { header: "ชื่อ-สกุล", enableSorting: false, cell: (c) => <PatientName name={c.getValue()} /> }),
  col.accessor("reason", {
    header: "เหตุ",
    cell: (c) => reasonLabel(c.row.original.source, c.getValue()),
    meta: { className: "min-w-40", filter: { format: (v) => REASON_LABELS[v] ?? v } },
  }),
  col.accessor("source", {
    header: "แหล่ง",
    enableSorting: false,
    cell: (c) => (
      <span className="flex flex-col">
        {SOURCE_LABEL[c.getValue()]}
        {c.row.original.doc && <span className="text-grid-sub text-subtle">{c.row.original.doc}</span>}
      </span>
    ),
    meta: { filter: { format: (v) => SOURCE_LABEL[v as keyof typeof SOURCE_LABEL] ?? v } },
  }),
  col.accessor("amount", { header: "ยอด (บาท)", cell: (c) => money(c.getValue()), meta: { className: num } }),
  col.accessor("status", {
    header: "สถานะ",
    cell: (c) => <StatusChip status={c.getValue()} />,
    meta: { filter: { format: (v) => CASE_STATUS_LABEL[v as CaseStatus] ?? v } },
  }),
  col.accessor("owner_name", { header: "ผู้รับผิดชอบ", cell: (c) => c.getValue() ?? dash, meta: { className: "whitespace-nowrap" } }),
  col.accessor("reviewed_at", {
    header: "ตรวจล่าสุด",
    cell: (c) => {
      const r = c.row.original;
      return (
        <span className="flex flex-col whitespace-nowrap tabular-nums">
          {r.reviewed_at ? formatThaiDate(r.reviewed_at) : <span className="text-muted">ยังไม่ตรวจ</span>}
          {r.stale && <span className="text-grid-sub text-warning">เกิน {STALE_DAYS} วัน</span>}
        </span>
      );
    },
  }),
  col.accessor("last_seen_at", { header: "ระบบพบล่าสุด", cell: (c) => formatThaiDate(c.getValue()), meta: { className: nowrap } }),
]);

const Value = ({ children }: { children: ReactNode }) => <span className="font-semibold text-foreground">{children}</span>;
const renderSummary = ({ summary: s }: CasePage, grid: SummaryGrid) => (
  <div className="flex flex-wrap items-center gap-3 text-muted tabular-nums">
    <span>
      {CASE_STATUS_LABEL.open} <Value>{formatCount(s.open)}</Value> · {CASE_STATUS_LABEL.checking} <Value>{formatCount(s.checking)}</Value>
    </span>
    <FilterStat grid={grid} col="stale" values={["1"]} label={`ไม่ได้ตรวจเกิน ${STALE_DAYS} วัน`} n={s.stale} title={`รายที่ยังไม่ปิดและไม่ได้ตรวจเกิน ${STALE_DAYS} วัน กดเพื่อกรอง`} />
  </div>
);

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="space-y-0.5">
    <dt className="text-muted">{label}</dt>
    <dd>{children ?? dash}</dd>
  </div>
);

function CaseHistory({ id }: { id: string }) {
  const { data, error, loading } = useJson<{ rows: CaseLog[] }>(`/api/fund/ar-cases/log?id=${id}`);
  if (loading) return <p className="text-muted">กำลังโหลด…</p>;
  if (error)
    return (
      <p role="alert" className="text-danger">
        {error}
      </p>
    );
  return (
    <ol className="space-y-1.5">
      {data?.rows.map((l) => (
        <li key={l.id} className="flex flex-wrap gap-x-2">
          <span className="text-muted tabular-nums">{dateTime(l.at)}</span>
          <span>{ACTION_LABEL[l.action]}</span>
          <span className="text-muted">{l.by_name}</span>
          {l.note && <span className="w-full whitespace-pre-line">{l.note}</span>}
        </li>
      ))}
    </ol>
  );
}

/** บันทึกผลตรวจ ; ส่ง updated_at ที่เห็นตอนเปิด ถ้ามีคนบันทึกหรือระบบพักซ้ำก่อน server ตอบ 409 */
function ReviewForm({ row, onDone }: { row: CaseRow; onDone: (msg: string) => void }) {
  const [status, setStatus] = useState<CaseStatus>(row.status === "open" ? "checking" : row.status);
  const [owner, setOwner] = useState(row.owner_name ?? "");
  const [decision, setDecision] = useState(row.decision ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const needDecision = status === "closed" && !decision.trim();
  async function save() {
    setSaving(true);
    setError(null);
    const res = await fetch("/api/fund/ar-cases", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: row.id, updated_at: row.updated_at, status, owner_name: owner, decision }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok) return setError(data?.error ?? (res ? `บันทึกไม่สำเร็จ (HTTP ${res.status})` : "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจประวัติก่อนบันทึกอีกครั้ง"));
    onDone(status === "closed" ? "ปิดเรื่องแล้ว" : "บันทึกผลตรวจแล้ว");
  }
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label className="space-y-1.5">
        <span className="text-muted">สถานะ</span>
        <select value={status} onChange={(e) => setStatus(e.target.value as CaseStatus)} className={field}>
          {CASE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {CASE_STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1.5">
        <span className="text-muted">ผู้รับผิดชอบ</span>
        <input value={owner} onChange={(e) => setOwner(e.target.value)} maxLength={MAX_OWNER} className={field} />
      </label>
      <label className="space-y-1.5 sm:col-span-2">
        <span className="text-muted">ผลตรวจ/คำตัดสิน{status === "closed" ? " (ต้องกรอกเมื่อปิดเรื่อง)" : ""}</span>
        <textarea
          value={decision}
          onChange={(e) => setDecision(e.target.value)}
          maxLength={MAX_DECISION}
          rows={3}
          required={status === "closed"}
          className={`block w-full rounded-md border border-line bg-surface px-3 py-2 ${focusRing}`}
        />
      </label>
      {status === "closed" && (
        <p className="text-muted sm:col-span-2">
          ระบบพบรายนี้ล่าสุด {formatThaiDate(row.last_seen_at)} · ถ้าระบบพักซ้ำหลังปิดเรื่อง รายนี้จะเปิดใหม่เป็น{CASE_STATUS_LABEL.open}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger sm:col-span-2">
          {error}
        </p>
      )}
      <div className="sm:col-span-2">
        <button type="submit" disabled={saving || needDecision} className={primary}>
          {saving ? "กำลังบันทึก…" : status === "closed" ? "ปิดเรื่อง" : "บันทึกผลตรวจ"}
        </button>
      </div>
    </form>
  );
}

function CaseDetail({ row, onChanged }: { row: CaseRow; onChanged: () => void }) {
  const [done, setDone] = useState<string | null>(null);
  const advice = reasonAdvice(row.source, row.reason);
  return (
    <div className="space-y-4 text-base">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Fact label={row.patient_type === "OP" ? "VN" : "AN"}>{copyable(keyOf(row), row.patient_type === "OP" ? "VN" : "AN")}</Fact>
        <Fact label="HN">{copyable(row.hn, "HN")}</Fact>
        <Fact label="ชื่อ-สกุล">{row.patient_name}</Fact>
        <Fact label="เลขที่หนี้">{row.ref}</Fact>
        <Fact label="เหตุ">{reasonLabel(row.source, row.reason)}</Fact>
        <Fact label="แหล่ง">
          {SOURCE_LABEL[row.source]}
          {row.doc && <span className="block text-muted">{row.doc}</span>}
        </Fact>
        <Fact label="ยอด (บาท)">{money(row.amount)}</Fact>
        <Fact label="สถานะ">
          <StatusChip status={row.status} />
        </Fact>
        <Fact label="ระบบพักครั้งแรก">{dateTime(row.first_seen_at)}</Fact>
        <Fact label="ระบบพบล่าสุด">{dateTime(row.last_seen_at)}</Fact>
        <Fact label="ตรวจล่าสุด">{row.reviewed_at ? `${dateTime(row.reviewed_at)} · ${row.reviewed_by ?? ""}` : null}</Fact>
        <Fact label="ผู้รับผิดชอบ">{row.owner_name}</Fact>
      </dl>
      {advice.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="font-semibold">วิธีตรวจ</h3>
          <ul className="list-disc space-y-1 pl-5">
            {advice.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </section>
      )}
      {row.source === "sync" && (row.vn || row.an) && (
        <CaseResync vn={row.patient_type === "OP" ? row.vn : null} an={row.patient_type === "IP" ? row.an : null} />
      )}
      <section className="space-y-1.5">
        <h3 className="font-semibold">ประวัติ</h3>
        <CaseHistory key={done ?? ""} id={row.id} />
      </section>
      <section className="space-y-2 rounded-lg border border-line p-3">
        {done ? (
          <p role="status" className="text-success">
            {done} ปิดหน้าต่างแล้วเปิดใหม่เพื่อบันทึกครั้งถัดไป
          </p>
        ) : (
          <ReviewForm
            row={row}
            onDone={(msg) => {
              setDone(msg);
              onChanged();
            }}
          />
        )}
      </section>
    </div>
  );
}

export function ArCases() {
  // เปลี่ยนค่านี้ให้ DataGrid โหลดใหม่หลังบันทึก (route ไม่อ่าน param นี้)
  const [version, setVersion] = useState(0);
  return (
    <DataGrid<CaseRow, CasePage>
      endpoint="/api/fund/ar-cases"
      params={{ v: version ? String(version) : "" }}
      columns={COLUMNS}
      getRowId={(r) => r.id}
      renderDetail={(r) => <CaseDetail row={r} onChanged={() => setVersion((v) => v + 1)} />}
      detailTitle={(r) => (
        <span className="inline-flex items-center gap-1.5">
          {r.patient_type} {keyOf(r)}
          <CopyButton value={keyOf(r)} label={r.patient_type === "OP" ? "VN" : "AN"} />
        </span>
      )}
      detailSize="medium"
      detailInColumn="patient_name"
      renderSummary={renderSummary}
      exportPlacement="summary"
      searchSize="compact"
      hideable
    />
  );
}
