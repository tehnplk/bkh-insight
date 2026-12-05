"use client";

import { useState, type ReactNode } from "react";
import { ENVELOPES, IMAGE_KINDS, MAX_IMAGE_BYTES, type Bank, type Envelope, type ImageKind, type Setting } from "@/app/api/fund/ar-dunning/dunning";
import type { SettingsPayload } from "@/app/api/fund/ar-dunning/settings/route";
import { Notice, Skeleton, btn, focusRing, useJson } from "../_components/ui";
import { FIELD, SELECT, Status, primary, send } from "../fwf-card/shared";

const AREA = `min-w-0 rounded-md border border-line bg-surface px-3 py-2 ${focusRing}`;
type Result = { ok: boolean; text: string } | undefined;

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 ${wide ? "sm:col-span-2" : ""}`}>
      <span className="text-sm text-muted">{label}</span>
      {children}
    </label>
  );
}

function ImageRow({ kind, has, editable, stamp, onChanged }: { kind: ImageKind; has: boolean; editable: boolean; stamp: number; onChanged: (r: Result, has?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    if (file.size > MAX_IMAGE_BYTES) return onChanged({ ok: false, text: "ไฟล์รูปต้องไม่เกิน 1 MB" });
    setBusy(true);
    const form = new FormData();
    form.set("kind", kind);
    form.set("file", file);
    const res = await fetch("/api/fund/ar-dunning/image", { method: "POST", body: form }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    onChanged(res?.ok ? { ok: true, text: `บันทึก${IMAGE_KINDS[kind]}แล้ว` } : { ok: false, text: body?.error ?? "อัปโหลดไม่สำเร็จ" }, res?.ok ? true : undefined);
  }
  async function remove() {
    setBusy(true);
    const res = await fetch(`/api/fund/ar-dunning/image?kind=${kind}`, { method: "DELETE" }).catch(() => null);
    setBusy(false);
    onChanged(res?.ok ? { ok: true, text: `ลบ${IMAGE_KINDS[kind]}แล้ว` } : { ok: false, text: "ลบไม่สำเร็จ" }, res?.ok ? false : undefined);
  }
  return (
    <div className="flex items-center gap-3 rounded-md border border-line p-2">
      <div className="flex size-16 shrink-0 items-center justify-center rounded bg-surface-sunken">
        {/* eslint-disable-next-line @next/next/no-img-element -- รูปจาก API ที่ต้อง login ไม่ผ่าน next/image */}
        {has ? <img src={`/api/fund/ar-dunning/image?kind=${kind}&v=${stamp}`} alt={IMAGE_KINDS[kind]} className="max-h-16 max-w-16 object-contain" /> : <span className="text-xs text-subtle">ไม่มีรูป</span>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-sm font-medium">{IMAGE_KINDS[kind]}</span>
        {editable && (
          <div className="flex flex-wrap gap-2">
            <label className={`${btn} h-8 cursor-pointer`}>
              {has ? "เปลี่ยนรูป" : "อัปโหลด"}
              <input type="file" accept="image/png,image/jpeg" className="sr-only" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            </label>
            {has && <button type="button" disabled={busy} onClick={remove} className={`${btn} h-8`}>ลบ</button>}
          </div>
        )}
      </div>
    </div>
  );
}

function SettingsForm({ data }: { data: SettingsPayload }) {
  const editable = data.can_configure;
  const [s, setS] = useState<Setting>(() => ({ ...data.setting, banks: data.setting.banks.length ? data.setting.banks : [{ bank: "", account_no: "", account_name: "" }] }));
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [stamp, setStamp] = useState(() => Date.now());
  const [images, setImages] = useState(data.images);
  const text = (k: keyof Setting) => ({ value: String(s[k]), disabled: !editable, onChange: (e: { target: { value: string } }) => setS({ ...s, [k]: e.target.value }) });
  const int = (k: "wait_days" | "interval_months" | "max_rounds") => ({ value: s[k], disabled: !editable, type: "number", onChange: (e: { target: { value: string } }) => setS({ ...s, [k]: Number(e.target.value) }) });
  const setBank = (i: number, b: Partial<Bank>) => setS({ ...s, banks: s.banks.map((x, j) => (j === i ? { ...x, ...b } : x)) });

  return (
    <div className="flex flex-col gap-6">
      {!editable && <p className="text-sm text-muted">แก้ค่าตั้งค่าได้เฉพาะผู้ดูแลระบบหรือกลุ่มการเงิน</p>}
      <section className="flex flex-col gap-3">
        <h2 className="text-title">รอบการทวง</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="ทวงครั้งแรกหลังวันรับบริการ/จำหน่าย (วัน)"><input {...int("wait_days")} min={0} max={365} className={FIELD} /></Field>
          <Field label="ระยะห่างแต่ละครั้ง (เดือน)"><input {...int("interval_months")} min={1} max={12} className={FIELD} /></Field>
          <Field label="ส่งไม่เกิน (ครั้ง)"><input {...int("max_rounds")} min={1} max={12} className={FIELD} /></Field>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">หัวหนังสือ</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="คำนำหน้าเลขที่หนังสือ (ส่วนหลัง / เว้นว่างให้งานบริหารออกเลข)"><input {...text("doc_prefix")} maxLength={60} className={FIELD} /></Field>
          <Field label="หน่วยงานที่ออก"><input {...text("issuer_unit")} maxLength={200} className={FIELD} /></Field>
          <Field label="ชื่อโรงพยาบาล"><input {...text("org_name")} maxLength={200} className={FIELD} /></Field>
          <Field label="ที่อยู่ (2 บรรทัด รหัสไปรษณีย์ต่อท้ายให้เอง)" wide><textarea {...text("org_address")} rows={2} maxLength={500} className={AREA} /></Field>
          <Field label="รหัสไปรษณีย์"><input {...text("postcode")} maxLength={10} inputMode="numeric" className={FIELD} /></Field>
          <Field label="โทรศัพท์"><input {...text("phone")} maxLength={60} className={FIELD} /></Field>
          <Field label="โทรสาร"><input {...text("fax")} maxLength={60} className={FIELD} /></Field>
          <Field label="ขนาดซอง">
            <select value={s.envelope} disabled={!editable} onChange={(e) => setS({ ...s, envelope: e.target.value as Envelope })} className={SELECT}>
              {(Object.keys(ENVELOPES) as Envelope[]).map((k) => <option key={k} value={k}>{ENVELOPES[k].label}</option>)}
            </select>
          </Field>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">ข้อความ</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="ย่อหน้าที่สอง ({หน่วยงาน} {โรงพยาบาล} แทนด้วยค่าที่ตั้งไว้)" wide><textarea {...text("body_closing")} rows={3} maxLength={2000} className={AREA} /></Field>
          <Field label="ข้อความเหนือ QR Line"><input {...text("line_caption")} maxLength={200} className={FIELD} /></Field>
          <Field label="หมายเหตุท้ายหนังสือ"><input {...text("footer_note")} maxLength={300} className={FIELD} /></Field>
          <Field label="ผู้ลงนาม"><input {...text("signer_name")} maxLength={120} className={FIELD} /></Field>
          <Field label="ตำแหน่ง (หลายบรรทัด)"><textarea {...text("signer_position")} rows={2} maxLength={300} className={AREA} /></Field>
          <Field label="คำขวัญ 1"><input {...text("slogan1")} maxLength={200} className={FIELD} /></Field>
          <Field label="คำขวัญ 2"><input {...text("slogan2")} maxLength={200} className={FIELD} /></Field>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-title">บัญชีธนาคาร</h2>
        {s.banks.map((b, i) => (
          <div key={i} className="grid gap-3 sm:grid-cols-[1fr_1fr_1.5fr_auto] sm:items-end">
            <Field label="ธนาคาร"><input value={b.bank} disabled={!editable} maxLength={120} onChange={(e) => setBank(i, { bank: e.target.value })} className={FIELD} /></Field>
            <Field label="เลขที่บัญชี"><input value={b.account_no} disabled={!editable} maxLength={30} onChange={(e) => setBank(i, { account_no: e.target.value })} className={FIELD} /></Field>
            <Field label="ชื่อบัญชี"><input value={b.account_name} disabled={!editable} maxLength={200} onChange={(e) => setBank(i, { account_name: e.target.value })} className={FIELD} /></Field>
            {editable && <button type="button" onClick={() => setS({ ...s, banks: s.banks.filter((_, j) => j !== i) })} className={btn}>ลบ</button>}
          </div>
        ))}
        {editable && s.banks.length < 5 && (
          <button type="button" onClick={() => setS({ ...s, banks: [...s.banks, { bank: "", account_no: "", account_name: "" }] })} className={`${btn} self-start`}>เพิ่มบัญชี</button>
        )}
      </section>

      {editable && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={busy}
            className={primary}
            onClick={async () => {
              setBusy(true);
              const r = await send("/api/fund/ar-dunning/settings", "PUT", s);
              setBusy(false);
              setResult(r.ok ? { ok: true, text: "บันทึกค่าตั้งค่าแล้ว" } : { ok: false, text: r.error });
            }}
          >
            {busy ? "กำลังบันทึก…" : "บันทึกค่าตั้งค่า"}
          </button>
          <Status result={result} />
        </div>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-title">รูป</h2>
        <p className="text-sm text-muted">PNG หรือ JPEG ไม่เกิน 1 MB ต่อรูป ไม่มีลายเซ็น = เว้นที่ให้ลงนามเอง</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {(Object.keys(IMAGE_KINDS) as ImageKind[]).map((k) => (
            <ImageRow
              key={k}
              kind={k}
              has={images.includes(k)}
              editable={editable}
              stamp={stamp}
              onChanged={(r, has) => {
                setResult(r);
                setStamp(Date.now());
                if (has !== undefined) setImages(has ? [...images, k] : images.filter((x) => x !== k));
              }}
            />
          ))}
        </div>
        {data.setting.updated_at && <p className="text-xs text-subtle">แก้ล่าสุด {data.setting.updated_at} · {data.setting.updated_by}</p>}
      </section>
    </div>
  );
}

export function DunningSettings() {
  const { data, error, loading, retry } = useJson<SettingsPayload>("/api/fund/ar-dunning/settings");
  if (loading) return <Skeleton rows={6} />;
  if (error || !data) return <Notice title="โหลดค่าตั้งค่าไม่สำเร็จ" detail={error} action={<button type="button" className={btn} onClick={retry}>ลองใหม่</button>} />;
  return <SettingsForm data={data} />;
}
