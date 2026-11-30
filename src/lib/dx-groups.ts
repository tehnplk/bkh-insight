// กลุ่มโรค (ICD-10) ที่ใช้กรอง admission/visit และนับบนหน้าแรก: นิยามที่เดียว pure ไม่มี import ใช้ได้ทั้ง route และหน้า (client)
// ช่วงเทียบ LEFT(icd10, 3) แบบรวมปลาย เพราะ icd10 ของ iptdiag/ovstdiag ใน HOSxP ไม่มีจุด (E43, E440, E441)

type DxRanges = readonly (readonly [string, string])[];
/** without = ทั้ง AN (หรือ VN) ต้องไม่มีรหัสในช่วงนี้ ไม่ว่า diagtype ไหน (V–Y ใน HOSxP มี diagtype 1–5 ปนกัน) */
type DxGroup = { key: string; label: string; ranges: DxRanges; without?: DxRanges };

export const DX_GROUPS = [
  { key: "malnutrition", label: "ภาวะทุพโภชนาการ (E40–E46)", ranges: [["E40", "E46"]] },
  { key: "injury_no_ext", label: "S/T ไม่มีรหัสสาเหตุภายนอก (V–Y)", ranges: [["S00", "T98"]], without: [["V00", "Y99"]] },
] as const satisfies readonly DxGroup[];
export type DxKey = (typeof DX_GROUPS)[number]["key"];

/** ตำแหน่งรหัส: pdx = diagtype 1 (โรคหลัก) ; sdx = diagtype อื่นหรือว่าง (2 โรคร่วม 3 แทรกซ้อน 4 อื่นๆ 5 สาเหตุภายนอก) */
export const DX_POSITIONS = [
  { key: "all", label: "ทุกตำแหน่งรหัส" },
  { key: "pdx", label: "โรคหลัก" },
  { key: "sdx", label: "โรคร่วม/แทรกซ้อน" },
] as const;
export type DxPos = (typeof DX_POSITIONS)[number]["key"];

/** ?dx=a,b&dxpos=pdx -> กลุ่มที่เลือก ; ไม่ส่ง dx = null (ไม่กรอง ไม่สน dxpos) ; key หรือ dxpos ที่ไม่รู้จัก = "invalid" */
export function parseDx(rawDx: string | null, rawPos: string | null): { keys: DxKey[]; pos: DxPos } | null | "invalid" {
  const keys = [...new Set((rawDx ?? "").split(",").map((k) => k.trim()).filter(Boolean))];
  const pos = rawPos || "all";
  if (!DX_POSITIONS.some((p) => p.key === pos)) return "invalid";
  if (!keys.length) return null;
  if (!keys.every((k) => DX_GROUPS.some((g) => g.key === k))) return "invalid";
  return { keys: keys as DxKey[], pos: pos as DxPos };
}

// วงเล็บครอบ OR ก่อนต่อ AND
const anyOf = (parts: string[]) => (parts.length > 1 ? `(${parts.join(" OR ")})` : parts.join(""));
const inRanges = (icd10: string, ranges: DxRanges) => anyOf(ranges.map(() => `(LEFT(${icd10}, 3) BETWEEN ? AND ?)`));

/** an = แถวของ iptdiag (IPD), vn = แถวของ ovstdiag (OPD) ส่งได้ตัวเดียว ; ทุกค่าเป็นชื่อคอลัมน์คงที่ในโค้ด ห้ามมาจากผู้ใช้ */
type DxCols = { icd10: string; diagtype?: string } & ({ an?: string; vn?: never } | { vn: string; an?: never });

/**
 * `((LEFT(icd10, 3) BETWEEN ? AND ?) OR …)` + ตำแหน่ง ; params มาจาก DX_GROUPS เท่านั้น (ผู้ใช้ส่งแค่ key) ห้ามเรียกด้วย keys ว่าง
 * กลุ่มที่มี without ต่อ NOT EXISTS เฉพาะกลุ่มนั้น (ตำแหน่งกรองเฉพาะแถวของ ranges) ต้องส่ง an หรือ vn ; pdx/sdx ต้องส่ง diagtype ขาด = throw
 */
export function dxGroupSql(cols: DxCols, keys: readonly DxKey[], pos: DxPos = "all") {
  const groups: readonly DxGroup[] = DX_GROUPS.filter((g) => keys.includes(g.key));
  const nx = cols.vn ? `ovstdiag nx WHERE nx.vn = ${cols.vn}` : cols.an && `iptdiag nx WHERE nx.an = ${cols.an}`;
  if (!nx && groups.some((g) => g.without)) throw new Error("dxGroupSql: กลุ่มที่มี without ต้องส่งคอลัมน์ an หรือ vn");
  if (!cols.diagtype && pos !== "all") throw new Error("dxGroupSql: pdx/sdx ต้องส่งคอลัมน์ diagtype");
  const ors = anyOf(
    groups.map((g) => {
      const has = inRanges(cols.icd10, g.ranges);
      return g.without ? `(${has} AND NOT EXISTS (SELECT 1 FROM ${nx} AND ${inRanges("nx.icd10", g.without)}))` : has;
    }),
  );
  const posSql = pos === "pdx" ? ` AND ${cols.diagtype} = '1'` : pos === "sdx" ? ` AND (${cols.diagtype} IS NULL OR ${cols.diagtype} <> '1')` : "";
  return { sql: posSql ? `(${ors}${posSql})` : ors, params: groups.flatMap((g) => [...g.ranges, ...(g.without ?? [])].flat()) };
}
