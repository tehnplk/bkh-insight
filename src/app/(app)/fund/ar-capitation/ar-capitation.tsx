"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { copyable } from "@/components/copy-button/copy-button";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { LEDGER_START } from "@/app/api/fund/ar-sync/ledger";
import { ANYWHERE, type CapRow } from "@/app/api/fund/ar-capitation/capitation";
import type { CapAccountPreview, CapPreview, CapResult } from "@/app/api/fund/ar-capitation/route";
import type { CapWaiting } from "@/app/api/fund/ar-capitation/data";
import type { CapDebtPage } from "@/app/api/fund/ar-capitation/debts/route";
import { Money, Notice, Skeleton, btn, focusRing, num, useJson, useUrlParams } from "../_components/ui";
import { MonthSelect, Status, monthLabel, primary, send } from "../fwf-card/shared";

const TH = "px-3 py-2 font-medium";
const TD = "px-3 py-1.5";
type Result = { ok: boolean; text: string };

/** เดือนเริ่มต้น = เดือนก่อน (เดือนล่าสุดที่จบแล้ว) */
function lastEndedMonth(today: string) {
  const y = +today.slice(0, 4), m = +today.slice(5, 7);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

const col = gridColumnHelper<CapRow>();
const off = { enableSorting: false } as const;
const COLUMNS = col.columns([
  col.accessor("ref_date", { ...off, header: "วันที่ตั้งหนี้", cell: (c) => formatThaiDate(c.getValue()), meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.display({
    id: "key",
    header: "VN/AN",
    cell: (c) => {
      const r = c.row.original;
      return <span className="whitespace-nowrap">{r.patient_type} {copyable(r.an ?? r.vn ?? r.ref, r.an ? "AN" : "VN")}</span>;
    },
  }),
  col.accessor("account_code", { ...off, header: "บัญชีลูกหนี้", meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("balance", { ...off, header: "คงเหลือ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  col.accessor("settle", { ...off, header: "ตัดด้วยเงินโอน (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
  col.accessor("diff", { ...off, header: "ส่วนต่าง (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
]);

function Figures({ items }: { items: [string, number, string?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 xl:grid-cols-7">
      {items.map(([label, v, tone]) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className="text-sm text-muted">{label}</dt>
          <dd className={`text-base font-semibold tabular-nums ${tone ?? ""}`}><Money value={v} /></dd>
        </div>
      ))}
    </dl>
  );
}

/** เงินโอนที่รออยู่พร้อมรายการ เพราะบัญชีที่หน้าเงินโอนแสดงอาจต่างจากบัญชีตอนลงรับ ; text = ทำไมต้องจัดการก่อน */
function Waiting({ rows, text, action }: { rows: CapWaiting[]; text: string; action: string }) {
  if (!rows.length) return null;
  const total = rows.reduce((s, r) => s + Math.round(r.amount * 100), 0) / 100;
  return (
    <div className="flex flex-col gap-1 text-sm tabular-nums">
      <p className="text-warning">
        {text} {formatCount(rows.length)} รายการ {formatBaht(total)} บาท ยังไม่นับในยอดใช้ตัดได้ ·{" "}
        <Link href="/fund/ar-transfer" className={`rounded underline underline-offset-2 ${focusRing}`}>{action}</Link>
      </p>
      <details className="text-muted">
        <summary className={`w-fit cursor-pointer rounded ${focusRing}`}>ดูรายการเงินโอน</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 break-words">
          {rows.map((r, i) => (
            <li key={i}>{formatThaiDate(r.transfer_date)} · {[r.ref_doc_no, r.fund_name].filter(Boolean).join(" · ") || "ไม่มีเลขที่เอกสาร"} · {formatBaht(r.amount)} บาท</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

type Mode = "auto" | "settle" | "short";

function AccountSection({ a, data, onOpen, onDone }: { a: CapAccountPreview; data: CapPreview; onOpen: () => void; onDone: (r: Result) => void }) {
  const [confirming, setConfirming] = useState<Mode | null>(null);
  const [pending, startTransition] = useTransition();
  const t = a.totals, any = a.anywhere;
  const money = any ? "เงิน OP ANYWHERE" : "เหมาจ่าย";
  const sure = a.waiting.filter((w) => !w.unknown), unsure = a.waiting.filter((w) => w.unknown);
  const label = (mode: Mode) => (mode === "settle" ? `ตัดด้วย${money} สิ้นเดือน ${monthLabel(data.month)}` : mode === "short" ? `ลงส่วนที่เงินไม่พอเป็นส่วนต่าง ${a.clear_short_code}` : `ตัดหนี้สิ้นเดือน ${monthLabel(data.month)}`);
  const sum = (mode: Mode) => (mode === "short" ? any!.short : t);

  function confirm(mode: Mode) {
    startTransition(async () => {
      const r = await send<CapResult>("/api/fund/ar-capitation", "POST", { month: data.month, account: a.code, ...(any && { mode }) });
      setConfirming(null);
      if (!r.ok) return onDone({ ok: false, text: `${a.code === "ANYWHERE" ? "OP ANYWHERE" : a.code}: ${r.error}` });
      const x = r.body;
      onDone({
        ok: true,
        text: `ชุด ${x.batch_ids.map((id) => `#${id}`).join(", ")}: ตัดด้วย${money} ${formatCount(x.settle_n)} ราย ${formatBaht(x.settle_amount)} บาท · ลงส่วนต่าง ${formatCount(x.diff_n)} ราย ${formatBaht(x.diff_amount)} บาท${x.shifted ? ` · ${formatCount(x.shifted)} รายการลงวันแรกของงวดที่เปิด` : ""}`,
      });
    });
  }

  /** ปุ่มยืนยันหนึ่งแบบ ; blocked = เหตุที่ยืนยันไม่ได้ (รายละเอียดเงินรอออกใบเสร็จอยู่ในบรรทัดเตือนด้านบนแล้ว) */
  function action(mode: Mode, blocked: string | null, main: boolean) {
    const cls = main ? primary : btn;
    const id = `cap-${a.code}-${mode}-blocked`;
    if (confirming === mode)
      return (
        <>
          <span className="text-sm">
            ยืนยัน{label(mode)}: ตัดด้วย{money} {formatBaht(sum(mode).settle)} บาท และลงส่วนต่าง {formatBaht(sum(mode).diff)} บาท
          </span>
          <button type="button" disabled={pending} onClick={() => confirm(mode)} className={primary}>{pending ? "กำลังบันทึก…" : "ยืนยัน"}</button>
          <button type="button" disabled={pending} onClick={() => setConfirming(null)} className={btn}>ยังไม่ทำ</button>
        </>
      );
    if (confirming) return null;
    if (!blocked) return <button type="button" onClick={() => setConfirming(mode)} className={cls}>{label(mode)}</button>;
    if (!data.ended) return null;
    return (
      <>
        <button type="button" disabled aria-describedby={id} className={cls}>{label(mode)}</button>
        <span id={id} className="text-sm text-muted">{
          a.waiting.length > 0 && !(data.closed_through && data.month <= data.closed_through)
            ? [...(sure.length ? ["ลงรับเงินโอนก่อนตัดหนี้"] : []), ...(unsure.length ? ["บัญชีของรายการยังไม่แน่ชัด"] : [])].join(" · ")
            : blocked
        }</span>
      </>
    );
  }

  return (
    <section aria-labelledby={`cap-${a.code}`} className="flex flex-col gap-3 rounded-lg border border-line px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={`cap-${a.code}`} className="text-title">{any ? a.name : `${a.code} ${a.name}`}</h2>
        <span className="text-sm text-muted tabular-nums">
          {any && `${any.accounts.join(" · ")} · `}ตัดกับ {a.clear_code}{any && " (เงิน OP ANYWHERE)"} · ส่วนต่าง {a.clear_short_code ?? <span className="text-warning">ยังไม่กำหนด</span>}
        </span>
      </div>
      <Figures
        items={[
          [`รับ${any ? "เงิน OP ANYWHERE" : "โอน"}ในปีงบถึง ${formatThaiDate(data.month_end)} (บาท)`, a.pool_received],
          ["ตัดหนี้ไปแล้วในปีงบ (บาท)", a.pool_used],
          ["ใช้ตัดได้ (บาท)", a.pool_before],
          [`หนี้คงเหลือ ${formatCount(t.n)} ราย (บาท)`, t.balance],
          [`ตัดด้วย${money} (บาท)`, t.settle],
          any ? ["เงินไม่พอ ยังค้าง (บาท)", any.short.diff, any.short.diff > 0 ? "text-warning" : undefined] : ["ลงส่วนต่าง (บาท)", t.diff, t.diff > 0 ? "text-danger" : undefined],
          [`${any ? "เงิน OP ANYWHERE" : "เหมาจ่าย"}คงเหลือหลังตัด (บาท)`, a.pool_after],
        ]}
      />
      <Waiting rows={sure} text={`เงินโอนที่จะเข้า ${a.clear_code}${any ? " (OP ANYWHERE)" : ""} เมื่อลงรับ ซึ่งโอนถึง ${formatThaiDate(data.month_end)} รอออกใบเสร็จ`} action="ลงรับที่หน้าเงินโอนที่ได้รับ" />
      <Waiting rows={unsure} text={`บัญชีของรายการยังไม่แน่ชัด อาจเข้า ${a.clear_code} เงินโอนถึง ${formatThaiDate(data.month_end)} รอออกใบเสร็จ`} action="ให้ผู้ดูแลจับคู่กองทุนที่หน้าเงินโอนที่ได้รับ" />
      <div className="flex flex-wrap items-center gap-2">
        {t.n > 0 && !confirming && <button type="button" onClick={onOpen} className={btn}>ดูรายหนี้ {formatCount(t.n)} ราย</button>}
        {any ? (
          <>
            {action("settle", a.blocked, true)}
            {any.short.diff > 0 && action("short", any.blocked, false)}
          </>
        ) : (
          action("auto", a.blocked, true)
        )}
      </div>
    </section>
  );
}

export function ArCapitation() {
  const today = todayIso();
  const { month, set } = useUrlParams(["month"] as const);
  const m = month && month >= LEDGER_START.slice(0, 7) && month <= today.slice(0, 7) ? month : lastEndedMonth(today);
  const { data, error, loading, retry } = useJson<CapPreview>(`/api/fund/ar-capitation?${new URLSearchParams({ month: m })}`);
  const [result, setResult] = useState<Result>();
  const [open, setOpen] = useState<CapAccountPreview | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <MonthSelect value={m} from={LEDGER_START} onChange={(v) => (set({ month: v }), setResult(undefined))} label="สิ้นเดือน" />
      <Status result={result} />
      {error ? (
        <Notice title={`โหลดข้อมูลไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />
      ) : !data ? (
        <Skeleton rows={6} />
      ) : (
        <div aria-busy={loading} className="flex flex-col gap-4">
          {!data.ended && <p className="text-sm text-muted">เดือนนี้ยังไม่จบ แสดงตัวอย่างถึงวันนี้ ยืนยันได้เมื่อจบเดือน</p>}
          {!data.accounts.some((a) => !a.anywhere) && <Notice title="ยังไม่มีบัญชีลูกหนี้ที่กำหนดบัญชีตัดเหมาจ่าย" />}
          {data.accounts.map((a) => (
            <AccountSection key={`${a.code}:${data.month}`} a={a} data={data} onOpen={() => setOpen(a)} onDone={(r) => (setResult(r), retry())} />
          ))}
          {data.batches.length > 0 && (
            <section aria-labelledby="cap-batches" className="flex flex-col gap-2">
              <h2 id="cap-batches" className="text-title">ชุดที่ตัดแล้ว</h2>
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full border-collapse text-sm tabular-nums">
                  <caption className="sr-only">ชุดตัดหนี้ด้วยเงินเหมาจ่ายและเงิน OP ANYWHERE (บาท)</caption>
                  <thead className="bg-surface text-left text-grid-head text-muted">
                    <tr>
                      <th className={TH}>ชุด</th>
                      <th className={TH}>สิ้นเดือน</th>
                      <th className={TH}>บัญชีลูกหนี้</th>
                      <th className={`${TH} ${num}`}>ใช้ตัดได้ (บาท)</th>
                      <th className={`${TH} ${num}`}>ตัดด้วยเงินโอน (บาท)</th>
                      <th className={`${TH} ${num}`}>ส่วนต่าง (บาท)</th>
                      <th className={TH}>ผู้ตัด</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.batches.map((b) => (
                      <tr key={b.id} className="border-t border-line">
                        <td className={TD}>#{b.id}</td>
                        <td className={TD}>{monthLabel(b.month)}</td>
                        <td className={TD}>{b.account_code}<span className="block text-xs text-muted">{b.clear_code} · {b.clear_short_code}{ANYWHERE.accounts.includes(b.account_code) && " · OP ANYWHERE"}</span></td>
                        <td className={`${TD} ${num}`}><Money value={Number(b.pool_before)} /></td>
                        <td className={`${TD} ${num}`}>{formatBaht(b.counts.settle_amount ?? 0)}<span className="block text-xs text-muted">{formatCount(b.counts.settle_n ?? 0)} ราย</span></td>
                        <td className={`${TD} ${num}`}>{formatBaht(b.counts.diff_amount ?? 0)}<span className="block text-xs text-muted">{formatCount(b.counts.diff_n ?? 0)} ราย</span></td>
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
      <DetailModal open={!!open} onClose={() => setOpen(null)} size="wide" title={open ? `${open.anywhere ? "OP ANYWHERE" : open.code} · แผนตัดหนี้สิ้นเดือน ${monthLabel(m)}${open.anywhere ? " (ส่วนต่าง = เมื่อกดลงส่วนที่เงินไม่พอ)" : ""}` : ""}>
        {open && (
          <div className="flex min-h-0 flex-1 flex-col">
            <DataGrid<CapRow, CapDebtPage>
              key={`${open.code}:${m}`}
              endpoint="/api/fund/ar-capitation/debts"
              params={{ month: m, account: open.code }}
              localState={{ pageSize: "50" }}
              columns={COLUMNS}
              getRowId={(r) => `${r.patient_type}:${r.ref}`}
              searchSize="compact"
              fitScreen
            />
          </div>
        )}
      </DetailModal>
    </div>
  );
}
