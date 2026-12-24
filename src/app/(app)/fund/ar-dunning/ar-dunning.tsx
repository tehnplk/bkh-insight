"use client";

import { createContext, useContext, useState } from "react";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { copyable } from "@/components/copy-button/copy-button";
import { PatientName } from "@/components/patient-name/patient-name";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { Segmented } from "@/app/(app)/quality/pending/segmented";
import { AGENCY_LABEL, DEBT_KIND_LABEL, PAY_LABEL, STAGE_LABEL, printUrl, type AgencyStatus, type DebtKind, type Item, type PayStatus, type Stage } from "@/app/api/fund/ar-dunning/dunning";
import type { MonthPage, MonthRow } from "@/app/api/fund/ar-dunning/month/route";
import { LEDGER_START } from "@/app/api/fund/ar-sync/ledger";
import type { DunningPage, DunningRow } from "@/app/api/fund/ar-dunning/route";
import type { AgencyPage, AgencyRow } from "@/app/api/fund/ar-dunning/agency/route";
import type { HistoryPayload } from "@/app/api/fund/ar-dunning/letters/route";
import type { IssueResult, Withheld } from "@/app/api/fund/ar-dunning/issue/route";
import { CaseResync } from "../_components/case-resync";
import { Money, Skeleton, btn, focusRing, num, useJson, useUrlParams } from "../_components/ui";
import { Flag, MonthSelect, Status, dash, primary, send } from "../fwf-card/shared";
import { DunningSettings } from "./settings";

const TABS = [
  { value: "patients", label: "ทวงผู้ป่วย" },
  { value: "agency", label: "เรียกเก็บหน่วยงาน (16/44)" },
  { value: "month", label: "รายเดือน" },
  { value: "settings", label: "ตั้งค่าหนังสือ" },
] as const;
type Tab = (typeof TABS)[number]["value"];

const nowrap = "whitespace-nowrap tabular-nums";
const checkbox = `size-4 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`;
const STAGE_TONE: Record<Stage, "warning" | "danger" | "info" | "muted"> = { due: "danger", interval: "info", wait: "muted", agency: "warning", done: "muted" };
const AGENCY_TONE: Record<AgencyStatus | "none", "warning" | "danger" | "info" | "muted"> = { none: "muted", billed: "info", refused: "danger" };
const date = (v: string | null | undefined) => (v ? formatThaiDate(v) : dash);

/** ที่เลือกในตาราง (คงอยู่ข้ามหน้าและตัวกรอง) */
type Selection = { picked: Set<string>; toggle: (ids: string[], on: boolean) => void };
const SelectionContext = createContext<Selection>({ picked: new Set(), toggle: () => {} });
function usePicked() {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setPicked(next);
  };
  return { picked, toggle, clear: () => setPicked(new Set()) };
}
function PickOne({ id, label, enabled }: { id: string; label: string; enabled: boolean }) {
  const { picked, toggle } = useContext(SelectionContext);
  return <input type="checkbox" aria-label={label} disabled={!enabled} checked={enabled && picked.has(id)} onChange={(e) => toggle([id], e.target.checked)} className={checkbox} />;
}
function PickPage({ ids, label }: { ids: string[]; label: string }) {
  const { picked, toggle } = useContext(SelectionContext);
  const n = ids.filter((id) => picked.has(id)).length;
  return (
    <input
      type="checkbox"
      aria-label={label}
      disabled={!ids.length}
      checked={ids.length > 0 && n === ids.length}
      ref={(el) => {
        if (el) el.indeterminate = n > 0 && n < ids.length;
      }}
      onChange={(e) => toggle(ids, e.target.checked)}
      className={checkbox}
    />
  );
}

/** ปุ่มกรองตามสถานะในแถบสรุป (กดซ้ำ = ล้าง) */
function StageButton({ label, n, extra, on, onClick }: { label: string; n: number; extra?: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`h-8 rounded-md border px-2.5 text-sm ${focusRing} ${on ? "border-accent bg-accent-soft text-accent-text" : "border-line bg-surface hover:bg-hover"}`}>
      {label} <span className="font-semibold tabular-nums">{formatCount(n)}</span>
      {extra && <span className="text-muted tabular-nums"> · {extra}</span>}
    </button>
  );
}

/* ---------- ทวงผู้ป่วย ---------- */

const col = gridColumnHelper<DunningRow>();
const COLUMNS = col.columns([
  col.display({
    id: "select",
    header: (h) => <PickPage label="เลือกทุกคนที่ถึงรอบทวงในหน้านี้" ids={h.table.getRowModel().rows.map((r) => r.original).filter((r) => r.stage === "due").map((r) => r.hn)} />,
    cell: (c) => <PickOne id={c.row.original.hn} label={`เลือก HN ${c.row.original.hn}`} enabled={c.row.original.stage === "due"} />,
  }),
  col.accessor("hn", { header: "HN", meta: { className: nowrap } }),
  col.accessor("name", { header: "ชื่อ-สกุล", cell: (c) => <PatientName name={c.getValue()} /> }),
  col.accessor("rights", {
    header: "สิทธิ",
    enableSorting: false,
    cell: (c) => (c.getValue().length ? c.getValue().map((x) => <span key={x.pttype} className="block">{`${x.pttype} ${x.name ?? ""}`.trim()}</span>) : dash),
    meta: { filter: true },
  }),
  col.accessor("patient_types", {
    header: "OP/IP",
    enableSorting: false,
    cell: (c) => <span className="flex gap-1">{c.getValue().map((t) => <Flag key={t} tone="muted">{t}</Flag>)}</span>,
    meta: { filter: true },
  }),
  col.accessor("stage", {
    header: "สถานะ",
    cell: (c) => {
      const r = c.row.original;
      return <Flag tone={STAGE_TONE[r.stage]}>{r.stage === "due" ? `ถึงรอบ ครั้งที่ ${r.round}` : STAGE_LABEL[r.stage]}</Flag>;
    },
    meta: { className: "whitespace-nowrap", filter: { format: (v: string) => STAGE_LABEL[v as Stage] ?? v } },
  }),
  col.accessor("debts", { header: "รายการ", cell: (c) => formatCount(c.getValue()), meta: { className: num } }),
  col.accessor("total", { header: "ค้างทั้งหมด (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  col.accessor("letter_total", { header: "ยอดในหนังสือ (บาท)", cell: (c) => (c.getValue() ? <Money value={c.getValue()} /> : dash), meta: { className: num } }),
  col.accessor("last_round", { header: "ส่งแล้ว (ครั้ง)", cell: (c) => (c.getValue() ? formatCount(c.getValue()) : dash), meta: { className: num, filter: true } }),
  col.accessor("last_sent", { header: "ส่งล่าสุด", cell: (c) => date(c.getValue()), meta: { className: nowrap } }),
  col.accessor("next_due", { header: "ครบรอบถัดไป", cell: (c) => date(c.getValue()), meta: { className: nowrap } }),
]);

function PatientDetail({ row }: { row: DunningRow }) {
  const { data, error, loading } = useJson<HistoryPayload>(`/api/fund/ar-dunning/letters?hn=${encodeURIComponent(row.hn)}`);
  return (
    <div className="flex flex-col gap-5 text-base">
      <section className="flex flex-col gap-2">
        <h3 className="text-title">หนี้ที่ค้าง</h3>
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full text-sm">
            <thead className="bg-surface-sunken text-left text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">วันรับบริการ</th>
                <th className="px-3 py-2 font-medium">VN/AN</th>
                <th className="px-3 py-2 font-medium">ประเภท</th>
                <th className={`px-3 py-2 font-medium ${num}`}>คงเหลือ (บาท)</th>
                <th className="px-3 py-2 font-medium">สถานะ</th>
              </tr>
            </thead>
            <tbody>
              {row.items.map((i) => (
                <tr key={`${i.patient_type}|${i.ref}`} className="border-t border-line">
                  <td className={`px-3 py-1.5 ${nowrap}`}>{itemDate(i)}</td>
                  <td className={`px-3 py-1.5 ${nowrap}`}>{copyable(i.vn ?? i.an, i.vn ? "VN" : "AN") ?? dash}</td>
                  <td className="px-3 py-1.5">{i.agency_debt ? `เรียกเก็บหน่วยงาน (${i.pttype ?? "–"}) · ${AGENCY_LABEL[i.agency?.status ?? "none"]}` : i.source === "arrears" ? "ค้างชำระ" : "ใบลูกหนี้"}</td>
                  <td className={`px-3 py-1.5 ${num}`}>{formatBaht(Number(i.balance))}</td>
                  <td className="px-3 py-1.5">
                    <Flag tone={STAGE_TONE[i.stage]}>{STAGE_LABEL[i.stage]}</Flag>
                    <span className="ml-2 text-muted">{i.sent ? `ส่งแล้ว ${i.sent} ครั้ง` : "ยังไม่ส่ง"}{i.stage !== "due" && i.due_on ? ` · ครบ ${formatThaiDate(i.due_on)}` : ""}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-title">ประวัติการส่ง</h3>
        {loading && <Skeleton rows={2} />}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {data && !data.letters.length && <p className="text-sm text-muted">ยังไม่เคยออกหนังสือ</p>}
        {data?.letters.map((l) => (
          <div key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line px-3 py-2 text-sm">
            <span className="font-semibold">ครั้งที่ {l.round_no}</span>
            <span className="tabular-nums">{formatThaiDate(l.issued_on)}</span>
            <span className="tabular-nums">{formatBaht(Number(l.total))} บาท · {formatCount(l.items.length)} รายการ</span>
            <span className="text-muted">{l.issued_by}</span>
            <a href={printUrl([l.id], "letter")} target="_blank" rel="noopener" className={`ml-auto ${btn} h-8`}>พิมพ์ซ้ำ</a>
          </div>
        ))}
      </section>
    </div>
  );
}
const itemDate = (i: Pick<Item, "patient_type" | "service_date" | "ref_date">) =>
  i.patient_type === "IP" ? `${formatThaiDate(i.service_date ?? "") || "–"} – ${formatThaiDate(i.ref_date)}` : formatThaiDate(i.service_date ?? i.ref_date);

function IssueForm({ hns, onDone }: { hns: string[]; onDone: (r: IssueResult) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  return (
    <div className="flex flex-col gap-4 text-base">
      <p>
        ออกหนังสือให้ผู้ป่วย {formatCount(hns.length)} คน ระบบบันทึกครั้งที่ส่ง วันที่ และยอดคงเหลือ ณ ตอนนี้ของทุกรายการที่ถึงรอบ บันทึกแล้วแก้หรือลบไม่ได้
        คนที่ยอดในสมุดไม่ตรงกับ HOSxP จะยังไม่ออกหนังสือ
      </p>
      {err && <Status result={{ ok: false, text: err }} />}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={busy}
          className={primary}
          onClick={async () => {
            setBusy(true);
            const r = await send<IssueResult>("/api/fund/ar-dunning/issue", "POST", { hns });
            setBusy(false);
            if (r.ok) onDone(r.body);
            else setErr(r.error);
          }}
        >
          {busy ? "กำลังบันทึก…" : "ยืนยันออกหนังสือ"}
        </button>
      </div>
    </div>
  );
}

const STALE_LABEL: Record<Withheld["debts"][number]["reason"], string> = {
  mismatch: "ยอดในสมุดไม่ตรงกับ HOSxP",
  missing: "ไม่พบรายการนี้ใน HOSxP หรือไม่เข้าเงื่อนไขตั้งหนี้แล้ว",
  changed: "ยอดในสมุดเปลี่ยนระหว่างออกหนังสือ",
};
/** คนที่ไม่ออกหนังสือเพราะสมุดไม่ตรงกับ HOSxP */
function WithheldList({ rows }: { rows: Withheld[] }) {
  return (
    <section role="alert" className="flex flex-col gap-2 rounded-md border border-warning-line bg-warning-soft px-3 py-2 text-sm">
      <h2 className="text-title text-warning">ยังไม่ออกหนังสือ {formatCount(rows.length)} คน</h2>
      <p>
        ตรวจรายการใน HOSxP แล้วกด &quot;ดึงใหม่&quot; หรือกด &quot;ดึงยอดล่าสุด&quot; ที่หน้า{" "}
        <a href="/fund/ar-ledger" target="_blank" rel="noopener" className={`rounded text-accent-text underline underline-offset-2 ${focusRing}`}>ลูกหนี้ตามผังบัญชี</a>{" "}
        แล้วออกหนังสือใหม่ ถ้ายังไม่ตรงให้การเงินตรวจ
      </p>
      <ul className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto rounded-md border border-line bg-surface">
        {rows.flatMap((w) => w.debts.map((x) => (
          <li key={`${x.patient_type}|${x.ref}`} className="flex flex-col px-3 py-2">
            <span className="tabular-nums">
              HN {w.hn} · {x.vn ? `VN ${x.vn}` : `AN ${x.an}`} · {formatThaiDate(x.ref_date)} · {STALE_LABEL[x.reason]}
            </span>
            <span className="text-muted tabular-nums">
              สมุด {formatBaht(x.ledger)} บาท · HOSxP {x.his === null ? "ไม่พบ" : `${formatBaht(x.his)} บาท`}
            </span>
            <CaseResync vn={x.vn} an={x.an} />
          </li>
        )))}
      </ul>
    </section>
  );
}

function Patients() {
  const { picked, toggle, clear } = usePicked();
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<IssueResult | null>(null);
  const [version, setVersion] = useState(0);
  const n = picked.size;
  return (
    <SelectionContext.Provider value={{ picked, toggle }}>
      <DetailModal open={open} onClose={() => setOpen(false)} title={`ออกหนังสือทวงถาม ${formatCount(n)} คน`}>
        <IssueForm
          key={version}
          hns={[...picked]}
          onDone={(r) => {
            setOpen(false);
            clear();
            setIssued(r);
            setVersion((v) => v + 1);
          }}
        />
      </DetailModal>
      {issued && (issued.ids.length > 0 || issued.skipped.length > 0) && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-success-line bg-success-soft px-3 py-2 text-base text-success">
          <span>
            ออกหนังสือแล้ว {formatCount(issued.ids.length)} ฉบับ
            {issued.skipped.length > 0 && ` · ข้าม ${formatCount(issued.skipped.length)} คนที่ไม่มีรายการถึงรอบแล้ว`}
          </span>
          {issued.ids.length > 0 && (
            <>
              <a href={printUrl(issued.ids, "letter")} target="_blank" rel="noopener" className={btn}>พิมพ์หนังสือ</a>
              <a href={printUrl(issued.ids, "envelope")} target="_blank" rel="noopener" className={btn}>พิมพ์ซอง</a>
            </>
          )}
        </div>
      )}
      {issued && issued.withheld.length > 0 && <WithheldList rows={issued.withheld} />}
      <DataGrid<DunningRow, DunningPage>
        endpoint="/api/fund/ar-dunning"
        params={{ v: version ? String(version) : "" }}
        columns={COLUMNS}
        getRowId={(r) => r.hn}
        renderDetail={(r) => <PatientDetail row={r} />}
        detailTitle={(r) => <span className="inline-flex items-center gap-2">{r.name ?? "ไม่พบชื่อ"} · HN {copyable(r.hn, "HN")}</span>}
        detailInColumn="name"
        detailSize="medium"
        renderSummary={({ summary: s }, grid) => {
          const cur = grid.columnFilters.stage ?? [];
          const pick = (st: Stage) => grid.setColumnFilter("stage", cur.length === 1 && cur[0] === st ? [] : [st]);
          return (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {(["due", "interval", "wait", "agency", "done"] as const).map((st) => (
                  <StageButton key={st} label={STAGE_LABEL[st]} n={s.stages[st]} on={cur.length === 1 && cur[0] === st} onClick={() => pick(st)} />
                ))}
                <span className="text-sm text-muted">
                  ยอดในหนังสือรวม <span className="font-semibold text-foreground tabular-nums">{formatBaht(s.letter_total)}</span> บาท · ทวงครั้งแรกหลัง {s.rules.wait_days} วัน ห่าง {s.rules.interval_months} เดือน ไม่เกิน {s.rules.max_rounds} ครั้ง
                </span>
              </div>
              {s.no_hn.count > 0 && (
                <p className="text-sm text-warning">ไม่พบ VN/AN ใน HOSxP {formatCount(s.no_hn.count)} รายการ ยอด {formatBaht(s.no_hn.total)} บาท ไม่อยู่ในรายชื่อ ตรวจที่สมุดลูกหนี้</p>
              )}
            </div>
          );
        }}
        exportPlacement="summary"
        summaryActions={
          <>
            {n > 0 && <button type="button" onClick={clear} className={btn}>ล้างที่เลือก</button>}
            <button type="button" disabled={!n} onClick={() => setOpen(true)} className={primary}>
              {`ออกหนังสือ${n ? ` ${formatCount(n)} คน` : ""}`}
            </button>
          </>
        }
        liveSearch
        hideable
      />
    </SelectionContext.Provider>
  );
}

/* ---------- เรียกเก็บหน่วยงาน ---------- */

const acol = gridColumnHelper<AgencyRow>();
const ACOLUMNS = acol.columns([
  acol.display({
    id: "select",
    header: (h) => <PickPage label="เลือกทุกรายการในหน้านี้" ids={h.table.getRowModel().rows.map((r) => r.original.key)} />,
    cell: (c) => <PickOne id={c.row.original.key} label={`เลือก ${c.row.original.vn ?? c.row.original.an ?? c.row.original.ref}`} enabled />,
  }),
  acol.accessor("pttype", { header: "สิทธิ", cell: (c) => `${c.getValue() ?? "–"} ${c.row.original.pttype_name ?? ""}`, meta: { filter: true } }),
  acol.accessor("hn", { header: "HN", meta: { className: nowrap } }),
  acol.accessor("name", { header: "ชื่อ-สกุล", cell: (c) => <PatientName name={c.getValue()} /> }),
  acol.accessor("patient_type", { header: "OP/IP", meta: { className: nowrap, filter: true } }),
  acol.accessor("ref_date", { header: "วันรับบริการ", cell: (c) => itemDate(c.row.original), meta: { className: nowrap } }),
  acol.accessor("balance", { header: "คงเหลือ (บาท)", cell: (c) => <Money value={Number(c.getValue())} />, meta: { className: num } }),
  acol.accessor("status", {
    header: "สถานะเรียกเก็บ",
    cell: (c) => <Flag tone={AGENCY_TONE[c.getValue()]}>{AGENCY_LABEL[c.getValue()]}</Flag>,
    meta: { className: "whitespace-nowrap", filter: { format: (v: string) => AGENCY_LABEL[v as AgencyStatus | "none"] ?? v } },
  }),
  acol.accessor("status_date", {
    header: "บันทึก",
    enableSorting: true,
    cell: (c) => {
      const r = c.row.original;
      return r.status_date ? <span className="text-sm">{formatThaiDate(r.status_date)} · {r.status_by}{r.note && <span className="block text-muted">{r.note}</span>}</span> : dash;
    },
  }),
]);

function AgencyForm({ rows, onDone }: { rows: string[]; onDone: (msg: string) => void }) {
  const [status, setStatus] = useState<AgencyStatus>("billed");
  const [on, setOn] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const missing = !on ? "เลือกวันที่" : status === "refused" && !note.trim() ? "ระบุเหตุผลที่หน่วยงานไม่จ่าย" : null;
  return (
    <div className="flex flex-col gap-4 text-base">
      <Segmented label="สถานะ" options={[{ value: "billed", label: AGENCY_LABEL.billed }, { value: "refused", label: AGENCY_LABEL.refused }]} value={status} onChange={setStatus} />
      <ThaiDatePicker label={status === "billed" ? "วันที่เรียกเก็บ" : "วันที่หน่วยงานแจ้ง"} value={on} onChange={setOn} max={todayIso()} />
      <label className="flex flex-col gap-1">
        <span className="text-sm text-muted">{status === "refused" ? "เหตุผลที่หน่วยงานไม่จ่าย" : "หมายเหตุ (เช่น เลขที่หนังสือเรียกเก็บ)"}</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} className={`rounded-md border border-line bg-surface px-3 py-2 ${focusRing}`} />
      </label>
      {status === "refused" && <p className="text-sm text-muted">บันทึกแล้วรายการนี้เข้ารอบทวงผู้ป่วยตามกติกาเดิม</p>}
      {err && <Status result={{ ok: false, text: err }} />}
      <div className="flex items-center justify-end gap-3">
        {missing && <span className="text-sm text-muted">{missing}</span>}
        <button
          type="button"
          disabled={busy || !!missing}
          className={primary}
          onClick={async () => {
            setBusy(true);
            const refs = rows.map((k) => ({ patient_type: k.slice(0, 2), ref: k.slice(3) }));
            const r = await send<{ saved: number }>("/api/fund/ar-dunning/agency", "POST", { refs, status, status_date: on, note });
            setBusy(false);
            if (r.ok) onDone(`บันทึก "${AGENCY_LABEL[status]}" ${formatCount(r.body.saved)} รายการ`);
            else setErr(r.error);
          }}
        >
          {busy ? "กำลังบันทึก…" : "บันทึก"}
        </button>
      </div>
    </div>
  );
}

function Agency() {
  const { picked, toggle, clear } = usePicked();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string>();
  const [version, setVersion] = useState(0);
  const n = picked.size;
  return (
    <SelectionContext.Provider value={{ picked, toggle }}>
      <DetailModal open={open} onClose={() => setOpen(false)} title={`บันทึกสถานะเรียกเก็บ ${formatCount(n)} รายการ`}>
        <AgencyForm
          key={version}
          rows={[...picked]}
          onDone={(m) => {
            setOpen(false);
            clear();
            setMsg(m);
            setVersion((v) => v + 1);
          }}
        />
      </DetailModal>
      {msg && <Status result={{ ok: true, text: msg }} />}
      <DataGrid<AgencyRow, AgencyPage>
        endpoint="/api/fund/ar-dunning/agency"
        params={{ v: version ? String(version) : "" }}
        columns={ACOLUMNS}
        getRowId={(r) => r.key}
        renderSummary={({ summary: s }, grid) => {
          const cur = grid.columnFilters.status ?? [];
          return (
            <div className="flex flex-wrap items-center gap-2">
              {(["none", "billed", "refused"] as const).map((st) => (
                <StageButton
                  key={st}
                  label={AGENCY_LABEL[st]}
                  n={s[st].count}
                  extra={`${formatBaht(s[st].total)} บาท`}
                  on={cur.length === 1 && cur[0] === st}
                  onClick={() => grid.setColumnFilter("status", cur.length === 1 && cur[0] === st ? [] : [st])}
                />
              ))}
            </div>
          );
        }}
        exportPlacement="summary"
        summaryActions={
          <>
            {n > 0 && <button type="button" onClick={clear} className={btn}>ล้างที่เลือก</button>}
            <button type="button" disabled={!n || n > 200} onClick={() => setOpen(true)} className={primary} title={n > 200 ? "บันทึกได้ครั้งละไม่เกิน 200 รายการ" : undefined}>
              {`บันทึกสถานะ${n ? ` ${formatCount(n)} รายการ` : ""}`}
            </button>
          </>
        }
        liveSearch
        hideable
      />
    </SelectionContext.Provider>
  );
}

/* ---------- รายเดือน ---------- */

const PAY_TONE: Record<PayStatus, "warning" | "danger" | "info" | "muted"> = { paid: "info", partial: "warning", unpaid: "danger", zero: "muted", negative: "warning" };
const mcol = gridColumnHelper<MonthRow>();
const MCOLUMNS = mcol.columns([
  mcol.accessor("ref_date", { header: "วันรับบริการ/จำหน่าย", cell: (c) => itemDate(c.row.original), meta: { className: nowrap } }),
  mcol.accessor("hn", { header: "HN", cell: (c) => c.getValue() ?? dash, meta: { className: nowrap } }),
  mcol.accessor("name", { header: "ชื่อ-สกุล", cell: (c) => <PatientName name={c.getValue()} /> }),
  mcol.display({ id: "vn_an", header: "VN/AN", cell: (c) => c.row.original.vn ?? c.row.original.an ?? dash, meta: { className: nowrap } }),
  mcol.accessor("patient_type", { header: "OP/IP", meta: { className: nowrap, filter: true } }),
  mcol.accessor("pttype", { header: "สิทธิ", cell: (c) => `${c.getValue() ?? "–"} ${c.row.original.pttype_name ?? ""}`, meta: { filter: true } }),
  mcol.accessor("kind", { header: "ประเภท", cell: (c) => DEBT_KIND_LABEL[c.getValue()], meta: { className: "whitespace-nowrap", filter: { format: (v: string) => DEBT_KIND_LABEL[v as DebtKind] ?? v } } }),
  mcol.accessor("debt", { header: "ยอดหนี้ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  mcol.accessor("paid", { header: "ชำระแล้ว (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  mcol.accessor("balance", { header: "คงเหลือ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  mcol.accessor("status", {
    header: "สถานะ",
    cell: (c) => <Flag tone={PAY_TONE[c.getValue()]}>{PAY_LABEL[c.getValue()]}</Flag>,
    meta: { className: "whitespace-nowrap", filter: { format: (v: string) => PAY_LABEL[v as PayStatus] ?? v } },
  }),
  mcol.accessor("paid_on", {
    header: "ชำระล่าสุด",
    cell: (c) => (c.getValue() ? <span className={nowrap}>{formatThaiDate(c.getValue()!)}{c.row.original.rcpno && <span className="block text-grid-sub text-subtle">{c.row.original.rcpno}</span>}</span> : dash),
  }),
  mcol.accessor("letter_on", {
    header: "หนังสือทวงล่าสุด",
    cell: (c) => (c.getValue() ? <span className={nowrap}>ครั้งที่ {c.row.original.letter_round} · {formatThaiDate(c.getValue()!)}</span> : dash),
  }),
]);

/** เดือนก่อนหน้า (เดือนล่าสุดที่จบแล้ว) ไม่ก่อนเดือนเริ่มสมุด */
function prevMonth(today: string) {
  const y = +today.slice(0, 4), m = +today.slice(5, 7);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  return prev < LEDGER_START.slice(0, 7) ? LEDGER_START.slice(0, 7) : prev;
}

function Monthly() {
  const { month, set } = useUrlParams(["month"]);
  const today = todayIso();
  const m = /^\d{4}-\d{2}$/.test(month) && month >= LEDGER_START.slice(0, 7) && month <= today.slice(0, 7) ? month : prevMonth(today);
  return (
    <DataGrid<MonthRow, MonthPage>
      endpoint="/api/fund/ar-dunning/month"
      params={{ month: m }}
      columns={MCOLUMNS}
      getRowId={(r) => r.key}
      toolbar={<MonthSelect label="เดือนที่เกิดหนี้" value={m} from={LEDGER_START} onChange={(v) => set({ month: v })} />}
      renderSummary={({ summary: s }) => (
        <p className="text-sm text-muted tabular-nums">
          {formatCount(s.count)} รายการ · ยอดหนี้ <span className="font-semibold text-foreground">{formatBaht(s.debt)}</span> · ชำระแล้ว{" "}
          <span className="font-semibold text-foreground">{formatBaht(s.paid)}</span> · คงเหลือ <span className="font-semibold text-foreground">{formatBaht(s.balance)}</span> บาท
        </p>
      )}
      exportPlacement="summary"
      liveSearch
      hideable
    />
  );
}

/* ---------- หน้า ---------- */

export function ArDunning() {
  const { tab, set } = useUrlParams(["tab", "cf", "sort", "dir", "q"]);
  const current: Tab = TABS.some((t) => t.value === tab) ? (tab as Tab) : "patients";
  return (
    <div className="flex flex-col gap-4">
      {/* ตัวกรอง/เรียง/ค้นหาของแต่ละแท็บใช้คอลัมน์คนละชุด เปลี่ยนแท็บจึงล้าง ไม่งั้น API ตอบ 400 */}
      <Segmented label="มุมมอง" options={TABS} value={current} onChange={(v) => set({ tab: v === "patients" ? null : v, cf: null, sort: null, dir: null, q: null })} />
      {current === "patients" && <Patients />}
      {current === "agency" && <Agency />}
      {current === "month" && <Monthly />}
      {current === "settings" && <DunningSettings />}
    </div>
  );
}
