import { formatThaiDate } from "@/lib/thai-date";
import { focusRing } from "@/app/(app)/fund/_components/ui";

export const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export type Saved = { ok: true } | { ok: false; error: string; reload: boolean };
/** PUT การตั้งเวลาส่งอัตโนมัติ ; reload = ค่าในหน้าอาจเก่าแล้ว ต้องโหลดใหม่ */
export async function saveSettings(api: string, body: object): Promise<Saved> {
  try {
    const res = await fetch(api, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) return { ok: true };
    const error = (await res.json().catch(() => null))?.error ?? `บันทึกไม่สำเร็จ (HTTP ${res.status})`;
    return { ok: false, error: res.status === 409 ? `${error} ค่าด้านล่างเป็นค่าล่าสุด ตรวจแล้วแก้ใหม่` : error, reload: res.status === 409 };
  } catch {
    return { ok: false, error: "ไม่ได้รับคำตอบจากระบบ ไม่ทราบว่าบันทึกแล้วหรือไม่ ค่าด้านล่างเป็นค่าล่าสุดจากระบบ", reload: true };
  }
}

/** เวลาไทยจาก API ("YYYY-MM-DD HH:mm…") */
export const thaiTime = (s: string) => `${formatThaiDate(s)} ${s.slice(11, 16)} น.`;
