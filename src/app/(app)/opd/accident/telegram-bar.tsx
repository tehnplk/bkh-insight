"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { btn, focusRing, useJson } from "@/app/(app)/fund/_components/ui";
import { dayTimes, EVERY, MAX_TIMES, timingError, type Settings, type TelegramLog, type TelegramReply, type TelegramResponse } from "@/app/api/opd/accident/telegram/message";
import { primary, saveSettings, thaiTime, type Saved } from "../wait-board/shared";

// สรุปเข้ากลุ่ม Telegram ตามเวลาที่ตั้ง: บรรทัดสถานะ (ทุกคนเห็น) กับ modal ตั้งค่าและส่งเอง (admin)

const API = "/api/opd/accident/telegram";
const selectCls = `h-9 rounded-md border border-line bg-surface pl-2 text-sm font-medium tabular-nums disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => String(i).padStart(2, "0"));
const HOURS = upTo(24);
const MINUTES = upTo(60);
type Busy = "save" | "send" | null;
type Notice = { tone: "success" | "warning" | "danger"; text: string };

async function sendNow(): Promise<Notice> {
  const lost: Notice = { tone: "warning", text: "ไม่ได้รับคำตอบจากระบบ ข้อความอาจส่งแล้ว ดูในกลุ่มก่อนส่งซ้ำ" };
  try {
    const res = await fetch(API, { method: "POST" });
    const body = (await res.json().catch(() => null)) as (Partial<TelegramReply> & { error?: string }) | null;
    if (body?.error) return { tone: "danger", text: body.error };
    if (!body?.status) return lost;
    return body.status === "sent" ? { tone: "success", text: "ส่งเข้ากลุ่มแล้ว" } : { tone: "danger", text: `ไม่สำเร็จ: ${body.message}` };
  } catch {
    return lost;
  }
}

/** select สองช่องแทน <input type="time"> เพราะตัวนั้นแสดง AM/PM ตามภาษาของ browser */
function TimeSelect({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <span className="flex items-center gap-1">
      <select aria-label={`ชั่วโมงของ${label}`} className={selectCls} value={value.slice(0, 2)} onChange={(e) => onChange(e.target.value + value.slice(2))}>
        {HOURS.map((h) => <option key={h}>{h}</option>)}
      </select>
      <span aria-hidden>:</span>
      <select aria-label={`นาทีของ${label}`} className={selectCls} value={value.slice(3)} onChange={(e) => onChange(value.slice(0, 3) + e.target.value)}>
        {MINUTES.map((m) => <option key={m}>{m}</option>)}
      </select>
      <span>น.</span>
    </span>
  );
}

function SettingsForm({ settings: s, blocked, busy, onSave }: { settings: Settings; blocked: boolean; busy: Busy; onSave: (body: Settings) => void }) {
  const [enabled, setEnabled] = useState(s.enabled);
  const [hourly, setHourly] = useState(s.every !== null);
  const [times, setTimes] = useState(s.every === null ? s.times : ["06:00", "18:00"]);
  const [every, setEvery] = useState(s.every ?? 6);
  const [first, setFirst] = useState(s.every === null ? "06:00" : s.times[0]);
  const timing = hourly ? { times: [first], every } : { times: [...times].sort(), every: null };
  const error = timingError(timing);
  const list = error ? [] : dayTimes(timing);
  const changed = enabled !== s.enabled || timing.every !== s.every || timing.times.join() !== s.times.join();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ enabled, ...timing, updated_at: s.updated_at });
      }}
    >
      <fieldset disabled={!!busy} className="space-y-3">
        <legend className="sr-only">ตั้งส่ง Telegram</legend>
        <label className="flex items-start gap-2 font-medium">
          <input type="checkbox" checked={enabled} disabled={blocked && !enabled} onChange={(e) => setEnabled(e.target.checked)} className={`mt-px size-4 shrink-0 accent-accent ${focusRing}`} />
          ส่งสรุปอัตโนมัติ และแจ้งเตือนเมื่อส่งให้ สสจ. ไม่สำเร็จ 2 รอบติดกัน
        </label>
        <div role="radiogroup" aria-label="รอบส่งสรุป" className="flex flex-wrap gap-x-6 gap-y-2">
          {[false, true].map((v) => (
            <label key={String(v)} className="flex items-center gap-2">
              <input type="radio" name="telegram-mode" checked={hourly === v} onChange={() => setHourly(v)} className={`size-4 accent-accent ${focusRing}`} />
              {v ? "ทุกกี่ชั่วโมง" : "กำหนดเวลาเอง"}
            </label>
          ))}
        </div>
        {hourly ? (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <label className="flex items-center gap-2">
              ทุก
              <select className={selectCls} value={every} onChange={(e) => setEvery(Number(e.target.value))}>
                {EVERY.map((n) => <option key={n}>{n}</option>)}
              </select>
              ชั่วโมง
            </label>
            <span className="flex items-center gap-2">เริ่ม <TimeSelect label="เวลาเริ่ม" value={first} onChange={setFirst} /></span>
          </div>
        ) : (
          <>
            <ul className="flex flex-wrap gap-x-6 gap-y-2">
              {times.map((t, i) => (
                <li key={i} className="flex items-center gap-1">
                  <TimeSelect label={`ครั้งที่ ${i + 1}`} value={t} onChange={(v) => setTimes(times.map((x, j) => (j === i ? v : x)))} />
                  <button
                    type="button"
                    aria-label={`ลบเวลา ${t} น.`}
                    title="ลบเวลา"
                    disabled={times.length === 1}
                    onClick={() => setTimes(times.filter((_, j) => j !== i))}
                    className={`grid size-9 place-items-center rounded-md text-muted hover:bg-hover hover:text-danger disabled:pointer-events-none disabled:opacity-50 ${focusRing}`}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className={`${btn} gap-1.5 disabled:cursor-not-allowed disabled:opacity-50`}
              disabled={times.length >= MAX_TIMES}
              onClick={() => setTimes([...times, HOURS.slice(6).map((h) => `${h}:00`).find((t) => !times.includes(t))!])}
            >
              <Plus className="size-4" aria-hidden />
              เพิ่มเวลา
            </button>
          </>
        )}
        <div className="flex flex-wrap items-end justify-between gap-2">
          <p role="status" className={`min-w-0 flex-1 ${error ? "text-danger" : "text-muted tabular-nums"}`}>{error ?? `วันละ ${list.length} ครั้ง: ${list.join(", ")} น.`}</p>
          <button type="submit" className={primary} disabled={!!error || !changed}>{busy === "save" ? "กำลังบันทึก…" : "บันทึก"}</button>
        </div>
      </fieldset>
    </form>
  );
}

function Form({ data, settings, onSaved, onSent }: { data: TelegramResponse; settings: Settings; onSaved: (r: Saved) => void; onSent: () => void }) {
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const { data: fresh, error, loading } = useJson<TelegramResponse>(`${API}?preview=1`);
  const preview = fresh?.preview;
  const text = preview && "text" in preview ? preview.text : null;
  const blocked = data.target_error;

  async function save(body: Settings) {
    setBusy("save");
    const r = await saveSettings(API, body);
    setBusy(null);
    if (!r.ok) setNotice({ tone: "danger", text: r.error });
    onSaved(r);
  }

  async function send() {
    setBusy("send");
    setNotice(null);
    setNotice(await sendNow());
    setBusy(null);
    onSent();
  }

  return (
    <div className="space-y-4 text-sm">
      {notice && <AuthNotice tone={notice.tone}><span className="min-w-0 wrap-anywhere">{notice.text}</span></AuthNotice>}
      {blocked && <AuthNotice tone="warning">ส่งไม่ได้: {blocked}</AuthNotice>}
      <SettingsForm key={settings.updated_at} settings={settings} blocked={!!blocked} busy={busy} onSave={save} />
      <section className="space-y-2">
        <h3 className="font-medium">ข้อความ ณ ตอนนี้</h3>
        {text !== null ? (
          <div role="region" aria-label="ข้อความ ณ ตอนนี้" tabIndex={0} className={`max-h-96 overflow-y-auto rounded-md border border-line bg-surface-sunken p-3 whitespace-pre-wrap wrap-anywhere tabular-nums ${focusRing}`}>
            {text}
          </div>
        ) : loading ? (
          <p role="status" className="text-muted">กำลังโหลด…</p>
        ) : (
          <p role="alert" className="text-danger">{error ?? (preview && "error" in preview ? preview.error : "โหลดข้อความไม่สำเร็จ")}</p>
        )}
      </section>
      <div className="flex justify-end">
        <button type="button" className={`${btn} disabled:cursor-not-allowed disabled:opacity-50`} disabled={!!busy || !!blocked || text === null} onClick={send}>{busy === "send" ? "กำลังส่ง…" : "ส่งตอนนี้"}</button>
      </div>
    </div>
  );
}

function Last({ log: l }: { log: TelegramLog }) {
  return (
    <span className="wrap-anywhere text-muted tabular-nums">
      {` · ล่าสุด${l.alert ? " (แจ้งเตือน)" : ""} ${thaiTime(l.started_at)} `}
      {l.status === "sent" ? <span className="text-success">สำเร็จ</span> : l.status === "pending" ? "ยังไม่มีผล" : <span className="text-danger">ไม่สำเร็จ: {l.message}</span>}
      {l.retry_at && ` · จะลองใหม่ ${thaiTime(l.retry_at)}`}
    </span>
  );
}

export function TelegramBar() {
  const { data, error, retry } = useJson<TelegramResponse>(API);
  const [form, setForm] = useState<TelegramResponse | null>(null); // ค่าตอนเปิด modal ; ไม่หายระหว่างแถบโหลดใหม่
  const problem = error ?? data?.error;
  // มีคนแก้ก่อน (409): เปลี่ยนค่าใน modal เป็นค่าล่าสุดที่เพิ่งโหลด
  if (form && data?.settings && data.settings.updated_at !== form.settings?.updated_at) setForm(data);

  return (
    <div className="mt-2 border-t border-line pt-2">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p role="status" className="min-w-0">
          <span className="text-muted">Telegram </span>
          {problem ? (
            <span className="text-danger">{problem}</span>
          ) : !data ? (
            <span className="text-muted">กำลังโหลด…</span>
          ) : !data.settings?.enabled ? (
            <span className="font-medium">ปิด</span>
          ) : data.next ? (
            <>ครั้งถัดไป <span className="font-medium text-success tabular-nums">{thaiTime(data.next)}</span></>
          ) : (
            <span className="font-medium">ไม่มีรอบถัดไป</span>
          )}
          {data?.logs[0] && <Last log={data.logs[0]} />}
        </p>
        {data?.can_edit && data.settings && (
          <button type="button" aria-haspopup="dialog" className={btn} onClick={() => setForm(data)}>ตั้งส่ง Telegram</button>
        )}
      </div>
      {data?.settings?.enabled && data.target_error && <p className="mt-1 text-warning">จะยังไม่ส่ง: {data.target_error}</p>}

      <DetailModal open={!!form} onClose={() => setForm(null)} title="ส่งสรุปเข้ากลุ่ม Telegram">
        {form?.settings && (
          <Form
            data={form}
            settings={form.settings}
            onSaved={(r) => {
              if (r.ok) setForm(null);
              if (r.ok || r.reload) retry();
            }}
            onSent={retry}
          />
        )}
      </DetailModal>
    </div>
  );
}
