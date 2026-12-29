"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { formatThaiDate } from "@/lib/thai-date";
import { Notice, Skeleton, btn, focusRing, useJson } from "@/app/(app)/fund/_components/ui";
import type { AiData, AiProvider } from "@/app/api/admin/ai/route";
import type { AiCheck } from "@/app/api/admin/ai/check/route";
import { PRESETS, type PresetKey } from "@/app/api/ai/_lib/presets";

const TH = "px-3 py-2.5 font-medium";
const TD = "px-3 py-2 align-top";
const INPUT = `h-9 w-full min-w-0 rounded-md border border-line bg-surface px-3 ${focusRing}`;
const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:opacity-60 ${focusRing}`;
const small = `${btn} h-7 px-2.5 disabled:opacity-60`;

async function send<T = unknown>(url: string, method: string, body: object): Promise<{ data?: T; error?: string }> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = await res?.json().catch(() => null);
  return res?.ok ? { data } : { error: data?.error ?? `ทำรายการไม่สำเร็จ${res ? ` (HTTP ${res.status})` : " ติดต่อระบบไม่ได้"}` };
}
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} วินาที`;

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-muted">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

/** เพิ่ม (ไม่ส่ง provider) หรือแก้ค่าย ; ดึงรายชื่อโมเดลได้เมื่อบันทึกแล้ว เพราะ server ใช้ key ในฐานเท่านั้น */
function ProviderForm({ provider, onDone }: { provider?: AiProvider; onDone: (msg: string) => void }) {
  const [preset, setPreset] = useState<PresetKey>(provider?.preset ?? "deepseek");
  const [name, setName] = useState(provider?.name ?? PRESETS.deepseek.label);
  const [baseUrl, setBaseUrl] = useState(provider?.base_url ?? PRESETS.deepseek.base_url);
  const [model, setModel] = useState(provider?.model ?? PRESETS.deepseek.model);
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [pending, startTransition] = useTransition();
  const listId = useId();
  const needKey = !provider || !provider.key_ok || baseUrl.trim() !== provider.base_url;

  function pick(k: PresetKey) {
    setPreset(k);
    setName(k === "custom" ? "" : PRESETS[k].label);
    setBaseUrl(PRESETS[k].base_url);
    setModel(PRESETS[k].model);
    setModels([]);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    startTransition(async () => {
      const fields = { preset, name, base_url: baseUrl, model, key };
      const res = await send("/api/admin/ai", provider ? "PATCH" : "POST", provider ? { id: provider.id, ...fields } : fields);
      if (res.error) setError(res.error);
      else onDone(`บันทึก ${name.trim()} แล้ว`);
    });
  }
  function loadModels() {
    setError("");
    setNote("");
    startTransition(async () => {
      const { data, error } = await send<AiCheck>("/api/admin/ai/check", "POST", { id: provider?.id, action: "models" });
      if (error || data?.error) return setError(error ?? data?.error ?? "");
      setModels(data?.models ?? []);
      setNote(`พบ ${data?.models?.length ?? 0} โมเดล เลือกได้ในช่องโมเดล`);
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 text-sm">
      <Field label="ค่าย">
        <select value={preset} onChange={(e) => pick(e.target.value as PresetKey)} className={INPUT}>
          {Object.entries(PRESETS).map(([k, p]) => (
            <option key={k} value={k}>{p.label}</option>
          ))}
        </select>
      </Field>
      <Field label="ชื่อที่แสดง">
        <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className={INPUT} />
      </Field>
      <Field label="Base URL">
        <input required type="url" maxLength={200} autoComplete="off" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={INPUT} />
      </Field>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1">
          <Field label="โมเดล">
            <input required maxLength={100} autoComplete="off" list={listId} value={model} onChange={(e) => setModel(e.target.value)} className={INPUT} />
          </Field>
        </div>
        <datalist id={listId}>{models.map((m) => <option key={m} value={m} />)}</datalist>
        {provider?.key_ok && preset === provider.preset && (
          <button type="button" disabled={pending} onClick={loadModels} className={`${btn} disabled:opacity-60`}>ดึงรายชื่อโมเดล</button>
        )}
      </div>
      <Field label="API key" hint={needKey ? undefined : `เว้นว่างไว้เพื่อใช้ key เดิม (ลงท้าย ${provider.key_last4})`}>
        <input type="password" required={needKey} autoComplete="new-password" maxLength={500} value={key} onChange={(e) => setKey(e.target.value)} className={INPUT} />
      </Field>
      {provider?.key_ok && needKey && <p className="text-warning">เปลี่ยน Base URL ต้องใส่ API key ใหม่</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {note && <p role="status" className="text-success">{note}</p>}
      <div>
        <button type="submit" disabled={pending} className={primary}>{pending ? "กำลังทำงาน…" : "บันทึก"}</button>
      </div>
    </form>
  );
}

function ProviderActions({ p, active, onEdit, onDone }: { p: AiProvider; active: boolean; onEdit: () => void; onDone: (msg: string) => void }) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const run = (method: "PATCH" | "DELETE", body: object, msg: string) =>
    startTransition(async () => {
      setResult(null);
      const { error } = await send("/api/admin/ai", method, body);
      if (error) setResult({ ok: false, text: error });
      else onDone(msg);
    });
  const test = () =>
    startTransition(async () => {
      setResult(null);
      const { data, error } = await send<AiCheck>("/api/admin/ai/check", "POST", { id: p.id, action: "test" });
      const reason = error ?? data?.error;
      setResult(reason ? { ok: false, text: reason } : { ok: true, text: `เชื่อมต่อได้ ใช้เวลา ${seconds(data?.ms ?? 0)}` });
    });

  return (
    <>
      <div className="flex flex-wrap justify-end gap-1.5">
        {confirming ? (
          <>
            <button type="button" disabled={pending} onClick={() => run("DELETE", { id: p.id }, `ลบ ${p.name} แล้ว`)} className={`${small} border-danger-line text-danger`}>ยืนยันลบ {p.name}</button>
            <button type="button" disabled={pending} onClick={() => setConfirming(false)} className={small}>ไม่ลบ</button>
          </>
        ) : (
          <>
            {!active && <button type="button" disabled={pending} onClick={() => run("PATCH", { active: p.id }, `เลือกใช้ ${p.name} แล้ว`)} className={small}>เลือกใช้</button>}
            <button type="button" disabled={pending} onClick={test} className={small}>{pending ? "กำลังทำงาน…" : "ทดสอบการเชื่อมต่อ"}</button>
            <button type="button" disabled={pending} onClick={onEdit} className={small}>แก้ไข</button>
            <button type="button" disabled={pending} onClick={() => setConfirming(true)} className={small}>ลบ</button>
          </>
        )}
      </div>
      {result && <p role={result.ok ? "status" : "alert"} className={`mt-1 text-right text-xs ${result.ok ? "text-success" : "text-danger"}`}>{result.text}</p>}
    </>
  );
}

export function AiSettings() {
  const { data: loaded, error, retry } = useJson<AiData>("/api/admin/ai");
  // useJson คืน undefined ระหว่างโหลดใหม่ เก็บชุดล่าสุดไว้ ตารางจะได้ไม่กระพริบหลังแก้
  const [data, setData] = useState<AiData>();
  if (loaded && loaded !== data) setData(loaded);
  const [editing, setEditing] = useState<AiProvider | "new" | null>(null);
  const [done, setDone] = useState("");
  const [toggleError, setToggleError] = useState("");
  const [pending, startTransition] = useTransition();
  const finish = (msg: string) => {
    setEditing(null);
    setDone(msg);
    retry();
  };
  if (error) return <Notice title={`โหลดการตั้งค่า AI ไม่สำเร็จ: ${error}`} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  if (!data) return <Skeleton rows={4} />;
  const active = data.providers.find((p) => p.id === data.provider_id);

  return (
    <>
      <section className="flex flex-col gap-2 text-sm">
        <label className="flex w-fit items-center gap-2 font-medium">
          <input
            type="checkbox"
            checked={data.enabled}
            disabled={pending}
            onChange={(e) => {
              const enabled = e.target.checked;
              startTransition(async () => {
                setToggleError("");
                const { error } = await send("/api/admin/ai", "PATCH", { enabled });
                if (error) setToggleError(error);
                else finish(enabled ? "เปิดใช้ AI แล้ว" : "ปิดใช้ AI แล้ว ช่องสั่งงานยังค้นเมนูได้");
              });
            }}
            className={`size-4 accent-accent ${focusRing}`}
          />
          ใช้ AI ในช่องสั่งงาน
        </label>
        {toggleError && <p role="alert" className="text-danger">{toggleError}</p>}
        {data.enabled && !active && <p className="text-warning">ยังไม่ได้เลือกค่าย AI</p>}
        <ul className="max-w-[80ch] list-disc space-y-1 pl-5 text-muted">
          <li>ข้อความคำสั่งของผู้ใช้ทุกคนถูกส่งออกไปยังค่ายที่เลือกใช้{active && ` (ขณะนี้คือ ${active.name})`}</li>
          <li>เลขตั้งแต่ 5 หลัก เช่น HN, VN, AN และเลขบัตรประชาชน ถูกแทนก่อนส่ง ส่วนเลขที่สั้นกว่านั้นถูกส่งไปตามที่พิมพ์</li>
          <li>คำสั่งที่มีคำนำหน้าชื่อ เช่น นาย นาง หรือ ด.ช. ไม่ถูกส่ง แต่ระบบตรวจชื่อได้ไม่ครบทุกกรณี ชื่อที่ไม่มีคำนำหน้าอาจถูกส่งออกไป</li>
          <li>AI เปิดหน้าและตั้งตัวกรองได้เท่านั้น ไม่บันทึกหรือยืนยันรายการ</li>
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
          <h2 className="text-title">ค่าย AI</h2>
          <button type="button" className={primary} onClick={() => setEditing("new")}>เพิ่มค่าย</button>
        </div>
        {done && <p role="status" className="text-sm text-success">{done}</p>}
        {data.providers.length === 0 ? (
          <Notice title="ยังไม่มีค่าย AI" />
        ) : (
          <div className="relative overflow-x-auto rounded-lg border border-line">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-surface text-left text-grid-head text-muted">
                <tr>
                  <th scope="col" className={TH}>ชื่อ</th>
                  <th scope="col" className={TH}>Base URL</th>
                  <th scope="col" className={TH}>โมเดล</th>
                  <th scope="col" className={TH}>API key</th>
                  <th scope="col" className={TH}>แก้ไขล่าสุด</th>
                  <th scope="col" className={TH}><span className="sr-only">จัดการ</span></th>
                </tr>
              </thead>
              <tbody>
                {data.providers.map((p) => (
                  <tr key={p.id} className="border-t border-line hover:bg-surface-sunken">
                    <th scope="row" className={`${TD} text-left font-medium`}>
                      {p.name}
                      {p.id === data.provider_id && <span className="ml-1.5 rounded bg-accent-soft px-1.5 py-0.5 text-xs whitespace-nowrap text-accent-text">ใช้อยู่</span>}
                    </th>
                    <td className={`${TD} min-w-56 break-all`}>{p.base_url}</td>
                    <td className={TD}>{p.model}</td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {p.key_ok ? <span title="แสดงเฉพาะ 4 ตัวท้าย">…{p.key_last4}</span> : <span className="text-danger">ถอดรหัสไม่ได้ ให้ใส่ key ใหม่</span>}
                    </td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {p.updated_by}
                      <span className="block text-xs text-muted tabular-nums">{`${formatThaiDate(p.updated_at)} ${p.updated_at.slice(11, 16)} น.`}</span>
                    </td>
                    <td className={TD}>
                      <ProviderActions p={p} active={p.id === data.provider_id} onEdit={() => setEditing(p)} onDone={finish} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <DetailModal open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" ? "เพิ่มค่าย AI" : `แก้ไข ${editing?.name ?? ""}`}>
        {editing && <ProviderForm provider={editing === "new" ? undefined : editing} onDone={finish} />}
      </DetailModal>
    </>
  );
}
