// สรุปรายสิทธิ (/fund/schemes) แบบ pure: รวมผล query ของ insight เป็นการ์ดละสิทธิ
// ไม่มี import ค่า จึงใช้ได้ทั้ง route, หน้า (client) และ schemes.test.mjs

export type ArtKey = "uc" | "ofc" | "lgo" | "bkk" | "bmt" | "srt" | "sss" | "stp" | "nrh" | "ins" | "agency" | "other";
type Link = { label: string; href: string };

type SchemeDef = {
  key: string;
  label: string;
  art: ArtKey;
  /** rep_row.scheme / stm_file.scheme / split_part(ar_transfer.smt_key, '|', 1) ; ไม่ระบุ = สิทธินี้ไม่มีเอกสารนั้นในระบบ */
  rep?: string;
  stm?: string;
  smt?: string;
  /** ar_right.code ของลูกหนี้ */
  rights: readonly string[];
  /** แสดงแม้ไม่มีข้อมูลในปีงบ */
  always?: boolean;
  /** แสดงยอด REP/STM แยก OP/IP */
  split?: boolean;
  note?: string;
  links?: readonly Link[];
};

const LEDGER: Link = { label: "ลูกหนี้ตามผังบัญชี", href: "/fund/ar-ledger" };

/** ลำดับการ์ดตายตัว (ไม่เรียงตามยอด) */
export const SCHEMES: readonly SchemeDef[] = [
  {
    key: "UC", label: "บัตรทอง (UC)", art: "uc", rep: "UCS", stm: "UCS", smt: "UC", rights: ["UCS", "PP"], always: true, split: true,
    note: "UC OP ส่วนใหญ่เป็นเหมาจ่ายรายหัว STM จึงจ่ายน้อยกว่า REP มาก เทียบยอดตรงๆ ไม่ได้",
  },
  { key: "OFC", label: "ข้าราชการ (OFC)", art: "ofc", rep: "OFC", stm: "OFC", rights: ["OFC", "OFC_CHECKUP"], always: true },
  { key: "LGO", label: "อปท. (LGO)", art: "lgo", rep: "LGO", smt: "LGO", rights: ["LGO"], always: true, links: [{ label: "ตัดหนี้ REP", href: "/fund/ar-settle?doc=rep" }] },
  { key: "BKK", label: "กทม. (BKK)", art: "bkk", rep: "BKK", stm: "BKK", rights: ["BKK"] },
  { key: "BMT", label: "ขสมก. (BMT)", art: "bmt", rep: "BMT", stm: "BMT", rights: ["BMT"] },
  // pttype T1–T6 อยู่กลุ่มสิทธิ AGENCY จึงไม่มีลูกหนี้ของการ์ดนี้
  { key: "SRT", label: "การรถไฟ (SRT)", art: "srt", rep: "SRT", stm: "SRT", rights: [] },
  { key: "SSS", label: "ประกันสังคม (SSS)", art: "sss", rights: ["SSS", "SSI", "SSS72"], always: true },
  { key: "STP", label: "ผู้มีปัญหาสถานะ (STP)", art: "stp", rights: ["STP"], links: [{ label: "ติดตามเคลม STP", href: "/fund/stp-claim" }] },
  { key: "NRH", label: "ต่างด้าว", art: "nrh", rights: ["NRH"], links: [{ label: "บัตรต่างด้าว", href: "/fund/fwf-card" }] },
  { key: "INS", label: "พ.ร.บ.รถ", art: "ins", rights: ["INS"] },
  { key: "AGENCY", label: "เบิกต้นสังกัด", art: "agency", rights: ["AGENCY"] },
];

// สีประจำสิทธิผูกกับ key (ไม่ใช่ลำดับการ์ด กรองแล้วไม่เปลี่ยน) ใช้ทั้งการ์ดและ dashboard ; มี 7 สี สิทธิที่เหลือและรหัสที่ไม่รู้จักใช้ --chart-other
export const SCHEME_COLOR: Record<string, string> = { UC: "--chart-1", OFC: "--chart-2", LGO: "--chart-3", SSS: "--chart-4", BKK: "--chart-5", BMT: "--chart-6", STP: "--chart-7" };
export const schemeColor = (key: string) => `var(${SCHEME_COLOR[key] ?? "--chart-other"})`;

/**
 * allowlist ของ dashboard รายสิทธิ (/fund/schemes/dashboard?scheme=): สิทธิที่มี REP ในระบบ
 * value = rep_row.scheme = pttype.hipdata_code ของลูกหนี้ใน HOSxP ; สิทธิที่ไม่มี REP ไม่มีอะไรให้จับคู่กับลูกหนี้ จึงไม่มี dashboard
 */
export const DASHBOARD_SCHEMES = SCHEMES.filter((d) => d.rep).map((d) => ({ value: d.rep!, key: d.key, label: d.label }));
export const DEFAULT_DASHBOARD_SCHEME = "UCS";
/** ค่าที่ไม่อยู่ใน allowlist = null (route ตอบ 400, หน้าใช้ค่าเริ่มต้น) */
export const parseDashboardScheme = (raw: string | null | undefined) => DASHBOARD_SCHEMES.find((s) => s.value === raw) ?? null;
export const dashboardHref = (scheme: string, fy: number) => `/fund/schemes/dashboard?${new URLSearchParams({ scheme, fy: String(fy) })}`;

/** กลุ่มสิทธิที่ไม่ตั้งเป็นการ์ด */
const SKIP_RIGHTS = new Set(["SELF", "FREE"]);

// แถวจาก pg: numeric/bigint เป็น string ; null = ไม่มีค่า
type Num = string | number | null;
export type RepRaw = { scheme: string; pt: string; n: Num; passed: Num; failed: Num; failed_claim: Num; comp: Num; cmi: Num };
export type StmRaw = { scheme: string; patient_type: string; files: Num; net: Num; last_period: string | null };
export type RepDateRaw = { scheme: string; rep_op: string | null; rep_ip: string | null };
export type DebtRaw = { right_code: string; patient_type: string; open_n: Num; balance: Num };
export type SmtRaw = { src: string; fy_amount: Num; pending_n: Num; pending: Num };
export type SchemesRaw = { rep: RepRaw[]; stm: StmRaw[]; repDates: RepDateRaw[]; debts: DebtRaw[]; smt: SmtRaw[] };

export type Split = { op: number; ip: number };
export type SchemeCard = {
  key: string;
  label: string;
  art: ArtKey;
  /** สิทธินี้มีข้อมูลชนิดนั้นในระบบ (false = ช่องนั้นไม่เกี่ยวกับสิทธินี้ ไม่ใช่ไม่มีข้อมูล) */
  has: { rep: boolean; stm: boolean; smt: boolean; debt: boolean };
  split: boolean;
  note: string | null;
  /** null = ไม่มีข้อมูลในปีงบ */
  rep: { n: number; passed: number; failed: number; failedClaim: number; comp: Split } | null;
  stm: { files: number; net: Split; last: string | null } | null;
  smt: { amount: number; pendingN: number; pending: number } | null;
  debt: { openN: number; balance: number } | null;
  /** วันที่บริการล่าสุดของ REP ที่นำเข้า (ทุกปีงบ) */
  repThrough: string | null;
};
export type SchemesResponse = { fy: number; cards: SchemeCard[] };

const num = (v: Num) => (v === null ? 0 : Number(v));
const maxStr = (a: string | null, b: string | null) => (a === null ? b : b === null || a >= b ? a : b);
const side = (pt: string): keyof Split => (pt === "IP" ? "ip" : "op");

/** รวมผล 5 query เป็นการ์ด เรียงตาม SCHEMES แล้วต่อท้ายด้วยรหัสที่ไม่รู้จักแต่มีข้อมูล ; ซ่อนการ์ดที่ไม่มีข้อมูลยกเว้น always */
export function buildCards(raw: SchemesRaw): SchemeCard[] {
  const byKey = new Map<string, SchemeCard>();
  const defOf = new Map(SCHEMES.map((d) => [d.key, d]));
  const index = (pick: (d: SchemeDef) => readonly (string | undefined)[]) => new Map(SCHEMES.flatMap((d) => pick(d).filter(Boolean).map((c) => [c!, d.key] as const)));
  const repKey = index((d) => [d.rep]);
  const stmKey = index((d) => [d.stm]);
  const smtKey = index((d) => [d.smt]);
  const rightKey = index((d) => d.rights);

  const card = (key: string): SchemeCard => {
    let c = byKey.get(key);
    if (!c) {
      const d = defOf.get(key);
      c = {
        key,
        label: d?.label ?? (key === "?" ? "ไม่พบกลุ่มสิทธิ" : key),
        art: d?.art ?? "other",
        has: { rep: !!d?.rep, stm: !!d?.stm, smt: !!d?.smt, debt: !!d?.rights.length },
        split: !!d?.split,
        note: d?.note ?? null,
        rep: null,
        stm: null,
        smt: null,
        debt: null,
        repThrough: null,
      };
      byKey.set(key, c);
    }
    return c;
  };
  for (const d of SCHEMES) card(d.key);

  // VN ที่มี REP สอง scheme ในปีงบเดียวกันพบแค่ 1 ราย จึงนับต่อ scheme โดยไม่ตัดซ้ำข้าม scheme
  for (const r of raw.rep) {
    const c = card(repKey.get(r.scheme) ?? r.scheme);
    c.has.rep = true;
    c.rep ??= { n: 0, passed: 0, failed: 0, failedClaim: 0, comp: { op: 0, ip: 0 } };
    c.rep.n += num(r.n);
    c.rep.passed += num(r.passed);
    c.rep.failed += num(r.failed);
    c.rep.failedClaim += num(r.failed_claim);
    c.rep.comp[side(r.pt)] += num(r.comp);
  }
  for (const r of raw.stm) {
    const c = card(stmKey.get(r.scheme) ?? r.scheme);
    c.has.stm = true;
    c.stm ??= { files: 0, net: { op: 0, ip: 0 }, last: null };
    c.stm.files += num(r.files);
    c.stm.net[side(r.patient_type)] += num(r.net);
    c.stm.last = maxStr(c.stm.last, r.last_period);
  }
  for (const r of raw.debts) {
    if (SKIP_RIGHTS.has(r.right_code)) continue;
    const c = card(rightKey.get(r.right_code) ?? r.right_code);
    c.has.debt = true;
    c.debt ??= { openN: 0, balance: 0 };
    c.debt.openN += num(r.open_n);
    c.debt.balance += num(r.balance);
  }
  for (const r of raw.smt) {
    const c = card(smtKey.get(r.src) ?? r.src);
    c.has.smt = true;
    c.smt ??= { amount: 0, pendingN: 0, pending: 0 };
    c.smt.amount += num(r.fy_amount);
    c.smt.pendingN += num(r.pending_n);
    c.smt.pending += num(r.pending);
  }
  // วันที่ REP ล่าสุดไม่ผูกปีงบ จึงไม่สร้างการ์ดใหม่จากแถวนี้
  for (const r of raw.repDates) {
    const c = byKey.get(repKey.get(r.scheme) ?? r.scheme);
    if (c?.has.rep) c.repThrough = maxStr(c.repThrough, maxStr(r.rep_op, r.rep_ip));
  }

  const known = SCHEMES.map((d) => byKey.get(d.key)!).filter((c) => defOf.get(c.key)!.always || hasData(c));
  const others = [...byKey.values()].filter((c) => !defOf.has(c.key)).sort((a, b) => a.label.localeCompare(b.label, "th"));
  return [...known, ...others];
}

export const hasData = (c: SchemeCard) => Boolean(c.rep || c.stm || c.smt || c.debt);
export const total = (s: Split) => s.op + s.ip;
/** สัดส่วนรายที่ REP ล่าสุดไม่ติด error ; null = ยังไม่มี REP */
export const passRate = (c: SchemeCard) => (c.rep && c.rep.n > 0 ? c.rep.passed / c.rep.n : null);

/** ลิงก์ไปหน้าที่เกี่ยวข้อง ; /fund/claim-errors กรองปีงบได้แต่ไม่ได้กรองตามสิทธิ */
export function cardLinks(c: SchemeCard, fy: number): Link[] {
  const d = SCHEMES.find((x) => x.key === c.key);
  return [
    ...(d?.rep ? [{ label: "แดชบอร์ด", href: dashboardHref(d.rep, fy) }] : []),
    ...(c.has.rep ? [{ label: "คิวแก้ C", href: claimErrorsHref(fy) }, { label: "REP", href: "/fund/rep-import" }] : []),
    ...(c.has.stm ? [{ label: "STM", href: "/fund/stm-import" }] : []),
    ...(d?.links ?? []),
    ...(!c.has.rep && !c.has.stm && c.has.debt ? [LEDGER] : []),
  ];
}

export const claimErrorsHref = (fy: number) => `/fund/claim-errors?fy=${fy}`;
