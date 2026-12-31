/** เริ่มงานตั้งเวลาในโปรเซสของแอป เฉพาะ server จริง (ไม่ใช่ dev, edge หรือระหว่าง next build ซึ่งเรียก register ตอน prerender ด้วย) */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
    for (const load of [() => import("@/app/api/opd/wait-board/schedule/runner"), () => import("@/app/api/opd/wait-moph/schedule/runner"), () => import("@/app/api/opd/accident/runner"), () => import("@/app/api/admin/telegram/runner")]) {
      try {
        (await load()).startRunner();
      } catch (e) {
        console.error("instrumentation", e); // register ที่ throw ทำให้ server ไม่เริ่ม
      }
    }
  }
}
