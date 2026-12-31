"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { HOURS, TimeSelect, timeSelectCls } from "@/components/time-select/time-select";
import { btn, focusRing, Notice as Problem, Panel, Skeleton, useJson } from "@/app/(app)/fund/_components/ui";
import { Last } from "@/app/(app)/opd/accident/telegram-bar";
import { primary, saveSettings, sendNow, thaiTime, type Notice } from "@/app/(app)/opd/wait-board/shared";
import { MAX_TIMES } from "@/app/api/opd/_lib/telegram";
import { DAY_LABEL, roundsError, sortRounds, type DashboardResponse, type Day, type Round, type Settings } from "@/app/api/admin/telegram/picture";

const API = "/api/admin/telegram";
const DAYS = Object.keys(DAY_LABEL) as Day[];
const off = "disabled:cursor-not-allowed disabled:opacity-50";

function SettingsForm({ settings: s, blocked, busy, onSave }: { settings: Settings; blocked: boolean; busy: boolean; onSave: (body: Settings) => void }) {
  const [enabled, setEnabled] = useState(s.enabled);
  const [accident, setAccident] = useState(s.accident);
  const [rounds, setRounds] = useState<Round[]>(s.rounds);
  const error = roundsError(rounds);
  const text = (list: Round[]) => sortRounds(list).map((r) => `${r.time} น. ${DAY_LABEL[r.day]}`).join(", ");
  const changed = enabled !== s.enabled || accident !== s.accident || text(rounds) !== text(s.rounds);
  const edit = (i: number, r: Partial<Round>) => setRounds(rounds.map((x, j) => (j === i ? { ...x, ...r } : x)));
  const check = `mt-px size-4 shrink-0 accent-accent ${focusRing}`;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ enabled, accident, rounds, updated_at: s.updated_at });
      }}
    >
      <fieldset disabled={busy} className="space-y-3 text-sm">
        <legend className="sr-only">ตั้งส่งภาพ</legend>
        <label className="flex w-fit items-start gap-2 font-medium">
          <input type="checkbox" checked={enabled} disabled={blocked && !enabled} onChange={(e) => setEnabled(e.target.checked)} className={check} />
          ส่งภาพผู้รับบริการอัตโนมัติ
        </label>
        <label className="flex w-fit items-start gap-2">
          <input type="checkbox" checked={accident} onChange={(e) => setAccident(e.target.checked)} className={check} />
          แนบรูปอุบัติเหตุช่วงปีใหม่
        </label>
        <ul className="space-y-2">
          {rounds.map((r, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <TimeSelect label={`ครั้งที่ ${i + 1}`} value={r.time} onChange={(time) => edit(i, { time })} />
              <select aria-label={`ภาพของครั้งที่ ${i + 1}`} className={timeSelectCls} value={r.day} onChange={(e) => edit(i, { day: e.target.value as Day })}>
                {DAYS.map((d) => <option key={d} value={d}>ยอด{DAY_LABEL[d]}</option>)}
              </select>
              <button
                type="button"
                aria-label={`ลบรอบ ${r.time} น.`}
                title="ลบรอบ"
                disabled={rounds.length === 1}
                onClick={() => setRounds(rounds.filter((_, j) => j !== i))}
                className={`grid size-9 place-items-center rounded-md text-muted hover:bg-hover hover:text-danger disabled:pointer-events-none disabled:opacity-50 ${focusRing}`}
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={`${btn} gap-1.5 ${off}`}
            disabled={rounds.length >= MAX_TIMES}
            onClick={() => setRounds([...rounds, { time: HOURS.slice(6).map((h) => `${h}:00`).find((t) => !rounds.some((r) => r.time === t))!, day: "today" }])}
          >
            <Plus className="size-4" aria-hidden />
            เพิ่มรอบ
          </button>
          <button type="submit" className={primary} disabled={!!error || !changed}>{busy ? "กำลังบันทึก…" : "บันทึก"}</button>
        </div>
        <p role="status" className="text-danger empty:hidden">{error}</p>
      </fieldset>
    </form>
  );
}

/** ภาพ PNG จาก API ; ใช้ fetch เพราะ <img src> อ่านเหตุที่โหลดไม่ได้ไม่ได้ ; key เปลี่ยน = โหลดใหม่ */
function Preview({ kind, alt, onReady }: { kind: Day | "accident"; alt: string; onReady?: (ok: boolean) => void }) {
  const [state, setState] = useState<{ src?: string; error?: string }>({});
  useEffect(() => {
    const ctrl = new AbortController();
    let src = "";
    fetch(`${API}?preview=${kind}`, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `โหลดภาพไม่สำเร็จ (HTTP ${res.status})`);
        const blob = await res.blob();
        if (ctrl.signal.aborted) return;
        src = URL.createObjectURL(blob);
        setState({ src });
        onReady?.(true);
      })
      .catch((e: Error) => {
        if (!ctrl.signal.aborted) setState({ error: e.message });
      });
    return () => {
      ctrl.abort();
      onReady?.(false);
      if (src) URL.revokeObjectURL(src);
    };
  }, [kind, onReady]);

  return (
    <div className="w-full max-w-sm">
      {state.src ? (
        // eslint-disable-next-line @next/next/no-img-element -- blob จาก API ที่ต้อง login
        <img src={state.src} alt={alt} className="h-auto w-full rounded-lg border border-line" />
      ) : state.error ? (
        <p role="alert" className="rounded-lg border border-line px-4 py-10 text-center text-muted">{state.error}</p>
      ) : (
        <p role="status" className="rounded-lg border border-line px-4 py-10 text-center text-muted">กำลังสร้างภาพ…</p>
      )}
    </div>
  );
}

export function TelegramDashboard() {
  const { data: loaded, error, retry } = useJson<DashboardResponse>(API);
  // useJson คืน undefined ระหว่างโหลดใหม่ เก็บชุดล่าสุดไว้ ฟอร์มจะได้ไม่หาย
  const [data, setData] = useState<DashboardResponse>();
  if (loaded && loaded !== data) setData(loaded);
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [day, setDay] = useState<Day>("today");
  const [shot, setShot] = useState(0);
  const [ready, setReady] = useState(false);

  const problem = error ?? data?.error;
  if (problem && !data?.settings) return <Problem title={problem} action={<button type="button" className={btn} onClick={retry}>ลองอีกครั้ง</button>} />;
  if (!data?.settings) return <Skeleton rows={4} />;
  const { settings, next, target_error: blocked, logs } = data;

  async function save(body: Settings) {
    setBusy("save");
    const r = await saveSettings(API, body);
    setBusy(null);
    setNotice(r.ok ? { tone: "success", text: "บันทึกแล้ว" } : { tone: "danger", text: r.error });
    if (r.ok || r.reload) retry();
  }
  async function send() {
    setBusy("send");
    setNotice(null);
    setNotice(await sendNow(API, { day }));
    setBusy(null);
    retry();
  }

  return (
    <>
      <section className="flex flex-col gap-3 text-sm">
        <p role="status">
          {next ? (
            <>ครั้งถัดไป <span className="font-medium text-success tabular-nums">{thaiTime(next.at)}</span> ยอด{DAY_LABEL[next.day]}</>
          ) : (
            <span className="font-medium">ปิด</span>
          )}
          {logs[0] && <Last log={logs[0]} />}
        </p>
        {notice && <AuthNotice tone={notice.tone}><span className="min-w-0 wrap-anywhere">{notice.text}</span></AuthNotice>}
        {problem && <AuthNotice tone="danger">{problem}</AuthNotice>}
        {blocked && <AuthNotice tone="warning">ส่งไม่ได้: {blocked}</AuthNotice>}
        <SettingsForm key={settings.updated_at} settings={settings} blocked={!!blocked} busy={busy === "save"} onSave={save} />
        <p className="text-muted">
          ข้อความสรุปอุบัติเหตุตั้งแยกที่หน้า <Link href="/opd/accident" className={`rounded text-accent-text underline underline-offset-2 ${focusRing}`}>ส่งผู้บาดเจ็บ 7 วันอันตราย</Link>
        </p>
      </section>

      <Panel
        title="ภาพ ณ ตอนนี้"
        aside={
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="ภาพของวัน" className={timeSelectCls} disabled={!!busy} value={day} onChange={(e) => setDay(e.target.value as Day)}>
              {DAYS.map((d) => <option key={d} value={d}>ยอด{DAY_LABEL[d]}</option>)}
            </select>
            <button type="button" className={`${btn} ${off}`} disabled={!!busy} onClick={() => setShot(shot + 1)}>สร้างภาพใหม่</button>
            <button type="button" className={`${primary} ${off}`} disabled={!!busy || !!blocked || !ready} onClick={send}>{busy === "send" ? "กำลังส่ง…" : "ส่งตอนนี้"}</button>
          </div>
        }
      >
        <div className="flex flex-wrap items-start gap-4 text-sm">
          <Preview key={`${day}-${shot}`} kind={day} alt={`ภาพผู้รับบริการ${DAY_LABEL[day]}`} onReady={setReady} />
          {settings.accident && <Preview key={`accident-${shot}`} kind="accident" alt="ภาพอุบัติเหตุช่วงปีใหม่" />}
        </div>
      </Panel>
    </>
  );
}
