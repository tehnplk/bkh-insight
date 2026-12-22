const g = globalThis as typeof globalThis & Record<string, NodeJS.Timeout | undefined>;

/** เรียก tick ทุกนาทีในโปรเซสของแอป ไม่ซ้อนกัน ; key = ชื่อบน globalThis (เรียกซ้ำได้ timer เดียว), label = คำนำหน้า log */
export function everyMinute(key: string, label: string, tick: () => Promise<void>) {
  if (g[key]) return;
  let running = false;
  let logged = "";
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await tick();
      logged = "";
    } catch (e) {
      // ฐานล่มนานๆ ไม่ log ข้อความเดิมทุกนาที
      const text = String(e);
      if (text !== logged) console.error(label, e);
      logged = text;
    } finally {
      running = false;
    }
  }, 60_000);
  timer.unref();
  g[key] = timer;
}
