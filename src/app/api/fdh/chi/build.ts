// สร้างไฟล์ส่งเบิก สกส.: SSOP (BILLTRAN/BILLDISP/OPServices) และ AIPN (XML ไฟล์ละ AN) เป็นไบต์ windows-874 พร้อม MD5 (pure ; test ที่ chi.test.mjs)
// ใช้ node:crypto จึงใช้ฝั่ง server เท่านั้น (หน้าเว็บ import จาก chi.ts)
import { createHash } from "node:crypto";
import { tis620 } from "@/components/fdh-preview/dbf";
import {
  billGrCs, billMuad, clinic, isDrug, isNewborn, isPaid, licenseOut, money, payPlan, qty, text, totals,
  type AipnCase, type ChiItem, type SsopCase,
} from "./chi";

export type Hospital = { hcode: string; hname: string };
export type ChiFile = { name: string; data: Uint8Array };
const CRLF = "\r\n";
const md5 = (b: Uint8Array) => createHash("md5").update(b).digest("hex").toUpperCase();
const line = (fields: (string | number | null | undefined)[]) => fields.map((f) => (f == null ? "" : String(f))).join("|");
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
};

/** เวลาไทย: iso = YYYY-MM-DDTHH:mm:ss, ymd = YYYYMMDD, hms = HHMMSS (server อาจไม่ได้อยู่ในเขตเวลาไทย) */
export function thaiClock(now: Date) {
  const iso = new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 19);
  return { iso, ymd: iso.slice(0, 10).replaceAll("-", ""), hms: iso.slice(11).replaceAll(":", "") };
}

// ---- SSOP ----

const TYPE_IN = ["1", "2", "3", "4", "9"];
const TYPE_OUT = ["1", "2", "3", "4", "5", "9"];
const claimable = (it: ChiItem) => !isPaid(it);

/**
 * ไฟล์ SSOP หนึ่งไฟล์: XML ปนบรรทัดคั่น | ; Checksum = MD5 ตัวใหญ่ของไบต์ cp874 ตั้งแต่ <?xml ถึงขึ้นบรรทัดหลัง </ClaimRec>
 * RECCOUNT = จำนวนระเบียนของตารางหลัก (BILLTRAN / Dispensing / OPServices)
 */
function claimRec(h: Hospital, datetime: string, sessno: string, sections: [string, string[]][]) {
  const body =
    [
      '<?xml version="1.0" encoding="windows-874"?>',
      '<ClaimRec System="OP" PayPlan="SS" Version="0.93">',
      "<Header>",
      `<HCODE>${h.hcode}</HCODE>`,
      `<HNAME>${text(h.hname)}</HNAME>`,
      `<DATETIME>${datetime}</DATETIME>`,
      `<SESSNO>${sessno}</SESSNO>`,
      `<RECCOUNT>${sections[0][1].length}</RECCOUNT>`,
      "</Header>",
      ...sections.flatMap(([tag, rows]) => [`<${tag}>`, ...rows, `</${tag}>`]),
      "</ClaimRec>",
    ].join(CRLF) + CRLF;
  const bytes = tis620(body);
  return concat(bytes, tis620(`<?EndNote Checksum="${md5(bytes)}"?>${CRLF}`));
}

/** zip: <HCODE>_SSOPBIL_<session 4 หลัก>_01_<YYYYMMDD-HHMMSS>.zip มี BILLTRAN/BILLDISP/OPServices<YYYYMMDD>.TXT */
export function buildSsop(cases: SsopCase[], h: Hospital, session: number, now: Date): { zipName: string; files: ChiFile[] } {
  const { iso, ymd, hms } = thaiClock(now);
  const sessno = String(session).padStart(4, "0");
  const billtran: string[] = [], billItems: string[] = [], disp: string[] = [], dispItems: string[] = [], services: string[] = [], opdx: string[] = [];
  for (const c of cases) {
    const vn = c.vn;
    const dt = `${c.vstdate}T${c.vsttime}`;
    const pid = c.cid ?? "";
    const t = totals(c.items);
    const doctor = licenseOut(c.license);
    billtran.push(line(["", "", dt, h.hcode, vn, "", c.hn, "", money(t.amount), money(t.paid), "", "A", pid, text(c.name), c.hmain, payPlan(c.inscl), money(t.claim), "", "0.00"]));
    for (const it of c.items) {
      const ok = claimable(it);
      const drug = isDrug(it.cat);
      // SvRefID: ยาอ้าง DispID รายการอื่นอ้าง SvID (ทั้งคู่ = VN)
      billItems.push(line([vn, it.svdate, billMuad(it.cat), it.icode, drug ? it.tmt : it.std, text(it.name), qty(it.qty), money(it.up), money(it.amount), money(ok ? it.up : 0), money(ok ? it.amount : 0), vn, "OP1"]));
    }
    const drugs = c.items.filter((i) => isDrug(i.cat));
    if (drugs.length) {
      const d = totals(drugs);
      disp.push(line([h.hcode, vn, vn, c.hn, pid, dt, dt, doctor, drugs.length, money(d.amount), money(d.claim), money(d.paid), "0.00", "HP", "SS", "1", vn, ""]));
      for (const it of drugs) {
        const ok = claimable(it);
        dispItems.push(line([vn, "1", it.icode, it.tmt, "", text(it.units), text(it.pack), text(it.sig_code), text(it.sig_text), qty(it.qty), money(it.up), money(it.amount), money(ok ? it.up : 0), money(ok ? it.amount : 0), "0", "OD", "OP1", "N", ""]));
      }
    }
    const typeIn = TYPE_IN.includes(c.typein) ? c.typein : "9";
    const typeOut = TYPE_OUT.includes(c.typeout) ? c.typeout : "9";
    services.push(line([vn, vn, "EC", h.hcode, c.hn, pid, "3", "01", typeIn, typeOut, "", doctor, clinic(c.clinic), dt, c.end_dt && c.end_dt > dt ? c.end_dt : dt, "", "", "", money(t.amount), "Y", "", "OP1"]));
    for (const dx of c.dx) opdx.push(line(["EC", vn, dx.type, "IT", dx.code, text(dx.name)]));
  }
  const file = (prefix: string, sections: [string, string[]][]) => ({ name: `${prefix}${ymd}.TXT`, data: claimRec(h, iso, sessno, sections) });
  return {
    zipName: `${h.hcode}_SSOPBIL_${sessno}_01_${ymd}-${hms}.zip`,
    files: [
      file("BILLTRAN", [["BILLTRAN", billtran], ["BillItems", billItems]]),
      file("BILLDISP", [["Dispensing", disp], ["DispensedItems", dispItems]]),
      file("OPServices", [["OPServices", services], ["OPDx", opdx]]),
    ],
  };
}

// ---- AIPN ----


/** หนึ่ง AN ; HMAC = MD5 ของไบต์ cp874 ตั้งแต่ <CIPN> ถึงขึ้นบรรทัดหลัง </CIPN> (ไม่รวมบรรทัด <?xml) */
export function aipnXml(c: AipnCase, h: Hospital, iso: string, version: string) {
  const newborn = isNewborn(c);
  const dtAdm = `${c.regdate}T${c.regtime ?? "00:00:00"}`;
  const dtDisch = c.dchdate ? `${c.dchdate}T${c.dchtime ?? "00:00:00"}` : "";
  const pdxDate = c.dchdate ?? c.regdate;
  const t = totals(c.items);
  const items = c.items.map((it, i) => {
    const ok = !isPaid(it);
    const gr = billGrCs(it.cat, it.home);
    const drug = isDrug(it.cat);
    return line([
      i + 1, it.svdate, gr, it.icode, text(it.name), qty(it.qty), money(it.up), money(it.amount), "0.00", "", "", "SS", gr,
      drug ? "" : it.std, drug && it.tmt ? "TMT" : "", drug ? it.tmt : "", "D", "", money(ok ? it.up : 0), money(ok ? it.amount : 0),
    ]);
  });
  const body =
    [
      "<CIPN>",
      "<Header>",
      "<DocClass>IPClaim</DocClass>",
      '<DocSysID version="2.1">AIPN</DocSysID>',
      "<serviceEvent>ADT</serviceEvent>",
      `<authorID>${h.hcode}</authorID>`,
      `<authorName>${text(`H:BKH Insight ${version} ${h.hname}`)}</authorName>`,
      `<effectiveTime>${iso}</effectiveTime>`,
      "</Header>",
      "<ClaimAuth>",
      `<AuthCode>${text(c.auth_code)}</AuthCode>`,
      `<AuthDT>${c.auth_code ? dtAdm : ""}</AuthDT>`,
      `<UPayPlan>${payPlan(c.inscl)}</UPayPlan>`,
      "<ServiceType>IP</ServiceType>",
      "<ProjectCode></ProjectCode>",
      "<EventCode></EventCode>",
      "<UserReserve></UserReserve>",
      `<Hmain>${c.hmain ?? ""}</Hmain>`,
      `<HCare>${h.hcode}</HCare>`,
      `<CareAs>${c.hmain === h.hcode ? "M" : "A"}</CareAs>`,
      "<ServiceSubType></ServiceSubType>",
      "</ClaimAuth>",
      `<IPADT>${line([
        c.an, c.hn, c.cid?.length === 13 ? "1" : "2", c.cid ?? "", text(c.title), text(`${c.fname} ${c.lname}`), c.dob ?? "", c.sex ?? "", c.marriage ?? "",
        String(c.changwat ?? "").padStart(2, "0"), String(c.amphur ?? "").padStart(2, "0"), String(c.nation ?? "").padStart(3, "0"),
        newborn ? "N" : c.via_er ? "E" : "O", c.referred ? "R" : c.via_er ? "E" : "O", dtAdm, dtDisch, c.leave_days,
        c.dischs ? String(Number(c.dischs)) : "", c.discht ? String(Number(c.discht)) : "", newborn && Number(c.bw) > 0 ? (Number(c.bw) / 1000).toFixed(3) : "",
        text(c.ward), clinic(c.dept),
      ])}</IPADT>`,
      `<IPDx Reccount="${c.dx.length}">`,
      ...c.dx.map((d, i) => line([i + 1, d.type, "ICD-10", d.code, text(d.name) || "N/A", licenseOut(d.license), d.date ?? pdxDate])),
      "</IPDx>",
      `<IPOp Reccount="${c.ops.length}">`,
      ...c.ops.map((o, i) => line([i + 1, "ICD9CM", o.code, text(o.name), licenseOut(o.license), o.start_dt, o.end_dt, `${h.hcode}:Undefine`])),
      "</IPOp>",
      "<Invoices>",
      `<InvNumber>${c.an}</InvNumber>`,
      `<InvDT>${c.dchdate ?? ""}</InvDT>`,
      `<BillItems Reccount="${items.length}">`,
      ...items,
      "</BillItems>",
      "<InvAddDiscount>0.00</InvAddDiscount>",
      `<DRGCharge>${money(t.amount)}</DRGCharge>`,
      "<XDRGClaim>0.00</XDRGClaim>",
      "</Invoices>",
      "<Coinsurance></Coinsurance>",
      "</CIPN>",
    ].join(CRLF) + CRLF;
  const bytes = tis620(body);
  return concat(tis620(`<?xml version="1.0" encoding="windows-874"?>${CRLF}`), bytes, tis620(`<?EndNote HMAC="${md5(bytes)}"?>${CRLF}`));
}

/** zip: <HCODE>AIPN<session 10000–99999>.ZIP ไฟล์อยู่ root ชื่อ <HCODE>-AIPN-<AN อย่างน้อย 7 หลัก>-<YYYYMMDDHHMMSS>.xml */
export function buildAipn(cases: AipnCase[], h: Hospital, session: number, now: Date, version: string): { zipName: string; files: ChiFile[] } {
  const { iso, ymd, hms } = thaiClock(now);
  return {
    zipName: `${h.hcode}AIPN${session}.ZIP`,
    files: cases.map((c) => ({ name: `${h.hcode}-AIPN-${c.an.padStart(7, "0").replaceAll("/", "=")}-${ymd}${hms}.xml`, data: aipnXml(c, h, iso, version) })),
  };
}
