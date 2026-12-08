// เทียบ Drug Catalog ที่ สปสช. อนุมัติ (drug_catalog_nhso) กับยาใน HOSxP และยาที่จ่ายจริงในช่วงวันที่ แบบ pure (ทดสอบด้วย compare.test.mjs)
// หนึ่งแถวผลลัพธ์ = หนึ่งปัญหาของหนึ่งรหัส (HOSPDRUGCODE = icode) ; เลือกฉบับของ catalog ด้วยกติกาเดียวกับตรวจ C แฟ้ม DRU (checkDru)
import { groupVersions, versionAt, type CatalogVersion } from "../../../ipd/fdh-check/check";
import { formatBaht } from "../../../../../lib/number-format";
import { formatThaiDate } from "../../../../../lib/thai-date";

/** แถวของ drugitems ทุกแถว ; tpu_code = TMT (TPU) ที่ใช้เทียบ ; drugaccount = บัญชียาหลัก ก/ข/ค/ง/จ1/จ2 ('-' หรือ null = นอกบัญชี) */
export type HisDrug = {
  icode: string;
  didname: string;
  istatus: string | null;
  unit_price: number | null;
  ipd_price: number | null;
  tpu_code: string | null;
  sks_product_category_id: string | null;
  drugaccount: string | null;
  did: string | null;
};
/** ยอดจ่ายจริงต่อ icode ในช่วงวันที่ (OP + IP) ราคาต่อหน่วยสูตรเดียวกับ DRUGPRICE ของแฟ้ม DRU */
export type DrugUsage = {
  icode: string;
  op_visits: number;
  ip_admits: number;
  qty: number;
  amount: number;
  min_price: number | null;
  max_price: number | null;
  first_date: string;
  last_date: string;
};
/** หนึ่งแถวของ drug_catalog_nhso (code = HOSPDRUGCODE) */
export type CatRow = CatalogVersion & {
  tmt_id: string | null;
  generic_name: string | null;
  trade_name: string | null;
  ised: string | null;
  ised_approved: string | null;
};

// เรียงตามระดับ: error = แฟ้ม DRU ติด C, warn = ควรแก้ (สปสช. อาจไม่จ่าย), info = ข้อมูลไม่ครบหรือรายการค้าง
export const PROBLEMS = {
  not_in_catalog: { level: "error", label: "ไม่มีใน Drug Catalog (C562)", fix: "ส่งยานี้เข้า Drug Catalog ที่ drug.nhso.go.th ให้ HOSPDRUGCODE = icode และรอ สปสช. อนุมัติก่อนส่งเคลม" },
  before_effective: { level: "error", label: "จ่ายก่อนวันที่มีผล (C573)", fix: "ส่งแก้ DATEEFFECTIVE ใน Drug Catalog ให้ไม่ช้ากว่าวันที่เริ่มจ่ายยา รายที่จ่ายก่อนวันที่มีผลจะติด C573" },
  price_mismatch: { level: "error", label: "ราคาไม่ตรง catalog (C195)", fix: "ให้ราคาขายใน HOSxP เท่า UNITPRICE ของฉบับที่มีผล หรือส่งปรับราคาใน Drug Catalog ให้มีผลก่อนวันที่จ่าย" },
  bad_product_cat: { level: "error", label: "PRODUCTCAT ไม่ถูกต้อง (C574)", fix: "ส่งแก้ PRODUCTCAT ใน Drug Catalog ให้เป็น 1–5 ตามประเภทยา" },
  tmt_mismatch: { level: "warn", label: "TMT ไม่ตรง", fix: "แก้ TMTID ใน Drug Catalog หรือ TPU ของยาใน HOSxP ให้ตรงกัน สปสช. จ่ายยาสมุนไพรและรายการ fee schedule ตาม TMT ใน catalog" },
  ised_mismatch: { level: "warn", label: "ISED ไม่ตรงบัญชียา", fix: "แก้ ISED ใน Drug Catalog ให้ตรงบัญชียาหลัก (ในบัญชี = E, นอกบัญชี = N) หรือแก้บัญชียาใน HOSxP ถ้าฝั่ง HOSxP ผิด สปสช. จ่ายยาสมุนไพรและรายการ fee schedule ตาม ISED ใน catalog" },
  not_in_hosxp: { level: "warn", label: "ไม่มีใน HOSxP", fix: "ตรวจ HOSPDRUGCODE ใน Drug Catalog ว่าตรงกับ icode ของยาใน HOSxP ถ้าเลิกใช้แล้วให้ยกเลิกใน catalog" },
  inactive: { level: "info", label: "ยกเลิกใน HOSxP แล้ว", fix: "ถ้าเลิกใช้ยานี้แล้ว ให้ยกเลิกรายการใน Drug Catalog" },
  no_tmt: { level: "info", label: "ไม่มี TMT", fix: "ใส่ TMT ให้ครบทั้ง TMTID ใน Drug Catalog และ TPU ของยาใน HOSxP สปสช. จ่ายยาสมุนไพรและรายการ fee schedule ตาม TMT ใน catalog" },
} as const;
export type Problem = keyof typeof PROBLEMS;
export type Level = (typeof PROBLEMS)[Problem]["level"];
export const LEVELS = ["error", "warn", "info"] as const satisfies readonly Level[];
export const LEVEL_LABEL: Record<Level, string> = { error: "ติด C", warn: "ควรแก้", info: "ข้อมูล" };

export type CompareRow = {
  key: string;
  code: string;
  /** ชื่อใน HOSxP (ไม่มีใช้ชื่อใน catalog) */
  name: string;
  problem: Problem;
  level: Level;
  detail: string;
  /** null = ไม่ได้จ่ายในช่วง */
  op_visits: number | null;
  ip_admits: number | null;
  amount: number | null;
  min_price: number | null;
  max_price: number | null;
  /** UNITPRICE ของฉบับที่ใช้แสดง (มีผล ณ วันจ่ายล่าสุด หรือวันนี้ถ้าไม่ได้จ่าย) */
  cat_price: number | null;
  tmt_his: string | null;
  tmt_cat: string | null;
  ised_cat: string | null;
  /** บัญชียาหลักใน HOSxP (null = นอกบัญชี) */
  drugaccount: string | null;
  date_effective: string | null;
};

const norm = (c: string | null | undefined) => (c ?? "").trim().toUpperCase();
const cents = (v: number | string | null | undefined) => (v == null || v === "" ? null : Math.round(Number(v) * 100));
const baht = (c: number) => formatBaht(c / 100);
/** ISED ที่ สปสช. อนุมัติก่อน ไม่มีใช้ที่หน่วยบริการส่ง */
export const catIsed = (r: CatRow) => norm(r.ised_approved) || norm(r.ised) || null;
/** ในบัญชียาหลัก = drugaccount มีค่าและไม่ใช่ '-' */
export const onList = (h: HisDrug) => !!h.drugaccount && h.drugaccount.trim() !== "" && h.drugaccount.trim() !== "-";

export function compareDrug(his: HisDrug[], usage: DrugUsage[], cat: CatRow[], today: string): CompareRow[] {
  const byCode = groupVersions(cat.map((r) => ({ ...r, code: r.code.trim() })));
  const hisBy = new Map(his.map((h) => [h.icode, h]));
  const useBy = new Map(usage.map((u) => [u.icode, u]));
  const codes = [...new Set([...byCode.keys(), ...useBy.keys()])].sort();

  const out: CompareRow[] = [];
  for (const code of codes) {
    const h = hisBy.get(code);
    const u = useBy.get(code);
    const list = byCode.get(code) ?? [];
    // ฉบับที่มีผล ณ วันจ่ายล่าสุด (ไม่ได้จ่าย = วันนี้) ; ยังไม่มีผล = ฉบับแรกสุด
    const ver = versionAt(list, u?.last_date ?? today);
    const shown = ver ?? list[0];
    const tmtHis = norm(h?.tpu_code) || null;
    const tmtCat = norm(shown?.tmt_id) || null;
    const isedCat = shown ? catIsed(shown) : null;
    const add = (problem: Problem, detail = "") =>
      out.push({
        key: `${code}:${problem}`, code, name: h?.didname.replace(/\s+/g, " ").trim() || shown?.generic_name || shown?.trade_name || "",
        problem, level: PROBLEMS[problem].level, detail,
        op_visits: u?.op_visits ?? null, ip_admits: u?.ip_admits ?? null, amount: u?.amount ?? null, min_price: u?.min_price ?? null, max_price: u?.max_price ?? null,
        cat_price: shown?.unit_price == null || shown.unit_price === "" ? null : Number(shown.unit_price),
        tmt_his: tmtHis, tmt_cat: tmtCat, ised_cat: isedCat, drugaccount: h && onList(h) ? h.drugaccount!.trim() : null,
        date_effective: shown?.date_effective?.slice(0, 10) ?? null,
      });

    if (!u) {
      if (!list.length) continue;
      if (!h) add("not_in_hosxp");
      else if (h.istatus !== "Y") add("inactive");
      continue;
    }
    if (!list.length) {
      add("not_in_catalog");
      continue;
    }
    if (!versionAt(list, u.first_date)) {
      const first = list.find((v) => v.date_effective)?.date_effective;
      add("before_effective", `จ่ายครั้งแรก ${formatThaiDate(u.first_date)} ก่อนวันที่มีผล ${first ? formatThaiDate(first) : "(ไม่มีวันที่มีผล)"}`);
    }
    if (ver) {
      const c = cents(ver.unit_price);
      const got = [...new Set([cents(u.min_price), cents(u.max_price)].filter((x): x is number => x != null))];
      if (c != null && got.some((x) => x !== c)) add("price_mismatch", `HOSxP ${got.map(baht).join("–")} / catalog ${baht(c)}`);
      if (!/^[1-5]$/.test((ver.product_cat ?? "").trim())) add("bad_product_cat", `PRODUCTCAT ${ver.product_cat?.trim() || "ว่าง"}`);
    }
    if (tmtHis && tmtCat && tmtHis !== tmtCat) add("tmt_mismatch");
    else if (!tmtHis || !tmtCat) add("no_tmt", [tmtHis ? "" : "HOSxP ไม่มี TPU", tmtCat ? "" : "catalog ไม่มี TMTID"].filter(Boolean).join(", "));
    if (h && (isedCat === "N" || isedCat === "E")) {
      if (isedCat === "N" && onList(h)) add("ised_mismatch", `catalog N แต่ HOSxP อยู่ในบัญชี ${h.drugaccount!.trim()}`);
      else if (isedCat === "E" && !onList(h)) add("ised_mismatch", "catalog E แต่ HOSxP นอกบัญชียาหลัก");
    }
  }
  return out;
}
