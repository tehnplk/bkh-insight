"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Download, Plus } from "lucide-react";
import { AccountPicker } from "@/components/account-picker/account-picker";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatBaht, formatCount } from "@/lib/number-format";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { THAI_MONTHS_SHORT, formatThaiDate, todayIso } from "@/lib/thai-date";
import { FY_BACK, fiscalYearOf } from "@/app/api/fund/uc-dashboard/dashboard";
import { LEDGER_START } from "@/app/api/fund/ar-sync/ledger";
import type { AccountOption, CancelRecord, ReplaceRecord, Replacement, TransferRow, TransferStatus, FundMapRow, UnreceiveRecord } from "@/app/api/fund/ar-transfer/data";
import type { ArTransferSummary } from "@/app/api/fund/ar-transfer/summary/route";
import type { ImportResult } from "@/app/api/fund/ar-transfer/import/route";
import type { FundDetailResult } from "@/app/api/fund/ar-transfer/fund-detail/route";
import type { LateReceipt, ReceiptLine, ReceiptResult } from "@/app/api/fund/ar-transfer/receipt/route";
import type { ReplaceCandidate } from "@/app/api/fund/ar-transfer/replace/route";
import type { RestoreResult } from "@/app/api/fund/ar-transfer/route";
import { ACCOUNT_RE, MAX_NOTE, MAX_RECEIPT_NO, PRIOR_YEAR_ACCOUNT, SOURCE_LABEL, STATUS_LABEL, appealOnReceipt, unsettledIp, type EditOriginal, type ImportCounts, type PendingBatch, type ReceiptBatch, type Seen } from "@/app/api/fund/ar-transfer/transfer";
import { Money, Notice, Skeleton, btn, focusRing, num, useJson, useUrlParams } from "../_components/ui";
import { ReceiptNote, receiptMissing } from "../_components/receipt-note";
import { Fact, Facts } from "../uc-debtor/uc-debtor-detail";

const TITLE = "เงินโอนที่ได้รับ";
const FILTER_KEYS = ["fy"] as const;
const SELECT_CLASS = `h-9 rounded-md border border-line bg-surface pr-8 pl-3 font-medium ${focusRing}`;
const FIELD = `h-9 min-w-0 rounded-md border border-line bg-surface px-3 ${focusRing}`;
const primary = `inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-wait disabled:opacity-60 ${focusRing}`;
const TH = "px-3 py-2.5 font-medium";
const TD = "px-3 py-1.5";
const dash = <span className="text-muted">–</span>;
const monthLabel = (m: string) => `${THAI_MONTHS_SHORT[+m.slice(5, 7) - 1]} ${String(+m.slice(0, 4) + 543).slice(2)}`;
const amountOk = (s: string) => /^-?\d+(\.\d{1,2})?$/.test(s.trim()) && Number(s) !== 0;

async function send<T = unknown>(url: string, init: RequestInit): Promise<{ ok: true; body: T } | { ok: false; error: string; stale?: boolean; late?: LateReceipt }> {
  const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init }).catch(() => null);
  const body = await res?.json().catch(() => null);
  return res?.ok ? { ok: true, body } : { ok: false, error: body?.error ?? `ไม่สำเร็จ${res ? ` (HTTP ${res.status})` : ""}`, stale: body?.stale === true, late: body?.late ? body : undefined };
}

const STATUS_CHIP: Record<TransferStatus, string> = {
  pending: "border-warning-line bg-warning-soft text-warning",
  received: "border-success-line bg-success-soft text-success",
  cancelled: "border-line bg-surface-sunken text-muted",
};
const Status = ({ status }: { status: TransferStatus }) => (
  <span className={`rounded border px-1.5 py-0.5 whitespace-nowrap ${STATUS_CHIP[status]}`}>{STATUS_LABEL[status]}</span>
);

/** ยอด + ป้าย "แก้แล้ว" เมื่อการเงินแก้จากยอด SMT (title บอกยอดเดิม) */
function Amount({ row }: { row: TransferRow }) {
  return (
    <span className={row.status === "cancelled" ? "text-muted line-through" : undefined}>
      {row.edited && (
        <span title={`ยอดจาก SMT ${formatBaht(row.smt_amount ?? 0)} บาท`} className="mr-1.5 rounded border border-warning-line bg-warning-soft px-1 text-xs text-warning">
          แก้แล้ว
        </span>
      )}
      {formatBaht(row.amount)}
    </span>
  );
}

/**
 * stm = บัญชีลูกหนี้ที่ตัดรายตัว (STM หรือ REP ของ อปท.): เงินโอนใช้กระทบยอดเท่านั้น ไม่ลงสมุดรายวัน (ลงตอนตัดรายตัว) ; refNo = เลขที่เอกสารของแถวโอน ใช้แยกแถวที่ตัดรายตัวไม่ได้
 * appeal = อุทธรณ์ผู้ป่วยในยอดบวกที่รอออกใบเสร็จ (appealOnReceipt) บัญชีจริงตัดสินตอนลงรับ
 */
const Account = ({ code, name, stm, refNo = null, appeal = false }: { code: string | null; name?: string | null; stm?: boolean; refNo?: string | null; appeal?: boolean }) =>
  code ? (
    <>
      <span className="whitespace-nowrap tabular-nums">{code}</span>
      {stm && appeal ? (
        <span title="ตอนลงรับ ถ้ารายในส่วนอุทธรณ์ของ STM งวดนี้ไม่มีหนี้คงเหลือ จะลง 4301020105.232 (ปีงบเดียวกับงวด) หรือ 3102010102.201 (ข้ามปีงบ) ถ้ายังมีหนี้คงเหลือหรือยังไม่มีไฟล์ STM ส่วนอุทธรณ์ จะรับไม่ได้จนกว่าจะตัดหนี้" className="ml-1.5 rounded border border-line bg-surface-sunken px-1 text-xs whitespace-nowrap text-muted">
          อุทธรณ์ · บัญชีตัดสินตอนลงรับ
        </span>
      ) : stm && unsettledIp(refNo, LEDGER_START) ? (
        <span title="ตัดลูกหนี้รายตัวกับรายการนี้ไม่ได้ เงินจึงยังไม่เข้าสมุดรายวัน รอการเงินกำหนดวิธีลงบัญชี" className="ml-1.5 rounded border border-warning-line bg-warning-soft px-1 text-xs whitespace-nowrap text-warning">
          ยังไม่ลงสมุด รอวิธีลงบัญชี
        </span>
      ) : stm && (
        <span title="เงินโอนนี้ลงบัญชีตอนตัดลูกหนี้รายตัวด้วย STM หรือ REP ที่หน้าตัดลูกหนี้" className="ml-1.5 rounded border border-line bg-surface-sunken px-1 text-xs whitespace-nowrap text-muted">
          ไม่ลงสมุดรายวัน · ตัดรายตัว (STM/REP)
        </span>
      )}
      {name && <span className="block text-grid-sub text-subtle">{name}</span>}
    </>
  ) : (
    dash
  );

const col = gridColumnHelper<TransferRow>();
const COLUMNS = col.columns([
  col.accessor("transfer_date", { header: "วันที่โอน", cell: (c) => formatThaiDate(c.getValue()), meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("ref_doc_no", { header: "เลขที่เอกสาร", cell: (c) => c.getValue() || dash }),
  col.accessor("fund_name", { header: "กองทุน", cell: (c) => c.getValue() || dash, meta: { filter: true } }),
  col.accessor("budget_year", { header: "งบปี", cell: (c) => c.getValue() ?? dash, enableSorting: false, meta: { className: "tabular-nums" } }),
  col.accessor("account_code", { header: "บัญชี", cell: (c) => <Account code={c.getValue()} name={c.row.original.account_name} stm={c.row.original.stm} refNo={c.row.original.ref_doc_no} appeal={c.row.original.status === "pending" && appealOnReceipt(c.row.original.ref_doc_no, c.row.original.amount)} />, meta: { filter: true } }),
  col.accessor("amount", { header: "จำนวนเงิน (บาท)", cell: (c) => <Amount row={c.row.original} />, meta: { className: num } }),
  col.accessor("source", { header: "ที่มา", cell: (c) => SOURCE_LABEL[c.getValue()], meta: { filter: { format: (v) => SOURCE_LABEL[v as TransferRow["source"]] ?? v } } }),
  col.accessor("note", { header: "หมายเหตุ", cell: (c) => c.getValue() || dash, enableSorting: false }),
  col.accessor("status", { header: "สถานะ", cell: (c) => (
    <>
      <Status status={c.getValue()} />
      {c.row.original.replacement && (
        <span className={`block text-grid-sub ${c.row.original.replacement.active ? "text-muted" : "text-warning"}`}>{c.row.original.replacement.active ? "ยืนยันว่าถูกแทนแล้ว" : "รายการที่มาแทนไม่ได้ใช้แล้ว"}</span>
      )}
    </>
  ), meta: { filter: { format: (v) => STATUS_LABEL[v as TransferStatus] ?? v } } }),
  col.accessor("receipt_no", { header: "เลขที่ใบเสร็จ", cell: (c) => c.getValue() || dash, meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("receipt_date", { header: "วันที่ใบเสร็จ", cell: (c) => (c.getValue() ? formatThaiDate(c.getValue()) : dash), meta: { className: "whitespace-nowrap tabular-nums" } }),
]);

const by = (name: string | null, at: string | null) => (name ? `${name}${at ? ` · ${formatThaiDate(at)} ${at.slice(11, 16)} น.` : ""}` : null);
const closedIn = (date: string, through: string | null) => !!through && date.slice(0, 7) <= through;

/* ---------- ฟอร์มรายการ (เพิ่มเอง/แก้) ---------- */

type Draft = { transfer_date: string; ref_doc_no: string; account_code: string; amount: string; note: string; receipt_no: string; receipt_date: string };

/** withRef = ฟอร์มเพิ่มเอง: มีเลขที่เอกสาร และใบเสร็จ (ไม่กรอกเลขที่ใบเสร็จ = รอออกใบเสร็จ) ; เลือกวันที่โอนก่อน เพราะเป็นวันแรกที่เลือกเป็นวันที่ใบเสร็จได้ */
function TransferForm({ id, initial, accounts, withRef, submitText, onSubmit }: {
  id: string; initial: Draft; accounts: AccountOption[]; withRef: boolean; submitText: string;
  onSubmit: (d: Draft) => Promise<string | null>;
}) {
  const [d, setD] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const badAccount = d.account_code !== "" && !ACCOUNT_RE.test(d.account_code.trim());
  const withReceipt = withRef && !!d.receipt_no.trim();
  const missing = !d.transfer_date ? "เลือกวันที่โอนก่อน" : withReceipt ? receiptMissing(d.receipt_no, d.receipt_date) : null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError(undefined);
        if (badAccount) return setError("รหัสบัญชีต้องเป็นรูปแบบ 4301020105.214 เลือกจากรายการหรือพิมพ์ให้ครบ");
        if (!amountOk(d.amount)) return setError("จำนวนเงินต้องไม่เป็น 0 และมีทศนิยมไม่เกิน 2 ตำแหน่ง");
        startTransition(async () => setError((await onSubmit(d)) ?? undefined));
      }}
      className="flex flex-col gap-2 text-sm"
    >
      <div className="flex flex-wrap items-end gap-3">
        <ThaiDatePicker
          label="วันที่โอน"
          value={d.transfer_date}
          // วันที่ใบเสร็จที่เลือกไว้ก่อนวันโอนใหม่ใช้ไม่ได้แล้ว ต้องเลือกใหม่
          onChange={(transfer_date) => setD({ ...d, transfer_date, receipt_date: d.receipt_date < transfer_date ? "" : d.receipt_date })}
          min={LEDGER_START}
          max={todayIso()}
          stepper={false}
        />
        {withRef && (
          <label className="flex flex-col gap-1">
            <span className="text-muted">เลขที่เอกสาร</span>
            <input maxLength={MAX_NOTE} value={d.ref_doc_no} onChange={(e) => setD({ ...d, ref_doc_no: e.target.value })} className={`${FIELD} w-48`} />
          </label>
        )}
        <label htmlFor={`${id}-account`} className="flex flex-col gap-1">
          <span className="text-muted">บัญชี (เครดิต)</span>
          <AccountPicker id={`${id}-account`} accounts={accounts} value={d.account_code} invalid={badAccount} onChange={(account_code) => setD({ ...d, account_code })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted">จำนวนเงิน (บาท) ถูกหักคืนใส่ลบ</span>
          <input required inputMode="decimal" value={d.amount} onChange={(e) => setD({ ...d, amount: e.target.value })} aria-invalid={(d.amount !== "" && !amountOk(d.amount)) || undefined} className={`${FIELD} w-40 text-right tabular-nums aria-invalid:border-danger-line`} />
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-muted">หมายเหตุ</span>
          <input maxLength={MAX_NOTE} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} className={`${FIELD} min-w-48`} />
        </label>
        {withRef && (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-muted">เลขที่ใบเสร็จ</span>
              <input maxLength={MAX_RECEIPT_NO} value={d.receipt_no} onChange={(e) => setD({ ...d, receipt_no: e.target.value })} className={`${FIELD} w-36 tabular-nums`} />
            </label>
            {withReceipt && d.transfer_date && (
              <ThaiDatePicker label="วันที่ใบเสร็จ" value={d.receipt_date} onChange={(receipt_date) => setD({ ...d, receipt_date })} min={d.transfer_date} max={todayIso()} stepper={false} />
            )}
          </>
        )}
        <button type="submit" disabled={pending || !!missing} aria-describedby={missing || withReceipt ? `${id}-receipt` : undefined} className={primary}>
          {pending ? "กำลังบันทึก…" : submitText}
        </button>
        {(missing || withReceipt) && <ReceiptNote id={`${id}-receipt`} no={d.receipt_no} date={d.receipt_date} missing={missing} />}
      </div>
      {withRef && (
        <p className="text-muted">
          เลือกวันที่โอนก่อน ถ้ามีใบเสร็จแล้วให้กรอกเลขที่ใบเสร็จ แล้วเลือกวันที่ใบเสร็จซึ่งต้องไม่ก่อนวันที่โอน ถ้ายังไม่มีใบเสร็จ ให้เว้นเลขที่ไว้ รายการจะเป็น “{STATUS_LABEL.pending}”
        </p>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </form>
  );
}

const payload = (d: Draft) => ({ transfer_date: d.transfer_date, account_code: d.account_code.trim(), amount: Number(d.amount), note: d.note });

/** ฟอร์มเหตุผล + ปุ่มสีอันตราย (safe = ปุ่มหลัก เช่น นำกลับมา) ; onSubmit คืนข้อความ error หรือ null */
function ReasonForm({ label, submitText, safe, onSubmit }: { label: string; submitText: string; safe?: boolean; onSubmit: (reason: string) => Promise<string | null> }) {
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError(undefined);
        startTransition(async () => setError((await onSubmit(reason)) ?? undefined));
      }}
      className="flex flex-col gap-2 text-sm"
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-muted">{label}</span>
          <input required maxLength={MAX_NOTE} value={reason} onChange={(e) => setReason(e.target.value)} className={`${FIELD} min-w-56`} />
        </label>
        <button type="submit" disabled={pending || !reason.trim()} className={safe ? primary : `${btn} border-danger-line text-danger disabled:opacity-60`}>{pending ? "กำลังบันทึก…" : submitText}</button>
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
    </form>
  );
}

/** ยกเลิกการรับทุกแถวของใบเสร็จเดียวกันในชุดโอน ; จำนวนและยอดมาจาก server (ไม่ใช่แถวที่แสดงในตาราง) และ server ตรวจซ้ำว่ายังเท่าที่แสดง */
function UnreceiveBatch({ b, onDone }: { b: ReceiptBatch; onDone: (msg: string) => void }) {
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">ยกเลิกการรับทั้งชุด</h3>
      <Facts>
        <Fact label="ชุดโอน">{b.batch} {b.scheme === "LGO" ? "อปท." : b.scheme} <span className="text-muted">· โอน {formatThaiDate(b.transfer_date)}</span></Fact>
        <Fact label="ใบเสร็จ">{b.receipt_no ?? "ไม่มีเลขที่"} <span className="text-muted">· {formatThaiDate(b.receipt_date)}</span></Fact>
        <Fact label="รายการที่จะยกเลิกการรับ"><span className="font-semibold">{formatCount(b.n)}</span></Fact>
        <Fact label="ยอดรวม (บาท)"><span className="font-semibold">{formatBaht(b.amount)}</span></Fact>
      </Facts>
      <p className="text-sm text-muted">
        ทั้ง {formatCount(b.n)} รายการจะกลับเป็น “{STATUS_LABEL.pending}” แล้วลงรับใหม่ด้วยวันที่ที่ถูกต้องได้ ถ้างวดของวันที่ใบเสร็จปิดแล้ว ใช้ตัดหนี้รายตัวแล้วแม้รายการเดียว ยกเลิกแล้วเงินเหมาจ่ายไม่พอกับที่ใช้ตัดหนี้ไป หรือใบเสร็จของชุดนี้ส่งออกเข้า GL แล้ว จะยกเลิกทั้งชุดไม่ได้
      </p>
      <ReasonForm
        label="เหตุผลที่ยกเลิกการรับทั้งชุด"
        submitText={`ยกเลิกการรับทั้ง ${formatCount(b.n)} รายการ`}
        onSubmit={async (reason) => {
          const r = await send<ReceiptResult>("/api/fund/ar-transfer/receipt", { method: "POST", body: JSON.stringify({ action: "unreceive", ...b, reason }) });
          if (!r.ok) return r.error;
          onDone(`ยกเลิกการรับ ${formatCount(r.body.n)} รายการของชุด ${b.batch} แล้ว ลงรับใหม่ได้ที่รายการรอออกใบเสร็จ`);
          return null;
        }}
      />
    </section>
  );
}

/** รายการเงินโอนแบบย่อ ; reason = เหตุที่รับไม่ได้ */
const Lines = ({ rows }: { rows: (ReceiptLine & { reason?: string })[] }) => (
  <ul className="list-disc space-y-1 pl-5 break-words tabular-nums">
    {rows.map((r) => (
      <li key={r.id}>
        {[r.ref_doc_no, r.fund_name].filter(Boolean).join(" · ") || "ไม่มีเลขที่เอกสาร"} · {formatBaht(r.amount)} บาท
        {r.reason && <span className="block text-warning">{r.reason}</span>}
      </li>
    ))}
  </ul>
);

/** ชุดที่มีแถวยังรับไม่ได้ เช่น เงินที่ยังตัดสินบัญชีไม่ได้ หรือไม่พบ REP (ยังไม่ลงรับแถวใด): แถวที่รับไม่ได้ และแถวที่เหลือซึ่งต้องยืนยันก่อนรับ */
function LateRows({ late, pending, onReceive }: { late: LateReceipt; pending: boolean; onReceive: () => void }) {
  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4">
      <section className="flex flex-col gap-1">
        <h4 className="font-semibold">ยังรับไม่ได้ {formatCount(late.late.length)} รายการ</h4>
        <Lines rows={late.late} />
      </section>
      {late.rest && (
        <section className="flex flex-col gap-1">
          <h4 className="font-semibold">รายการที่เหลือ {formatCount(late.rest.n)} รายการ รวม {formatBaht(late.rest.amount)} บาท</h4>
          <Lines rows={late.rest.lines} />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" disabled={pending} onClick={onReceive} className={primary}>{pending ? "กำลังบันทึก…" : "รับเฉพาะรายการที่เหลือ"}</button>
            <span className="text-muted">ยอดที่รับจะน้อยกว่ายอดของชุดโอน ตรวจกับใบเสร็จก่อน</span>
          </div>
        </section>
      )}
    </div>
  );
}

/** เลขที่/วันที่ใบเสร็จ (ต้องเลือกวันที่เอง ไม่ก่อนวันที่โอน) แล้วลงรับ ; target = ชุดโอน { transfer_date, batch } หรือ { id } ; seen = จำนวนและยอดที่แสดง server เทียบก่อนลงรับ */
function ReceiptForm({ min, target, seen, onDone }: { min: string; target: Record<string, string>; seen: Seen; onDone: (msg: string) => void }) {
  const noteId = useId();
  const [no, setNo] = useState("");
  const [date, setDate] = useState("");
  const missing = receiptMissing(no, date);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [late, setLate] = useState<LateReceipt>();
  /** เปลี่ยนใบเสร็จแล้วผลตรวจเดิมใช้ไม่ได้ (บัญชีขึ้นกับปีงบของวันที่ใบเสร็จ) */
  const change = (apply: () => void) => {
    setLate(undefined);
    setError(undefined);
    apply();
  };
  /** rest = ผู้ใช้ยืนยันรับเฉพาะรายการที่เหลือ ; server คำนวณใหม่และต้องตรงกับที่แสดงทุกรายการ */
  const receive = (rest?: LateReceipt["rest"]) => {
    setError(undefined);
    startTransition(async () => {
      const rows = rest ? { ids: rest.lines.map((l) => l.id), n: rest.n, amount: rest.amount } : seen;
      const r = await send<ReceiptResult>("/api/fund/ar-transfer/receipt", { method: "POST", body: JSON.stringify({ action: "receive", ...target, ...rows, receipt_no: no, receipt_date: date }) });
      if (!r.ok) {
        setLate(r.late);
        return setError(r.error);
      }
      const left = rest && late ? ` ยังรอออกใบเสร็จ ${formatCount(late.late.length)} รายการที่ยังรับไม่ได้` : "";
      onDone(`ลงรับ ${formatCount(r.body.n)} รายการ ใบเสร็จ ${no.trim()} วันที่ ${formatThaiDate(date)} แล้ว${left}`);
    });
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        receive();
      }}
      className="flex flex-col gap-2 text-sm"
    >
      {/* ป้ายอยู่หน้าช่องแบบเดียวกับ ThaiDatePicker */}
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">
          <span className="text-muted">เลขที่ใบเสร็จ</span>
          <input required maxLength={MAX_RECEIPT_NO} value={no} onChange={(e) => change(() => setNo(e.target.value))} className={`${FIELD} w-40 tabular-nums`} />
        </label>
        <ThaiDatePicker label="วันที่ใบเสร็จ" value={date} onChange={(v) => change(() => setDate(v))} min={min} max={todayIso()} stepper={false} />
        <button type="submit" disabled={pending || !!missing} aria-describedby={noteId} className={primary}>{pending ? "กำลังบันทึก…" : "ลงรับ"}</button>
        <ReceiptNote id={noteId} no={no} date={date} missing={missing} />
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {late && <LateRows late={late} pending={pending || !!missing} onReceive={() => receive(late.rest)} />}
    </form>
  );
}

/** PATCH ยกเลิกหรือนำแถวกลับมา พร้อมเหตุผล */
const patchReason = <T,>(id: string, action: "cancel" | "restore", reason: string) =>
  send<T>("/api/fund/ar-transfer", { method: "PATCH", body: JSON.stringify({ id, action, reason }) });

/** ยอดที่เปลี่ยนตาม SMT ตอนนำกลับ ; "" = ไม่เปลี่ยน */
function restoredText({ old, now, edited }: RestoreResult) {
  if (old.smt_amount === now.smt_amount || now.smt_amount === null) return "";
  const smt = `ยอดใน SMT เปลี่ยนจาก ${old.smt_amount === null ? "–" : formatBaht(old.smt_amount)} เป็น ${formatBaht(now.smt_amount)} บาท`;
  const sign = old.smt_amount !== null && old.smt_amount < 0 !== now.smt_amount < 0 ? " เครื่องหมายยอดเปลี่ยน (รับเงิน/ถูกหักคืน)" : "";
  return edited
    ? ` ${smt}${sign} แต่ยังใช้ยอดที่การเงินแก้ไว้ ${formatBaht(now.amount)} บาท ตรวจและแก้ยอดให้ถูกต้องก่อนลงรับ`
    : ` ${smt}${sign} รายการใช้ยอดใหม่แล้ว ตรวจกับใบเสร็จก่อนลงรับ`;
}

/** เฉพาะแถวรอออกใบเสร็จ: พับไว้ท้าย modal ห่างจากฟอร์มลงรับ เพราะเคยถูกกดแทนการยกเลิกใบเสร็จ */
function ExcludeRow({ row, onDone }: { row: TransferRow; onDone: (msg: string) => void }) {
  return (
    <details className="border-t border-line pt-4 text-sm">
      <summary className={`w-fit cursor-pointer rounded font-semibold ${focusRing}`}>ไม่นำรายการนี้มาลงบัญชี</summary>
      <div className="mt-3 flex flex-col gap-3">
        <p>ถ้าเลขที่หรือวันที่ใบเสร็จผิด ไม่ต้องใช้ส่วนนี้ ให้ลงรับด้วยเลขที่และวันที่ที่ถูกต้อง</p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>เงิน {formatBaht(row.amount)} บาทจะไม่ลงบัญชีและใช้ตัดหนี้ไม่ได้ สถานะเปลี่ยนเป็น “{STATUS_LABEL.cancelled}”</li>
          {row.source === "smt" && <li>ระบบตรวจกับ SMT ก่อน ถ้ารายการนี้ยังอยู่ใน SMT แปลว่าเงินเข้าจริง ยกเลิกไม่ได้ ต้องลงรับ</li>}
          {row.source === "smt" && <li>ยอดของชุดโอน {row.batch} จะไม่ตรงกับ SMT</li>}
          {row.source === "smt" && <li>ถ้าเป็นเงินของงวด UC ผู้ป่วยในหรือ REP อปท. จะตัดหนี้และปิดส่วนต่างของทั้งงวดหรือทั้ง REP ไม่ได้ จนกว่าจะนำรายการแบบนี้กลับมาครบทุกรายการ</li>}
          {row.source === "smt" && <li>ดึงจาก SMT อีกครั้งจะไม่นำรายการนี้กลับมา</li>}
          <li>นำกลับมาภายหลังได้ โดยกรองสถานะ “{STATUS_LABEL.cancelled}” ในตารางแล้วเปิดรายการนี้</li>
        </ul>
        <ReasonForm
          label="เหตุผลที่ไม่นำรายการนี้มาลงบัญชี"
          submitText="ยืนยันไม่นำรายการนี้มาลงบัญชี"
          onSubmit={async (reason) => {
            const r = await patchReason(row.id, "cancel", reason);
            if (!r.ok) return r.error;
            onDone(`ไม่นำรายการมาลงบัญชีแล้ว นำกลับมาได้จากรายการที่สถานะ “${STATUS_LABEL.cancelled}”`);
            return null;
          }}
        />
      </div>
    </details>
  );
}

/** เฉพาะแถวที่ยกเลิก รวมแถวที่ใบเสร็จเดิมอยู่ในงวดปิด เพราะกลับมาเป็นรอออกใบเสร็จที่ยังไม่ลงบัญชี */
function RestoreRow({ row, onDone }: { row: TransferRow; onDone: (msg: string) => void }) {
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4 text-sm">
      <h3 className="font-semibold">นำกลับมาเป็น{STATUS_LABEL.pending}</h3>
      <ul className="list-disc space-y-1 pl-5 text-muted">
        <li>เงินจะยังไม่ลงบัญชีและใช้ตัดหนี้ไม่ได้จนกว่าจะลงรับใหม่</li>
        {row.receipt_date && (
          <li>
            ใบเสร็จเดิม {row.receipt_no ?? "ไม่มีเลขที่"} วันที่ {formatThaiDate(row.receipt_date)} จะเก็บไว้ในประวัติเท่านั้น ต้องลงรับใหม่แม้ใช้ใบเสร็จเดิม
          </li>
        )}
        {row.source === "smt" && <li>ระบบตรวจกับ SMT ก่อน (อาจรอถึง 20 วินาที) ถ้าไม่พบรายการเดิม มีรายการซ้ำ ยังไม่โอน หรือยอดเป็น 0 จะไม่นำกลับมา ถ้ายอดเปลี่ยน {row.edited ? "จะปรับเฉพาะยอดจาก SMT และคงยอดที่แก้ไว้" : "จะใช้ยอดใหม่จาก SMT"}</li>}
        {row.source === "smt" && !row.updated_by && <li>หลังนำกลับมาให้กดดึงจาก SMT ก่อนลงรับ เพื่อใช้บัญชีที่จับคู่ล่าสุด</li>}
        {row.source === "manual" && <li>รายการที่เพิ่มเองตรวจกับ SMT ไม่ได้ ให้ตรวจเอกสารก่อนว่าเงินนี้ยังไม่ได้ลงไว้ในรายการอื่น</li>}
        <li>ถ้าเคยเพิ่มรายการเองแทนรายการนี้ ให้เลือกไม่นำรายการที่เพิ่มแทนมาลงบัญชีก่อน ไม่อย่างนั้นยอดจะซ้ำ</li>
      </ul>
      <ReasonForm
        safe
        label="เหตุผลที่นำกลับมา"
        submitText={`นำกลับมาเป็น${STATUS_LABEL.pending}`}
        onSubmit={async (reason) => {
          const r = await patchReason<RestoreResult>(row.id, "restore", reason);
          if (!r.ok) return r.error;
          onDone(`นำรายการกลับมาแล้ว ต้องลงรับใหม่ที่รายการ${STATUS_LABEL.pending}${r.body.cleared ? " และล้างการยืนยันว่ารายการนี้ถูกแทนแล้ว" : ""}${restoredText(r.body)}`);
          return null;
        }}
      />
    </section>
  );
}

/** การยกเลิกที่นำกลับแล้วทุกครั้ง เก่าไปใหม่ */
function CancelHistory({ items }: { items: CancelRecord[] }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 text-sm">
      <h3 className="font-semibold">ประวัติการยกเลิกและนำกลับมา</h3>
      <ol className="list-decimal space-y-2 pl-5 break-words tabular-nums">
        {items.map((h) => (
          <li key={h.restored_at}>
            <p>ยกเลิกโดย {by(h.cancelled_by, h.cancelled_at)} <span className="text-muted">เหตุผล: {h.cancel_reason}</span></p>
            {h.receipt_date && (
              <p>ใบเสร็จตอนยกเลิก {h.receipt_no ?? "ไม่มีเลขที่"} วันที่ {formatThaiDate(h.receipt_date)} <span className="text-muted">ลงรับโดย {by(h.received_by, h.received_at)}</span></p>
            )}
            <p>นำกลับมาโดย {by(h.restored_by, h.restored_at)} <span className="text-muted">เหตุผล: {h.restore_reason}</span></p>
            {h.new_smt_amount != null && h.new_smt_amount !== h.smt_amount && (
              <p>ยอดใน SMT {h.smt_amount == null ? "–" : formatBaht(h.smt_amount)} → {formatBaht(h.new_smt_amount)} บาท</p>
            )}
            {h.amount != null && h.new_amount != null && h.new_amount !== h.amount && (
              <p>ยอดที่ใช้ {formatBaht(h.amount)} → {formatBaht(h.new_amount)} บาท</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** การยืนยันว่าถูกแทนที่ล้างหรือเปลี่ยนแล้ว เก่าไปใหม่ */
function ReplaceHistory({ items }: { items: ReplaceRecord[] }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 text-sm">
      <h3 className="font-semibold">ประวัติการยืนยันว่าถูกแทน</h3>
      <ol className="list-decimal space-y-2 pl-5 break-words tabular-nums">
        {items.map((h) => (
          <li key={`${h.replaced_at}|${h.cleared_at}`}>
            <p>ยืนยันว่าถูกแทนด้วยรายการ #{h.replacement_id} โดย {by(h.replaced_by, h.replaced_at)} <span className="text-muted">เหตุผล: {h.replace_reason}</span></p>
            <p>ล้างโดย {by(h.cleared_by, h.cleared_at)} <span className="text-muted">เหตุผล: {h.clear_reason}</span></p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** active ดูแถวสุดท้ายของสาย ไม่ใช่แถวที่มาแทนโดยตรง ซึ่งอาจถูกแทนต่อไปอีก */
function ReplacementInfo({ r }: { r: Replacement }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 text-sm tabular-nums">
      <h3 className="font-semibold">ยืนยันว่าถูกแทนแล้ว</h3>
      <p>รายการที่มาแทน #{r.id} ชุด {r.batch} โอน {formatThaiDate(r.transfer_date)} ยอด {formatBaht(r.amount)} บาท</p>
      <p>ยืนยันโดย {by(r.replaced_by, r.replaced_at)} <span className="text-muted">เหตุผล: {r.replace_reason}</span></p>
      <p className={r.active ? "text-muted" : "text-warning"}>
        {r.active
          ? "การตัดหนี้ไม่นับรายการนี้ เพราะรายการที่มาแทน หรือรายการล่าสุดที่แทนต่อกันมา ยังใช้อยู่"
          : "การตัดหนี้กลับมานับรายการนี้ เพราะรายการล่าสุดที่มาแทนถูกเลือกไม่นำมาลงบัญชี"}
      </p>
    </section>
  );
}

const replaceUrl = "/api/fund/ar-transfer/replace";
/** ฟอร์มของ admin: เลือกรายการที่มาแทน + เหตุผล แล้วเทียบยอดก่อนยืนยันอีกครั้ง ; server ตรวจกับ SMT สด */
function ReplaceForm({ row, onDone }: { row: TransferRow; onDone: (msg: string) => void }) {
  const { data, error: loadError, retry } = useJson<ReplaceCandidate[]>(`${replaceUrl}?${new URLSearchParams({ id: row.id })}`);
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  if (loadError) return <Notice title={`โหลดรายการที่อาจมาแทนไม่สำเร็จ: ${loadError}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  if (!data) return <Skeleton rows={2} />;
  if (!data.length) return <p className="text-muted">ไม่พบรายการที่ใช้แทนได้ ให้ดึงจาก SMT ก่อน ถ้ายังไม่พบ ให้หัวหน้าการเงินและทีมพัฒนาตรวจ ห้ามเพิ่มรายการเองแทน</p>;
  const chosen = data.find((c) => c.id === pick);
  const oldAmount = row.smt_amount ?? row.amount;
  const diff = chosen ? Math.round((chosen.amount - oldAmount) * 100) / 100 : 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!chosen) return;
    setError(undefined);
    if (!confirming) return setConfirming(true);
    startTransition(async () => {
      const r = await send(replaceUrl, { method: "POST", body: JSON.stringify({ id: row.id, replacement_id: chosen.id, reason, old_amount: oldAmount, new_amount: chosen.amount }) });
      if (r.ok) return onDone(`ยืนยันแล้วว่ารายการนี้ถูกแทนด้วยรายการ #${chosen.id}`);
      setConfirming(false);
      setError(r.error);
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <fieldset disabled={confirming} className="flex flex-col gap-2">
        <legend className="mb-1 text-muted">รายการที่มาแทน</legend>
        {data.map((c) => (
          <label key={c.id} className="flex items-start gap-2 tabular-nums">
            <input type="radio" name="replacement" required checked={pick === c.id} onChange={() => setPick(c.id)} className={`mt-0.5 size-4 accent-accent ${focusRing}`} />
            <span>
              #{c.id} ชุด {c.batch} โอน {formatThaiDate(c.transfer_date)} · <span className="font-semibold">{formatBaht(c.amount)}</span> บาท
              <span className="block text-muted">{c.receipt_date ? `ใบเสร็จ ${c.receipt_no ?? "ไม่มีเลขที่"} วันที่ ${formatThaiDate(c.receipt_date)}` : STATUS_LABEL.pending}</span>
            </span>
          </label>
        ))}
        <label className="mt-1 flex flex-col gap-1">
          <span className="text-muted">เหตุผลที่ยืนยัน</span>
          <input required maxLength={MAX_NOTE} value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} />
        </label>
      </fieldset>
      {confirming && chosen && (
        <div role="alert" className="flex flex-col gap-2">
          <Facts>
            <Fact label="ยอดเดิมจาก SMT (บาท)">{formatBaht(oldAmount)}</Fact>
            <Fact label={`ยอดของรายการ #${chosen.id} (บาท)`}>{formatBaht(chosen.amount)}</Fact>
            <Fact label="ผลต่าง (บาท)"><span className={diff ? "font-semibold text-danger" : undefined}>{formatBaht(diff)}</span></Fact>
          </Facts>
          {diff !== 0 && <p className="text-danger">ยอดไม่เท่ากัน ตรวจเอกสารการโอนก่อนว่าเป็นเงินก้อนเดียวกัน</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        {confirming && <button type="button" disabled={pending} onClick={() => setConfirming(false)} className={btn}>กลับไปแก้</button>}
        <button type="submit" disabled={pending || !chosen || !reason.trim()} className={primary}>
          {pending ? "กำลังตรวจกับ SMT…" : confirming ? `ยืนยันว่าถูกแทนด้วยรายการ #${pick}` : "ตรวจยอดก่อนยืนยัน"}
        </button>
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
    </form>
  );
}

/** เฉพาะ admin (server ตรวจสิทธิซ้ำ) ; พับไว้เพราะใช้เฉพาะเมื่อคีย์เดิมหายจาก SMT */
function ReplaceAdmin({ row, onDone }: { row: TransferRow; onDone: (msg: string) => void }) {
  const [open, setOpen] = useState(false);
  const r = row.replacement;
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="border-t border-line pt-4 text-sm">
      <summary className={`w-fit cursor-pointer rounded font-semibold ${focusRing}`}>{r ? "เปลี่ยนหรือยกเลิกการยืนยัน" : "ยืนยันว่ารายการนี้ถูกแทน"}</summary>
      {open && (
        <div className="mt-3 flex flex-col gap-4">
          <ul className="list-disc space-y-1 pl-5 text-muted">
            <li>ใช้เมื่อรายการเดิมหายจาก SMT และมีรายการใหม่มาแทน ถ้ายังมีใน SMT ให้นำรายการกลับมา ถ้าไม่ลงบัญชีด้วยเหตุอื่น ให้ตรวจกับการเงิน</li>
            <li>รายการที่มาแทนต้องมีแหล่งเงิน เลขที่เอกสาร และกองทุนเดียวกัน ต้องมีใน SMT เพียงรายการเดียว โอนแล้ว ยอดตรงกับ SMT และยังไม่แทนรายการอื่น</li>
            <li>รายการที่มาแทนต้องถูกนำเข้าหลังครั้งสุดท้ายที่ระบบพบรายการเดิม ถ้า SMT เคยแสดงทั้งสองรายการพร้อมกัน ระบบจะไม่ให้ยืนยัน ให้หัวหน้าการเงินและทีมพัฒนาตรวจ</li>
            <li>ระบบจะตรวจกับ SMT ก่อนบันทึก (อาจรอถึง 20 วินาที) ถ้าดึงไม่ได้หรือข้อมูลไม่ครบ จะยืนยันไม่ได้</li>
            <li>ถ้าพบรายการเดิมใน SMT อีก ระบบจะล้างการยืนยัน และการตัดหนี้จะกลับมานับรายการนี้</li>
          </ul>
          <ReplaceForm row={row} onDone={onDone} />
          {r && (
            <div className="border-t border-line pt-4">
              <ReasonForm
                label="เหตุผลที่ยกเลิกการยืนยัน"
                submitText="ยกเลิกการยืนยัน"
                onSubmit={async (reason) => {
                  const res = await send(replaceUrl, { method: "DELETE", body: JSON.stringify({ id: row.id, replacement_id: r.id, reason }) });
                  if (!res.ok) return res.error;
                  onDone("ยกเลิกการยืนยันแล้ว การตัดหนี้กลับมานับรายการนี้");
                  return null;
                }}
              />
            </div>
          )}
        </div>
      )}
    </details>
  );
}

/** การยกเลิกการรับทุกครั้ง เก่าไปใหม่ */
function UnreceiveHistory({ items }: { items: UnreceiveRecord[] }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 text-sm">
      <h3 className="font-semibold">ประวัติการยกเลิกการรับ</h3>
      <ol className="list-decimal space-y-2 pl-5 break-words tabular-nums">
        {items.map((h) => (
          <li key={h.unreceived_at}>
            {h.receipt_date ? (
              <p>ใบเสร็จ {h.receipt_no ?? "ไม่มีเลขที่"} วันที่ {formatThaiDate(h.receipt_date)} <span className="text-muted">ลงรับโดย {by(h.received_by ?? null, h.received_at ?? null)}</span></p>
            ) : (
              <p className="text-muted">ไม่มีข้อมูลใบเสร็จ เพราะยกเลิกก่อนระบบเริ่มเก็บประวัติ</p>
            )}
            <p>ยกเลิกการรับโดย {by(h.unreceived_by, h.unreceived_at)} <span className="text-muted">เหตุผล: {h.unreceive_reason}</span></p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** onStale = แถวเปลี่ยนหลังเปิดฟอร์มแก้: แสดงเหตุและโหลดค่าใหม่ (ปิด modal) */
function Detail({ row, accounts, closedThrough, admin, onDone, onStale }: {
  row: TransferRow; accounts: AccountOption[]; closedThrough: string | null; admin: boolean; onDone: (msg: string) => void; onStale: (error: string) => void;
}) {
  // แถวรอออกใบเสร็จยังไม่ลงบัญชี แก้ได้เสมอ ; แถวที่รับแล้วดูงวดของวันที่ใบเสร็จ (server ตรวจซ้ำรวมการใช้ตัดหนี้เหมาจ่าย)
  const locked = !!row.receipt_date && closedIn(row.receipt_date, closedThrough);
  return (
    <div className="flex flex-col gap-5">
      <Facts>
        <Fact label="จำนวนเงิน (บาท)"><span className="font-semibold"><Amount row={row} /></span></Fact>
        <Fact label="ยอดจาก SMT (บาท)"><Money value={row.smt_amount} /></Fact>
        <Fact label="บัญชี (เครดิต)"><Account code={row.account_code} name={row.account_name} stm={row.stm} refNo={row.ref_doc_no} appeal={row.status === "pending" && appealOnReceipt(row.ref_doc_no, row.amount)} /></Fact>
        <Fact label="กองทุน">{row.fund_name}</Fact>
        <Fact label="งบปี">{row.budget_year}</Fact>
        <Fact label="ที่มา">{SOURCE_LABEL[row.source]}</Fact>
        <Fact label="สถานะ"><Status status={row.status} /></Fact>
        <Fact label="ชุดโอน">{row.batch}</Fact>
        <Fact label="เลขที่ใบเสร็จ">{row.receipt_no}</Fact>
        <Fact label="วันที่ใบเสร็จ">{row.receipt_date && formatThaiDate(row.receipt_date)}</Fact>
        <Fact label="ลงรับโดย">{by(row.received_by, row.received_at)}</Fact>
        {/* มีประวัติแล้ว ครั้งล่าสุดอยู่ในประวัติ */}
        {row.unreceived_by && !row.unreceive_history.length && <Fact label="ยกเลิกการรับล่าสุดโดย">{by(row.unreceived_by, row.unreceived_at)}</Fact>}
        {row.unreceived_by && !row.unreceive_history.length && <Fact label="เหตุผลที่ยกเลิกการรับ">{row.unreceive_reason}</Fact>}
        <Fact label="หมายเหตุ">{row.note}</Fact>
        <Fact label={row.source === "smt" ? "นำเข้าโดย" : "เพิ่มโดย"}>{by(row.created_by, row.created_at)}</Fact>
        <Fact label="แก้ล่าสุดโดย">{by(row.updated_by, row.updated_at)}</Fact>
        {row.status === "cancelled" && <Fact label="ยกเลิกรายการโดย">{by(row.cancelled_by, row.cancelled_at)}</Fact>}
        {row.status === "cancelled" && <Fact label="เหตุผลที่ยกเลิกรายการ">{row.cancel_reason}</Fact>}
      </Facts>
      {row.unreceive_history.length > 0 && <UnreceiveHistory items={row.unreceive_history} />}
      {row.cancel_history.length > 0 && <CancelHistory items={row.cancel_history} />}
      {row.replacement && <ReplacementInfo r={row.replacement} />}
      {row.replace_history.length > 0 && <ReplaceHistory items={row.replace_history} />}
      {row.status === "cancelled" ? (
        <>
          <RestoreRow row={row} onDone={onDone} />
          {admin && row.source === "smt" && <ReplaceAdmin row={row} onDone={onDone} />}
        </>
      ) : locked ? (
        <p className="text-sm text-muted">ตอนโหลดหน้านี้ งวดของวันที่ใบเสร็จปิดแล้ว จึงแก้หรือยกเลิกการรับไม่ได้ ถ้าเพิ่งเปิดงวดให้โหลดหน้าใหม่</p>
      ) : (
        <>
          {row.status === "pending" ? (
            <section className="flex flex-col gap-2 border-t border-line pt-4">
              <h3 className="text-sm font-semibold">ลงรับรายการนี้</h3>
              <ReceiptForm min={row.transfer_date} target={{ id: row.id }} seen={{ n: 1, amount: row.amount }} onDone={onDone} />
            </section>
          ) : (
            <section className="flex flex-col gap-2 border-t border-line pt-4">
              <h3 className="text-sm font-semibold">ยกเลิกการรับรายการนี้</h3>
              <ReasonForm
                label="เหตุผลที่ยกเลิกการรับ"
                submitText="ยกเลิกการรับรายการนี้"
                onSubmit={async (reason) => {
                  const r = await send("/api/fund/ar-transfer/receipt", { method: "POST", body: JSON.stringify({ action: "unreceive", id: row.id, reason }) });
                  if (!r.ok) return r.error;
                  onDone("ยกเลิกการรับแล้ว รายการกลับเป็นรอออกใบเสร็จ");
                  return null;
                }}
              />
            </section>
          )}
          {/* ใบเสร็จที่มีรายการเดียวใช้ฟอร์มยกเลิกการรับรายการนี้ */}
          {row.receipt_batch && row.receipt_batch.n > 1 && <UnreceiveBatch b={row.receipt_batch} onDone={onDone} />}
          <section className="flex flex-col gap-2 border-t border-line pt-4">
            <h3 className="text-sm font-semibold">แก้รายการ</h3>
            <TransferForm
              id={`transfer-${row.id}`}
              initial={{ transfer_date: row.transfer_date, ref_doc_no: "", account_code: row.account_code, amount: String(row.amount), note: row.note ?? "", receipt_no: "", receipt_date: "" }}
              accounts={accounts}
              withRef={false}
              submitText="บันทึกการแก้ไข"
              onSubmit={async (d) => {
                const original: EditOriginal = { transfer_date: row.transfer_date, account_code: row.account_code, amount: row.amount, note: row.note, receipt_no: row.receipt_no, receipt_date: row.receipt_date };
                const r = await send("/api/fund/ar-transfer", { method: "PATCH", body: JSON.stringify({ id: row.id, action: "edit", ...payload(d), original }) });
                if (r.ok) onDone("บันทึกการแก้ไขแล้ว");
                else if (r.stale) onStale(r.error);
                else return r.error;
                return null;
              }}
            />
            {row.source === "smt" && <p className="text-xs text-muted">ถ้าแก้ยอด บัญชี หรือวันที่โอน การดึงจาก SMT จะไม่ทับรายการนี้ และการลงรับจะใช้บัญชีที่แก้ไว้ ถ้าแก้แค่หมายเหตุ ระบบยังใช้ยอดและบัญชีล่าสุด{row.status === "received" && " ถ้าใบเสร็จของชุดนี้ส่งออกเข้า GL แล้ว จะแก้ได้แค่หมายเหตุ"}</p>}
          </section>
          {row.status === "pending" && <ExcludeRow row={row} onDone={onDone} />}
        </>
      )}
    </div>
  );
}

/* ---------- ยอดรับต่อบัญชีต่อเดือน ---------- */

/** current = ปีงบปัจจุบัน: แสดงคอลัมน์รอออกใบเสร็จ (ยอด ณ วันนี้ทุกปีงบ ไม่ผูกกับปีงบที่เลือก จึงไม่แสดงในปีงบก่อน) */
function SummaryTable({ data, current }: { data: ArTransferSummary; current: boolean }) {
  const byCode = new Map(data.accounts.map((a) => [a.code, a]));
  const monthTotal = (m: string) => Math.round(data.summary.reduce((s, r) => s + (r.months[m] ?? 0) * 100, 0)) / 100;
  const grand = Math.round(data.summary.reduce((s, r) => s + r.total * 100, 0)) / 100;
  const pendingGrand = Math.round(data.summary.reduce((s, r) => s + r.pending * 100, 0)) / 100;
  // 12 เดือน + รวม ต้องพอดีกรอบที่จอ 1920 (ปีงบ 2569 ล้น 88px ด้วย px-3) จึงลด padding ของคอลัมน์เดือน
  const MTH = "px-1.5 py-2.5 font-medium", MTD = "px-1.5 py-1.5";
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">ยอดรับต่อบัญชีต่อเดือน ปีงบ {data.fy} (บาท)</caption>
        <thead className="bg-surface text-left text-grid-head text-muted">
          <tr>
            <th scope="col" className={TH}>บัญชี</th>
            {data.months.map((m) => (
              <th key={m} scope="col" className={`${MTH} text-right whitespace-nowrap`}>{monthLabel(m)}</th>
            ))}
            <th scope="col" className={`${TH} text-right whitespace-nowrap`}>รวม (บาท)</th>
            {current && <th scope="col" className={`${TH} text-right`}>รอออกใบเสร็จ ณ วันนี้ (บาท)</th>}
          </tr>
        </thead>
        <tbody>
          {data.summary.map((r) => (
            <tr key={r.account_code} className="border-t border-line">
              <th scope="row" className={`${TD} text-left font-normal`}><Account code={r.account_code} name={byCode.get(r.account_code)?.name} stm={byCode.get(r.account_code)?.stm} /></th>
              {data.months.map((m) => (
                <td key={m} className={`${MTD} ${num}`}><Money value={r.months[m]} /></td>
              ))}
              <td className={`${TD} ${num} font-semibold`}>{formatBaht(r.total)}</td>
              {current && <td className={`${TD} ${num} ${r.pending ? "text-warning" : ""}`}>{r.pending ? formatBaht(r.pending) : dash}</td>}
            </tr>
          ))}
          {data.summary.length > 1 && (
            <tr className="border-t border-line bg-surface-sunken font-semibold">
              <th scope="row" className={`${TD} text-left`}>รวม</th>
              {data.months.map((m) => (
                <td key={m} className={`${MTD} ${num}`}>{data.summary.some((r) => m in r.months) ? formatBaht(monthTotal(m)) : dash}</td>
              ))}
              <td className={`${TD} ${num}`}>{formatBaht(grand)}</td>
              {current && <td className={`${TD} ${num}`}>{pendingGrand ? formatBaht(pendingGrand) : dash}</td>}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- รอออกใบเสร็จ ---------- */

const batchName = (b: PendingBatch) => (b.batch ? `ชุด ${b.batch}` : "รายการเพิ่มเอง");

/** ชุดโอนที่ยังไม่ลงรับ (ทุกปีงบ) ; กดแถวเปิด modal รายการในชุด + ฟอร์มใบเสร็จ */
function PendingReceipts({ data, onDone }: { data: ArTransferSummary; onDone: (msg: string) => void }) {
  const [openKey, setOpenKey] = useState<string>();
  const open = data.pending.find((b) => b.key === openKey);
  const total = Math.round(data.pending.reduce((s, b) => s + b.amount * 100, 0)) / 100;
  const byCode = new Map(data.accounts.map((a) => [a.code, a]));
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-title">
        รอออกใบเสร็จ
        {data.pending.length > 0 && (
          <span className="ml-2 text-sm font-normal text-warning tabular-nums">
            {formatCount(data.pending.length)} ชุด · {formatBaht(total)} บาท
          </span>
        )}
      </h2>
      {data.pending.length === 0 ? (
        <p className="text-sm text-muted">ลงรับครบทุกชุดแล้ว</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">ชุดโอนที่รอออกใบเสร็จ (บาท)</caption>
            <thead className="bg-surface text-left text-grid-head text-muted">
              <tr>
                <th scope="col" className={TH}>วันที่โอน</th>
                <th scope="col" className={TH}>ชุดโอน</th>
                <th scope="col" className={`${TH} text-right`}>รายการ</th>
                <th scope="col" className={TH}>เลขที่เอกสาร</th>
                <th scope="col" className={`${TH} text-right whitespace-nowrap`}>ยอดสุทธิของชุด (บาท)</th>
                <th scope="col" className={TH}><span className="sr-only">ลงรับ</span></th>
              </tr>
            </thead>
            <tbody>
              {data.pending.map((b) => (
                <tr key={b.key} className="border-t border-line align-middle">
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>{formatThaiDate(b.transfer_date)}</td>
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>
                    {b.batch ?? <span className="text-muted">เพิ่มเอง</span>}
                    {b.batch_receipt_no && <span className="block text-grid-sub text-warning">รับแล้วบางรายการ · {b.batch_receipt_no}</span>}
                  </td>
                  <td className={`${TD} ${num}`}>{formatCount(b.n)}</td>
                  <td className={TD}>
                    {b.lines[0].ref_doc_no || b.lines[0].fund_name || dash}
                    {b.n > 1 && <span className="text-muted"> และอีก {formatCount(b.n - 1)} รายการ</span>}
                  </td>
                  <td className={`${TD} ${num} font-semibold`}>{formatBaht(b.amount)}</td>
                  <td className={`${TD} text-right`}>
                    <button type="button" className={btn} onClick={() => setOpenKey(b.key)} aria-label={`ลงรับ${batchName(b)} วันที่โอน ${formatThaiDate(b.transfer_date)}`}>
                      ลงรับ
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DetailModal
        open={!!open}
        onClose={() => setOpenKey(undefined)}
        size="medium"
        title={open && <>{batchName(open)} <span className="font-normal text-muted">โอน {formatThaiDate(open.transfer_date)}</span></>}
      >
        {open && (
          <div className="flex flex-col gap-5">
            <Facts>
              <Fact label="ยอดสุทธิของชุด (บาท)"><span className="font-semibold">{formatBaht(open.amount)}</span></Fact>
              <Fact label="จำนวนรายการ">{formatCount(open.n)}</Fact>
              {open.batch_receipt_no && <Fact label="ลงรับไปแล้วบางรายการ"><span className="text-warning">ใบเสร็จ {open.batch_receipt_no}</span></Fact>}
            </Facts>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full border-collapse text-sm">
                <caption className="sr-only">รายการในชุด (บาท)</caption>
                <thead className="bg-surface text-left text-grid-head text-muted">
                  <tr>
                    <th scope="col" className={TH}>เลขที่เอกสาร</th>
                    <th scope="col" className={TH}>กองทุน</th>
                    <th scope="col" className={TH}>บัญชี (เครดิต)</th>
                    <th scope="col" className={`${TH} text-right whitespace-nowrap`}>จำนวนเงิน (บาท)</th>
                  </tr>
                </thead>
                <tbody>
                  {open.lines.map((l) => (
                    <tr key={l.id} className="border-t border-line align-top">
                      <td className={TD}>{l.ref_doc_no || dash}</td>
                      <td className={TD}>{l.fund_name || dash}</td>
                      <td className={TD}><Account code={l.account_code} name={byCode.get(l.account_code)?.name} stm={byCode.get(l.account_code)?.stm} refNo={l.ref_doc_no} appeal={appealOnReceipt(l.ref_doc_no, l.amount)} /></td>
                      <td className={`${TD} ${num}`}>{formatBaht(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <section className="flex flex-col gap-2 border-t border-line pt-4">
              <h3 className="text-sm font-semibold">ใบเสร็จ</h3>
              <ReceiptForm
                key={open.key}
                min={open.transfer_date}
                target={open.batch ? { transfer_date: open.transfer_date, batch: open.batch } : { id: open.lines[0].id }}
                seen={{ n: open.n, amount: open.amount }}
                onDone={(msg) => {
                  setOpenKey(undefined);
                  onDone(msg);
                }}
              />
            </section>
          </div>
        )}
      </DetailModal>
    </section>
  );
}

/* ---------- กองทุนใน SMT ---------- */

const SIDE_LABEL = { OP: "ผู้ป่วยนอก (OP)", IP: "ผู้ป่วยใน (IP)" } as const;
/** แถว OP/IP ที่ยังไม่ตั้งบัญชีหรือไม่ใช้ = ใช้ตามแถว ALL (findMapping ใน transfer.ts) */
const inherits = (f: FundMapRow) => f.side !== "ALL" && !f.account_code && !f.ignore;

/** บัญชีที่ใช้ของแถว mapping */
function UsedAccount({ f, accounts }: { f: FundMapRow; accounts: AccountOption[] }) {
  if (f.ignore) return <span className="text-muted">ไม่ใช้</span>;
  const acc = accounts.find((a) => a.code === f.account_code);
  if (f.account_code) return <Account code={f.account_code} name={acc?.name} stm={acc?.stm} />;
  return inherits(f) ? <span className="text-muted">ใช้ตามบัญชีของกองทุน</span> : <span className="text-warning">ยังไม่จับคู่</span>;
}

/** ฟอร์มจับคู่บัญชีของแถว mapping หนึ่งแถว ; แถว OP/IP ที่ยังไม่มีในฐาน API สร้างจากแถว ALL ตอนบันทึก */
function MapEditor({ f, accounts, onCancel, onSaved }: { f: FundMapRow; accounts: AccountOption[]; onCancel: () => void; onSaved: () => void }) {
  const all = f.side === "ALL";
  const [code, setCode] = useState(f.account_code ?? (all ? f.fund_key.split("|")[1] || null : null) ?? "");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const save = (account_code: string | null, ignore: boolean) => {
    setError(undefined);
    startTransition(async () => {
      const r = await send("/api/fund/ar-transfer/fund-map", { method: "POST", body: JSON.stringify({ fund_key: f.fund_key, side: f.side, account_code, ignore }) });
      if (!r.ok) return setError(r.error);
      onSaved();
    });
  };
  const bad = code !== "" && !ACCOUNT_RE.test(code.trim());
  const pickerId = `fund-${f.side}-${f.fund_key.replace(/[^0-9A-Za-z]/g, "-")}`;
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!bad && code.trim()) save(code.trim(), false);
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <AccountPicker id={pickerId} accounts={accounts} value={code} invalid={bad} onChange={setCode} />
        <button type="submit" disabled={pending || bad || !code.trim()} className={primary}>บันทึก</button>
        <button type="button" disabled={pending} onClick={() => save(null, true)} className={btn}>{all ? "ไม่ใช้กองทุนนี้" : `ไม่ใช้ฝั่ง ${f.side}`}</button>
        {!all && !inherits(f) && <button type="button" disabled={pending} onClick={() => save(null, false)} className={btn}>ใช้ตามบัญชีของกองทุน</button>}
        <button type="button" disabled={pending} onClick={onCancel} className={btn}>ยกเลิก</button>
      </form>
      {error && <p role="alert" className="mt-1 text-danger">{error}</p>}
    </>
  );
}

/** ปุ่มจับคู่ฝั่ง OP/IP ที่มีรายการใน SMT แต่ยังไม่มีแถว mapping (นำเข้าสร้างแถวฝั่งเฉพาะกองทุนที่มีทั้ง OP และ IP) */
function SideMap({ f, accounts, onSaved }: { f: FundMapRow; accounts: AccountOption[]; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  if (!editing)
    return (
      <button type="button" onClick={() => setEditing(true)} className={btn} aria-label={`จับคู่บัญชีของ ${f.fund_name || f.fund_key} ฝั่ง ${f.side}`}>
        จับคู่ {f.side}
      </button>
    );
  return (
    <div className="flex w-full flex-col gap-1.5">
      <span className="text-sm font-medium">บัญชีที่ใช้ {SIDE_LABEL[f.side as "OP" | "IP"]}</span>
      <MapEditor f={f} accounts={accounts} onCancel={() => setEditing(false)} onSaved={onSaved} />
    </div>
  );
}

/** รายการโอนจริงจาก SMT ของกองทุนในปีงบ (โหลดตอนเปิด modal) ; group = แถว ALL + แถว OP/IP ของกองทุน */
function FundDetailBody({ group, fy, accounts, admin, onSaved }: { group: FundMapRow[]; fy: number; accounts: AccountOption[]; admin: boolean; onSaved: () => void }) {
  const f = group[0];
  const r = useJson<FundDetailResult>(`/api/fund/ar-transfer/fund-detail?${new URLSearchParams({ fy: String(fy), fund_key: f.fund_key })}`);
  if (r.error) return <Notice title={r.error} action={<button type="button" className={btn} onClick={r.retry}>ลองอีกครั้ง</button>} />;
  if (!r.data) return <Skeleton rows={6} />;
  const d = r.data;
  const prior = d.lines.some((l) => l.prior_year && l.paid);
  const split = d.sides.length > 0;
  // ฝั่งที่มีรายการแต่ยังไม่มีแถว mapping = ใช้ตามแถว ALL (findMapping)
  const unsplit = d.sides.flatMap((s) => (s.side && !group.some((g) => g.side === s.side) ? [{ ...f, side: s.side, account_code: null, ignore: false }] : []));
  return (
    <div className="flex flex-col gap-5">
      <Facts>
        <Fact label="โอนแล้ว (รายการ)">{formatCount(d.n)}</Fact>
        <Fact label="ยอดโอนสุทธิ (บาท)"><span className="font-semibold">{formatBaht(d.total)}</span></Fact>
        {d.sides.map((s) => (
          <Fact key={s.side ?? "none"} label={`${s.side ? SIDE_LABEL[s.side] : "ไม่ระบุ OP/IP"} (บาท)`}>
            {formatBaht(s.total)} <span className="text-muted">· {formatCount(s.n)} รายการ</span>
          </Fact>
        ))}
        {d.years.map((y) => (
          <Fact key={y.budget_year ?? "none"} label={`งบปี ${y.budget_year ?? "ไม่ระบุ"} (บาท)`}>
            {formatBaht(y.total)} <span className="text-muted">· {formatCount(y.n)} รายการ</span>
          </Fact>
        ))}
        {d.pending > 0 && (
          <Fact label="รอโอน ไม่นับในยอด (บาท)">
            {formatBaht(d.pending_total)} <span className="text-muted">· {formatCount(d.pending)} รายการ</span>
          </Fact>
        )}
        <Fact label="บัญชีที่ SMT ระบุ"><Account code={f.fund_key.split("|")[1] || null} name={f.smt_account_name} /></Fact>
        {[...group, ...unsplit].map((g) => (
          <Fact key={g.side} label={g.side === "ALL" ? "บัญชีที่ใช้ (เครดิต)" : `บัญชีที่ใช้ ${g.side}`}>
            <UsedAccount f={g} accounts={accounts} />
          </Fact>
        ))}
      </Facts>
      {admin && unsplit.length > 0 && (
        <div className="flex flex-wrap items-start gap-2">
          {unsplit.map((g) => <SideMap key={g.side} f={g} accounts={accounts} onSaved={onSaved} />)}
        </div>
      )}
      {prior && <p className="text-sm text-muted">รายการที่มีป้าย “ปีก่อน” ลงบัญชี {PRIOR_YEAR_ACCOUNT.code} เมื่อนำเข้า ไม่ใช่บัญชีที่จับคู่</p>}
      {d.lines.length === 0 ? (
        <Notice title={`ไม่มีรายการโอนของกองทุนนี้ในปีงบ ${d.fy}`} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">รายการโอนจาก SMT ปีงบ {d.fy} (บาท)</caption>
            <thead className="bg-surface text-left text-grid-head text-muted">
              <tr>
                <th scope="col" className={TH}>วันที่โอน</th>
                <th scope="col" className={TH}>เลขที่เอกสาร</th>
                {split && <th scope="col" className={TH}>OP/IP</th>}
                <th scope="col" className={TH}>งบปี</th>
                <th scope="col" className={TH}>กองทุนย่อย</th>
                <th scope="col" className={`${TH} text-right whitespace-nowrap`}>ยอดก่อนหัก (บาท)</th>
                <th scope="col" className={`${TH} text-right whitespace-nowrap`}>ชะลอ/หักหนี้ (บาท)</th>
                <th scope="col" className={`${TH} text-right whitespace-nowrap`}>ยอดโอนสุทธิ (บาท)</th>
                <th scope="col" className={TH}>สถานะ</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={`${l.date}|${l.batch_no}|${l.ref_doc_no}|${l.mou_grp_code}`} className={`border-t border-line align-top ${l.paid ? "" : "text-muted"}`}>
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>{formatThaiDate(l.date)}</td>
                  <td className={TD}>
                    {l.ref_doc_no || dash}
                    <span className="block text-grid-sub whitespace-nowrap text-subtle tabular-nums">batch {l.batch_no}{l.count ? ` · ${formatCount(l.count)} รายการย่อย` : ""}</span>
                  </td>
                  {split && <td className={`${TD} whitespace-nowrap`}>{l.side ?? dash}</td>}
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>
                    {l.budget_year ?? dash}
                    {l.prior_year && (
                      <span title={`ลงบัญชี ${PRIOR_YEAR_ACCOUNT.code} เมื่อนำเข้า`} className="ml-1.5 rounded border border-warning-line bg-warning-soft px-1 text-xs text-warning">ปีก่อน</span>
                    )}
                    <span className="block text-grid-sub text-subtle">{l.mou_grp_code}</span>
                  </td>
                  <td className={TD}>
                    {l.fund || dash}
                    {l.group && <span className="block text-grid-sub text-subtle">{l.group}</span>}
                  </td>
                  <td className={`${TD} ${num}`}>{formatBaht(l.amount)}</td>
                  <td className={`${TD} ${num}`} title={`ชะลอจ่าย ${formatBaht(l.wait)} · หักหนี้ ${formatBaht(l.debt)}`}>{formatBaht(l.wait + l.debt)}</td>
                  <td className={`${TD} ${num} font-semibold`}>{formatBaht(l.total)}</td>
                  <td className={`${TD} whitespace-nowrap`}>{l.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** แถวของ mapping หนึ่งแถว ; group = แถว ALL + OP/IP ของกองทุน (แถว ALL เปิด modal ได้ แถว OP/IP เป็นแถวย่อย) */
function FundRow({ f, group, fy, accounts, admin, onSaved }: { f: FundMapRow; group: FundMapRow[]; fy: number; accounts: AccountOption[]; admin: boolean; onSaved: () => void }) {
  const smtCode = f.fund_key.split("|")[1] || null;
  const all = f.side === "ALL";
  const split = group.length > 1;
  const name = f.fund_name || f.fund_key;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const target = all ? name : `${name} ${f.side}`;
  return (
    <tr className={`align-top ${all ? "border-t border-line" : "border-t border-dashed border-line"}`}>
      <td className={TD}>
        {all ? (
          <>
            <button type="button" onClick={() => setOpen(true)} className={`rounded text-left font-medium text-accent-text hover:underline ${focusRing}`} aria-label={`ดูรายการโอนของ ${name}`}>
              {name}
            </button>
            <span className="block text-grid-sub text-subtle tabular-nums">{f.fund_key}</span>
            {split && <span className="block text-grid-sub text-subtle">บัญชีนี้ใช้กับรายการที่ไม่ระบุ OP/IP และฝั่งที่ไม่ได้แยก</span>}
            <DetailModal
              open={open}
              onClose={() => setOpen(false)}
              size="wide"
              title={<>{f.fund_name || "กองทุน"} <span className="font-normal text-muted tabular-nums">{f.fund_key} · ปีงบ {fy}</span></>}
            >
              <div className="flex flex-col gap-5">
                <FundDetailBody group={group} fy={fy} accounts={accounts} admin={admin} onSaved={onSaved} />
                {admin && (
                  <div className="flex justify-end border-t border-line pt-4">
                    <button
                      type="button"
                      className={btn}
                      onClick={() => {
                        setOpen(false);
                        setEditing(true);
                      }}
                    >
                      จับคู่บัญชี
                    </button>
                  </div>
                )}
              </div>
            </DetailModal>
          </>
        ) : (
          <span className="block pl-4 text-muted">{SIDE_LABEL[f.side as "OP" | "IP"]}</span>
        )}
      </td>
      <td className={TD}>{all ? <Account code={smtCode} name={f.smt_account_name} /> : null}</td>
      <td className={TD}>
        {editing ? (
          <MapEditor
            f={f}
            accounts={accounts}
            onCancel={() => setEditing(false)}
            onSaved={() => {
              setEditing(false);
              onSaved();
            }}
          />
        ) : (
          <UsedAccount f={f} accounts={accounts} />
        )}
      </td>
      {admin && (
        <td className={`${TD} text-right`}>
          {!editing && (
            <button type="button" onClick={() => setEditing(true)} className={btn} aria-label={`จับคู่บัญชีของ ${target}`}>
              {all ? "จับคู่บัญชี" : `จับคู่ ${f.side}`}
            </button>
          )}
        </td>
      )}
    </tr>
  );
}

function FundMap({ data, onSaved }: { data: ArTransferSummary; onSaved: () => void }) {
  const unmapped = data.funds.filter((f) => f.side === "ALL" && !f.account_code && !f.ignore).length;
  const groups = new Map<string, FundMapRow[]>(); // FUNDS_SQL เรียง ALL ก่อน OP/IP ของกองทุนเดียวกัน
  for (const f of data.funds) groups.set(f.fund_key, [...(groups.get(f.fund_key) ?? []), f]);
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-title">
        กองทุนใน SMT
        {unmapped > 0 && <span className="ml-2 text-sm font-normal text-warning">ยังไม่จับคู่ {formatCount(unmapped)} กองทุน</span>}
      </h2>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-surface text-left text-grid-head text-muted">
            <tr>
              <th scope="col" className={TH}>กองทุน</th>
              <th scope="col" className={TH}>บัญชีที่ SMT ระบุ</th>
              <th scope="col" className={TH}>บัญชีที่ใช้ (เครดิต)</th>
              {data.admin && <th scope="col" className={TH}><span className="sr-only">จัดการ</span></th>}
            </tr>
          </thead>
          <tbody>
            {data.funds.map((f) => (
              <FundRow key={`${f.fund_key}|${f.side}|${f.account_code}|${f.ignore}`} f={f} group={groups.get(f.fund_key) ?? [f]} fy={data.fy} accounts={data.accounts} admin={data.admin} onSaved={onSaved} />
            ))}
          </tbody>
        </table>
      </div>
      {data.admin && unmapped > 0 && <p className="text-xs text-muted">จับคู่แล้วกดดึงจาก SMT อีกครั้งเพื่อนำเข้ารายการของกองทุนนั้น</p>}
    </section>
  );
}

/* ---------- ดึงจาก SMT ---------- */

const COUNT_TEXT: [keyof ImportCounts, string][] = [
  ["new", "เพิ่มใหม่ (รอออกใบเสร็จ)"], ["updated", "อัปเดตตาม SMT"], ["unchanged", "เหมือนเดิม"], ["kept", "แก้/ยกเลิก/รับแล้ว ไม่ทับ"],
  ["unmapped", "กองทุนยังไม่จับคู่"], ["ignored", "กองทุนที่ไม่ใช้"], ["pending", "รอโอน"],
];

function ImportSummary({ r }: { r: ImportResult }) {
  return (
    <div role="status" className="flex flex-col gap-1 text-sm">
      <p className="tabular-nums">
        ดึงจาก SMT ปีงบ {r.fy} <span className="font-semibold">{formatCount(r.fetched)}</span> รายการ
        {COUNT_TEXT.filter(([k]) => k === "new" || r.counts[k] > 0).map(([k, label]) => (
          <span key={k} className={k === "unmapped" ? "text-warning" : "text-muted"}>
            <span aria-hidden="true"> · </span>
            {label} <span className="font-semibold text-foreground">{formatCount(r.counts[k])}</span>
          </span>
        ))}
      </p>
      {r.cleared.length > 0 && (
        <div className="text-warning">
          <p>พบรายการเดิมใน SMT อีกครั้ง {formatCount(r.cleared.length)} รายการ ระบบล้างการยืนยันว่าถูกแทนแล้ว และการตัดหนี้กลับมานับรายการเหล่านี้</p>
          <ul className="list-disc pl-5 break-words">
            {r.cleared.map((c) => (
              <li key={c.id}>#{c.id} {[c.ref_doc_no, c.fund_name].filter(Boolean).join(" · ")}</li>
            ))}
          </ul>
        </div>
      )}
      {r.unmapped.length > 0 && (
        <ul className="text-muted tabular-nums">
          {r.unmapped.map((u) => (
            <li key={u.fund_key}>
              {u.fund_name || u.fund_key} {formatCount(u.n)} รายการ {formatBaht(u.total)} บาท
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- หน้า ---------- */

/** ข้อความอยู่บนสุดของหน้า แต่ผู้ใช้อาจเลื่อนลงไปที่ตารางแล้ว (ฟังก์ชันคงที่ จึงเลื่อนเฉพาะตอนข้อความขึ้นมา) */
const showAlert = (el: HTMLElement | null) => el?.scrollIntoView({ block: "center" });

export function ArTransfer() {
  usePersistedFilter("fund/ar-transfer", FILTER_KEYS);
  const { fy, set } = useUrlParams(FILTER_KEYS);
  const currentFy = fiscalYearOf(todayIso());
  const fyValue = fy || String(currentFy);
  const fyOptions = Array.from({ length: FY_BACK + 1 }, (_, i) => currentFy - i);
  const meta = useJson<ArTransferSummary>(`/api/fund/ar-transfer/summary?${new URLSearchParams({ fy: fyValue })}`);
  const [shown, setShown] = useState<ArTransferSummary>();
  if (meta.data && meta.data !== shown) setShown(meta.data);
  const [gridKey, setGridKey] = useState(0);
  const [adding, setAdding] = useState(false);
  const [importing, startImport] = useTransition();
  const [message, setMessage] = useState<{ fy: string; ok: boolean; node: ReactNode }>();

  const refresh = () => {
    meta.retry();
    setGridKey((k) => k + 1); // remount ให้ตารางโหลดใหม่ (ปิด modal รายละเอียดด้วย)
  };
  const done = (text: string, ok = true) => {
    setMessage({ fy: fyValue, ok, node: text });
    refresh();
  };
  const runImport = () =>
    startImport(async () => {
      setMessage(undefined);
      const r = await send<ImportResult>(`/api/fund/ar-transfer/import?${new URLSearchParams({ fy: fyValue })}`, { method: "POST" });
      setMessage({ fy: fyValue, ok: r.ok, node: r.ok ? <ImportSummary r={r.body} /> : r.error });
      if (r.ok) refresh();
    });

  const d = shown;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title text-balance">{TITLE}</h1>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">ปีงบ</span>
            <select value={fyValue} onChange={(e) => set({ fy: e.target.value })} className={SELECT_CLASS}>
              {fyOptions.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => setAdding((a) => !a)} aria-expanded={adding} className={`${btn} gap-1.5`}>
            <Plus aria-hidden="true" className="size-4" />
            เพิ่มเอง
          </button>
          <button type="button" onClick={runImport} disabled={importing} className={primary}>
            <Download aria-hidden="true" className={`size-4 ${importing ? "motion-safe:animate-pulse" : ""}`} />
            {importing ? "กำลังดึง…" : "ดึงจาก SMT"}
          </button>
        </div>
      </div>

      {message?.fy === fyValue &&
        (message.ok ? message.node : <p ref={showAlert} role="alert" className="text-sm text-danger">{message.node}</p>)}

      {adding && d && (
        <section className="flex flex-col gap-2 rounded-lg border border-line p-4">
          <h2 className="text-title">เพิ่มรายการเอง</h2>
          <TransferForm
            id="transfer-new"
            initial={{ transfer_date: "", ref_doc_no: "", account_code: "", amount: "", note: "", receipt_no: "", receipt_date: "" }}
            accounts={d.accounts}
            withRef
            submitText="เพิ่มรายการ"
            onSubmit={async (x) => {
              const receipt = x.receipt_no.trim() ? { receipt_no: x.receipt_no, receipt_date: x.receipt_date } : {};
              if (x.receipt_no.trim() && closedIn(x.receipt_date, d.closed_through)) return `งวดถึงเดือน ${d.closed_through} ปิดแล้ว เลือกวันที่ใบเสร็จในงวดที่เปิด`;
              const r = await send("/api/fund/ar-transfer", { method: "POST", body: JSON.stringify({ ...payload(x), ref_doc_no: x.ref_doc_no, ...receipt }) });
              if (!r.ok) return r.error;
              setAdding(false);
              done("เพิ่มรายการแล้ว");
              return null;
            }}
          />
        </section>
      )}

      {meta.error && !d ? (
        <Notice title={`โหลดข้อมูลไม่สำเร็จ: ${meta.error}`} action={<button type="button" className={btn} onClick={meta.retry}>ลองอีกครั้ง</button>} />
      ) : !d ? (
        <Skeleton rows={4} />
      ) : (
        <div aria-busy={meta.loading} className={`flex flex-col gap-5 transition-opacity duration-200 ${meta.loading ? "opacity-60" : ""}`}>
          <PendingReceipts data={d} onDone={done} />
          <section className="flex flex-col gap-2">
            <h2 className="text-title">ยอดรับต่อบัญชีตามวันที่ใบเสร็จ ปีงบ {d.fy}</h2>
            <SummaryTable data={d} current={d.fy === currentFy} />
          </section>
          <section className="flex flex-col gap-2">
            <h2 className="text-title">รายการโอนตามวันที่โอน ปีงบ {d.fy}</h2>
            <DataGrid<TransferRow>
              key={gridKey}
              endpoint="/api/fund/ar-transfer"
              filterKeys={FILTER_KEYS}
              columns={COLUMNS}
              getRowId={(r) => r.id}
              renderDetail={(r) => <Detail row={r} accounts={d.accounts} closedThrough={d.closed_through} admin={d.admin} onDone={done} onStale={(error) => done(error, false)} />}
              detailTitle={(r) => (
                <>
                  {r.ref_doc_no || "รายการโอน"} <span className="font-normal text-muted">{formatThaiDate(r.transfer_date)}</span>
                </>
              )}
              detailSize="medium"
            />
          </section>
          <FundMap data={d} onSaved={meta.retry} />
        </div>
      )}
    </div>
  );
}
