"use client";

import { useState, useTransition } from "react";
import { PatientName } from "@/components/patient-name/patient-name";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import type { SssPreview, SssResult } from "@/app/api/fund/ar-sss/route";
import { SSS_START_MONTH, parseLetter, planSss, type SssPlan, type SssRow, type SssSide } from "@/app/api/fund/ar-sss/sss";
import { Money, Notice, Skeleton, btn, num, useJson, useUrlParams } from "../_components/ui";
import { ReceiptNote, receiptMissing } from "../_components/receipt-note";
import { checkbox } from "../ar-ledger/ar-ledger-extras";
import { FIELD, MonthSelect, Status, monthLabel, primary } from "../fwf-card/shared";

const TH = "px-3 py-2 font-medium";
const TD = "px-3 py-1.5";
type Result = { ok: boolean; text: string };
const LETTER = [
  ["op_amount", "ยอด OP (บาท)"],
  ["op_visits", "OP จำนวนครั้ง"],
  ["ip_amount", "ยอด IP (บาท)"],
  ["ip_cases", "IP จำนวนราย"],
  ["ip_adjrw", "IP ΣAdjRW"],
  ["ip_rate", "บาทต่อ AdjRW"],
] as const;
type LetterKey = (typeof LETTER)[number][0];
const ZERO = { op_amount: 0, op_visits: 0, ip_amount: 0, ip_cases: 0, ip_adjrw: 0, ip_rate: 0 };

/** เดือนเริ่มต้น = เดือนก่อน (เดือนล่าสุดที่จบแล้ว) ไม่ก่อนเดือนแรกที่ตัดได้ */
function lastEndedMonth(today: string) {
  const y = +today.slice(0, 4), m = +today.slice(5, 7);
  const last = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  return last < SSS_START_MONTH ? SSS_START_MONTH : last;
}

function Figures({ items }: { items: [string, string, string?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 xl:grid-cols-7">
      {items.map(([label, v, tone]) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className="text-sm text-muted">{label}</dt>
          <dd className={`text-base font-semibold tabular-nums ${tone ?? ""}`}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function SideTable({ side, rows, onToggle }: { side: SssSide; rows: SssRow[]; onToggle: (keys: string[], on: boolean) => void }) {
  const open = rows.filter((r) => !r.locked);
  const all = open.length > 0 && open.every((r) => r.included);
  const label = side === "OP" ? "ผู้ป่วยนอก" : "ผู้ป่วยใน";
  if (!rows.length) return <p className="text-sm text-muted">ไม่มีหนี้{label}ที่ค้างของเดือนนี้</p>;
  return (
    <div className="max-h-[32rem] overflow-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-sm tabular-nums">
        <caption className="sr-only">หนี้{label}ประกันสังคมของเดือน (บาท)</caption>
        <thead className="sticky top-0 bg-surface text-left text-grid-head text-muted">
          <tr>
            <th className={TH}>
              <input type="checkbox" aria-label={`เลือก${label}ทุกราย`} checked={all} disabled={!open.length} onChange={(e) => onToggle(open.map((r) => r.key), e.target.checked)} className={checkbox} />
            </th>
            <th className={TH}>{side === "OP" ? "วันที่รับบริการ" : "วันที่จำหน่าย"}</th>
            <th className={TH}>{side === "OP" ? "VN" : "AN"}</th>
            <th className={TH}>HN</th>
            <th className={TH}>ชื่อ-สกุล</th>
            <th className={`${TH} ${num}`}>ค่ารักษา (บาท)</th>
            <th className={`${TH} ${num}`}>คงเหลือ (บาท)</th>
            {side === "IP" && <th className={`${TH} ${num}`}>AdjRW</th>}
            <th className={`${TH} ${num}`}>ได้รับ (บาท)</th>
            <th className={`${TH} ${num}`}>ส่วนต่าง (บาท)</th>
            <th className={TH}>หมายเหตุ</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const noAdj = side === "IP" && r.included && !(Number(r.adjrw) > 0);
            const note = r.locked ?? (noAdj ? "ไม่มี AdjRW ใน HOSxP" : r.over_charge ? "ได้รับมากกว่าค่ารักษาเต็ม" : null);
            return (
              <tr key={r.key} className={`border-t border-line ${r.included ? "" : "text-muted"}`}>
                <td className={TD}>
                  <input type="checkbox" aria-label={`รวม ${r.an ?? r.vn ?? r.ref}`} checked={r.included} disabled={!!r.locked} onChange={(e) => onToggle([r.key], e.target.checked)} className={checkbox} />
                </td>
                <td className={`${TD} whitespace-nowrap`}>{formatThaiDate(r.ref_date)}</td>
                <td className={TD}>{r.an ?? r.vn ?? r.ref}</td>
                <td className={TD}>{r.hn ?? <span className="text-muted">–</span>}</td>
                <td className={TD}><PatientName name={r.name} /></td>
                <td className={`${TD} ${num}`}><Money value={Number(r.charge)} /></td>
                <td className={`${TD} ${num}`}><Money value={Number(r.balance)} /></td>
                {side === "IP" && <td className={`${TD} ${num}`}>{r.adjrw == null ? <span className="text-muted">–</span> : Number(r.adjrw).toFixed(4)}</td>}
                <td className={`${TD} ${num}`}>{r.included ? formatBaht(r.received / 100) : <span className="text-muted">–</span>}</td>
                <td className={`${TD} ${num}`}>{r.included ? formatBaht(r.diff / 100) : <span className="text-muted">–</span>}</td>
                <td className={`${TD} ${noAdj ? "text-danger" : r.over_charge && !r.locked ? "text-warning" : "text-muted"}`}>{note}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** ฟอร์มหนังสือจัดสรร ใบเสร็จ และแผนของเดือน ; key = ลายนิ้วมือของข้อมูล โหลดใหม่จึงล้างรายที่เอาออกและการยืนยัน */
function Plan({ data, letterText, receipt, onDone }: {
  data: SssPreview; letterText: Record<LetterKey, string>; receipt: { no: string; date: string; transfer: string }; onDone: (r: Result, reload: boolean) => void;
}) {
  const [exclude, setExclude] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const letter = parseLetter(letterText);
  // ตัวเลขยังไม่ครบ/ผิด: ยังแสดงรายหนี้ (แผนด้วยยอด 0) แต่ยืนยันไม่ได้
  const plan: SssPlan = planSss(data.debts, "error" in letter ? ZERO : letter, exclude);
  const missing = receiptMissing(receipt.no, receipt.date) ?? (receipt.transfer ? null : "เลือกวันที่โอนก่อน");
  const blocked = !data.ended ? "เดือนนี้ยังไม่จบ ยืนยันได้เมื่อจบเดือน" : "error" in letter ? letter.error : plan.blocks.length ? "แก้ข้อที่ยืนยันไม่ได้ก่อน" : missing;

  function toggle(keys: string[], on: boolean) {
    setConfirming(false);
    setExclude((prev) => {
      const next = new Set(prev);
      for (const k of keys) if (on) next.delete(k); else next.add(k);
      return next;
    });
  }

  function confirm() {
    startTransition(async () => {
      const res = await fetch("/api/fund/ar-sss", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: data.month, receipt_no: receipt.no, receipt_date: receipt.date, transfer_date: receipt.transfer, letter, exclude: [...exclude], fingerprint: data.fingerprint }),
      }).catch(() => null);
      const body = await res?.json().catch(() => null);
      setConfirming(false);
      if (res?.ok) {
        const x = body as SssResult;
        return onDone({
          ok: true,
          text: `ชุด #${x.batch_id}: ตัดหนี้ OP ${formatCount(x.op_n)} ราย IP ${formatCount(x.ip_n)} ราย รับ ${formatBaht(x.settle_amount)} บาท · ส่วนต่างได้รับต่ำกว่า ${formatBaht(x.under)} บาท สูงกว่า ${formatBaht(x.over)} บาท${x.shifted ? ` · ${formatCount(x.shifted)} รายการลงวันแรกของงวดที่เปิด` : ""}`,
        }, true);
      }
      // ไม่มีคำตอบหรือ 5xx = ไม่ทราบผล (อาจบันทึกแล้ว) ; stale = ข้อมูลเปลี่ยน ; ทั้งสองแบบโหลดตัวอย่างใหม่
      const unknown = !res || res.status >= 500 || !body;
      onDone({ ok: false, text: unknown ? "ไม่ทราบผลการบันทึก ตรวจชุดที่ตัดแล้วด้านล่างก่อนลองใหม่" : body.error }, unknown || !!body?.stale);
    });
  }

  const t = plan.totals;
  const rows = (s: SssSide) => plan.rows.filter((r) => r.patient_type === s);
  return (
    <div className="flex flex-col gap-4">
      <Figures
        items={[
          ["ผู้ป่วยนอกที่เลือก / หนังสือ", `${formatCount(t.op_n)} / ${formatCount(Number(letterText.op_visits) || 0)} ครั้ง`, t.op_n !== (Number(letterText.op_visits) || 0) ? "text-warning" : undefined],
          ["ผู้ป่วยในที่เลือก / หนังสือ", `${formatCount(t.ip_n)} / ${formatCount(Number(letterText.ip_cases) || 0)} ราย`],
          ["ΣAdjRW ที่เลือก", t.ip_adjrw.toFixed(4)],
          ["รับ OP (บาท)", formatBaht(t.op_received / 100)],
          ["รับ IP (บาท)", formatBaht(t.ip_received / 100)],
          ["รวมรับ (บาท)", formatBaht((t.op_received + t.ip_received) / 100)],
          [`ส่วนต่าง ต่ำกว่า ${formatCount(t.under_n)} / สูงกว่า ${formatCount(t.over_n)} ราย (บาท)`, `${formatBaht(t.under / 100)} / ${formatBaht(t.over / 100)}`],
        ]}
      />
      <p className="text-sm text-muted tabular-nums">
        ส่วนต่างได้รับต่ำกว่าลง {data.accounts.map((a) => `${a.code.slice(-4)} → ${a.diff_under_code ?? "ยังไม่กำหนด"}`).join(" · ")} ; สูงกว่าลง {data.accounts.map((a) => `${a.code.slice(-4)} → ${a.diff_over_code ?? "ยังไม่กำหนด"}`).join(" · ")}
        {t.ip_gap !== 0 && Math.abs(t.ip_gap) <= 100 && ` · ปรับเศษ IP ${formatBaht(t.ip_gap / 100)} บาท ที่รายที่ AdjRW มากที่สุด`}
      </p>
      {!("error" in letter) && plan.blocks.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-danger">{plan.blocks.map((x) => <li key={x}>{x}</li>)}</ul>
      )}
      {plan.warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-warning">{plan.warnings.map((x) => <li key={x}>{x}</li>)}</ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {confirming ? (
          <>
            <span className="text-sm tabular-nums">
              ยืนยันตัดหนี้เดือนบริการ {monthLabel(data.month)}: รับ {formatBaht((t.op_received + t.ip_received) / 100)} บาท (OP {formatCount(t.op_n)} ราย, IP {formatCount(t.ip_n)} ราย) ทุกรายปิดเป็น 0
            </span>
            <button type="button" disabled={pending} onClick={confirm} className={primary}>{pending ? "กำลังบันทึก…" : "ยืนยัน"}</button>
            <button type="button" disabled={pending} onClick={() => setConfirming(false)} className={btn}>ยังไม่ทำ</button>
          </>
        ) : (
          <>
            <button type="button" disabled={!!blocked} aria-describedby="sss-receipt" onClick={() => setConfirming(true)} className={primary}>ตัดหนี้ประกันสังคม</button>
            {blocked && blocked !== missing ? <p id="sss-receipt" className="text-sm text-warning">{blocked}</p> : <ReceiptNote id="sss-receipt" no={receipt.no} date={receipt.date} missing={missing} />}
          </>
        )}
      </div>
      {(["OP", "IP"] as const).map((s) => (
        <section key={s} aria-labelledby={`sss-${s}`} className="flex flex-col gap-2">
          <h2 id={`sss-${s}`} className="text-title">{s === "OP" ? "ผู้ป่วยนอก (1102050101.301)" : "ผู้ป่วยใน (1102050101.302)"}</h2>
          <SideTable side={s} rows={rows(s)} onToggle={toggle} />
        </section>
      ))}
    </div>
  );
}

export function ArSss() {
  const today = todayIso();
  const { month, set } = useUrlParams(["month"] as const);
  const m = month && month >= SSS_START_MONTH && month <= today.slice(0, 7) ? month : lastEndedMonth(today);
  const { data, error, loading, retry } = useJson<SssPreview>(`/api/fund/ar-sss?${new URLSearchParams({ month: m })}`);
  const [letter, setLetter] = useState<Record<LetterKey, string>>({ op_amount: "", op_visits: "", ip_amount: "", ip_cases: "", ip_adjrw: "", ip_rate: "" });
  // วันที่เริ่มว่างเสมอ (ReceiptNote) และล้างหลังบันทึก
  const [receipt, setReceipt] = useState({ no: "", date: "", transfer: "" });
  const [result, setResult] = useState<Result>();

  function done(r: Result, reload: boolean) {
    setResult(r);
    if (r.ok) setReceipt({ no: "", date: "", transfer: "" });
    if (reload) retry();
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <MonthSelect value={m} from={`${SSS_START_MONTH}-01`} onChange={(v) => (set({ month: v }), setResult(undefined))} label="เดือนบริการ" />
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">เลขที่ใบเสร็จ</span>
          <input value={receipt.no} onChange={(e) => setReceipt((r) => ({ ...r, no: e.target.value }))} aria-label="เลขที่ใบเสร็จ เล่ม/เลขที่" maxLength={50} className={`${FIELD} w-36 text-sm`} />
        </label>
        <ThaiDatePicker label="วันที่ใบเสร็จ" value={receipt.date} onChange={(v) => setReceipt((r) => ({ ...r, date: v }))} min={`${m}-01`} max={today} stepper={false} />
        <ThaiDatePicker label="วันที่โอน" value={receipt.transfer} onChange={(v) => setReceipt((r) => ({ ...r, transfer: v }))} max={today} stepper={false} />
      </div>
      <fieldset className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <legend className="mb-2 text-sm font-medium">หนังสือจัดสรรของ รพ.พุทธชินราช</legend>
        {LETTER.map(([k, label]) => (
          <label key={k} className="flex flex-col gap-1 text-sm">
            <span className="text-muted">{label}</span>
            <input
              value={letter[k]} inputMode="decimal" onChange={(e) => setLetter((l) => ({ ...l, [k]: e.target.value }))}
              className={`${FIELD} w-36 text-right text-sm tabular-nums`}
            />
          </label>
        ))}
      </fieldset>
      <Status result={result} />
      {error ? (
        <Notice title={`โหลดข้อมูลไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
      ) : !data ? (
        <Skeleton rows={6} />
      ) : (
        <div aria-busy={loading} className="flex flex-col gap-4">
          {data.closed_through && <p className="text-sm text-muted">ปิดงวดถึง {monthLabel(data.closed_through)} วันที่ใบเสร็จต้องอยู่หลังงวดที่ปิด</p>}
          <Plan key={data.fingerprint} data={data} letterText={letter} receipt={receipt} onDone={done} />
          {data.batches.length > 0 && (
            <section aria-labelledby="sss-batches" className="flex flex-col gap-2">
              <h2 id="sss-batches" className="text-title">ชุดที่ตัดแล้วของเดือนนี้</h2>
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full border-collapse text-sm tabular-nums">
                  <caption className="sr-only">ชุดตัดหนี้ประกันสังคม (บาท)</caption>
                  <thead className="bg-surface text-left text-grid-head text-muted">
                    <tr>
                      <th className={TH}>ชุด</th>
                      <th className={TH}>ใบเสร็จ</th>
                      <th className={TH}>วันที่โอน</th>
                      <th className={`${TH} ${num}`}>ยอด OP (บาท)</th>
                      <th className={`${TH} ${num}`}>ยอด IP (บาท)</th>
                      <th className={`${TH} ${num}`}>ส่วนต่าง ต่ำกว่า / สูงกว่า (บาท)</th>
                      <th className={TH}>ผู้ตัด</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.batches.map((b) => (
                      <tr key={b.id} className="border-t border-line">
                        <td className={TD}>#{b.id}</td>
                        <td className={TD}>{b.receipt_no}<span className="block text-xs text-muted">{formatThaiDate(b.receipt_date)}</span></td>
                        <td className={TD}>{formatThaiDate(b.transfer_date)}</td>
                        <td className={`${TD} ${num}`}>{formatBaht(Number(b.op_amount))}<span className="block text-xs text-muted">{formatCount(b.counts.op_n ?? 0)} ราย</span></td>
                        <td className={`${TD} ${num}`}>{formatBaht(Number(b.ip_amount))}<span className="block text-xs text-muted">{formatCount(b.counts.ip_n ?? 0)} ราย</span></td>
                        <td className={`${TD} ${num}`}>{formatBaht(b.counts.under ?? 0)} / {formatBaht(b.counts.over ?? 0)}</td>
                        <td className={TD}>{b.created_by}<span className="block text-xs text-muted">{formatThaiDate(b.created_at)} {b.created_at.slice(11, 16)} น.</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
