"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { DataGrid, gridColumnHelper, type SummaryGrid } from "@/components/data-grid/data-grid";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { copyable } from "@/components/copy-button/copy-button";
import { SettleDetailView } from "./settle-detail";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { ReceiptNote, receiptMissing } from "@/app/(app)/fund/_components/receipt-note";
import { Money, focusRing, num } from "@/app/(app)/fund/_components/ui";
import { FilterStat } from "@/app/(app)/ipd/admissions/admissions-grid";
import { LEDGER_START } from "@/app/api/fund/ar-sync/ledger";
import {
  BULK_SKIP, CLOSE_WARN, GROUP_LABEL, HOLD_REASON, LOCKED_NOTE, MAX_RECEIPT_NO, PP_ACCOUNT, PP_CLOSE_NOTE, RECEIPT_LABEL, SETTLE_GROUPS, STATUS_LABEL, canSettle, closeSelection, closeWarnText, inBulk, isCurrentView, keyLabels, leftWarning, noReceiptReason, postFailure, receiptReason, repGateReason, seePreview,
  type BulkMode, type BulkSkip, type HoldStatus, type PreviewRow, type ReceiptPart, type ReceiptStatus, type SeenPreview, type SettlePreviewPage, type SettleResult, type SettleStatus, type SettleSummary, type SettleView,
} from "@/app/api/fund/ar-settle/settle";

const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;
const secondary = `inline-flex h-9 items-center justify-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-hover disabled:opacity-50 ${focusRing}`;
const checkbox = `size-4 cursor-pointer accent-[var(--accent)] ${focusRing}`;
const input = `h-9 w-44 rounded-md border border-line bg-surface px-2.5 ${focusRing}`;
const nowrap = "whitespace-nowrap tabular-nums";
const dash = <span className="text-muted">–</span>;
const cents = (v: number | null) => Math.round((v ?? 0) * 100);

const HOLD_TONE = "border-warning-line bg-warning-soft text-warning";
const TONE: Record<Exclude<SettleStatus, HoldStatus>, string> = {
  match: "border-success-line bg-success-soft text-success",
  settled: "border-success-line bg-success-soft text-success",
  under: "border-warning-line bg-warning-soft text-warning",
  recall: "border-warning-line bg-warning-soft text-warning",
  partial: "border-warning-line bg-warning-soft text-warning",
  over: "border-accent-line bg-accent-soft text-accent-text",
  missing: "border-danger-line bg-danger-soft text-danger",
  no_ref: "border-line bg-surface-sunken text-muted",
  no_debt: "border-line bg-surface-sunken text-muted",
  not_stm: "border-line bg-surface-sunken text-muted",
  no_scheme: "border-warning-line bg-warning-soft text-warning",
  no_account: "border-line bg-surface-sunken text-muted",
  zero: "border-line bg-surface-sunken text-muted",
  pp: "border-line bg-surface-sunken text-muted",
  mixed: "border-warning-line bg-warning-soft text-warning",
};
const chip = "inline-block rounded border px-1.5 py-0.5 whitespace-nowrap";
const StatusChip = ({ status }: { status: SettleStatus }) => (
  <span className={`${chip} ${TONE[status as keyof typeof TONE] ?? HOLD_TONE}`} title={HOLD_REASON[status]}>{STATUS_LABEL[status]}</span>
);

/**
 * checkbox ปิดส่วนต่างที่ผู้ใช้ติ๊กหรือเอาออกเอง (key -> แถวตอนกด) ชนะตัวเลือกติ๊กทุกราย ; ไม่มีค่าเริ่มต้น (ผู้ใช้เลือกข้อ ก. 2 ธ.ค. 2569)
 * bulk = ตัวเลือกติ๊กทุกรายที่ไม่มีคำเตือน (summary.bulk ทั้งเอกสาร/ใบเสร็จ) null = ติ๊กเองทีละราย
 * view = คำขอตัวอย่างล่าสุด (batch = ใบเสร็จที่เลือกของ STM UC ผู้ป่วยใน "" = server เลือกให้) ; ล้าง checkbox ทั้งตอนขอและตอนตัวอย่างใหม่มาถึง (SettleForm)
 * load = โหลดตัวอย่างใหม่โดยคงฟอร์มไว้ (หลังตัด) ; pick = เลือกใบเสร็จ ฟอร์มเริ่มใหม่ (ล้างการยืนยันและ error) แม้กลับมาใบเดิม ; saving = กำลังตัด เปลี่ยนใบไม่ได้
 */
type Toggles = {
  changed: Map<string, { on: boolean; row: PreviewRow }>; set: (row: PreviewRow, on: boolean) => void; clear: () => void;
  bulk: BulkMode | null; setBulk: (mode: BulkMode | null) => void;
  view: SettleView; load: (batch: string) => void; pick: (batch: string) => void; saving: boolean; setSaving: (on: boolean) => void;
};
const noop = () => {};
const ToggleContext = createContext<Toggles>({
  changed: new Map(), set: noop, clear: noop, bulk: null, setBulk: noop, view: { batch: "", load: "0" }, load: noop, pick: noop, saving: false, setSaving: noop,
});
/** แถวนี้จะปิดส่วนต่างไหม: ที่ติ๊กเองก่อน แล้วตัวเลือกติ๊กทุกราย */
const isOn = ({ changed, bulk }: Pick<Toggles, "changed" | "bulk">, row: PreviewRow) => row.closable && (changed.get(row.key)?.on ?? (!!bulk && inBulk(row, bulk)));

function CloseBox({ row }: { row: PreviewRow }) {
  const t = useContext(ToggleContext);
  if (row.waiting?.length) return <span className="text-muted">รอตัด {keyLabels(row.waiting)}</span>;
  if (!row.closable) {
    const why = closeWarnText(row);
    return why ? (
      <span className="text-warning" title={why}>
        {row.patient_type === "OP" && row.close_warn !== "mixed" ? "ยังปิดไม่ได้ รอการเงิน" : "ปิดไม่ได้ ให้การเงินตรวจ"}<span className="sr-only"> {why}</span>
      </span>
    ) : null;
  }
  const pp = row.group === "pp";
  const warn = row.close_warn && CLOSE_WARN[row.close_warn];
  const box = (
    <input
      type="checkbox"
      aria-label={pp ? undefined : `ปิดส่วนต่าง ${row.ref ?? ""}${row.recalled ? " ถูกเรียกคืน" : ""}`}
      aria-describedby={warn && `close-warn-${row.key}`}
      checked={isOn(t, row)}
      onChange={(e) => t.set(row, e.target.checked)}
      className={checkbox}
    />
  );
  if (warn)
    return (
      <label className="flex cursor-pointer items-center gap-2 text-warning" title={warn}>
        {box}
        <span aria-hidden="true">ตรวจก่อนติ๊ก</span>
        <span id={`close-warn-${row.key}`} className="sr-only">{warn}</span>
      </label>
    );
  if (row.recalled && !pp)
    return <label className="flex cursor-pointer items-center gap-2 text-warning">{box}<span aria-hidden="true">ถูกเรียกคืน</span></label>;
  if (!pp) return box;
  // หนี้คงเหลือในแถวรวมทุกบัญชี จึงบอกบัญชีและยอดที่จะปิดจริงข้าง checkbox
  return (
    <label className="flex cursor-pointer items-center gap-2 whitespace-nowrap tabular-nums" title={PP_CLOSE_NOTE}>
      {box}
      <span><span className="sr-only">{row.ref} </span>ปิดหนี้ {PP_ACCOUNT.slice(-4)} {formatBaht(-row.close_amount)}</span>
    </label>
  );
}

/** modal รายละเอียดของแถว อ่านสถานะ checkbox ปิดส่วนต่างตอนนี้จาก context */
function RowDetail({ doc, id, row }: { doc: "stm" | "rep"; id: string; row: PreviewRow }) {
  const closeOn = isOn(useContext(ToggleContext), row);
  return <SettleDetailView doc={doc} id={id} row={row} status={<StatusChip status={row.status} />} closeOn={closeOn} />;
}
const detailTitle = (r: PreviewRow) => {
  const label = r.patient_type === "OP" ? "VN" : "AN";
  return r.ref ? <>{label} {copyable(r.ref, label)}</> : `${label} ไม่พบ · TRAN_ID ${r.tran_id ?? "–"}`;
};

const col = gridColumnHelper<PreviewRow>();
/** paid = หัวคอลัมน์ยอดจ่าย (ไม่รวมหน่วย) */
const columns = (pt: "OP" | "IP", paid: string) =>
  col.columns([
    col.accessor("status", {
      header: "สถานะ",
      enableSorting: false,
      cell: (c) => <StatusChip status={c.getValue()} />,
      meta: { filter: { format: (v) => STATUS_LABEL[v as SettleStatus] ?? v } },
    }),
    col.accessor("ref", { header: pt === "OP" ? "VN" : "AN", cell: (c) => c.getValue() ?? dash, meta: { className: nowrap } }),
    col.accessor("hn", { header: "HN", cell: (c) => c.getValue() ?? dash, meta: { className: nowrap } }),
    col.accessor("rep_no", {
      header: "REP",
      cell: (c) => {
        const r = c.row.original;
        return (
          <span className="whitespace-nowrap tabular-nums" title={r.lines > 1 ? `${formatCount(r.lines)} รายการใน STM` : undefined}>
            {r.rep_no ?? dash} {r.tran_id && <span className="text-muted">{r.tran_id}</span>}
            {r.lines > 1 && <span className="text-muted"> ×{formatCount(r.lines)}</span>}
          </span>
        );
      },
    }),
    col.accessor("account_code", { header: "บัญชี", cell: (c) => c.getValue() ?? dash, meta: { className: nowrap, filter: true } }),
    col.accessor("balance", { header: "หนี้คงเหลือ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
    col.accessor("paid", {
      header: `${paid} (บาท)`,
      cell: (c) => (
        <>
          <Money value={c.getValue()} />
          {!!c.row.original.pp && <span className="block text-muted">กัน PP {formatBaht(c.row.original.pp)}</span>}
        </>
      ),
      meta: { className: num },
    }),
    col.accessor("remaining", {
      header: "คงเหลือหลังตัด (บาท)",
      cell: (c) => {
        // หลายหนี้: แสดงแต่ละหนี้ เพราะยอดรวมหักล้างกันได้ (หนี้หลักเกิน หนี้เลนส์ขาด) ; VN มีหลายใบได้จึงแสดงเลขที่เต็ม
        const refs = c.row.original.refs ?? [];
        return (
          <>
            <Money value={c.getValue()} />
            {refs.length > 1 &&
              refs.map((x) => (
                <span key={x.ref} title={x.ref} className="block text-muted">
                  {c.row.original.patient_type === "OP" ? x.ref : (x.ref.split(":")[1] ?? "หลัก")} {formatBaht(x.remaining)}
                </span>
              ))}
          </>
        );
      },
      meta: { className: num },
    }),
    col.display({ id: "close", header: "ปิดส่วนต่าง", cell: (c) => <CloseBox row={c.row.original} /> }),
  ]);
const COLUMNS = {
  stm: { OP: columns("OP", "STM จ่าย"), IP: columns("IP", "STM จ่าย") },
  rep: { OP: columns("OP", "REP จ่าย"), IP: columns("IP", "REP จ่าย") },
};
const UC_OP_COLUMNS = columns("OP", "STM จ่าย ไม่รวม PP");

const RECEIPT_TONE: Record<ReceiptStatus, string> = {
  ready: "border-success-line bg-success-soft text-success",
  done: "border-line bg-surface-sunken text-muted",
  none: "border-line bg-surface-sunken text-muted",
  cancelled: "border-danger-line bg-danger-soft text-danger",
  pending: "border-warning-line bg-warning-soft text-warning",
  mixed: "border-danger-line bg-danger-soft text-danger",
  other_account: "border-danger-line bg-danger-soft text-danger",
  unmapped: "border-danger-line bg-danger-soft text-danger",
  mismatch: "border-danger-line bg-danger-soft text-danger",
};

/**
 * ใบเสร็จของไฟล์ STM UC ผู้ป่วยใน เลือกหนึ่งใบเพื่อดูตัวอย่างและตัด (native radio) ; ส่วนที่ยังไม่โอนเลือกไม่ได้
 * radio และแถวที่เน้น = ใบของตัวอย่างที่แสดงอยู่เสมอ (ไม่ใช่ใบที่เพิ่งกด) จึงตรงกับยอดในฟอร์มและใบที่ส่งไปตัด ; โหลดใบใหม่ไม่สำเร็จ กดเลือกซ้ำได้
 */
function Receipts({ s, receipts, grid }: { s: SettleSummary; receipts: ReceiptPart[]; grid: SummaryGrid }) {
  const { pick, saving } = useContext(ToggleContext);
  const selected = s.receipt?.smt_batch;
  const booked = s.cut?.labor_booked;
  const th = "px-2 py-1 text-left font-medium whitespace-nowrap";
  const td = "px-2 py-1";
  return (
    <div className="max-w-full overflow-x-auto rounded-lg border border-line">
      <table className="border-collapse tabular-nums">
        <caption className="sr-only">ใบเสร็จของไฟล์นี้</caption>
        <thead className="bg-surface-sunken text-xs text-muted">
          <tr>
            <th className={th}>ใบเสร็จ</th>
            <th className={th}>วันที่ใบเสร็จ</th>
            <th className={th}>ชุดโอน</th>
            <th className={th}>ส่วนที่จ่าย</th>
            <th className={`${th} ${num}`}>ยอด STM (บาท)</th>
            <th className={`${th} ${num}`}>ปรับลดค่าแรง (บาท)</th>
            <th className={`${th} ${num}`}>ยอดโอน (บาท)</th>
            <th className={th}>สถานะ</th>
          </tr>
        </thead>
        <tbody>
          {receipts.map((p) => {
            const id = p.smt_batch;
            const [date, no] = id?.split("|") ?? [];
            const name = p.receipt ? (p.receipt.receipt_no ?? "ไม่มีเลขที่") : null;
            return (
              <tr key={id ?? "none"} className={`border-t border-line ${id === selected ? "bg-accent-soft" : ""}`}>
                <td className={`${td} ${nowrap}`}>
                  {id ? (
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="settle-receipt"
                        checked={id === selected}
                        disabled={saving}
                        onChange={() => {
                          pick(id);
                          // ตั้งตัวกรองเดิมซ้ำเพื่อกลับไปหน้าแรก (จำนวนแถวต่างกันต่อใบ)
                          grid.setColumnFilter("group", grid.columnFilters.group ?? []);
                        }}
                        className={checkbox}
                      />
                      {name ?? <span className="text-muted">–<span className="sr-only"> ชุดโอน {no} {keyLabels(p.keys)}</span></span>}
                    </label>
                  ) : (
                    dash
                  )}
                </td>
                <td className={`${td} ${nowrap}`}>{p.receipt ? formatThaiDate(p.receipt.receipt_date) : dash}</td>
                <td className={`${td} ${nowrap}`}>{id ? <>{formatThaiDate(date)} <span className="text-muted">{no}</span></> : dash}</td>
                <td className={td}>{keyLabels(p.keys) || dash}</td>
                <td className={`${td} ${num}`}>{formatBaht(p.stm_amount)}</td>
                <td className={`${td} ${num}`}>
                  <Money value={p.deduction || null} />
                  {p.deduction > 0 && <span className="block text-muted">{booked ? "ลงบัญชีแล้ว" : "ยังไม่ลงบัญชี"}</span>}
                </td>
                <td className={`${td} ${num}`}><Money value={p.amount} /></td>
                <td className={td}>
                  <span className={`${chip} ${RECEIPT_TONE[p.status]}`}>{RECEIPT_LABEL[p.status]}</span>
                  {id !== selected && receiptReason(p, formatBaht) && (
                    <span className="ml-2 text-muted">{receiptReason(p, formatBaht)}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** ติ๊กปิดส่วนต่างทีเดียวทุกรายที่ปิดได้และไม่มีคำเตือน ทั้งเอกสาร/ใบเสร็จ (ไม่ใช่หน้าที่แสดง) พร้อมยอดที่จะลง ; ค่าเริ่มต้น = ติ๊กเองทีละราย */
function BulkBox({ s }: { s: SettleSummary }) {
  const { bulk, setBulk } = useContext(ToggleContext);
  const { over, all, skip } = s.bulk;
  if (!all.keys.length) return null;
  const skipped = (Object.keys(BULK_SKIP) as BulkSkip[]).filter((k) => skip[k]);
  const option = (mode: BulkMode | null, label: string, detail?: ReactNode, disabled = false) => (
    <label className={`flex flex-wrap items-center gap-x-2 ${disabled ? "text-muted" : "cursor-pointer"}`}>
      <input type="radio" name="settle-bulk" checked={bulk === mode} disabled={disabled} onChange={() => setBulk(mode)} className={checkbox} />
      <span>{label}</span>
      {detail && <span className="text-muted">{detail}</span>}
    </label>
  );
  const part = (p: { n: number; amount: number }) => (
    <><Value>{formatCount(p.n)}</Value> รายการ <Value>{formatBaht(Math.abs(p.amount))}</Value> บาท</>
  );
  return (
    <fieldset className="basis-full tabular-nums">
      <legend className="float-left mr-4 font-medium">ปิดส่วนต่าง{s.receipts ? "ทั้งใบเสร็จนี้" : "ทั้งเอกสาร"}</legend>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        {option(null, "ติ๊กเองทีละราย")}
        {option("over", "ทุกรายที่ได้รับสูงกว่า", <><Value>{formatCount(over.keys.length)}</Value> ราย: {part(over.parts.over)}</>, !over.keys.length)}
        {option("all", "ทุกราย ทั้งสูงกว่าและต่ำกว่า", (
          <>
            <Value>{formatCount(all.keys.length)}</Value> ราย: สูงกว่า {part(all.parts.over)} · ต่ำกว่า {part(all.parts.under)}
          </>
        ))}
      </div>
      {skipped.length > 0 && (
        <p className="clear-both mt-1 text-muted">ไม่ติ๊กให้: {skipped.map((k) => `${BULK_SKIP[k]} ${formatCount(skip[k])} ราย`).join(" · ")}</p>
      )}
    </fieldset>
  );
}

function renderSummary({ summary: s }: SettlePreviewPage, grid: SummaryGrid) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <BulkBox s={s} />
      {s.receipts && (s.receipts.length ? <Receipts s={s} receipts={s.receipts} grid={grid} /> : <p className="basis-full text-warning">{noReceiptReason(s.receipts, formatBaht)}</p>)}
      {s.pp && (
        <p className="basis-full text-muted tabular-nums">
          STM จ่าย <Value>{formatBaht(s.pp.paid)}</Value> บาท = ยอดใช้ตัดหนี้ <Value>{formatBaht(s.pp.debt)}</Value> บาท + เงิน PP ที่กันไว้ <Value>{formatBaht(s.pp.pp)}</Value> บาท (รายได้ 4301020105.223)
        </p>
      )}
      {/* REP ไม่มีกลุ่ม "REP งวดนี้ STM ไม่จ่าย" (ตัวเอกสารคือ REP) ; "พักไว้" แสดงเสมอใน STM UC ผู้ป่วยใน เอกสารอื่นเมื่อมีรายที่พัก ; "มีแต่เงิน PP" เฉพาะ STM UC ผู้ป่วยนอก */}
      {SETTLE_GROUPS.filter((g) => (s.doc !== "rep" || g !== "missing") && (s.receipts || g !== "held" || s.groups.held.n > 0) && (s.pp || g !== "pp")).map((g) => (
        <FilterStat
          key={g}
          grid={grid}
          col="group"
          values={[g]}
          label={GROUP_LABEL[g]}
          n={s.groups[g].n}
          title={`${g === "missing" || g === "pp" ? "" : `${s.doc === "rep" ? "REP" : "STM"} จ่าย ${formatBaht(s.groups[g].paid)} บาท · `}หนี้คงเหลือ ${formatBaht(s.groups[g].balance)} บาท`}
        />
      ))}
    </div>
  );
}

async function post(body: unknown): Promise<{ ok: true; data: SettleResult } | { ok: false; status?: number; unknown: boolean; error: string }> {
  const res = await fetch("/api/fund/ar-settle", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok || !data?.batch_id) return { ok: false, status: res?.status, ...postFailure(res?.status, data?.error) };
  return { ok: true, data };
}

const Value = ({ children }: { children: ReactNode }) => <span className="font-semibold text-foreground">{children}</span>;

/** วันที่/เลขที่ใบเสร็จ + ยอดที่จะลงตาม checkbox ปัจจุบัน แล้วยืนยันก่อนลง ar_ledger ทุกครั้ง */
function SettleForm({ s, onChanged }: { s: SettleSummary; onChanged: () => void }) {
  const { changed, bulk, clear, view, load, saving, setSaving } = useContext(ToggleContext);
  const today = todayIso();
  // STM ที่กรอกใบเสร็จเอง: ค่าเริ่มต้นมีเฉพาะใบเสร็จเงินโอน SMT งวดเดียวกันที่ลงรับแล้วใบเดียว (แก้ได้) นอกนั้นต้องเลือกวันที่เอง
  const fromTransfer = s.transfer_receipt;
  // REP: ตัดได้เมื่อเงินโอน SMT ของ REP ลงรับแล้วและยอดตรง ใบเสร็จ = ของเงินโอน แก้ไม่ได้ (server ใช้ค่านี้เอง)
  const gate = s.doc === "rep" ? s.rep_gate : undefined;
  // STM UC ผู้ป่วยใน: ใช้ใบเสร็จที่ตัวอย่างนี้แสดง (s.receipt) ไม่ใช่ใบที่เพิ่งกดเลือก ยอดที่เห็นจึงตรงกับใบที่ตัดเสมอ
  //   null = ไฟล์ไม่มีใบเสร็จให้เลือก (เหตุผลแสดงแทนตารางใบเสร็จแล้ว จึงไม่มีฟอร์ม)
  const part = s.receipts ? (s.receipt ?? null) : undefined;
  const current = isCurrentView(view, { batch: part?.smt_batch, load: s.load });
  const gateReason = gate ? repGateReason(gate, formatBaht) : part ? receiptReason(part, formatBaht) : null;
  const manual = !gate && part === undefined;
  const [inputDate, setDate] = useState<string | null>(null); // null = ยังไม่แก้
  const [inputNo, setReceipt] = useState<string | null>(null);
  const given = (gate ?? part)?.receipt;
  const date = manual ? (inputDate ?? fromTransfer?.receipt_date ?? "") : (given?.receipt_date ?? "");
  const receipt = manual ? (inputNo ?? fromTransfer?.receipt_no ?? "") : (given?.receipt_no ?? "");
  // checkbox ที่กดบนตัวอย่างเก่าต้องไม่ติดไปกับตัวอย่างใหม่ ทั้งตอนโหลดใหม่และเมื่อเปลี่ยนหน้า เรียง หรือกรองแล้วข้อมูลเปลี่ยน
  useEffect(clear, [clear, s.load, s.fingerprint]);
  const [seen, setSeen] = useState<SeenPreview>({ load: s.load, fingerprint: s.fingerprint, changed: false, confirm: null });
  const now = seePreview(seen, s);
  if (now !== seen) setSeen(now);
  // ยืนยันผูกกับใบเสร็จที่แสดงตอนกดตัดลูกหนี้: ตัวอย่างโหลดใหม่ (เรียง กรอง เปลี่ยนหน้า) แล้วใบหรือแผนเปลี่ยน หรือเปลี่ยนตัวเลือกติ๊กทุกราย ต้องกดใหม่
  const target = JSON.stringify([s.fingerprint, bulk, ...(manual ? [] : [part?.smt_batch, given?.receipt_no, given?.receipt_date])]);
  const confirming = now.confirm === target && current;
  const setConfirming = (on: boolean) => setSeen((v) => ({ ...v, confirm: on ? target : null }));
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // ไม่มีค่าเริ่มต้น: ปิดเฉพาะที่ติ๊กเองและตัวเลือกติ๊กทุกราย (ซึ่งไม่มีแถวที่มีคำเตือน ถูกเรียกคืน หรือเงิน PP) ; ยอดเดียวกับแถวที่ POST ลง
  const selected = closeSelection(bulk && s.bulk[bulk], changed.values());
  const dropped = bulk ? [...changed.values()].filter((x) => !x.on && inBulk(x.row, bulk)).map((x) => x.row) : [];
  const closing = selected.parts, closeN = selected.keys.length;
  const ppRows = [...changed.values()].filter((x) => x.on && x.row.group === "pp").map((x) => x.row);
  const warnRows = [...changed.values()].filter((x) => x.on && x.row.close_warn).map((x) => x.row);
  const settleN = s.plan.settle_n;
  const missing = manual && settleN + closeN > 0 ? receiptMissing(receipt, date, "วันที่ออกใบเสร็จ", settleN > 0) : null;
  const ready = part !== null && canSettle({ current, saving, reason: gateReason, needReceipt: !!missing, settleN, closeN });
  const warning = s.cut && !gateReason ? leftWarning(s.cut, formatBaht) : null;
  const shifted = s.open_from && date && date < s.open_from;
  const plan = (
    <>
      รับชำระ <Value>{formatCount(settleN)}</Value> ราย <Value>{formatBaht(s.plan.settle_amount)}</Value> บาท
      <span aria-hidden="true"> · </span>
      ปิดส่วนต่าง <Value>{formatCount(closeN)}</Value> ราย: ได้รับสูงกว่า <Value>{formatCount(closing.over.n)}</Value> รายการ <Value>{formatBaht(closing.over.amount)}</Value> บาท
      <span aria-hidden="true"> · </span>
      ได้รับต่ำกว่า (ล้างหนี้ที่ยังค้าง) <Value>{formatCount(closing.under.n)}</Value> รายการ <Value>{formatBaht(Math.abs(closing.under.amount))}</Value> บาท
    </>
  );

  async function save() {
    setSaving(true);
    setError(null);
    setDone(null); // ผลสำเร็จของครั้งก่อนต้องไม่อยู่คู่กับผลที่ยังไม่ทราบของครั้งนี้
    const r = await post({
      [s.doc === "rep" ? "rep_no" : "stm_file_id"]: s.file.id, ...(part ? { smt_batch: part.smt_batch } : {}),
      // ใบเสร็จของเงินโอน: ส่งใบที่แสดงตอนยืนยันให้ server เทียบ (null = ใบไม่มีเลขที่)
      receipt_date: date, receipt_no: manual ? receipt : (given?.receipt_no ?? null),
      close: selected.keys, warned: Object.fromEntries(warnRows.map((w) => [w.key, w.close_warn])), fingerprint: s.fingerprint,
    });
    setSaving(false);
    setConfirming(false);
    if (!r.ok) {
      setError(r.error);
      // ไม่ทราบผล หรือใบเสร็จ เงินโอน หนี้ หรือคำเตือนเปลี่ยนแล้ว: โหลดตัวอย่างใหม่ให้ตรวจและยืนยันอีกครั้ง (404 = ไม่มีใบนี้แล้ว ให้ server เลือกใบ)
      if (r.unknown || r.status === 409 || (!manual && r.status === 404)) load(r.status === 404 ? "" : (part?.smt_batch ?? ""));
      return;
    }
    setDate(null);
    setReceipt(null);
    const d = r.data;
    setDone(
      `ชุด #${d.batch_id}: รับชำระ ${formatCount(d.settle)} รายการ ${formatBaht(d.settle_amount)} บาท · ปิดส่วนต่าง ${formatCount(d.diff)} รายการ ${formatBaht(d.diff_amount)} บาท` +
        (d.shifted ? ` · เลื่อนเข้างวดเปิด ${formatCount(d.shifted)} รายการ` : "") +
        (d.skipped ? ` · ข้าม ${formatCount(d.skipped)} รายการที่ลงไว้แล้ว` : ""),
    );
    // คงใบที่เพิ่งตัดไว้ให้เห็นผล (server จะเลือกใบถัดไปที่พร้อมตัดให้ถ้าไม่ระบุ)
    load(part?.smt_batch ?? "");
    onChanged();
  }

  return (
    <div className="space-y-2 text-base">
      {done && (
        <p role="status" className="text-success">
          {done}
        </p>
      )}
      {seen.changed && (
        <p role="alert" className="text-warning">
          ข้อมูลเปลี่ยนระหว่างดูตัวอย่าง ช่องติ๊กและการยืนยันถูกล้างแล้ว ตรวจยอดและช่องติ๊กใหม่ก่อนตัดลูกหนี้
        </p>
      )}
      {!current && (
        <p role="status" className="text-warning">
          {view.batch ? "ตัวอย่างของใบเสร็จที่เลือกยังโหลดไม่เสร็จ" : "ตัวอย่างล่าสุดยังโหลดไม่เสร็จ"} จึงยังตัดลูกหนี้ไม่ได้
        </p>
      )}
      {part !== null && <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          if (confirming) save();
          else setConfirming(true);
        }}
      >
        {gate ? (
          <span className="tabular-nums">
            <span className="text-muted">ใบเสร็จเงินโอน </span>
            {gate.receipt ? (
              <>
                <Value>{gate.receipt.receipt_no ?? "–"}</Value> <span className="text-muted">วันที่</span> <Value>{formatThaiDate(gate.receipt.receipt_date)}</Value>
                {gate.receipt.receipts > 1 && <span className="text-sm text-muted"> (ใบล่าสุดจาก {formatCount(gate.receipt.receipts)} ใบ)</span>}
              </>
            ) : (
              dash
            )}
            <span className="text-muted"> · ยอดโอน </span>
            {gate.status === "none" ? dash : <Value>{formatBaht(gate.transfer_total)}</Value>}
            <span className="text-muted"> / ยอด REP (ไม่รวม PP) </span>
            <Value>{formatBaht(gate.rep_total)}</Value>
          </span>
        ) : part !== undefined ? (
          <span className="tabular-nums">
            <span className="text-muted">ใบเสร็จเงินโอน </span>
            {part?.receipt ? (
              <>
                <Value>{receipt || "–"}</Value> <span className="text-muted">วันที่</span> <Value>{formatThaiDate(date)}</Value>
              </>
            ) : (
              dash
            )}
          </span>
        ) : (
          <>
            <ThaiDatePicker
              label="วันที่ออกใบเสร็จ"
              value={date}
              onChange={(v) => {
                setDate(v);
                setConfirming(false); // เปลี่ยนวันที่หลังกดตัดลูกหนี้ ต้องตรวจและยืนยันใหม่
              }}
              min={LEDGER_START}
              max={today}
            />
            <label className="flex items-center gap-2">
              <span className="text-muted">เลขที่ใบเสร็จ</span>
              <input value={receipt} onChange={(e) => setReceipt(e.target.value)} maxLength={MAX_RECEIPT_NO} className={input} disabled={confirming} />
            </label>
          </>
        )}
        {fromTransfer && receipt === fromTransfer.receipt_no && date === fromTransfer.receipt_date && (
          <span className="text-sm text-muted">ตามใบเสร็จเงินโอน SMT งวด {fromTransfer.period}</span>
        )}
        <p className="text-muted tabular-nums">{plan}</p>
        {missing && <ReceiptNote id="settle-missing" no={receipt} date={date} missing={missing} />}
        {confirming ? (
          <span className="ml-auto flex gap-2">
            <button type="button" onClick={() => setConfirming(false)} disabled={saving} className={secondary}>
              แก้ไข
            </button>
            <button type="submit" disabled={!ready} className={primary}>
              {saving ? "กำลังบันทึก…" : "ยืนยันตัดลูกหนี้"}
            </button>
          </span>
        ) : (
          <button
            type="submit"
            disabled={!ready}
            aria-describedby={gateReason ? "settle-gate" : missing ? "settle-missing" : undefined}
            className={`ml-auto ${primary}`}
          >
            ตัดลูกหนี้
          </button>
        )}
      </form>}
      {gateReason && (
        <p id="settle-gate" className="text-warning">
          {gateReason}
          {(gate ?? part)?.status !== "mismatch" && (
            <>
              {" · "}
              <Link href="/fund/ar-transfer" className={`rounded underline underline-offset-2 ${focusRing}`}>ไปหน้าเงินโอนที่ได้รับ</Link>
            </>
          )}
        </p>
      )}
      {warning && <p className="text-warning tabular-nums">{warning}</p>}
      {dropped.length > 0 && (
        <details className="text-muted">
          <summary className={`w-fit cursor-pointer rounded ${focusRing}`}>เอาติ๊กออกเอง {formatCount(dropped.length)} ราย</summary>
          <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto tabular-nums">
            {dropped.map((r) => <li key={r.key}>{r.ref} · {STATUS_LABEL[r.status]} · คงเหลือหลังตัด {formatBaht(r.remaining ?? 0)} บาท</li>)}
          </ul>
        </details>
      )}
      {closing.under.n > 0 && (
        <p role="status" className="text-warning">
          รายที่ได้รับต่ำกว่า ปิดแล้วหนี้ส่วนที่ขาดเป็น 0 และเลิกปิดไม่ได้ ถ้ามีรายที่รออุทธรณ์หรือรอเงิน ให้เอาติ๊กออกก่อน
        </p>
      )}
      {confirming && (
        <p role="alert" className="text-warning tabular-nums">
          ลงสมุดลูกหนี้ตามใบเสร็จ <Value>{receipt.trim() || "ไม่มีเลขที่"}</Value> วันที่ <Value>{formatThaiDate(date, "long")}</Value>
          {part && <> ส่วน <Value>{keyLabels(part.keys)}</Value></>}: {plan}
          {!!s.cut?.labor && <> · ปรับลดค่าแรง (4301020105.265) <Value>{formatBaht(s.cut.labor)}</Value> บาท</>}
          {s.groups.held.n > 0 && <> · พักไว้ไม่ตัด <Value>{formatCount(s.groups.held.n)}</Value> รายการ</>} แก้หรือลบภายหลังไม่ได้ ถ้าชุด ใบเสร็จ หรือวันที่ผิด ให้หยุดและแจ้งหัวหน้าการเงินกับทีมพัฒนา ห้ามใช้คำขอปรับปรุงลูกหนี้
        </p>
      )}
      {ppRows.length > 0 && (
        <p role="status" className="text-warning tabular-nums">
          VN ที่มีแต่เงิน PP {formatCount(ppRows.length)} ราย {formatBaht(ppRows.reduce((t, r) => t - cents(r.close_amount), 0) / 100)} บาท: {PP_CLOSE_NOTE}
        </p>
      )}
      {s.locked.n > 0 && (
        <p role="status" className="text-warning tabular-nums">
          {formatCount(s.locked.n)} ราย คงเหลือสุทธิหลังตัด {formatBaht(s.locked.amount)} บาท: {LOCKED_NOTE}
        </p>
      )}
      {warnRows.length > 0 && (
        <div role="alert" className="text-warning tabular-nums">
          <p>ติ๊กปิดส่วนต่างที่ต้องตรวจก่อน {formatCount(warnRows.length)} ราย</p>
          <ul className="list-disc pl-5">
            {[...new Set(warnRows.map((r) => r.close_warn!))].map((w) => <li key={w}>{CLOSE_WARN[w]}</li>)}
          </ul>
        </div>
      )}
      {shifted && (
        <p className="text-warning">
          วันที่ใบเสร็จอยู่ในงวดที่ปิดแล้ว รายการจะลงวันที่ {formatThaiDate(s.open_from)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {s.batches.length > 0 && (
        <details className="text-muted">
          <summary className={`w-fit cursor-pointer rounded ${focusRing}`}>ประวัติการตัด {formatCount(s.batches.length)} ชุด</summary>
          <ul className="mt-1 space-y-0.5 tabular-nums">
            {s.batches.map((b) => (
              <li key={b.id}>
                #{b.id} · {formatThaiDate(b.receipt_date)} · ใบเสร็จ {b.receipt_no ?? "–"} · รับชำระ {formatBaht(b.counts.settle_amount ?? 0)} บาท · ปิดส่วนต่าง{" "}
                {formatCount(b.counts.diff ?? 0)} รายการ
                {!!b.settle_keys?.length && ` · ${keyLabels(b.settle_keys)}`}
                {Number(b.deduction ?? 0) > 0 && ` · ปรับลดค่าแรง ${formatBaht(Number(b.deduction))} บาท`} · {b.settled_by} {formatThaiDate(b.settled_at)} {b.settled_at.slice(11, 16)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** ตัวอย่างการตัดของไฟล์ STM (doc stm, id = stm_file.id) หรือ REP (doc rep, id = rep_no) + ฟอร์มตัดลูกหนี้ (ใน DetailModal wide) */
export function SettleFile({ doc, id, scheme, patientType, onChanged }: {
  doc: "stm" | "rep"; id: string; scheme: string; patientType: "OP" | "IP"; onChanged: () => void;
}) {
  const [changed, setChanged] = useState<Toggles["changed"]>(new Map());
  const [bulk, setBulk] = useState<BulkMode | null>(null);
  const [view, setView] = useState<SettleView>({ batch: "", load: "0" });
  const [formKey, setFormKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const clear = useCallback(() => {
    setChanged(new Map());
    setBulk(null);
  }, []);
  const load = (batch: string) => {
    setView((v) => ({ batch, load: String(Number(v.load) + 1) }));
    clear();
  };
  const toggles: Toggles = {
    changed,
    set: (r, on) => setChanged(new Map(changed).set(r.key, { on, row: r })),
    clear,
    bulk,
    setBulk,
    view,
    load,
    pick: (batch) => {
      load(batch);
      setFormKey((k) => k + 1);
    },
    saving,
    setSaving,
  };
  return (
    <ToggleContext.Provider value={toggles}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 text-base">
        <DataGrid<PreviewRow, SettlePreviewPage>
          endpoint="/api/fund/ar-settle/preview"
          params={doc === "rep" ? { rep: id, load: view.load } : { id, ...view }}
          localState={{ pageSize: "100" }}
          columns={doc === "stm" && scheme === "UCS" && patientType === "OP" ? UC_OP_COLUMNS : COLUMNS[doc][patientType]}
          getRowId={(r) => r.key}
          renderSummary={renderSummary}
          renderDetail={(r) => <RowDetail doc={doc} id={id} row={r} />}
          detailTitle={detailTitle}
          detailSize="medium"
          detailInColumn="ref"
          renderFooter={(d) => <SettleForm key={formKey} s={d.summary} onChanged={onChanged} />}
          exportPlacement="summary"
          fitScreen
          pinColumns={2}
        />
      </div>
    </ToggleContext.Provider>
  );
}
