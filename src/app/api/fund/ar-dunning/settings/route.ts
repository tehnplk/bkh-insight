import { insightExecute } from "@/lib/db";
import { dunningUser, fail, loadImageKinds, loadSetting, type SettingRow } from "../data";
import { parseSetting } from "../dunning";

export type SettingsPayload = { setting: SettingRow; images: string[]; can_configure: boolean };

const UPDATE_SQL = `UPDATE ar_dunning_setting SET doc_prefix = $1, org_address = $2, postcode = $3, phone = $4, fax = $5, issuer_unit = $6, banks = $7,
  signer_name = $8, signer_position = $9, slogan1 = $10, slogan2 = $11, body_closing = $12, line_caption = $13, footer_note = $14,
  wait_days = $15, interval_months = $16, max_rounds = $17, envelope = $18, org_name = $19, updated_by = $20, updated_at = now()
WHERE id = 1`;

export async function GET() {
  const user = await dunningUser();
  if (!user) return fail("unauthorized", 401);
  const [setting, images] = await Promise.all([loadSetting(), loadImageKinds()]);
  return Response.json({ setting, images, can_configure: user.canConfigure } satisfies SettingsPayload);
}

/** PUT ค่าตั้งค่าทั้งก้อน (เฉพาะผู้ตั้งค่าได้) */
export async function PUT(request: Request) {
  const user = await dunningUser();
  if (!user) return fail("unauthorized", 401);
  if (!user.canConfigure) return fail("เฉพาะผู้ดูแลระบบหรือกลุ่มการเงิน", 403);
  const body = parseSetting(await request.json().catch(() => null));
  if (!body.ok) return fail(body.error);
  const s = body.value;
  await insightExecute(UPDATE_SQL, [
    s.doc_prefix, s.org_address, s.postcode, s.phone, s.fax, s.issuer_unit, JSON.stringify(s.banks), s.signer_name, s.signer_position,
    s.slogan1, s.slogan2, s.body_closing, s.line_caption, s.footer_note, s.wait_days, s.interval_months, s.max_rounds, s.envelope, s.org_name, user.name,
  ]);
  return Response.json({ ok: true });
}
