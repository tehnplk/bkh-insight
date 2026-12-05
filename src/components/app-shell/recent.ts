"use client";

import { useSyncExternalStore } from "react";
import { STORAGE_USER_EVENT, storageUser } from "@/lib/persisted-filter";
import { pushRecent } from "./nav-items";

// "ใช้ล่าสุด" ต่อผู้ใช้ใน localStorage ; prefix bkh:filter: จึงถูกล้างด้วย clearPersistedFilters() ตอนออกจากระบบ
const EVENT = "bkh-recent";
const keyFor = (user: string) => `bkh:filter:recent:${user}`;

function readRaw(): string | null {
  const user = storageUser();
  if (!user) return null;
  try {
    return localStorage.getItem(keyFor(user));
  } catch {
    return null;
  }
}

function parse(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((h): h is string => typeof h === "string") : [];
  } catch {
    return [];
  }
}

/** บันทึกหน้าที่เปิด (เฉพาะ path ที่ตรงกับ href ในเมนู) ; ยังไม่รู้ผู้ใช้หรือ storage ใช้ไม่ได้ = ไม่บันทึก */
export function recordRecent(pathname: string): void {
  const user = storageUser();
  if (!user) return;
  const list = parse(readRaw());
  const next = pushRecent(list, pathname);
  if (next === list) return;
  try {
    localStorage.setItem(keyFor(user), JSON.stringify(next));
  } catch {
    return;
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(cb: () => void) {
  for (const e of [EVENT, STORAGE_USER_EVENT, "storage"]) window.addEventListener(e, cb);
  return () => {
    for (const e of [EVENT, STORAGE_USER_EVENT, "storage"]) window.removeEventListener(e, cb);
  };
}

/** href ที่ใช้ล่าสุดของผู้ใช้ปัจจุบัน (ใหม่ก่อน) ; server render = [] */
export function useRecent(): string[] {
  return parse(useSyncExternalStore(subscribe, readRaw, () => null));
}
