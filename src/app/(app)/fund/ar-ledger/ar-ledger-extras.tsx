"use client";

import { Fragment, useEffect, useId, useState, useTransition, type ReactNode } from "react";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { Money, Notice, Skeleton, btn, focusRing, num, useJson } from "../_components/ui";
import { ReceiptNote, receiptMissing } from "../_components/receipt-note";
import type { ArJournal } from "@/app/api/fund/ar-journal/route";
import { CASH_NAME } from "@/app/api/fund/ar-journal/journal";
import type { AdjustData, DecideResult, DiffPreview } from "@/app/api/fund/ar-adjust/route";
import { KIND_LABEL, MAX_DECIDE_IDS, type AdjustKind } from "@/app/api/fund/ar-adjust/adjust";
import type { ArTrialBalance } from "@/app/api/fund/ar-trial-balance/route";
import type { TbRow } from "@/app/api/fund/ar-trial-balance/trial-balance";
import type { ReceiptResult } from "@/app/api/fund/ar-ledger/receipt/route";
import { ADJUST_ADVICE, LEDGER_START, mayHaveSaved } from "@/app/api/fund/ar-sync/ledger";
import { MAX_RECEIPT_NO } from "@/app/api/fund/ar-settle/settle";
import { GlExports } from "./gl-receipt";

const TH = "px-3 py-2.5 font-medium";
const TD = "px-3 py-1.5 align-top";
export const FIELD = `h-9 min-w-0 rounded-md border border-line bg-surface px-3 ${focusRing}`;
export const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-wait disabled:opacity-60 ${focusRing}`;
const thaiDateTime = (s: string) => `${formatThaiDate(s)} ${s.slice(11, 16)} น.`;
const missing = <span className="text-warning">ยังไม่กำหนด</span>;
export const checkbox = `size-4 cursor-pointer accent-accent ${focusRing}`;

/** unsure = ไม่ทราบผล (ไม่มีคำตอบ, 5xx หรืออ่านคำตอบไม่ได้: mayHaveSaved) คำขอที่เขียนข้อมูลอาจบันทึกไปแล้ว */
export async function send<T = unknown>(url: string, init: RequestInit): Promise<{ ok: true; status: number; body: T } | { ok: false; status: number | null; error: string; unsure: boolean }> {
  const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init }).catch(() => null);
  const body = await res?.json().catch(() => null);
  const status = res?.status ?? null;
  return res?.ok && body
    ? { ok: true, status: res.status, body }
    : { ok: false, status, error: body?.error ?? `ไม่สำเร็จ${res ? ` (HTTP ${res.status})` : ""}`, unsure: mayHaveSaved(status, body) };
}
/** ข้อความเมื่อบันทึกรับเงินไม่ทราบผล ห้ามบอกว่ายังไม่ได้บันทึก */
export const RECEIPT_UNSURE = "ไม่ทราบผลการบันทึกรับเงิน ระบบอาจบันทึกไปแล้ว ตรวจรายการในสมุดลูกหนี้ก่อนลองใหม่";

function Table({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-sm">
        <thead className="bg-surface text-left text-grid-head text-muted">
          <tr>{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/* ---------- สมุดรายวัน ---------- */

export function Journal({ month, monthText }: { month: string; monthText: string }) {
  const { data, error, retry } = useJson<ArJournal>(`/api/fund/ar-journal?${new URLSearchParams({ month })}`);
  const account =(code: string | null, name: string) => (
    <>
      {code ? <span className="whitespace-nowrap tabular-nums">{code}</span> : name === CASH_NAME ? null : missing} <span className="text-muted">{name}</span>
    </>
  );
  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <h2 className="text-title">สมุดรายวัน · {monthText}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {/* แสดงแม้สมุดรายวันว่าง เพราะใบเสร็จที่ยังไม่ตัดหนี้ไม่มีบรรทัดในสมุด แต่ต้องเห็นเหตุผลที่ไม่ปล่อย ; key = ล้างผลของงวดก่อน */}
          <GlExports key={month} month={month} monthText={monthText} />
          {data && data.lines.length > 0 && (
            <a href={`/api/fund/ar-journal?${new URLSearchParams({ month, format: "xlsx" })}`} className={btn} download>
              ส่งออก Excel
            </a>
          )}
        </div>
      </div>
      {error ? (
        <Notice title={`โหลดสมุดรายวันไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
      ) : !data ? (
        <Skeleton rows={4} />
      ) : data.lines.length === 0 ? (
        <p className="text-sm text-muted">ไม่มีรายการในงวดนี้</p>
      ) : (
        <>
          {data.missing > 0 && <p className="text-sm text-warning">{formatCount(data.missing)} รายการยังไม่มีบัญชีคู่ กำหนดได้ที่หน้า บัญชีลูกหนี้ตามสิทธิ (ผู้ดูแลระบบ)</p>}
          <Table
            head={
              <>
                <th className={TH}>รายการ</th>
                <th className={TH}>เดบิต</th>
                <th className={TH}>เครดิต</th>
                <th className={`${TH} ${num}`}>จำนวนรายการ</th>
                <th className={`${TH} ${num}`}>จำนวนเงิน (บาท)</th>
              </>
            }
          >
            {data.lines.map((l, i) => (
              <tr key={i} className="border-t border-line hover:bg-surface-sunken">
                <td className={`${TD} whitespace-nowrap`}>{l.kind}</td>
                <td className={TD}>{account(l.dr_code, l.dr_name)}</td>
                <td className={TD}>{account(l.cr_code, l.cr_name)}</td>
                <td className={`${TD} ${num}`}>{formatCount(l.n)}</td>
                <td className={`${TD} ${num}`}><Money value={l.amount} /></td>
              </tr>
            ))}
          </Table>
          <p className="text-xs text-muted">รับชำระลงเดบิตเงินฝากธนาคาร ให้งานบัญชีเลือกบัญชีเงินฝากที่รับโอนจริง</p>
        </>
      )}
    </section>
  );
}

/* ---------- งบทดลอง ---------- */

const TB_GROUPS = [
  ["ยกมา", "opening_dr", "opening_cr"],
  ["ระหว่างงวด", "dr", "cr"],
  ["ยกไป", "closing_dr", "closing_cr"],
] as const;

export function TrialBalance({ month, monthText }: { month: string; monthText: string }) {
  const { data, error, retry } = useJson<ArTrialBalance>(`/api/fund/ar-trial-balance?${new URLSearchParams({ month })}`);
  const label = (r: TbRow) =>
    r.type === "retained" ? r.name : (
      <>
        {r.code ? <span className="whitespace-nowrap tabular-nums">{r.code}</span> : missing} <span className="text-muted">{r.name}</span>
      </>
    );
  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <h2 className="text-title">งบทดลอง · {monthText}</h2>
        {data && data.rows.length > 0 && (
          <a href={`/api/fund/ar-trial-balance?${new URLSearchParams({ month, format: "xlsx" })}`} className={btn} download>
            ส่งออก Excel
          </a>
        )}
      </div>
      {error ? (
        <Notice title={`โหลดงบทดลองไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
      ) : !data ? (
        <Skeleton rows={4} />
      ) : data.rows.length === 0 ? (
        <p className="text-sm text-muted">ไม่มียอดถึงงวดนี้</p>
      ) : (
        <>
          {data.closed && (
            <p className="text-sm text-muted">
              ปิดงวดแล้ว โดย {data.closed.by} เมื่อ {thaiDateTime(data.closed.at)}
              {data.closed.changes > 0 && <span className="text-warning"> · ยอดปัจจุบันต่างจากตอนปิดงวด {formatCount(data.closed.changes)} บัญชี เพราะบัญชีคู่ถูกแก้หลังปิด</span>}
            </p>
          )}
          {data.missing > 0 && <p className="text-sm text-warning">{formatCount(data.missing)} บัญชียังไม่มีรหัส กำหนดได้ที่หน้า บัญชีลูกหนี้ตามสิทธิ (ผู้ดูแลระบบ)</p>}
          <div className="relative overflow-x-auto rounded-lg border border-line">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">งบทดลอง งวด {monthText} (บาท)</caption>
              <thead className="bg-surface text-left text-grid-head text-muted">
                <tr>
                  <th scope="col" rowSpan={2} className={`${TH} align-bottom`}>บัญชี</th>
                  {TB_GROUPS.map(([g]) => (
                    <th key={g} scope="colgroup" colSpan={2} className={`${TH} border-l border-line text-center`}>{g}</th>
                  ))}
                </tr>
                <tr className="border-t border-line">
                  {TB_GROUPS.map(([g]) => (
                    <Fragment key={g}>
                      <th scope="col" className={`${TH} border-l border-line ${num}`}>เดบิต (บาท)</th>
                      <th scope="col" className={`${TH} ${num}`}>เครดิต (บาท)</th>
                    </Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={`${r.type}|${r.code}`} className="border-t border-line hover:bg-surface-sunken">
                    <th scope="row" className={`${TD} text-left font-normal`}>{label(r)}</th>
                    {TB_GROUPS.map(([g, dr, cr]) => (
                      <Fragment key={g}>
                        <td className={`${TD} border-l border-line ${num}`}><Money value={r[dr]} /></td>
                        <td className={`${TD} ${num}`}><Money value={r[cr]} /></td>
                      </Fragment>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line font-semibold">
                  <th scope="row" className="px-3 py-2 text-left">รวม</th>
                  {TB_GROUPS.map(([g, dr, cr]) => (
                    <Fragment key={g}>
                      <td className={`border-l border-line px-3 py-2 ${num}`}><Money value={data.totals[dr]} /></td>
                      <td className={`px-3 py-2 ${num}`}><Money value={data.totals[cr]} /></td>
                    </Fragment>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="text-xs text-muted">บัญชีรายได้และส่วนต่างปิดเข้าผลสะสมปีงบก่อนทุก 1 ต.ค. บัญชีลูกหนี้ เงินฝาก และเงินรับล่วงหน้ายกมาสะสม</p>
        </>
      )}
    </section>
  );
}

/* ---------- คำขอปรับปรุงลูกหนี้ ---------- */

/** คำเตือนหนี้ผู้ป่วยนอก แสดงก่อนส่งหรืออนุมัติ (ไม่เปลี่ยนเงื่อนไขการอนุมัติ) */
const OpdAdvice = ({ id }: { id: string }) => (
  <p id={id} className="max-w-[75ch] text-sm text-warning">{ADJUST_ADVICE}</p>
);

/** คงเหลือและบัญชีคู่ก่อนส่งคำขอปิดเป็นส่วนต่าง ; ปิดไม่ได้ = บอกเหตุ (onBlocked) */
function DiffPreviewNote({ id, patientType, debtRef, onFill, onBlocked }: { id: string; patientType: "OP" | "IP"; debtRef: string; onFill: (v: string) => void; onBlocked: (b: boolean) => void }) {
  const { data, error } = useJson<DiffPreview>(`/api/fund/ar-adjust?${new URLSearchParams({ patient_type: patientType, ref: debtRef })}`);
  const blocked = !data || !!data.error || Number(data.balance) <= 0;
  useEffect(() => onBlocked(blocked), [blocked, onBlocked]);
  if (error) return <p id={id} role="alert" className="text-danger">{error}</p>;
  if (!data) return <p id={id} className="text-muted">กำลังโหลดคงเหลือ…</p>;
  const balance = Number(data.balance);
  return (
    <p id={id} className="tabular-nums text-muted">
      คงเหลือ <span className="font-semibold text-foreground">{formatBaht(balance)}</span> บาท
      {data.error ? <span className="text-danger"> · {data.error}</span>
        : balance <= 0 ? <span className="text-danger"> · ไม่มีคงเหลือให้ปิด</span>
        : <>
            {" · "}ลง Dr {data.diff_code} / Cr {data.account_code}{" "}
            <button type="button" onClick={() => onFill(balance.toFixed(2))} className={`${btn} h-7 px-2.5`}>ปิดทั้งยอด</button>
          </>}
    </p>
  );
}

/** ฟอร์มขอปรับปรุงหนึ่งหนี้ (อยู่ใน modal รายละเอียดของแถวสมุดลูกหนี้) ; diff = ปิดเป็นส่วนต่างได้รับต่ำกว่า กรอกยอดที่ปิดเป็นบวก ส่งเป็นลดหนี้ */
export function AdjustRequestForm({ patientType, debtRef }: { patientType: "OP" | "IP"; debtRef: string }) {
  const adviceId = useId();
  const previewId = useId();
  const opd = patientType === "OP";
  const [kind, setKind] = useState<AdjustKind>("adjust");
  const diff = kind === "diff";
  const [blocked, setBlocked] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  function submit() {
    setResult(undefined);
    startTransition(async () => {
      const r = await send("/api/fund/ar-adjust", {
        method: "POST",
        body: JSON.stringify({ patient_type: patientType, ref: debtRef, kind, amount: diff ? -Number(amount) : Number(amount), reason }),
      });
      if (!r.ok) return setResult({ ok: false, text: r.error });
      setResult({ ok: true, text: "ส่งคำขอแล้ว รอผู้ดูแลระบบอนุมัติ" });
      setAmount("");
      setReason("");
    });
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="mt-4 flex flex-col gap-2 border-t border-line pt-4 text-sm"
    >
      <h3 className="font-semibold">ขอปรับปรุงลูกหนี้รายนี้</h3>
      {opd && <OpdAdvice id={adviceId} />}
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="sr-only">ชนิดคำขอ</legend>
        {(["adjust", "diff"] as const).map((k) => (
          <label key={k} className="flex h-7 items-center gap-2">
            <input type="radio" name={`${adviceId}-kind`} checked={kind === k} onChange={() => {
                setKind(k);
                setAmount("");
                setResult(undefined);
              }} className={checkbox} />
            {KIND_LABEL[k]}
          </label>
        ))}
      </fieldset>
      {diff && <DiffPreviewNote id={previewId} patientType={patientType} debtRef={debtRef} onFill={setAmount} onBlocked={setBlocked} />}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-muted">{diff ? "ยอดที่ปิด (บาท)" : "จำนวนเงิน (บาท) เพิ่มหนี้ใส่บวก ลดหนี้ใส่ลบ"}</span>
          <input
            required
            inputMode="decimal"
            pattern={diff ? String.raw`\d+(\.\d{1,2})?` : String.raw`-?\d+(\.\d{1,2})?`}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-describedby={diff ? previewId : undefined}
            className={`${FIELD} w-40 text-right tabular-nums`}
          />
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-muted">เหตุผล</span>
          <input required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={`${FIELD} min-w-56`} />
        </label>
        <button type="submit" disabled={pending || (diff && blocked)} aria-describedby={opd ? adviceId : undefined} className={`${primary} disabled:cursor-not-allowed`}>{pending ? "กำลังส่ง…" : "ส่งคำขอ"}</button>
      </div>
      {result && <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-success" : "text-danger"}>{result.text}</p>}
    </form>
  );
}

/** ส่วนต่างที่ปิด แยกทิศ (บาท ; บวก = ได้รับต่ำกว่า, ลบ = ได้รับสูงกว่า เหมือน ReceiptResult.diff) */
export const closeText = (diff: number) => `${diff > 0 ? "ได้รับต่ำกว่า" : "ได้รับสูงกว่า"} ${formatBaht(Math.abs(diff))} บาท`;

/** บันทึกรับเงินที่ไม่ได้มาจาก STM (บัญชีที่ไม่ตัดด้วย STM) ลงรับชำระ (Dr เงินฝากธนาคาร) และปิดส่วนต่างเมื่อติ๊ก */
export function CashReceiptForm({ patientType, debtRef, balance, onDone }: { patientType: "OP" | "IP"; debtRef: string; balance: number; onDone?: () => void }) {
  const [amount, setAmount] = useState("");
  // คงเหลือหลังบันทึกในหน้าต่างนี้ (แถวที่เปิดอยู่ยังเป็นค่าก่อนบันทึก)
  const [after, setAfter] = useState<{ was: number; left: number }>();
  const left = after?.was === balance ? after.left : balance;
  const noteId = useId();
  const [date, setDate] = useState("");
  const [no, setNo] = useState("");
  const [close, setClose] = useState(false);
  const over = Math.round(Number(amount) * 100) - Math.round(left * 100);
  const missing = over > 0 && !close ? "ยอดรับเกินคงเหลือ" : receiptMissing(no, date, "วันที่รับเงิน");
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  function submit() {
    setResult(undefined);
    startTransition(async () => {
      const r = await send<{ results: ReceiptResult[] }>("/api/fund/ar-ledger/receipt", {
        method: "POST",
        body: JSON.stringify({ items: [{ patient_type: patientType, ref: debtRef, amount: Number(amount), close, balance: left }], receipt_date: date, receipt_no: no }),
      });
      const reset = () => {
        setAmount("");
        setDate("");
        setNo("");
        setClose(false);
        onDone?.();
      };
      if (!r.ok) {
        if (!r.unsure) return setResult({ ok: false, text: `ยังไม่ได้บันทึก: ${r.error}` });
        setResult({ ok: false, text: RECEIPT_UNSURE });
        return reset();
      }
      const [x] = r.body.results;
      setAfter({ was: balance, left: x.balance });
      setResult({
        ok: true,
        text: `บันทึกรับเงิน ${formatBaht(x.settle)} บาท${x.diff ? ` · ปิดส่วนต่าง ${closeText(x.diff)}` : ""} · คงเหลือ ${formatBaht(x.balance)} บาท${x.shifted ? " · งวดของวันที่นี้ปิดแล้ว ลงวันแรกของงวดที่เปิด" : ""}`,
      });
      reset();
    });
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="mt-4 flex flex-col gap-2 border-t border-line pt-4 text-sm"
    >
      <h3 className="font-semibold">บันทึกรับเงิน</h3>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-muted">จำนวนเงิน (บาท)</span>
          <input required inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${FIELD} w-36 text-right tabular-nums`} />
        </label>
        <ThaiDatePicker label="วันที่รับเงิน" value={date} onChange={setDate} min={LEDGER_START} max={todayIso()} stepper={false} />
        <label className="flex flex-col gap-1">
          <span className="text-muted">เลขที่ใบเสร็จ</span>
          <input required maxLength={MAX_RECEIPT_NO} value={no} onChange={(e) => setNo(e.target.value)} className={`${FIELD} w-40`} />
        </label>
        <label className="flex h-9 items-center gap-2">
          <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} className={checkbox} />
          ปิดส่วนต่าง{close && Number(amount) > 0 && over !== 0 && <span className="text-muted tabular-nums">{closeText(-over / 100)}</span>}
        </label>
        <button type="submit" disabled={pending || !!missing} aria-describedby={noteId} className={primary}>{pending ? "กำลังบันทึก…" : "บันทึกรับเงิน"}</button>
        <ReceiptNote id={noteId} no={no} date={date} missing={missing} />
      </div>
      {result && <p role={result.ok ? "status" : "alert"} className={`tabular-nums ${result.ok ? "text-success" : "text-danger"}`}>{result.text}</p>}
    </form>
  );
}

const STATUS = { pending: "รออนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ" } as const;

/** รายการคำขอ: รออนุมัติทั้งหมด + ตัดสินแล้วล่าสุด ผู้ดูแลระบบอนุมัติ/ไม่อนุมัติได้ (ยกเว้นคำขอของตัวเอง) */
export function AdjustRequests() {
  const adviceId = useId();
  const { data, error, retry } = useJson<AdjustData>("/api/fund/ar-adjust");
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  if (error) return <Notice title={`โหลดคำขอปรับปรุงไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  if (!data) return null;
  const waiting = data.requests.filter((r) => r.status === "pending").length;
  const opd = data.requests.some((r) => r.status === "pending" && r.patient_type === "OP");
  const approvable = data.requests.filter((r) => r.status === "pending" && data.canApprove && r.requested_by !== data.me).map((r) => r.id);
  // ที่เลือกเฉพาะที่ยังอนุมัติได้ในรายการล่าสุด
  const chosen = approvable.filter((id) => picked.has(id));
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setPicked(next);
  };

  function decide(id: string, approve: boolean) {
    const note = approve ? "" : (prompt("เหตุผลที่ไม่อนุมัติ") ?? "");
    setResult(undefined);
    startTransition(async () => {
      const r = await send("/api/fund/ar-adjust", { method: "PATCH", body: JSON.stringify({ id, approve, note }) });
      setResult(r.ok ? { ok: true, text: approve ? `อนุมัติคำขอ #${id} และลงสมุดลูกหนี้แล้ว` : `ไม่อนุมัติคำขอ #${id}` } : { ok: false, text: r.error });
      retry();
    });
  }

  function approveChosen() {
    setResult(undefined);
    startTransition(async () => {
      const r = await send<{ results: DecideResult[] }>("/api/fund/ar-adjust", { method: "PATCH", body: JSON.stringify({ ids: chosen, approve: true }) });
      if (!r.ok) setResult({ ok: false, text: r.error });
      else {
        const failed = r.body.results.filter((x) => !x.ok);
        const done = r.body.results.length - failed.length;
        setResult({
          ok: !failed.length,
          text: [
            `อนุมัติ ${formatCount(done)} รายการ และลงสมุดลูกหนี้แล้ว`,
            ...failed.map((x) => `#${x.id} อนุมัติไม่ได้: ${"error" in x ? x.error : ""}`),
          ].join("\n"),
        });
        setPicked(new Set());
      }
      retry();
    });
  }

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-title">
        คำขอปรับปรุงลูกหนี้ {waiting > 0 && <span className="text-warning">· รออนุมัติ {formatCount(waiting)}</span>}
      </h2>
      {opd && <OpdAdvice id={adviceId} />}
      {result && <p role={result.ok ? "status" : "alert"} className={`text-sm whitespace-pre-line ${result.ok ? "text-success" : "text-danger"}`}>{result.text}</p>}
      {approvable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={pending || !chosen.length || chosen.length > MAX_DECIDE_IDS}
            onClick={approveChosen}
            aria-describedby={opd ? adviceId : undefined}
            title={chosen.length > MAX_DECIDE_IDS ? `อนุมัติได้ครั้งละไม่เกิน ${formatCount(MAX_DECIDE_IDS)} รายการ` : undefined}
            className={`${primary} disabled:cursor-not-allowed disabled:opacity-50`}
          >
            {`อนุมัติที่เลือก${chosen.length ? ` ${formatCount(chosen.length)} รายการ` : ""}`}
          </button>
          {chosen.length > 0 && (
            <button type="button" disabled={pending} onClick={() => setPicked(new Set())} className={btn}>ล้างที่เลือก</button>
          )}
        </div>
      )}
      {data.requests.length === 0 ? (
        <p className="text-sm text-muted">ยังไม่มีคำขอ ส่งคำขอได้จากหน้ารายละเอียดของรายการในสมุดลูกหนี้</p>
      ) : (
        <Table
          head={
            <>
              <th className={`${TH} w-8`}>
                {approvable.length > 0 && (
                  <input
                    type="checkbox"
                    aria-label="เลือกคำขอที่อนุมัติได้ทั้งหมด"
                    checked={chosen.length === approvable.length}
                    ref={(el) => {
                      if (el) el.indeterminate = chosen.length > 0 && chosen.length < approvable.length;
                    }}
                    onChange={(e) => toggle(approvable, e.target.checked)}
                    className={checkbox}
                  />
                )}
              </th>
              <th className={TH}>#</th>
              <th className={TH}>ลูกหนี้</th>
              <th className={TH}>บัญชี</th>
              <th className={`${TH} ${num}`}>คงเหลือ (บาท)</th>
              <th className={TH}>ชนิด</th>
              <th className={`${TH} ${num}`}>ขอปรับ (บาท)</th>
              <th className={TH}>เหตุผล</th>
              <th className={TH}>ผู้ขอ</th>
              <th className={TH}>สถานะ</th>
              <th className={TH}><span className="sr-only">ตัดสิน</span></th>
            </>
          }
        >
          {data.requests.map((r) => (
            <tr key={r.id} className="border-t border-line hover:bg-surface-sunken">
              <td className={TD}>
                {approvable.includes(r.id) && (
                  <input type="checkbox" aria-label={`เลือกคำขอ #${r.id}`} checked={picked.has(r.id)} onChange={(e) => toggle([r.id], e.target.checked)} className={checkbox} />
                )}
              </td>
              <td className={`${TD} tabular-nums`}>{r.id}</td>
              <td className={`${TD} whitespace-nowrap tabular-nums`}>{r.patient_type} {r.an ? `AN ${r.ref}` : r.vn ? `VN ${r.vn}` : r.ref}</td>
              <td className={`${TD} tabular-nums`}>{r.account_code ?? "–"}</td>
              <td className={`${TD} ${num}`}><Money value={r.balance == null ? null : Number(r.balance)} /></td>
              <td className={`${TD} whitespace-nowrap`}>{KIND_LABEL[r.kind]}</td>
              <td className={`${TD} ${num}`}><Money value={Number(r.amount)} /></td>
              <td className={`${TD} min-w-48`}>{r.reason}{r.decision_note && <span className="block text-xs text-muted">หมายเหตุ: {r.decision_note}</span>}</td>
              <td className={`${TD} whitespace-nowrap`}>{r.requested_by}<span className="block text-xs text-muted tabular-nums">{thaiDateTime(r.requested_at)}</span></td>
              <td className={`${TD} whitespace-nowrap ${r.status === "pending" ? "text-warning" : r.status === "approved" ? "text-success" : "text-muted"}`}>
                {STATUS[r.status]}
                {r.decided_by && <span className="block text-xs text-muted">{r.decided_by}</span>}
              </td>
              <td className={`${TD} text-right whitespace-nowrap`}>
                {r.status === "pending" && data.canApprove && r.requested_by !== data.me && (
                  <>
                    <button type="button" disabled={pending} onClick={() => decide(r.id, true)} className={`${btn} h-7 px-2.5 disabled:opacity-50`}>อนุมัติ</button>{" "}
                    <button type="button" disabled={pending} onClick={() => decide(r.id, false)} className={`${btn} h-7 px-2.5 text-danger disabled:opacity-50`}>ไม่อนุมัติ</button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </section>
  );
}
