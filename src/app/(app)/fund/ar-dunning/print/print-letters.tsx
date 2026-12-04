"use client";

import { useLayoutEffect, useRef } from "react";
import localFont from "next/font/local";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Printer } from "lucide-react";
import { Segmented } from "@/app/(app)/quality/pending/segmented";
import {
  ENVELOPES, LETTER_FORMS, bankLines, envelopeAddress, fillText, itemDate, letterForm, letterIntro, lines, orgLines, printUrl, thaiBaht, thaiDigits,
  thaiMonthYear, type LetterForm,
} from "@/app/api/fund/ar-dunning/dunning";
import type { PrintPayload } from "@/app/api/fund/ar-dunning/letters/route";
import { usePersistedFilter } from "@/lib/persisted-filter";
import { SELECT } from "../../fwf-card/shared";
import { Notice, Skeleton, btn, useJson } from "../../_components/ui";
import { fitLine } from "./fit-line";

// หนังสือราชการ: TH SarabunIT๙ 16pt ตามระเบียบงานสารบรรณ (ฟอนต์แห่งชาติของ DIP/SIPA แจกจ่ายได้ ห้ามขายแยก)
// line-height 1.13 = ascent+descent+lineGap ของฟอนต์ (hhea 850/250/30) ใกล้ระยะ single ของ Word ; แถวตาราง 1 ให้ค้าง 8 รายการยังพอดีหน้า A4
// (ข้อยกเว้นของ type scale ใน globals.css เพราะเป็นกระดาษ ไม่ใช่ UI)
const sarabunIT = localFont({
  src: [
    { path: "./fonts/THSarabunIT9-Regular.ttf", weight: "400", style: "normal" },
    { path: "./fonts/THSarabunIT9-Italic.ttf", weight: "400", style: "italic" },
    { path: "./fonts/THSarabunIT9-Bold.ttf", weight: "700", style: "normal" },
    { path: "./fonts/THSarabunIT9-BoldItalic.ttf", weight: "700", style: "italic" },
  ],
});

type Doc = "letter" | "envelope";
type Data = PrintPayload;
type L = Data["letters"][number];

/**
 * กระดาษเป็นสีสว่างเสมอ (ค่าเดียวกับ :root ใน globals.css) แม้หน้าจอเปิดธีมมืด ; ตอนพิมพ์ซ่อน sidebar/topbar แบบ ar-report
 * ตอนพิมพ์หนังสือใช้ขอบของ @page แทน padding ทุกหน้าที่ตารางไหลต่อจึงมีขอบเท่ากัน
 * ตอนพิมพ์ตัวห่อเป็น block ธรรมดา (ไม่ใช้ flex/overflow:auto ที่ทำให้การตัดหน้าของ Chrome ไม่แน่นอน) และตัดหน้าหลังฉบับที่ไม่ใช่ฉบับสุดท้ายเท่านั้น กันหน้าท้ายว่าง
 * หน้าเดียว (ค้างราว 8 รายการ): ส่วนท้ายชิดล่างของหน้า ; เกินหน้า: ส่วนท้ายต่อจากเนื้อหาบนหน้าสุดท้าย (min-height หลายหน้าดันเกินไปอีกหน้าเพราะช่องว่างตอนตัดหน้า)
 */
const css = (doc: Doc, env: { w: number; h: number }) => `
.dun-paper { color-scheme: light; --surface: #ffffff; --foreground: #18201b; --line: #c9cfc6; --muted: #5c665f; --danger: #b42318;
  background: var(--surface); color: var(--foreground); font-size: 16pt; line-height: 1.13; box-shadow: 0 1px 3px rgb(0 0 0 / 0.12); }
.dun-letter { width: 210mm; min-height: 297mm; padding: 15mm 20mm 10mm 30mm; display: flex; flex-direction: column; }
.dun-env { width: ${env.w}mm; height: ${env.h}mm; padding: 10mm 14mm; position: relative; }
.dun-paper table { border-collapse: collapse; width: 100%; line-height: 1; }
.dun-paper th, .dun-paper td { border: 1px solid var(--foreground); padding: 0 6pt; }
.dun-paper tr, .dun-keep { break-inside: avoid; }
.dun-indent { text-indent: 2.5cm; }
.dun-fit { display: block; white-space: nowrap; }
@media print {
  @page { size: ${doc === "letter" ? "A4 portrait; margin: 15mm 20mm 10mm 30mm" : `${env.w}mm ${env.h}mm; margin: 0`}; }
  html, body { height: auto !important; background: #ffffff !important; }
  :has(> #main) > :not(#main), :has(> aside + div > #main) > aside { display: none !important; }
  :has(> #main), :has(> aside + div > #main) { display: block !important; height: auto !important; overflow: visible !important; margin: 0 !important; border: 0 !important; border-radius: 0 !important; }
  #main { overflow: visible !important; padding: 0 !important; }
  .dun-wrap, .dun-stack { display: block !important; overflow: visible !important; }
  .dun-paper { box-shadow: none; }
  .dun-paper:not(:last-child) { break-after: page; }
  .dun-letter { width: auto; padding: 0; min-height: 268mm; }
}`;

const img = (data: Data, kind: string) => (data.images.includes(kind) ? `/api/fund/ar-dunning/image?kind=${kind}` : null);
const QR = { width: "2.6cm", height: "2.6cm", objectFit: "contain" } as const;
const FORM_KEYS = ["form"] as const;

/** บรรทัดเดียวเสมอ: ย่อตัวอักษรให้พอดีพื้นที่พิมพ์ (วัดใหม่เมื่อฟอนต์โหลดเสร็จและก่อนพิมพ์) */
function FitLine({ children, style }: { children: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => fitLine(el);
    fit();
    void document.fonts.ready.then(fit);
    window.addEventListener("beforeprint", fit);
    return () => window.removeEventListener("beforeprint", fit);
  }, [children]);
  return <p ref={ref} className="dun-fit" style={style}>{children}</p>;
}

/** แบบ 2 ต่างจากแบบ 1: ตารางเสมอ (letterIntro) และ QR Line ย้ายลงซ้ายล่างเหนือหน่วยงาน, QR ชำระเงินมีข้อความกำกับสีแดง */
function Letter({ data, l, form }: { data: Data; l: L; form: LetterForm }) {
  const s = data.setting;
  const logo = img(data, "logo"), sign = img(data, "signature"), qrPay = img(data, "qr_pay"), qrLine = img(data, "qr_line");
  const intro = letterIntro(l.items, s.org_name, form);
  const two = form === "2";
  const lineQr = qrLine && (
    <>
      <p>{thaiDigits(s.line_caption)}</p>
      {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login */}
      <img src={qrLine} alt="" style={QR} />
    </>
  );
  const closing = (
    <>
      <p className="dun-indent" style={{ marginTop: "4pt" }}>{fillText(s.body_closing, s)}</p>
      {s.banks.length > 0 && (
        <div style={{ marginTop: "4pt", textAlign: "center", fontWeight: 700 }}>
          {s.banks.flatMap((b, i) => bankLines(b, !!qrLine).map((x, j) => <p key={`${i}-${j}`}>{x}</p>))}
        </div>
      )}
    </>
  );
  const signature = (
    <div style={{ textAlign: "center" }}>
      <p>ขอแสดงความนับถือ</p>
      {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login */}
      {sign ? <img src={sign} alt="" style={{ height: "1.4cm", margin: "2pt auto" }} /> : <div style={{ height: "1.6cm" }} />}
      {s.signer_name && <p>({s.signer_name})</p>}
      {lines(s.signer_position).map((p, i) => <p key={i}>{thaiDigits(p)}</p>)}
    </div>
  );
  const contact = (
    <>
      {s.issuer_unit && <p>{s.issuer_unit}</p>}
      {s.phone && <p>โทร. {thaiDigits(s.phone)}</p>}
      {s.fax && <p>โทรสาร {thaiDigits(s.fax)}</p>}
    </>
  );
  // eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login
  const payQr = qrPay && <img src={qrPay} alt="" style={QR} />;
  const notes = [s.footer_note, s.slogan1, s.slogan2].some(Boolean) && (
    <div style={{ textAlign: "center", marginTop: "4pt", fontWeight: 700 }}>
      {s.footer_note && <FitLine style={{ fontStyle: "italic" }}>{thaiDigits(s.footer_note)}</FitLine>}
      {s.slogan1 && <p>{thaiDigits(s.slogan1)}</p>}
      {s.slogan2 && <p>{thaiDigits(s.slogan2)}</p>}
    </div>
  );
  return (
    <section className="dun-paper dun-letter">
      <div style={{ textAlign: "center" }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login */}
        {logo ? <img src={logo} alt="" style={{ height: "3cm", display: "inline-block" }} /> : <div style={{ height: "3cm" }} />}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1cm" }}>
        <p>{thaiDigits(s.doc_prefix)}</p>
        <div>
          {orgLines(s).map((a, i) => <p key={i}>{a}</p>)}
        </div>
      </div>
      {/* ไม่มีวัน: งานบริหารเติมวันหน้าเดือนตอนออกเลข */}
      <p style={{ marginLeft: "45%", marginTop: "4pt", paddingLeft: "1.5cm" }}>{thaiMonthYear(l.issued_on)}</p>
      <p style={{ marginTop: "4pt" }}>เรื่อง&nbsp;&nbsp;ติดตามค่ารักษาพยาบาลค้างชำระ&nbsp;&nbsp;&nbsp;ครั้งที่ {thaiDigits(l.round_no)}</p>
      <p style={{ marginTop: "4pt" }}>เรียน&nbsp;&nbsp;{l.name ?? "ผู้ป่วย"}</p>
      <p className="dun-indent" style={{ marginTop: "4pt" }}>{intro.text}</p>
      {intro.table && (
        <table style={{ marginTop: "4pt" }}>
          <thead>
            <tr>
              <th>ลำดับ</th>
              <th>วันที่รับบริการ</th>
              <th>ประเภท</th>
              <th style={{ textAlign: "right" }}>ยอดค้างชำระ (บาท)</th>
            </tr>
          </thead>
          <tbody>
            {l.items.map((i, n) => (
              <tr key={`${i.patient_type}|${i.ref}`}>
                <td style={{ textAlign: "center" }}>{thaiDigits(n + 1)}</td>
                <td>{itemDate(i)}</td>
                <td>{i.patient_type === "IP" ? "ผู้ป่วยใน" : "ผู้ป่วยนอก"}</td>
                <td style={{ textAlign: "right" }}>{thaiBaht(i.balance)}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={3} style={{ textAlign: "right", fontWeight: 700 }}>รวมทั้งสิ้น</td>
              <td style={{ textAlign: "right", fontWeight: 700 }}>{thaiBaht(l.total)}</td>
            </tr>
          </tbody>
        </table>
      )}
      {two ? (
        <>
          {/* ลายเซ็นขวาต่อจากเนื้อหาเหมือนแบบ 1 ; QR Line + หน่วยงาน (ซ้าย) และ QR ชำระเงิน (ขวา) ชิดล่างของพื้นที่ที่เหลือ */}
          <div className="dun-keep" style={{ flex: "1 0 auto", display: "flex", flexDirection: "column" }}>
            {closing}
            <div style={{ flex: 1, display: "grid", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "auto 1fr", marginTop: "4pt" }}>
              <div style={{ gridRow: "span 2", alignSelf: "end" }}>
                {lineQr && <div style={{ marginBottom: "4pt" }}>{lineQr}</div>}
                {contact}
              </div>
              {signature}
              {qrPay && (
                <div style={{ alignSelf: "end", justifySelf: "end", display: "flex", alignItems: "center", gap: "6pt" }}>
                  <p style={{ color: "var(--danger)", fontWeight: 700, whiteSpace: "nowrap" }}>scan เพื่อชำระเงิน</p>
                  {payQr}
                </div>
              )}
            </div>
          </div>
          {notes && <div className="dun-keep" style={{ paddingTop: "6pt" }}>{notes}</div>}
        </>
      ) : (
        <>
          <div className="dun-keep">
            {closing}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", alignItems: "start", marginTop: "4pt" }}>
              <div>{lineQr}</div>
              {signature}
            </div>
          </div>
          <div className="dun-keep" style={{ marginTop: "auto", paddingTop: "6pt" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "1cm" }}>
              <div>{contact}</div>
              {payQr}
            </div>
            {notes}
          </div>
        </>
      )}
    </section>
  );
}

function Envelope({ data, l }: { data: Data; l: L }) {
  const s = data.setting;
  const a = l.address;
  const e = a ? envelopeAddress(a) : null;
  const blank = <p aria-hidden="true">..............................................</p>;
  return (
    <section className="dun-paper dun-env">
      <div style={{ fontSize: "16pt" }}>
        {orgLines(s).map((x, i) => <p key={i}>{x}</p>)}
      </div>
      <div style={{ position: "absolute", left: "45%", top: "50%", fontSize: "18pt" }}>
        <p>เรียน&nbsp;&nbsp;{a?.display_name?.trim() || l.name || ""}</p>
        {/* ช่องที่ HOSxP ไม่มีค่าเว้นเส้นให้เขียนเอง */}
        {e?.street ? <p>{thaiDigits(e.street)}</p> : blank}
        {e?.area ? <p>{thaiDigits(e.area)}</p> : blank}
        {e?.postcode ? <p style={{ letterSpacing: "0.3em" }}>{thaiDigits(e.postcode)}</p> : <p aria-hidden="true">รหัสไปรษณีย์ .............</p>}
      </div>
    </section>
  );
}

export function PrintLetters() {
  const sp = useSearchParams();
  const ids = (sp.get("ids") ?? "").split(",").filter(Boolean);
  const doc: Doc = sp.get("doc") === "envelope" ? "envelope" : "letter";
  const form = letterForm(sp.get("form"));
  const router = useRouter();
  const pathname = usePathname();
  usePersistedFilter("fund/ar-dunning/print", FORM_KEYS);
  const { data, error, loading } = useJson<PrintPayload>(`/api/fund/ar-dunning/letters?ids=${ids.join(",")}`);
  if (!ids.length) return <Notice title="ยังไม่ได้เลือกหนังสือ" detail="ออกหนังสือจากหน้าหนังสือทวงถามก่อน" />;
  if (loading) return <Skeleton rows={8} />;
  if (error || !data) return <Notice title="โหลดหนังสือไม่สำเร็จ" detail={error} />;
  const env = ENVELOPES[data.setting.envelope] ?? ENVELOPES.DL;
  return (
    <div className={`dun-wrap flex flex-col gap-4 ${sarabunIT.className}`}>
      <style>{css(doc, env)}</style>
      <div className="flex flex-wrap items-center gap-3 font-sans print:hidden">
        <Segmented
          label="เอกสาร"
          options={[{ value: "letter", label: `หนังสือ ${data.letters.length} ฉบับ` }, { value: "envelope", label: `ซอง ${env.label}` }]}
          value={doc}
          onChange={(v) => window.location.replace(printUrl(ids, v))}
        />
        {doc === "letter" && (
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">แบบฟอร์ม</span>
            <select
              value={form}
              onChange={(e) => {
                const next = new URLSearchParams(sp.toString());
                next.set("form", e.target.value);
                router.replace(`${pathname}?${next}`, { scroll: false });
              }}
              className={SELECT}
            >
              {LETTER_FORMS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
        )}
        <button type="button" onClick={() => window.print()} className={btn}>
          <Printer aria-hidden="true" className="mr-1.5 size-4" />
          พิมพ์
        </button>
        {data.address_error && doc === "envelope" && <p role="alert" className="text-sm text-danger">อ่านที่อยู่จาก HOSxP ไม่ได้ ซองจะไม่มีที่อยู่ผู้รับ</p>}
      </div>
      <div className="dun-stack flex flex-col items-center gap-6 overflow-x-auto">
        {data.letters.map((l) => (doc === "letter" ? <Letter key={l.id} data={data} l={l} form={form} /> : <Envelope key={l.id} data={data} l={l} />))}
      </div>
    </div>
  );
}
