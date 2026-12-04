"use client";

import { Sarabun } from "next/font/google";
import { useSearchParams } from "next/navigation";
import { Printer } from "lucide-react";
import { Segmented } from "@/app/(app)/quality/pending/segmented";
import { ENVELOPES, envelopeAddress, printUrl, thaiBaht, thaiDigits, thaiLongDate } from "@/app/api/fund/ar-dunning/dunning";
import type { PrintPayload } from "@/app/api/fund/ar-dunning/letters/route";
import { Notice, Skeleton, btn, useJson } from "../../_components/ui";

// หนังสือราชการตามระเบียบงานสารบรรณ: TH Sarabun 16pt (ข้อยกเว้นของ type scale ใน globals.css เพราะเป็นกระดาษ ไม่ใช่ UI)
const sarabun = Sarabun({ subsets: ["thai", "latin"], weight: ["400", "700"] });

type Doc = "letter" | "envelope";
type Data = PrintPayload;
type L = Data["letters"][number];

/** กระดาษเป็นสีสว่างเสมอ (ค่าเดียวกับ :root ใน globals.css) แม้หน้าจอเปิดธีมมืด ; ตอนพิมพ์ซ่อน sidebar/topbar แบบ ar-report */
const css = (doc: Doc, env: { w: number; h: number }) => `
.dun-paper { color-scheme: light; --surface: #ffffff; --foreground: #18201b; --line: #c9cfc6; --muted: #5c665f;
  background: var(--surface); color: var(--foreground); font-size: 16pt; line-height: 1.35; box-shadow: 0 1px 3px rgb(0 0 0 / 0.12); }
.dun-letter { width: 210mm; min-height: 297mm; padding: 15mm 20mm 12mm 30mm; display: flex; flex-direction: column; }
.dun-env { width: ${env.w}mm; height: ${env.h}mm; padding: 10mm 14mm; position: relative; }
.dun-paper table { border-collapse: collapse; width: 100%; }
.dun-paper th, .dun-paper td { border: 1px solid var(--foreground); padding: 0 6pt; }
.dun-indent { text-indent: 2.5cm; }
@media print {
  @page { size: ${doc === "letter" ? "A4 portrait" : `${env.w}mm ${env.h}mm`}; margin: 0; }
  html, body { height: auto !important; background: #ffffff !important; }
  :has(> #main) > :not(#main), :has(> aside + div > #main) > aside { display: none !important; }
  :has(> #main), :has(> aside + div > #main) { display: block !important; height: auto !important; overflow: visible !important; margin: 0 !important; border: 0 !important; border-radius: 0 !important; }
  #main { overflow: visible !important; padding: 0 !important; }
  .dun-stack { gap: 0 !important; }
  .dun-paper { box-shadow: none; break-after: page; }
}`;

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const img = (data: Data, kind: string) => (data.images.includes(kind) ? `/api/fund/ar-dunning/image?kind=${kind}` : null);

function Letter({ data, l }: { data: Data; l: L }) {
  const s = data.setting;
  const addr = lines(s.org_address);
  const logo = img(data, "logo"), sign = img(data, "signature"), qrPay = img(data, "qr_pay"), qrLine = img(data, "qr_line");
  return (
    <section className="dun-paper dun-letter">
      <div className="grid grid-cols-[1fr_auto_1fr] items-end">
        <p>{thaiDigits(s.doc_prefix)}</p>
        {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login */}
        {logo ? <img src={logo} alt="" style={{ height: "3cm" }} /> : <span style={{ width: "3cm" }} />}
        <p className="justify-self-end" style={{ paddingLeft: "1cm" }}>
          {addr.map((a, i) => (
            <span key={i} className="block">{thaiDigits(i === addr.length - 1 && s.postcode ? `${a} ${s.postcode}` : a)}</span>
          ))}
        </p>
      </div>
      <p style={{ marginLeft: "50%", marginTop: "6pt" }}>{thaiLongDate(l.issued_on)}</p>
      <p style={{ marginTop: "6pt" }}>เรื่อง&nbsp;&nbsp;ติดตามค่ารักษาพยาบาลค้างชำระ ครั้งที่ {thaiDigits(l.round_no)}</p>
      <p style={{ marginTop: "6pt" }}>เรียน&nbsp;&nbsp;{l.name ?? "ผู้ป่วย"} (HN {thaiDigits(l.hn)})</p>
      <p className="dun-indent" style={{ marginTop: "6pt" }}>{s.body_intro}</p>
      <table style={{ marginTop: "6pt" }}>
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
              <td>{i.patient_type === "IP" ? `${thaiLongDate(i.service_date) || "–"} – ${thaiLongDate(i.ref_date)}` : thaiLongDate(i.service_date ?? i.ref_date)}</td>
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
      {s.banks.length > 0 && (
        <div style={{ marginTop: "6pt" }}>
          {s.banks.map((b, i) => (
            <p key={i} className="dun-indent">ชำระผ่าน{b.bank} เลขที่บัญชี {thaiDigits(b.account_no)} ชื่อบัญชี {b.account_name}</p>
          ))}
        </div>
      )}
      <p className="dun-indent" style={{ marginTop: "6pt" }}>{s.body_closing}</p>
      <div style={{ marginLeft: "45%", marginTop: "12pt", textAlign: "center" }}>
        <p>ขอแสดงความนับถือ</p>
        {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login */}
        {sign ? <img src={sign} alt="" style={{ height: "1.6cm", margin: "2pt auto" }} /> : <div style={{ height: "1.8cm" }} />}
        {s.signer_name && <p>({s.signer_name})</p>}
        {lines(s.signer_position).map((p, i) => <p key={i}>{thaiDigits(p)}</p>)}
      </div>
      <div className="flex items-end justify-between gap-4" style={{ marginTop: "auto", paddingTop: "12pt" }}>
        <div>
          {s.issuer_unit && <p>{s.issuer_unit}</p>}
          {s.phone && <p>โทร. {thaiDigits(s.phone)}</p>}
          {s.fax && <p>โทรสาร {thaiDigits(s.fax)}</p>}
        </div>
        <div className="flex gap-3" style={{ textAlign: "center", fontSize: "12pt" }}>
          {qrPay && (
            <figure>
              {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login */}
              <img src={qrPay} alt="" style={{ width: "2.6cm", height: "2.6cm", objectFit: "contain" }} />
              <figcaption>ชำระเงิน</figcaption>
            </figure>
          )}
          {qrLine && (
            <figure>
              {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login */}
              <img src={qrLine} alt="" style={{ width: "2.6cm", height: "2.6cm", objectFit: "contain" }} />
              <figcaption>Line</figcaption>
            </figure>
          )}
        </div>
      </div>
      {(s.slogan1 || s.slogan2) && (
        <div style={{ textAlign: "center", marginTop: "6pt", fontWeight: 700 }}>
          {s.slogan1 && <p>{thaiDigits(s.slogan1)}</p>}
          {s.slogan2 && <p>{thaiDigits(s.slogan2)}</p>}
        </div>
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
      <div style={{ fontSize: "14pt" }}>
        {lines(s.org_address).map((x, i, all) => (
          <p key={i}>{thaiDigits(i === all.length - 1 && s.postcode ? `${x} ${s.postcode}` : x)}</p>
        ))}
      </div>
      <div style={{ position: "absolute", left: "45%", top: "50%" }}>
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
  const { data, error, loading } = useJson<PrintPayload>(`/api/fund/ar-dunning/letters?ids=${ids.join(",")}`);
  if (!ids.length) return <Notice title="ยังไม่ได้เลือกหนังสือ" detail="ออกหนังสือจากหน้าหนังสือทวงถามก่อน" />;
  if (loading) return <Skeleton rows={8} />;
  if (error || !data) return <Notice title="โหลดหนังสือไม่สำเร็จ" detail={error} />;
  const env = ENVELOPES[data.setting.envelope] ?? ENVELOPES.DL;
  return (
    <div className={`flex flex-col gap-4 ${sarabun.className}`}>
      <style>{css(doc, env)}</style>
      <div className="flex flex-wrap items-center gap-3 font-sans print:hidden">
        <Segmented
          label="เอกสาร"
          options={[{ value: "letter", label: `หนังสือ ${data.letters.length} ฉบับ` }, { value: "envelope", label: `ซอง ${env.label}` }]}
          value={doc}
          onChange={(v) => window.location.replace(printUrl(ids, v))}
        />
        <button type="button" onClick={() => window.print()} className={btn}>
          <Printer aria-hidden="true" className="mr-1.5 size-4" />
          พิมพ์
        </button>
        {data.address_error && doc === "envelope" && <p role="alert" className="text-sm text-danger">อ่านที่อยู่จาก HOSxP ไม่ได้ ซองจะไม่มีที่อยู่ผู้รับ</p>}
      </div>
      <div className="dun-stack flex flex-col items-center gap-6 overflow-x-auto">
        {data.letters.map((l) => (doc === "letter" ? <Letter key={l.id} data={data} l={l} /> : <Envelope key={l.id} data={data} l={l} />))}
      </div>
    </div>
  );
}
