"use client";

import { createContext, useContext, useId, useState, useTransition } from "react";
import { X } from "lucide-react";
import { DataGrid, gridColumnHelper } from "@/components/data-grid/data-grid";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { PatientName } from "@/components/patient-name/patient-name";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { Money, btn, focusRing, num } from "../_components/ui";
import { ReceiptNote, receiptMissing } from "../_components/receipt-note";
import { FIELD, RECEIPT_UNSURE, checkbox, closeText, primary, send } from "./ar-ledger-extras";
import type { OpenDebt } from "@/app/api/fund/ar-ledger/receipt/debts/route";
import type { ReceiptResult } from "@/app/api/fund/ar-ledger/receipt/route";
import { MAX_RECEIPT_ITEMS, canCloseDiff } from "@/app/api/fund/ar-ledger/receipt/receipt";
import { LEDGER_START } from "@/app/api/fund/ar-sync/ledger";
import { MAX_RECEIPT_NO } from "@/app/api/fund/ar-settle/settle";
import { fiscalYearOf } from "@/app/api/fund/uc-dashboard/dashboard";

/** หนี้ที่เลือก + ยอดรับ (ข้อความในช่อง) + ปิดส่วนต่าง ; คงอยู่ข้ามหน้าและการค้นหา */
type Picked = { debt: OpenDebt; amount: string; close: boolean };
const keyOf = (d: Pick<OpenDebt, "patient_type" | "ref">) => `${d.patient_type}|${d.ref}`;
const MONEY = /^\d+(\.\d{1,2})?$/;
/** ยอดรับเป็นสตางค์ ; diff = ยอดรับ − คงเหลือ (บวก = ได้รับสูงกว่า) ; can = ปิดส่วนต่างได้, closing = จะปิด ; ok = บันทึกได้ (รับเกินคงเหลือต้องปิดส่วนต่าง) ; date ว่าง = ใช้วันนี้ */
const planOf = (p: Picked, date: string) => {
  const cents = MONEY.test(p.amount.trim()) ? Math.round(Number(p.amount) * 100) : 0;
  const diff = cents ? cents - Math.round(p.debt.balance * 100) : 0;
  const can = canCloseDiff(p.debt, diff, fiscalYearOf(p.debt.ref_date) < fiscalYearOf(date || todayIso()));
  const closing = p.close && can && diff !== 0;
  return { cents, diff, can, closing, ok: cents > 0 && (diff <= 0 || closing) };
};

type Selection = { picked: Map<string, Picked>; toggle: (debts: OpenDebt[], on: boolean) => void };
const SelectionContext = createContext<Selection>({ picked: new Map(), toggle: () => {} });

function SelectRow({ debt }: { debt: OpenDebt }) {
  const { picked, toggle } = useContext(SelectionContext);
  const on = picked.has(keyOf(debt));
  return (
    <input
      type="checkbox"
      aria-label={`เลือก ${debt.vn ?? debt.an ?? debt.ref}`}
      checked={on}
      disabled={!on && picked.size >= MAX_RECEIPT_ITEMS}
      onChange={(e) => toggle([debt], e.target.checked)}
      className={checkbox}
    />
  );
}

function SelectPage({ debts }: { debts: OpenDebt[] }) {
  const { picked, toggle } = useContext(SelectionContext);
  const n = debts.filter((d) => picked.has(keyOf(d))).length;
  return (
    <input
      type="checkbox"
      aria-label="เลือกทุกรายในหน้านี้"
      disabled={!debts.length}
      checked={debts.length > 0 && n === debts.length}
      ref={(el) => {
        if (el) el.indeterminate = n > 0 && n < debts.length;
      }}
      onChange={(e) => toggle(debts, e.target.checked)}
      className={checkbox}
    />
  );
}

const col = gridColumnHelper<OpenDebt>();
const dash = <span className="text-muted">–</span>;
const COLUMNS = col.columns([
  col.display({
    id: "select",
    header: (h) => <SelectPage debts={h.table.getRowModel().rows.map((r) => r.original)} />,
    cell: (c) => <SelectRow debt={c.row.original} />,
  }),
  col.accessor("ref_date", { header: "วันรับบริการ/จำหน่าย", cell: (c) => formatThaiDate(c.getValue()), meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("vn", {
    header: "VN/AN",
    enableSorting: false,
    cell: (c) => <span className="whitespace-nowrap tabular-nums">{c.getValue() ?? c.row.original.an} <span className="text-muted">{c.row.original.patient_type}</span></span>,
  }),
  col.accessor("ref", { header: "เลขที่ลูกหนี้", enableSorting: false, cell: (c) => (c.getValue() === c.row.original.an ? dash : c.getValue()), meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("hn", { header: "HN", enableSorting: false, cell: (c) => c.getValue() ?? dash, meta: { className: "whitespace-nowrap tabular-nums" } }),
  col.accessor("patient_name", { header: "ชื่อ-สกุล", enableSorting: false, cell: (c) => <PatientName name={c.getValue()} /> }),
  col.accessor("pttype", { header: "สิทธิ", enableSorting: false, cell: (c) => c.getValue() ?? dash }),
  col.accessor("balance", { header: "คงเหลือ (บาท)", cell: (c) => <Money value={c.getValue()} />, meta: { className: num } }),
]);

/** ใบเสร็จเดียวตัดหลายหนี้ของบัญชีเดียวกัน (บัญชีที่ไม่ตัดด้วย STM/REP) ; route ตรวจคงเหลือ บัญชี และงวดปิดซ้ำใน lock ทำทั้งใบเสร็จหรือไม่ทำเลย */
export function ReceiptBatch({ account, onDone }: { account: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Map<string, Picked>>(new Map());
  const [date, setDate] = useState("");
  const [no, setNo] = useState("");
  const [version, setVersion] = useState(0);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const noteId = useId();

  const toggle = (debts: OpenDebt[], on: boolean) => {
    const next = new Map(picked);
    for (const d of debts) {
      if (!on) next.delete(keyOf(d));
      else if (!next.has(keyOf(d)) && next.size < MAX_RECEIPT_ITEMS) next.set(keyOf(d), { debt: d, amount: d.balance.toFixed(2), close: false });
    }
    setPicked(next);
  };
  const update = (key: string, patch: Partial<Picked>) => setPicked(new Map(picked).set(key, { ...picked.get(key)!, ...patch }));

  const rows = [...picked.entries()].map(([key, p]) => ({ key, p, plan: planOf(p, date) }));
  const invalid = rows.filter(({ plan }) => !plan.ok).length;
  const total = rows.reduce((s, { plan }) => s + (plan.ok ? plan.cents : 0), 0);
  const closing = rows.filter(({ plan }) => plan.closing);
  const sides = [closing.filter(({ plan }) => plan.diff < 0), closing.filter(({ plan }) => plan.diff > 0)].filter((x) => x.length);
  const missing = !rows.length ? "เลือกหนี้อย่างน้อย 1 ราย" : invalid ? `ยอดรับไม่ถูกต้อง ${formatCount(invalid)} ราย` : receiptMissing(no, date, "วันที่รับเงิน");

  function submit() {
    setResult(undefined);
    startTransition(async () => {
      const items = rows.map(({ p, plan }) => ({ patient_type: p.debt.patient_type, ref: p.debt.ref, amount: Number(p.amount), close: plan.closing, balance: p.debt.balance }));
      const r = await send<{ results: ReceiptResult[] }>("/api/fund/ar-ledger/receipt", {
        method: "POST",
        body: JSON.stringify({ items, receipt_date: date, receipt_no: no }),
      });
      const reset = () => {
        setPicked(new Map());
        setDate("");
        setNo("");
        setVersion((v) => v + 1);
        onDone();
      };
      if (!r.ok) {
        if (!r.unsure) return setResult({ ok: false, text: `ยังไม่ได้บันทึก: ${r.error}` });
        setResult({ ok: false, text: RECEIPT_UNSURE });
        return reset();
      }
      const x = r.body.results;
      const sum = (xs: ReceiptResult[], k: "settle" | "diff") => xs.reduce((s, i) => s + Math.round(i[k] * 100), 0) / 100;
      const closed = [x.filter((i) => i.diff > 0), x.filter((i) => i.diff < 0)].filter((xs) => xs.length).map((xs) => ` · ปิดส่วนต่าง ${formatCount(xs.length)} ราย ${closeText(sum(xs, "diff"))}`);
      setResult({
        ok: true,
        text: `บันทึกรับเงินใบเสร็จ ${no.trim()} ${formatCount(x.length)} ราย ${formatBaht(sum(x, "settle"))} บาท${closed.join("")}${x.some((i) => i.shifted) ? " · งวดของวันที่นี้ปิดแล้ว ลงวันแรกของงวดที่เปิด" : ""}`,
      });
      reset();
    });
  }

  return (
    <>
      <button type="button" className={btn} onClick={() => setOpen(true)}>
        บันทึกรับเงินหลายราย
      </button>
      <DetailModal open={open} onClose={() => setOpen(false)} size="wide" title={`บันทึกรับเงินหลายราย · ${account}`}>
        <SelectionContext.Provider value={{ picked, toggle }}>
          <div className="flex flex-col gap-4 text-sm">
            <DataGrid<OpenDebt>
              endpoint="/api/fund/ar-ledger/receipt/debts"
              params={{ account, v: version ? String(version) : "" }}
              localState={{ pageSize: "50" }}
              columns={COLUMNS}
              getRowId={keyOf}
              searchSize="compact"
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
              className="flex flex-col gap-3 border-t border-line pt-4"
            >
              <h3 className="font-semibold">ที่เลือก {formatCount(rows.length)} ราย</h3>
              {rows.some(({ plan }) => !plan.can) && (
                <p className="text-warning">บัญชีนี้ยังไม่กำหนดบัญชีส่วนต่าง จึงปิดส่วนต่างของหนี้ปีงบเดียวกับวันที่รับเงินไม่ได้ รับเงินไม่เกินคงเหลือได้ตามปกติ ให้ผู้ดูแลระบบตั้งที่ บัญชีลูกหนี้ตามสิทธิ หลังการเงินกำหนดรหัสบัญชี</p>
              )}
              {rows.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-line">
                  <table className="w-full border-collapse">
                    <thead className="bg-surface text-left text-grid-head text-muted">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-medium">VN/AN</th>
                        <th scope="col" className="px-3 py-2 font-medium">ชื่อ-สกุล</th>
                        <th scope="col" className={`px-3 py-2 font-medium ${num}`}>คงเหลือ (บาท)</th>
                        <th scope="col" className={`px-3 py-2 font-medium ${num}`}>รับ (บาท)</th>
                        <th scope="col" className="px-3 py-2 font-medium">ปิดส่วนต่าง</th>
                        <th scope="col" className="px-3 py-2"><span className="sr-only">เอาออก</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(({ key, p, plan }) => {
                        const label = p.debt.vn ?? p.debt.an ?? p.debt.ref;
                        return (
                          <tr key={key} className="border-t border-line">
                            <td className="px-3 py-1.5 whitespace-nowrap tabular-nums">{label} <span className="text-muted">{p.debt.patient_type}</span></td>
                            <td className="px-3 py-1.5">{p.debt.patient_name ?? <span className="text-muted">–</span>}</td>
                            <td className={`px-3 py-1.5 ${num}`}><Money value={p.debt.balance} /></td>
                            <td className="px-3 py-1.5 text-right">
                              <input
                                aria-label={`ยอดรับ ${label}`}
                                aria-invalid={!plan.ok}
                                inputMode="decimal"
                                value={p.amount}
                                onChange={(e) => update(key, { amount: e.target.value })}
                                className={`${FIELD} w-32 text-right tabular-nums aria-invalid:border-danger-line`}
                              />
                            </td>
                            <td className="px-3 py-1.5">
                              {plan.can ? (
                                <label className="inline-flex items-center gap-2 whitespace-nowrap tabular-nums">
                                  <input
                                    type="checkbox"
                                    aria-label={`ปิดส่วนต่าง ${label}`}
                                    checked={plan.closing}
                                    disabled={!plan.diff}
                                    onChange={(e) => update(key, { close: e.target.checked })}
                                    className={`${checkbox} disabled:cursor-not-allowed disabled:opacity-40`}
                                  />
                                  {plan.diff !== 0 && <span className="text-muted">{closeText(-plan.diff / 100)}</span>}
                                </label>
                              ) : (
                                <span className="text-muted">–</span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-right">
                              <button type="button" aria-label={`เอา ${label} ออก`} onClick={() => toggle([p.debt], false)} className={`rounded p-1 text-muted hover:bg-hover hover:text-foreground ${focusRing}`}>
                                <X aria-hidden className="size-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 border-line font-semibold">
                        <th scope="row" colSpan={3} className="px-3 py-2 text-left">รวมรับ</th>
                        <td className={`px-3 py-2 ${num}`}>{formatBaht(total / 100)}</td>
                        <td colSpan={2} className="px-3 py-2 font-normal text-muted tabular-nums">
                          {sides.map((xs) => `ปิดส่วนต่าง ${formatCount(xs.length)} ราย ${closeText(-xs.reduce((s, { plan }) => s + plan.diff, 0) / 100)}`).join(" · ")}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap items-end gap-3">
                <ThaiDatePicker label="วันที่รับเงิน" value={date} onChange={setDate} min={LEDGER_START} max={todayIso()} stepper={false} />
                <label className="flex flex-col gap-1">
                  <span className="text-muted">เลขที่ใบเสร็จ</span>
                  <input required maxLength={MAX_RECEIPT_NO} value={no} onChange={(e) => setNo(e.target.value)} className={`${FIELD} w-40`} />
                </label>
                <button type="submit" disabled={pending || !!missing} aria-describedby={noteId} className={primary}>
                  {pending ? "กำลังบันทึก…" : `บันทึกรับเงิน ${formatCount(rows.length)} ราย`}
                </button>
                <ReceiptNote id={noteId} no={no} date={date} missing={missing} />
              </div>
              {result && <p role={result.ok ? "status" : "alert"} className={`tabular-nums ${result.ok ? "text-success" : "text-danger"}`}>{result.text}</p>}
            </form>
          </div>
        </SelectionContext.Provider>
      </DetailModal>
    </>
  );
}
