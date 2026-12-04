import type { NextRequest } from "next/server";
import { insightQuery } from "@/lib/db";
import { loadNames } from "../../fwf-card/data";
import { dunningUser, fail, loadAddresses, loadImageKinds, loadSetting, type HisAddress, type SettingRow } from "../data";
import type { PatientType } from "../dunning";

export type LetterItem = { patient_type: PatientType; ref: string; vn: string | null; an: string | null; ref_date: string; service_date: string | null; round_no: number; balance: number };
export type Letter = { id: string; hn: string; round_no: number; issued_on: string; total: string; issued_by: string; created_at: string; items: LetterItem[] };
/** ?ids= สำหรับหน้าพิมพ์ (ชื่อ/ที่อยู่อ่านสดจาก HOSxP ; address_error = อ่านที่อยู่ไม่ได้ ยังพิมพ์หนังสือได้) */
export type PrintPayload = { setting: SettingRow; images: string[]; letters: (Letter & { name: string | null; address: HisAddress | null })[]; address_error: boolean };
/** ?hn= ประวัติการส่งของผู้ป่วย */
export type HistoryPayload = { letters: Letter[] };

const MAX_IDS = 200;
const LETTERS_SQL = (by: "ids" | "hn") => `SELECT l.id::text AS id, l.hn, l.round_no, l.issued_on::text AS issued_on, l.total, l.issued_by,
  to_char(l.created_at, 'YYYY-MM-DD HH24:MI') AS created_at,
  (SELECT json_agg(json_build_object('patient_type', i.patient_type, 'ref', i.ref, 'vn', i.vn, 'an', i.an, 'ref_date', i.ref_date, 'service_date', i.service_date,
     'round_no', i.round_no, 'balance', i.balance) ORDER BY i.ref_date, i.ref) FROM ar_dunning_item i WHERE i.letter_id = l.id) AS items
FROM ar_dunning_letter l
WHERE ${by === "ids" ? "l.id = ANY($1::bigint[])" : "l.hn = $1"}
ORDER BY ${by === "ids" ? "l.hn, l.id" : "l.id DESC"}`;

export async function GET(request: NextRequest) {
  if (!(await dunningUser())) return fail("unauthorized", 401);
  const params = request.nextUrl.searchParams;
  const hn = params.get("hn");
  if (hn != null) {
    if (!/^\w{1,20}$/.test(hn)) return fail("hn ไม่ถูกต้อง");
    return Response.json({ letters: await insightQuery<Letter>(LETTERS_SQL("hn"), [hn]) } satisfies HistoryPayload);
  }
  const ids = (params.get("ids") ?? "").split(",").filter(Boolean);
  if (!ids.length || ids.length > MAX_IDS || !ids.every((id) => /^\d{1,18}$/.test(id))) return fail(`ids ต้องเป็นเลขหนังสือ 1–${MAX_IDS} ฉบับ`);
  const [letters, setting, images] = await Promise.all([insightQuery<Letter>(LETTERS_SQL("ids"), [ids]), loadSetting(), loadImageKinds()]);
  const names = await loadNames(letters.map((l) => l.hn));
  let addresses = new Map<string, HisAddress>();
  let address_error = false;
  try {
    addresses = await loadAddresses(letters.map((l) => l.hn));
  } catch {
    address_error = true; // ไม่ log ข้อความ error ของ his
  }
  const body: PrintPayload = { setting, images, letters: letters.map((l) => ({ ...l, name: names.get(l.hn) ?? null, address: addresses.get(l.hn) ?? null })), address_error };
  return Response.json(body);
}
