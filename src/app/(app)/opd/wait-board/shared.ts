import { formatThaiDate } from "@/lib/thai-date";
import { focusRing } from "@/app/(app)/fund/_components/ui";

export const primary = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

/** เวลาไทยจาก API ("YYYY-MM-DD HH:mm…") */
export const thaiTime = (s: string) => `${formatThaiDate(s)} ${s.slice(11, 16)} น.`;
