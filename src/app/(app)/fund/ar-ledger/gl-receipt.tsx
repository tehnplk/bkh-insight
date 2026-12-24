"use client";

import { useState, useTransition } from "react";
import { copyable } from "@/components/copy-button/copy-button";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { formatBaht, formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { Money, Notice, Skeleton, btn, focusRing, num, useJson } from "../_components/ui";
import { MAX_DECIDE_IDS } from "@/app/api/fund/ar-adjust/adjust";
import { GL_ARREARS_WARN, GL_START } from "@/app/api/fund/ar-gl/gl";
import type { GlExportPage, GlExportRow } from "@/app/api/fund/ar-gl/receipt/history";
import { MAX_NOTE } from "@/app/api/fund/ar-transfer/transfer";

const URL_HISTORY = "/api/fund/ar-gl/receipt/history";
const EARLY_ID = "gl-early";
const OPEN_ID = "gl-open";
/** สมุดที่ส่งออกได้ ทุกสมุด POST เพราะบันทึกประวัติกันนำเข้าซ้ำ ; find = สิ่งที่ให้ค้นใน GL ก่อนใช้ไฟล์ที่เคยส่งออก */
const BOOKS = [
  { label: "สมุดขาย", url: "/api/fund/ar-gl", book: "sales", file: "gl-sales", busy: "กำลังสร้างไฟล์ GL…", find: "ใบสำคัญของวันนั้น" },
  { label: "สมุดทั่วไป", url: "/api/fund/ar-gl", book: "general", file: "gl-general", busy: "กำลังสร้างไฟล์ GL…", find: "ใบสำคัญของวันนั้น" },
  { label: "กลับรายการค้างชำระ", url: "/api/fund/ar-gl", book: "arrears", file: "gl-arrears", busy: "กำลังสร้างไฟล์ GL…", find: "ใบสำคัญวันสิ้นเดือน" },
  { label: "สมุดเงินรับ", url: "/api/fund/ar-gl/receipt", book: undefined, file: "gl-receipt", busy: "กำลังเทียบ SMT และสร้างไฟล์…", find: "เลขที่ใบเสร็จ" },
] as const;
type Book = (typeof BOOKS)[number];
const TH = "px-3 py-2.5 font-medium";
const TD = "px-3 py-1.5 align-top";
const checkbox = `size-4 cursor-pointer accent-accent disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;
const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;
const thaiDateTime = (s: string) => `${formatThaiDate(s)} ${s.slice(11, 16)} น.`;

/** ปุ่มส่งออกสมุดขาย/สมุดทั่วไป/สมุดเงินรับและประวัติ วางในแถวปุ่ม (flex-wrap) ของสมุดรายวัน ; ข้อความผลลัพธ์ขึ้นบรรทัดใหม่ท้ายแถว */
export function GlExports({ month, monthText }: { month: string; monthText: string }) {
  const early = month < GL_START.slice(0, 7);
  // รวมใบเสร็จทั้งเดือนเป็นใบเดียว จึงส่งออกได้เมื่อจบเดือน (route ตรวจซ้ำ)
  const running = month >= todayIso().slice(0, 7);
  const [busy, setBusy] = useState<Book>();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; again?: string }>();

  // POST เพราะบันทึกประวัติส่งออก แล้วดาวน์โหลดจาก blob
  async function exportFiles(b: Book) {
    setBusy(b);
    setResult(undefined);
    const res = await fetch(b.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month, book: b.book }) }).catch(() => null);
    const blob = res?.ok ? await res.blob().catch(() => null) : null;
    if (res && blob) {
      const url = URL.createObjectURL(blob);
      Object.assign(document.createElement("a"), { href: url, download: `${b.file}-${month}.zip` }).click();
      URL.revokeObjectURL(url);
      const count = (h: string) => Number(res.headers.get(h));
      const again = count("X-Gl-Again"), held = count("X-Gl-Held");
      setResult({
        ok: true,
        text: `${b.label}: ไฟล์ใหม่ ${formatCount(count("X-Gl-New"))} ไฟล์ (โฟลเดอร์ new)${held ? ` · ไม่ปล่อย ${formatCount(held)} ใบ ดูเหตุผลใน summary.xlsx` : ""}`,
        again: again ? `เคยส่งออก ยังไม่ยืนยัน ${formatCount(again)} ไฟล์ (โฟลเดอร์ already-exported) อาจนำเข้าไปแล้ว ค้น${b.find}ใน GL ว่ายังไม่มีก่อนใช้` : undefined,
      });
      setOpen(true);
    } else {
      const body = res && !res.ok ? await res.json().catch(() => null) : null;
      setResult({ ok: false, text: `ส่งออก GL (${b.label}) ไม่สำเร็จ: ${body?.error ?? (res && !res.ok ? `HTTP ${res.status}` : "ดาวน์โหลดไม่ครบ กดส่งออกใหม่ได้ ไฟล์เดิมไม่นับซ้ำ")}` });
    }
    setBusy(undefined);
  }

  return (
    <>
      {BOOKS.map((b) => {
        const waiting = !early && running && b.book === "arrears";
        return (
          <button key={b.label} type="button" className={`${btn} ${early || waiting ? "disabled:cursor-not-allowed" : "disabled:cursor-wait"} disabled:opacity-60`} onClick={() => exportFiles(b)} disabled={early || waiting || !!busy} aria-describedby={early ? EARLY_ID : waiting ? OPEN_ID : undefined}>
            {busy === b ? b.busy : `ส่งออก GL (${b.label})`}
          </button>
        );
      })}
      {!early && <button type="button" className={btn} onClick={() => setOpen(true)}>ประวัติส่งออก GL</button>}
      {early && <p id={EARLY_ID} className="order-last basis-full text-sm text-muted">ส่งออก GL ได้ตั้งแต่งวด ต.ค. 2569 เพราะก่อนนั้นการเงินลง GL ด้วยวิธีเดิมแล้ว</p>}
      {!early && <p id={OPEN_ID} className="order-last basis-full text-sm text-muted">{running ? "กลับรายการค้างชำระส่งออกได้เมื่อจบเดือน" : GL_ARREARS_WARN}</p>}
      {result && (
        <p role={result.ok ? "status" : "alert"} className={`order-last basis-full text-sm ${result.ok ? "text-success" : "text-danger"}`}>
          {result.text}
          {result.again && <span className="block text-warning">{result.again}</span>}
        </p>
      )}
      <DetailModal open={open} onClose={() => setOpen(false)} size="wide" title={`ประวัติส่งออก GL · ${monthText}`}>
        {open && (
          <div className="flex flex-col gap-4">
            {result && (
              <p className={`text-sm ${result.ok ? "text-success" : "text-danger"}`}>
                {result.text}
                {result.again && <span className="block text-warning">{result.again}</span>}
              </p>
            )}
            <ol className="list-decimal pl-5 text-sm">
              <li>ก่อนนำเข้าทุกไฟล์ ค้นใน GL ว่ายังไม่มีใบนี้ (ใบเสร็จค้นด้วยเลขที่ สมุดขายและสมุดทั่วไปค้นด้วยวันที่) แล้วล้างตาราง TB1</li>
              <li>{GL_ARREARS_WARN}</li>
              <li>นำเข้าใบเสร็จแล้วกรอกเลขที่ใบเสร็จใน RefID1 ของบรรทัดเงินฝาก</li>
              <li>เลือกรายการที่นำเข้าแล้วในตาราง แล้วกดยืนยันนำเข้าแล้ว</li>
            </ol>
            <History month={month} />
          </div>
        )}
      </DetailModal>
    </>
  );
}

/** ชื่อชนิดของ record ; receipt/manual ใช้เลขที่ใบเสร็จ ที่เหลือใช้วันที่ */
const KIND_LABEL: Record<GlExportRow["kind"], string> = { receipt: "ใบเสร็จ", manual: "ใบเสร็จ (บันทึกเอง)", diff: "ปิดส่วนต่าง", sales: "สมุดขาย", general: "สมุดทั่วไป", arrears: "กลับรายการค้างชำระ" };
const byReceipt = (r: GlExportRow) => r.kind === "receipt" || r.kind === "manual";
const rowName = (r: GlExportRow) => `${KIND_LABEL[r.kind]} ${byReceipt(r) ? r.key : formatThaiDate(r.doc_date)}`;

function Status({ r }: { r: GlExportRow }) {
  if (r.void_at)
    return (
      <span className="text-muted">
        ยกเลิกแล้ว
        <span className="block text-xs">{r.void_by} {thaiDateTime(r.void_at)} · {r.void_reason}</span>
        {r.confirmed_at && <span className="block text-xs">เคยยืนยันนำเข้าโดย {r.confirmed_by} {thaiDateTime(r.confirmed_at)}</span>}
      </span>
    );
  if (!r.confirmed_at) return <span className="text-warning">ยังไม่ยืนยันนำเข้า</span>;
  return <span className="text-success">นำเข้าแล้ว<span className="block text-xs text-muted">{r.confirmed_by} {thaiDateTime(r.confirmed_at)}</span></span>;
}

function History({ month }: { month: string }) {
  const { data, error, retry } = useJson<GlExportPage>(`${URL_HISTORY}?${new URLSearchParams({ month })}`);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<"confirm" | "void">();
  const [reason, setReason] = useState("");
  const [notInGl, setNotInGl] = useState(false);
  const [reversed, setReversed] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string }>();

  if (error) return <Notice title={`โหลดประวัติไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  if (!data) return <Skeleton rows={4} />;

  // รายการที่ยืนยันแล้วเลือกได้เฉพาะผู้ดูแลระบบ (ใช้ยกเลิกเท่านั้น) route ตรวจซ้ำ
  const canPick = (r: GlExportRow) => !r.void_at && (!r.confirmed_at || data.admin);
  const waiting = data.rows.filter((r) => !r.void_at && !r.confirmed_at);
  const chosen = data.rows.filter((r) => canPick(r) && picked.has(r.id));
  const confirmed = chosen.filter((r) => r.confirmed_at);
  const unconfirmed = chosen.filter((r) => !r.confirmed_at);
  const n = `${formatCount(chosen.length)} รายการ`;
  const tooMany = chosen.length > MAX_DECIDE_IDS;
  const blocked = tooMany ? `เลือกได้ครั้งละไม่เกิน ${formatCount(MAX_DECIDE_IDS)} รายการ` : confirmed.length ? "มีรายการที่นำเข้าแล้ว จึงยืนยันซ้ำไม่ได้" : "";
  const toggle = (rows: GlExportRow[], on: boolean) =>
    setPicked((s) => {
      const next = new Set(s);
      for (const r of rows) {
        if (on) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
  const start = (s: "confirm" | "void") => {
    setResult(undefined);
    setReason("");
    setNotInGl(false);
    setReversed(false);
    setStep(s);
  };
  const submit = () =>
    startTransition(async () => {
      const ids = chosen.map((r) => r.id);
      const res = await fetch(URL_HISTORY, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(step === "confirm" ? { action: step, ids } : { action: step, ids, reason, not_in_gl: notInGl, reversed }),
      }).catch(() => null);
      if (res?.ok) {
        setResult({ ok: true, text: step === "confirm" ? `ยืนยันนำเข้าแล้ว ${n}` : `ยกเลิกประวัติแล้ว ${n} กดส่งออก GL ของสมุดนั้นเพื่อสร้างไฟล์ใหม่` });
        setPicked(new Set());
        setStep(undefined);
      } else {
        const body = await res?.json().catch(() => null);
        setResult({ ok: false, text: body?.error ?? `บันทึกไม่สำเร็จ${res ? ` (HTTP ${res.status})` : ""}` });
        if (res?.status !== 409 && res?.status !== 404) return;
        // สถานะเปลี่ยนไปแล้ว ให้เลือกใหม่จากข้อมูลล่าสุด
        setStep(undefined);
      }
      retry();
    });

  return (
    <section className="flex flex-col gap-3">
      {result && <p role={result.ok ? "status" : "alert"} className={`text-sm ${result.ok ? "text-success" : "text-danger"}`}>{result.text}</p>}
      {data.rows.length === 0 ? (
        <p className="text-sm text-muted">งวดนี้ยังไม่มีไฟล์ที่ส่งออก ถ้ากดส่งออกแล้วให้ดูเหตุผลที่ไม่ปล่อยใน summary.xlsx</p>
      ) : (
        <>
          {!step ? (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={primary} disabled={!chosen.length || !!blocked} aria-describedby={blocked ? "gl-blocked" : undefined} onClick={() => start("confirm")}>
                ยืนยันนำเข้าแล้ว{chosen.length > 0 && ` ${n}`}
              </button>
              <button type="button" className={`${btn} disabled:cursor-not-allowed disabled:opacity-60`} disabled={!chosen.length || tooMany} aria-describedby={tooMany ? "gl-blocked" : undefined} onClick={() => start("void")}>
                ยกเลิกประวัติ{chosen.length > 0 && ` ${n}`}
              </button>
              {blocked && <span id="gl-blocked" className="text-sm text-muted">{blocked}</span>}
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
              className="flex flex-col gap-3 rounded-lg border border-line bg-surface-sunken p-4 text-sm"
            >
              {step === "confirm" ? (
                <p>ยืนยันว่านำเข้า {n} Dr รวม {formatBaht(chosen.reduce((s, r) => s + Math.round(r.dr * 100), 0) / 100)} บาท ใน GL แล้ว ส่งออกครั้งต่อไปจะไม่มีไฟล์ของรายการนี้อีก</p>
              ) : (
                <>
                  <p>ยกเลิกประวัติ {n}: {chosen.map(rowName).join(", ")}</p>
                  {unconfirmed.length > 0 && (
                    <>
                      <p className="text-warning">อย่าใช้ไฟล์เดิมอีก เพราะส่งออกใหม่จะได้ไฟล์อีกชุด ถ้านำเข้าทั้งสองไฟล์ ยอดจะซ้ำ: {unconfirmed.map(rowName).join(", ")}</p>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" required checked={notInGl} onChange={(e) => setNotInGl(e.target.checked)} className={checkbox} />
                        ค้นใน GL แล้วไม่พบใบนี้{unconfirmed.length > 1 && "ทุกรายการ"}
                      </label>
                    </>
                  )}
                  {confirmed.length > 0 && (
                    <>
                      <p className="text-danger">ต้องลบหรือกลับใบสำคัญใน GL ก่อน ไม่งั้นส่งออกแล้วนำเข้าใหม่จะลงยอดซ้ำ: {confirmed.map(rowName).join(", ")}</p>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" required checked={reversed} onChange={(e) => setReversed(e.target.checked)} className={checkbox} />
                        ลบหรือกลับใบสำคัญเหล่านี้ใน GL แล้ว
                      </label>
                    </>
                  )}
                  <label className="flex flex-col gap-1">
                    <span className="text-muted">เหตุผลที่ยกเลิก</span>
                    <input required maxLength={MAX_NOTE} pattern=".*\S.*" value={reason} onChange={(e) => setReason(e.target.value)} className={`h-9 min-w-0 rounded-md border border-line bg-surface px-3 ${focusRing}`} />
                  </label>
                </>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={pending} className={primary}>{pending ? "กำลังบันทึก…" : step === "confirm" ? `ยืนยันนำเข้าแล้ว ${n}` : `ยกเลิกประวัติ ${n}`}</button>
                <button type="button" disabled={pending} className={btn} onClick={() => setStep(undefined)}>กลับไปเลือกรายการ</button>
              </div>
            </form>
          )}
          <div className="relative overflow-x-auto rounded-lg border border-line">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">ประวัติส่งออก GL</caption>
              <thead className="bg-surface text-left text-grid-head text-muted">
                <tr>
                  <th scope="col" className={`${TH} w-8`}>
                    {waiting.length > 0 && (
                      <input
                        type="checkbox"
                        aria-label="เลือกรายการที่ยังไม่ยืนยันนำเข้าทั้งหมด"
                        checked={waiting.every((r) => picked.has(r.id))}
                        disabled={!!step}
                        onChange={(e) => toggle(waiting, e.target.checked)}
                        className={checkbox}
                      />
                    )}
                  </th>
                  <th scope="col" className={TH}>ใบ (เลขที่ใบเสร็จ = RefID1)</th>
                  <th scope="col" className={TH}>วันที่</th>
                  <th scope="col" className={`${TH} ${num}`}>เงินเข้า (บาท)</th>
                  <th scope="col" className={`${TH} ${num}`}>Dr รวม (บาท)</th>
                  <th scope="col" className={TH}>ไฟล์</th>
                  <th scope="col" className={TH}>ผู้ส่งออก</th>
                  <th scope="col" className={TH}>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className="border-t border-line hover:bg-surface-sunken">
                    <td className={TD}>
                      {canPick(r) && <input type="checkbox" aria-label={`เลือก${rowName(r)}`} checked={picked.has(r.id)} disabled={!!step} onChange={(e) => toggle([r], e.target.checked)} className={checkbox} />}
                    </td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>
                      {byReceipt(r) ? copyable(r.key, "เลขที่ใบเสร็จ") : <span className="text-muted">{KIND_LABEL[r.kind]}</span>}
                      {r.kind === "manual" && <span className="block text-xs text-muted">บันทึกเอง</span>}
                    </td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>{formatThaiDate(r.doc_date)}</td>
                    <td className={`${TD} ${num}`}><Money value={r.money} /></td>
                    <td className={`${TD} ${num}`}><Money value={r.dr} /></td>
                    <td className={TD}>{r.file_name}</td>
                    <td className={`${TD} whitespace-nowrap`}>{r.exported_by}<span className="block text-xs text-muted tabular-nums">{thaiDateTime(r.exported_at)}</span></td>
                    <td className={TD}><Status r={r} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
