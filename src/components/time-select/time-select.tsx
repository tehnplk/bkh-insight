const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring";
export const timeSelectCls = `h-9 rounded-md border border-line bg-surface pl-2 text-sm font-medium tabular-nums disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => String(i).padStart(2, "0"));
export const HOURS = upTo(24);
const MINUTES = upTo(60);

/** เวลา HH:MM ; select สองช่องแทน <input type="time"> เพราะตัวนั้นแสดง AM/PM ตามภาษาของ browser */
export function TimeSelect({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <span className="flex items-center gap-1">
      <select aria-label={`ชั่วโมงของ${label}`} className={timeSelectCls} value={value.slice(0, 2)} onChange={(e) => onChange(e.target.value + value.slice(2))}>
        {HOURS.map((h) => <option key={h}>{h}</option>)}
      </select>
      <span aria-hidden>:</span>
      <select aria-label={`นาทีของ${label}`} className={timeSelectCls} value={value.slice(3)} onChange={(e) => onChange(value.slice(0, 3) + e.target.value)}>
        {MINUTES.map((m) => <option key={m}>{m}</option>)}
      </select>
      <span>น.</span>
    </span>
  );
}
