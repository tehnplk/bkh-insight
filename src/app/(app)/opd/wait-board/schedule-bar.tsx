"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { MultiSelect } from "@/components/multi-select/multi-select";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate } from "@/lib/thai-date";
import { Skeleton, btn, focusRing, useJson } from "@/app/(app)/fund/_components/ui";
import { MAX_ROUNDS, TARGET_LABEL, WINDOW_MIN, neverFullDay, roundsError, type Round, type Schedule, type ScheduleResponse, type Target } from "@/app/api/opd/wait-board/schedule/schedule";
import { primary, thaiTime } from "./shared";

// รอบส่งอัตโนมัติ: แถบสถานะบนหน้า และ modal ตั้งค่า (แก้ได้เฉพาะ admin)

const API = "/api/opd/wait-board/schedule";
const selectCls = `h-9 rounded-md border border-line bg-surface pl-2 text-sm font-medium tabular-nums disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;
const two = (n: number) => String(n).padStart(2, "0");
const HOURS = Array.from({ length: 24 }, (_, i) => two(i));
const MINUTES = Array.from({ length: 60 }, (_, i) => two(i));

type Saved = { ok: true } | { ok: false; error: string; reload: boolean };
async function save(body: Pick<Schedule, "enabled" | "rounds" | "skip" | "skip_weekend" | "updated_at">): Promise<Saved> {
  try {
    const res = await fetch(API, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) return { ok: true };
    const error = (await res.json().catch(() => null))?.error ?? `บันทึกไม่สำเร็จ (HTTP ${res.status})`;
    return { ok: false, error: res.status === 409 ? `${error} ค่าด้านล่างเป็นค่าล่าสุด ตรวจแล้วแก้ใหม่` : error, reload: res.status === 409 };
  } catch {
    return { ok: false, error: "ไม่ได้รับคำตอบจากระบบ ไม่ทราบว่าบันทึกแล้วหรือไม่ ค่าด้านล่างเป็นค่าล่าสุดจากระบบ", reload: true };
  }
}

/** รอบใหม่: ชั่วโมงแรกตั้งแต่ 06:00 ที่ยังไม่มีรอบ */
const newRound = (rounds: Round[]): Round => ({
  time: HOURS.slice(6).map((h) => `${h}:00`).find((t) => !rounds.some((r) => r.time === t))!,
  target: rounds.some((r) => r.target === "yesterday") ? "today" : "yesterday",
});

function Form({ data, schedule, onDone }: { data: ScheduleResponse; schedule: Schedule; onDone: (r: Saved) => void }) {
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [rounds, setRounds] = useState(schedule.rounds);
  const [skip, setSkip] = useState(schedule.skip);
  const [skipWeekend, setSkipWeekend] = useState(schedule.skip_weekend);
  const [saving, setSaving] = useState(false);
  const error = roundsError(rounds, enabled);
  const setRound = (i: number, change: Partial<Round>) => setRounds(rounds.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const departments = data.departments ?? [];

  async function onSave() {
    setSaving(true);
    onDone(await save({ enabled, rounds, skip, skip_weekend: skipWeekend, updated_at: schedule.updated_at }));
    setSaving(false);
  }

  return (
    <div className="space-y-5 text-sm">
      <fieldset disabled={!data.can_edit || saving} className="space-y-5">
        <label className="flex w-fit items-center gap-3 font-medium">
          <input
            type="checkbox"
            role="switch"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className={`relative h-5 w-9 shrink-0 appearance-none rounded-full bg-subtle transition-colors duration-150 before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-surface before:transition-transform before:duration-150 checked:bg-accent checked:before:translate-x-4 disabled:opacity-60 motion-reduce:transition-none motion-reduce:before:transition-none ${focusRing} focus-visible:ring-offset-2 focus-visible:ring-offset-surface`}
          />
          ส่งอัตโนมัติ
        </label>

        <section aria-labelledby="schedule-rounds">
          <h3 id="schedule-rounds" className="font-semibold">รอบส่ง</h3>
          {rounds.length > 0 && (
            <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
              {rounds.map((r, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
                  <span className="flex items-center gap-1">
                    <select aria-label={`ชั่วโมงของรอบที่ ${i + 1}`} className={selectCls} value={r.time.slice(0, 2)} onChange={(e) => setRound(i, { time: e.target.value + r.time.slice(2) })}>
                      {HOURS.map((h) => <option key={h}>{h}</option>)}
                    </select>
                    <span aria-hidden>:</span>
                    <select aria-label={`นาทีของรอบที่ ${i + 1}`} className={selectCls} value={r.time.slice(3)} onChange={(e) => setRound(i, { time: r.time.slice(0, 3) + e.target.value })}>
                      {MINUTES.map((m) => <option key={m}>{m}</option>)}
                    </select>
                    <span className="ml-1">น.</span>
                  </span>
                  <label className="flex items-center gap-2">
                    <span className="text-muted">ข้อมูลของ</span>
                    <select className={selectCls} value={r.target} onChange={(e) => setRound(i, { target: e.target.value as Target })}>
                      {Object.entries(TARGET_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                  </label>
                  <button
                    type="button"
                    aria-label={`ลบรอบ ${r.time} น.`}
                    title="ลบรอบ"
                    onClick={() => setRounds(rounds.filter((_, j) => j !== i))}
                    className={`ml-auto grid size-9 place-items-center rounded-md text-muted hover:bg-hover hover:text-danger disabled:pointer-events-none disabled:opacity-50 ${focusRing}`}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className={`${btn} mt-2 gap-1.5 disabled:cursor-not-allowed disabled:opacity-50`} disabled={rounds.length >= MAX_ROUNDS} onClick={() => setRounds([...rounds, newRound(rounds)])}>
            <Plus className="size-4" aria-hidden />
            เพิ่มรอบ
          </button>
          {neverFullDay(rounds) && (
            <div className="mt-2">
              <AuthNotice tone="warning">มีแต่รอบข้อมูลของวันนี้ ตัวเลขบนกระดานจะไม่ครบวัน ควรเพิ่มรอบข้อมูลของเมื่อวานอีก 1 รอบ</AuthNotice>
            </div>
          )}
        </section>

        <div>
          {data.departments ? (
            <MultiSelect
              label="แผนกที่ไม่ส่งอัตโนมัติ"
              groups={[{ value: "all", label: "ทุกแผนก", options: departments.map((d) => ({ value: d.code, label: d.name, hint: d.code })) }]}
              value={skip}
              onChange={setSkip}
              allLabel="ไม่มี (ส่งทุกแผนก)"
            />
          ) : (
            <p className="text-warning">อ่านรายชื่อแผนกจาก HOSxP ไม่ได้ จึงแก้แผนกที่ไม่ส่งไม่ได้ตอนนี้ (ตั้งไว้ {formatCount(skip.length)} แผนก)</p>
          )}
          {skip.length > 0 && (
            <p className="mt-1 text-xs text-muted">
              ไม่ส่ง: {skip.map((c) => `${c} ${departments.find((d) => d.code === c)?.name ?? ""}`.trim()).join(", ")} ; ค่าเดิมของแผนกเหล่านี้บนกระดานยังอยู่
            </p>
          )}
        </div>

        <label className="flex w-fit items-center gap-2">
          <input type="checkbox" checked={skipWeekend} onChange={(e) => setSkipWeekend(e.target.checked)} className={`size-4 accent-accent ${focusRing}`} />
          ไม่ส่งข้อมูลของวันเสาร์และอาทิตย์
        </label>
      </fieldset>

      <p className="text-xs text-muted">
        ส่งไม่ได้เพราะอ่าน HOSxP ไม่สำเร็จ ระบบลองใหม่ทุกนาทีไม่เกิน {WINDOW_MIN} นาที แล้วข้ามรอบนั้น ; ส่งไปแล้วไม่ส่งซ้ำเองแม้จังหวัดไม่รับ ; รอบที่ผ่านไปแล้วก่อนบันทึกจะไม่ส่งย้อนหลัง
        {schedule.updated_by && <> ; แก้ล่าสุดโดย {schedule.updated_by} {thaiTime(schedule.updated_at)}</>}
      </p>
      {data.can_edit && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {error && <p role="alert" className="text-danger">{error}</p>}
          <button type="button" className={primary} disabled={!!error || saving} onClick={onSave}>{saving ? "กำลังบันทึก…" : "บันทึก"}</button>
        </div>
      )}
    </div>
  );
}

export function ScheduleBar() {
  const { loading, data, error, retry } = useJson<ScheduleResponse>(API);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const problem = error ?? data?.error;
  const schedule = data?.schedule;

  function onDone(r: Saved) {
    setFailed(r.ok ? null : r.error);
    if (r.ok) setOpen(false);
    if (r.ok || r.reload) retry();
  }

  return (
    <div className="mt-4 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p role="status">
          <span className="text-muted">ส่งอัตโนมัติ </span>
          {loading ? (
            <span className="text-muted">กำลังโหลด…</span>
          ) : !schedule ? (
            <span className="text-danger">{problem}</span>
          ) : !schedule.enabled ? (
            <span className="font-medium">ปิด</span>
          ) : (
            <>
              <span className="font-medium text-success">เปิด</span>
              {data.next && (
                <>
                  {" · "}รอบถัดไป <span className="font-medium tabular-nums">{thaiTime(data.next.run_key)}</span> ข้อมูลของวันที่ {formatThaiDate(data.next.record_date)}
                  {data.next.target === "today" && " (ถึงเวลาที่ส่ง)"}
                </>
              )}
            </>
          )}
        </p>
        <button
          type="button"
          className={`${btn} disabled:cursor-not-allowed disabled:opacity-50`}
          disabled={!schedule}
          onClick={() => {
            setFailed(null);
            setOpen(true);
          }}
        >
          ตั้งเวลาส่ง
        </button>
      </div>
      {schedule?.enabled && data?.target_error && <p className="mt-1 text-warning">รอบจะไม่ทำงาน: {data.target_error}</p>}
      {schedule?.last_error && (
        <p className="mt-1 text-danger">
          ส่งอัตโนมัติล่าสุดไม่สำเร็จ {schedule.last_error_at && thaiTime(schedule.last_error_at)} · {schedule.last_error}
        </p>
      )}

      <DetailModal open={open} onClose={() => setOpen(false)} title="ตั้งเวลาส่งให้จังหวัดอัตโนมัติ">
        <div className="space-y-5">
          {failed && <AuthNotice tone="danger">{failed}</AuthNotice>}
          {data?.target_error && <AuthNotice tone="warning">รอบจะไม่ทำงาน: {data.target_error}</AuthNotice>}
          {loading ? <Skeleton rows={6} /> : !data || !schedule ? <p className="text-sm text-danger">{problem}</p> : <Form key={schedule.updated_at} data={data} schedule={schedule} onDone={onDone} />}
        </div>
      </DetailModal>
    </div>
  );
}
