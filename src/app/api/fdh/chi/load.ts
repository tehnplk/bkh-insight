import "server-only";
import { hisQuery, insightQuery } from "@/lib/db";
import type { Hospital } from "./build";
import { KIND_TYPE, type AipnCase, type ChiBatch, type ChiDx, type ChiItem, type ChiKind, type ChiOp, type SsopCase } from "./chi";
import {
  AIPN_ADMITS_SQL, AIPN_DX_SQL, AIPN_ITEMS_SQL, AIPN_OP_SQL, CHUNK, HOSPITAL_SQL, LAST_BATCH_SQL,
  SS_PTTYPES_SQL, SSOP_DX_SQL, SSOP_ITEMS_SQL, SSOP_VISITS_SQL,
} from "./sql";

type Keyed<T> = T & { ref: string | number };
const str = (v: unknown) => (v == null ? null : String(v));
const n = (v: unknown) => Number(v ?? 0) || 0;

/** อ่านตาม key ทีละ CHUNK ต่อกัน (ไม่ยิงขนาน: pool ของ his มี 3 connection และ opitemrece เป็น MyISAM) แล้วจัดกลุ่มตาม ref */
async function byRef<T>(sql: (n: number) => string, refs: string[]): Promise<Map<string, Keyed<T>[]>> {
  const out = new Map<string, Keyed<T>[]>();
  for (let i = 0; i < refs.length; i += CHUNK) {
    const part = refs.slice(i, i + CHUNK);
    for (const r of await hisQuery<Keyed<T>>(sql(part.length), part)) {
      const k = String(r.ref);
      out.set(k, [...(out.get(k) ?? []), r]);
    }
  }
  return out;
}

const toItem = (r: Record<string, unknown>): ChiItem => ({
  icode: String(r.icode),
  svdate: String(r.svdate),
  cat: r.cat == null ? null : Number(r.cat),
  home: Boolean(Number(r.home)),
  name: str(r.name),
  qty: n(r.qty),
  up: n(r.up),
  amount: n(r.amount),
  paidst: str(r.paidst),
  tmt: String(r.tmt ?? ""),
  std: String(r.std ?? ""),
  units: str(r.units),
  pack: str(r.pack),
  sig_code: str(r.sig_code),
  sig_text: str(r.sig_text),
});
const toDx = (r: Record<string, unknown>): ChiDx => ({ code: String(r.code), type: String(r.type), name: str(r.name), license: str(r.license), date: str(r.date) });

async function ssPttypes() {
  return (await hisQuery<{ pttype: string }>(SS_PTTYPES_SQL)).map((r) => String(r.pttype));
}

/** visit ประกันสังคมที่ไม่ admit ในช่วงวันรับบริการ พร้อมรายการและวินิจฉัย */
export async function loadSsop(start: string, end: string): Promise<SsopCase[]> {
  const pttypes = await ssPttypes();
  if (!pttypes.length) return [];
  const visits = await hisQuery<Record<string, unknown>>(SSOP_VISITS_SQL(pttypes.length), [start, end, ...pttypes]);
  const vns = visits.map((v) => String(v.vn));
  const items = await byRef<Record<string, unknown>>(SSOP_ITEMS_SQL, vns);
  const dx = await byRef<Record<string, unknown>>(SSOP_DX_SQL, vns);
  return visits.map((v) => {
    const vn = String(v.vn);
    return {
      vn,
      hn: String(v.hn),
      vstdate: String(v.vstdate),
      vsttime: String(v.vsttime ?? "00:00:00"),
      pttype: String(v.pttype),
      inscl: str(v.inscl),
      cid: str(v.cid),
      name: String(v.name ?? "").trim(),
      hmain: str(v.hmain),
      income: n(v.income),
      license: str(v.license),
      clinic: str(v.clinic),
      end_dt: str(v.end_dt),
      typein: String(v.typein),
      typeout: String(v.typeout),
      items: (items.get(vn) ?? []).map(toItem),
      dx: (dx.get(vn) ?? []).map(toDx),
    };
  });
}

/** admission ประกันสังคมที่จำหน่ายในช่วง พร้อมรายการทั้ง AN วินิจฉัย และหัตถการ */
export async function loadAipn(start: string, end: string): Promise<AipnCase[]> {
  const pttypes = await ssPttypes();
  if (!pttypes.length) return [];
  const admits = await hisQuery<Record<string, unknown>>(AIPN_ADMITS_SQL(pttypes.length), [start, end, ...pttypes]);
  const ans = admits.map((a) => String(a.an));
  const items = await byRef<Record<string, unknown>>(AIPN_ITEMS_SQL, ans);
  const dx = await byRef<Record<string, unknown>>(AIPN_DX_SQL, ans);
  const ops = await byRef<Record<string, unknown>>(AIPN_OP_SQL, ans);
  return admits.map((a) => {
    const an = String(a.an);
    return {
      an,
      hn: String(a.hn),
      vn: str(a.vn),
      pttype: String(a.pttype),
      inscl: str(a.inscl),
      cid: str(a.cid),
      title: String(a.title ?? ""),
      fname: String(a.fname ?? ""),
      lname: String(a.lname ?? ""),
      dob: str(a.dob),
      sex: str(a.sex),
      marriage: str(a.marriage),
      changwat: str(a.changwat),
      amphur: str(a.amphur),
      nation: str(a.nation),
      regdate: String(a.regdate),
      regtime: str(a.regtime),
      dchdate: str(a.dchdate),
      dchtime: str(a.dchtime),
      dischs: str(a.dischs),
      discht: str(a.discht),
      bw: a.bw == null ? null : n(a.bw),
      ward: str(a.ward),
      dept: str(a.dept),
      income: n(a.income),
      leave_days: n(a.leave_days),
      auth_code: str(a.auth_code),
      hmain: str(a.hmain),
      via_er: Boolean(Number(a.via_er)),
      referred: Boolean(Number(a.referred)),
      items: (items.get(an) ?? []).map(toItem),
      dx: (dx.get(an) ?? []).map(toDx),
      ops: (ops.get(an) ?? []).map((o): ChiOp => ({ code: String(o.code), name: str(o.name), license: str(o.license), start_dt: String(o.start_dt), end_dt: String(o.end_dt) })),
    };
  });
}

export const loadCases = (kind: ChiKind, start: string, end: string) => (kind === "ssop" ? loadSsop(start, end) : loadAipn(start, end));

/** ชุดส่งออกล่าสุดต่อ VN/AN ของช่องทางนี้ */
export async function loadBatches(kind: ChiKind, refs: string[]): Promise<Map<string, ChiBatch>> {
  if (!refs.length) return new Map();
  const rows = await insightQuery<ChiBatch & { ref: string }>(LAST_BATCH_SQL, [KIND_TYPE[kind], kind, refs]);
  return new Map(rows.map(({ ref, ...b }) => [ref, b]));
}

export async function loadHospital(): Promise<Hospital> {
  const [r] = await hisQuery<{ hospitalcode: string; hospitalname: string | null }>(HOSPITAL_SQL);
  const hcode = String(r?.hospitalcode ?? "");
  if (!/^\d{5}$/.test(hcode)) throw new Error("ไม่พบรหัสหน่วยบริการ (opdconfig.hospitalcode)");
  return { hcode, hname: String(r.hospitalname ?? "") };
}
