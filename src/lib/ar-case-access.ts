// กลุ่มผู้ใช้ (users.teams, หนึ่งคนหลายกลุ่ม) และสิทธิเปิดทะเบียนรายที่พัก /fund/ar-cases ; pure ใช้ได้ทั้ง server และ client

/** ค่าที่ users_teams_check ยอม (migration 202612031400_ar_case.sql) */
export const TEAMS = ["insurance", "finance"] as const;
export type Team = (typeof TEAMS)[number];
export const TEAM_LABEL: Record<Team, string> = { insurance: "งานประกัน", finance: "การเงิน" };

/** ทะเบียนรายที่พักมีข้อมูลผู้ป่วย: admin หรือกลุ่มงานประกัน (ผู้รับผิดชอบ) / การเงิน (ผู้สำรอง) เท่านั้น */
export const canSeeCases = (user: { role?: string; teams?: string[] } | null | undefined): boolean =>
  user?.role === "admin" || !!user?.teams?.some((t) => (TEAMS as readonly string[]).includes(t));

/** ต้องตรวจทุกสัปดาห์: รายที่ยังไม่ปิดและไม่ได้ตรวจเกินกี่วันนับว่าค้างตรวจ */
export const STALE_DAYS = 7;
