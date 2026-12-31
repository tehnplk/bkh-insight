"use client";

import { useState } from "react";
import { AuthNotice } from "@/components/auth-card/auth-card";
import { DetailModal } from "@/components/detail-modal/detail-modal";
import { ThaiDatePicker } from "@/components/thai-date-picker/thai-date-picker";
import { formatThaiDate } from "@/lib/thai-date";
import { btn, focusRing } from "@/app/(app)/fund/_components/ui";
import { AFTER_END, lastDay, MAX_DAYS, START_MIN, type ScheduleResponse } from "@/app/api/opd/accident/accident";
import { primary, saveSettings, thaiTime, type Saved } from "../wait-board/shared";
import { TelegramBar } from "./telegram-bar";

// ส่งให้ สสจ. อัตโนมัติทุกชั่วโมง: แถบสถานะ (ทุกคนเห็น) กับ modal ตั้งค่า (admin)

export const SCHEDULE_API = "/api/opd/accident/schedule";
type Settings = NonNullable<ScheduleResponse["schedule"]>;

function Form({ schedule, blocked, onDone }: { schedule: Settings; blocked: string | null; onDone: (r: Saved) => void }) {
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [start, setStart] = useState(schedule.start_date);
  const [end, setEnd] = useState(schedule.end_date ?? "");
  const [saving, setSaving] = useState(false);
  const last = lastDay(start);

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        onDone(await saveSettings(SCHEDULE_API, { enabled, start_date: start, end_date: end || null, updated_at: schedule.updated_at }));
        setSaving(false);
      }}
    >
      {blocked && <AuthNotice tone="warning">เปิดไม่ได้: {blocked}</AuthNotice>}
      <fieldset disabled={saving} className="space-y-3">
        <legend className="sr-only">ตั้งส่งอัตโนมัติ</legend>
        <label className="flex items-start gap-2 font-medium">
          <input type="checkbox" checked={enabled} disabled={!!blocked && !enabled} onChange={(e) => setEnabled(e.target.checked)} className={`mt-px size-4 shrink-0 accent-accent ${focusRing}`} />
          ส่งอัตโนมัติทุก 1 ชั่วโมง
        </label>
        <ThaiDatePicker
          label="วันรับบริการ ตั้งแต่"
          value={start}
          min={START_MIN}
          stepper={false}
          onChange={(d) => {
            setStart(d);
            if (end && (end < d || end > lastDay(d))) setEnd("");
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <ThaiDatePicker label="ถึงวันรับบริการ (ไม่บังคับ)" value={end} min={start} max={last} stepper={false} onChange={setEnd} />
          {end && <button type="button" className={btn} onClick={() => setEnd("")}>ไม่กำหนด</button>}
        </div>
        <p className="text-xs text-muted">
          {end
            ? `ส่งต่ออีก ${AFTER_END} วันหลังวันสิ้นสุด เพราะรหัส V ลงช้าได้ แล้วหยุดเอง`
            : `ส่งต่อจนกว่าจะปิด และหยุดเองหลังวันที่ ${formatThaiDate(last)} เพราะช่วงที่ส่งยาวได้ไม่เกิน ${MAX_DAYS} วัน`}
        </p>
      </fieldset>
      <AuthNotice tone="warning">ปลายทางเป็นระบบจริงของ สสจ.พิษณุโลก ระบบจะส่งชื่อ เลขบัตรประชาชน ที่อยู่ และอาการของผู้บาดเจ็บทุกรายในช่วงนี้ซ้ำทุกชั่วโมงโดยไม่ถามยืนยัน</AuthNotice>
      <button type="submit" className={primary} disabled={saving}>{saving ? "กำลังบันทึก…" : "บันทึก"}</button>
    </form>
  );
}

function Status({ schedule: s, next }: { schedule: Settings; next: string | null }) {
  if (!s.enabled) return <span className="font-medium">ปิด</span>;
  const range = `วันรับบริการ ${formatThaiDate(s.start_date)} ถึง ${s.end_date ? formatThaiDate(s.end_date) : "ปัจจุบัน"}`;
  return (
    <>
      {next ? <>ครั้งถัดไป <span className="font-medium text-success tabular-nums">{thaiTime(next)}</span></> : <span className="font-medium">ครบกำหนดแล้ว ไม่มีรอบถัดไป</span>}
      <span className="text-muted tabular-nums"> · {range}</span>
    </>
  );
}

export function ScheduleBar({ data, error, retry }: { data?: ScheduleResponse; error?: string; retry: () => void }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const schedule = data?.schedule;
  const problem = error ?? data?.error;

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
          {schedule ? <Status schedule={schedule} next={data.next} /> : problem ? <span className="text-danger">{problem}</span> : <span className="text-muted">กำลังโหลด…</span>}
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
            ตั้งส่งอัตโนมัติ
          </button>
        )}
      </div>
      {schedule?.off_reason && <p className="mt-1 text-danger">ระบบปิดเอง: {schedule.off_reason}</p>}
      {schedule?.enabled && data?.target_error && <p className="mt-1 text-warning">จะยังไม่ส่ง: {data.target_error}</p>}
      <TelegramBar />

      <DetailModal open={open} onClose={() => setOpen(false)} title="ส่งให้ สสจ. อัตโนมัติ">
        <div className="space-y-4">
          {failed && <AuthNotice tone="danger">{failed}</AuthNotice>}
          {schedule && <Form key={schedule.updated_at} schedule={schedule} blocked={data.target_error} onDone={onDone} />}
        </div>
      </DetailModal>
    </div>
  );
}
