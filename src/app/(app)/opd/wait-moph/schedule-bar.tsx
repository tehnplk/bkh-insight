"use client";

import { useState } from "react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatCount } from "@/lib/number-format";
import { formatThaiDate, todayIso } from "@/lib/thai-date";
import { Skeleton, btn, focusRing, useJson } from "@/app/(app)/fund/_components/ui";
import { addDays, LOOK_BACK, MAX_ATTEMPTS, MAX_PAUSE_DAYS, TIMES, type LastRun, type RunDate, type ScheduleResponse } from "@/app/api/opd/wait-moph/schedule/schedule";
import { primary, saveSettings, thaiTime, type Saved } from "../wait-board/shared";

// ส่งเข้าส่วนกลางอัตโนมัติทุกวัน: แถบสถานะและผลรอบล่าสุด (ทุกคนเห็น) กับ modal ตั้งค่า (admin)

const API = "/api/opd/wait-moph/schedule";
const check = `mt-px size-4 shrink-0 accent-accent ${focusRing}`;

function Form({ data, schedule, onDone }: { data: ScheduleResponse; schedule: NonNullable<ScheduleResponse["schedule"]>; onDone: (r: Saved) => void }) {
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [time, setTime] = useState(schedule.send_time);
  const [paused, setPaused] = useState(schedule.paused_until);
  const [off, setOff] = useState(false);
  const [saving, setSaving] = useState(false);
  const times = TIMES.includes(time) ? TIMES : [...TIMES, time].sort();
  const today = todayIso();

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        onDone(await saveSettings(API, { enabled, send_time: time, paused_until: paused, his_connect_off: off, updated_at: schedule.updated_at }));
        setSaving(false);
      }}
    >
      {data.target_error && <AuthNotice tone="warning">จะยังไม่ส่ง: {data.target_error}</AuthNotice>}
      <fieldset disabled={saving} className="space-y-3">
        <legend className="sr-only">ตั้งเวลาส่งอัตโนมัติ</legend>
        <label className="flex items-start gap-2 font-medium">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className={check} />
          ส่งอัตโนมัติทุกวัน
        </label>
        <div>
          <label className="flex items-center gap-2">
            เวลาเริ่มส่ง
            <select value={time} onChange={(e) => setTime(e.target.value)} className={`h-9 rounded-md border border-line bg-surface pl-2 font-medium tabular-nums ${focusRing}`}>
              {times.map((t) => <option key={t}>{t}</option>)}
            </select>
            น.
          </label>
          {time < "20:00" && <p className="mt-1 text-xs text-muted">visit หลังเวลานี้จะส่งในรอบของวันถัดไป</p>}
        </div>
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          {paused ? (
            <>
              <ThaiDatePicker label="พักถึงวันที่" value={paused} onChange={setPaused} min={today} max={addDays(today, MAX_PAUSE_DAYS)} stepper={false} />
              <button type="button" className={btn} onClick={() => setPaused(null)}>เลิกพัก</button>
            </>
          ) : (
            <button type="button" className={btn} onClick={() => setPaused(today)}>พักการส่งชั่วคราว</button>
          )}
        </div>
        {enabled && (
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={off} onChange={(e) => setOff(e.target.checked)} className={check} />
            <span>
              ปิดการส่งเวลารอคอยของ HIS Connect แล้ว (<code className="font-mono">SEND_SERVICE_TIME=false</code>)
            </span>
          </label>
        )}
      </fieldset>
      <AuthNotice tone="warning">ปลายทางเป็นระบบจริงของกระทรวง ระบบจะส่งเองทุกวันโดยไม่ถามยืนยัน และลบหรือเรียกคืนข้อมูลที่ส่งแล้วไม่ได้</AuthNotice>
      <ul className="list-disc space-y-1 pl-4 text-xs text-muted">
        <li>ส่งเฉพาะ visit ที่ยังไม่ยืนยันว่ารับหรือข้อมูลเปลี่ยน ของวันนั้นและย้อนหลัง 3 วัน แล้วต่อด้วยวันที่ยังไม่ครบไม่เกิน {LOOK_BACK} วัน</li>
        <li>ไม่ย้อนก่อนวันที่เปิดครั้งแรก เว้นแต่วันที่เคยส่งแล้ว</li>
        <li>ส่วนกลางขัดข้องจะลองใหม่ทุก 2 นาที ไม่เกิน {MAX_ATTEMPTS} ครั้ง ภายใน 23 นาทีจากเวลาเริ่ม</li>
        <li>เวลาที่ผ่านไปแล้วของวันนี้จะเริ่มพรุ่งนี้</li>
      </ul>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {schedule.updated_by && <span className="text-xs text-muted">แก้ล่าสุดโดย {schedule.updated_by} {thaiTime(schedule.updated_at)}</span>}
        <button type="submit" className={primary} disabled={saving || (enabled && !off)}>{saving ? "กำลังบันทึก…" : "บันทึก"}</button>
      </div>
    </form>
  );
}

const STATE: Record<LastRun["state"], { label: string; tone: string }> = {
  running: { label: "กำลังส่ง", tone: "text-foreground" },
  waiting: { label: "รอลองใหม่", tone: "text-warning" },
  ok: { label: "ครบ", tone: "text-success" },
  failed: { label: "ไม่ครบ", tone: "text-danger" },
};

const counts = ({ visits, left }: RunDate) =>
  visits === null || left === null ? "ยังไม่ทราบผล" : !visits ? "ไม่มี visit" : `ยืนยันรับ ${formatCount(visits - left)}/${formatCount(visits)}${left ? ` เหลือ ${formatCount(left)}` : ""} visit`;

function Last({ last }: { last: LastRun }) {
  const state = STATE[last.state];
  return (
    <div className="mt-1">
      <p className="wrap-anywhere">
        <span className="text-muted">รอบล่าสุด </span>
        <span className="tabular-nums">{thaiTime(`${last.date} ${last.time}`)}</span> · <span className={`font-medium ${state.tone}`}>{state.label}</span>
        {last.attempts > 0 && ` · ขัดข้อง ${last.attempts} ครั้ง`}
        {last.error && <span className="text-danger"> · {last.error}</span>}
      </p>
      {last.dates.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-muted">
          {last.dates.map((d) => (
            <li key={d.date} className="wrap-anywhere tabular-nums">
              ข้อมูลวันที่ {formatThaiDate(d.date)} {counts(d)}
              {d.error && <span className="text-danger"> · {d.error}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Status({ data, schedule }: { data: ScheduleResponse; schedule: NonNullable<ScheduleResponse["schedule"]> }) {
  if (!schedule.enabled) return <span className="font-medium">ปิด</span>;
  const next = data.next && thaiTime(data.next);
  if (!schedule.paused_until) return <>ครั้งถัดไป <span className="font-medium text-success tabular-nums">{next}</span></>;
  return (
    <>
      <span className="font-medium text-warning tabular-nums">พักถึงวันที่ {formatThaiDate(schedule.paused_until)}</span> · เริ่มส่งอีกครั้ง <span className="tabular-nums">{next}</span>
    </>
  );
}

export function ScheduleBar() {
  const { loading, data, error, retry } = useJson<ScheduleResponse>(API);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const problem = error ?? data?.error;
  const schedule = data?.schedule;
  const incomplete = data?.incomplete;

  function onDone(r: Saved) {
    setFailed(r.ok ? null : r.error);
    if (r.ok) setOpen(false);
    if (r.ok || r.reload) retry();
  }

  return (
    <div className="mt-4 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p role="status">
          <span className="text-muted">ส่งอัตโนมัติ </span>
          {loading ? <span className="text-muted">กำลังโหลด…</span> : data && schedule ? <Status data={data} schedule={schedule} /> : <span className="text-danger">{problem}</span>}
        </p>
        {data?.can_edit && schedule && (
          <button
            type="button"
            className={btn}
            onClick={() => {
              setFailed(null);
              setOpen(true);
            }}
          >
            ตั้งเวลาส่ง
          </button>
        )}
      </div>
      {schedule?.enabled && data?.target_error && <p className="mt-1 text-warning">จะยังไม่ส่ง: {data.target_error}</p>}
      {schedule && incomplete === null && <p className="mt-1 text-danger">อ่านไม่ได้ว่ายังมีวันที่ส่งไม่ครบหรือไม่</p>}
      {!!incomplete?.length && (
        <p className="mt-1 text-warning tabular-nums">
          ยังส่งไม่ครบ {incomplete.length} วัน: {incomplete.map((d) => formatThaiDate(d)).join(", ")}
        </p>
      )}
      {data?.last && <Last last={data.last} />}

      <DetailModal open={open} onClose={() => setOpen(false)} title="ตั้งเวลาส่งเข้าส่วนกลางอัตโนมัติ">
        <div className="space-y-4">
          {failed && <AuthNotice tone="danger">{failed}</AuthNotice>}
          {loading ? <Skeleton rows={5} /> : !data || !schedule ? <p className="text-sm text-danger">{problem}</p> : <Form key={schedule.updated_at} data={data} schedule={schedule} onDone={onDone} />}
        </div>
      </DetailModal>
    </div>
  );
}
