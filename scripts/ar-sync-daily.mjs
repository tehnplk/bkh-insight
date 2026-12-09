// Run: npm run ar:sync (node --env-file=.env scripts/ar-sync-daily.mjs), daily by deploy/bkh-insight-ar-sync.timer.
// Same as pressing "ดึงยอดล่าสุด" on /fund/ar-ledger: POST /api/fund/ar-sync { mode: "daily" } with a 5-minute session
// JWT for a role "user" service identity, so proxy.ts needs no exception and /api/admin/* stays 403.
// Test: node --test scripts/ar-sync-daily.test.mjs
import http from "node:http";
import https from "node:https";
import { pathToFileURL } from "node:url";

// Retries only when another job holds the queue (409 with code "busy"). A job ends within 10 minutes (JOB_MS in sync.ts),
// so 15 tries a minute apart outlast one. Worst case about 26 minutes, and the Type=oneshot unit has no start timeout.
export const TRIES = 15;
export const RETRY_MS = 60_000;
const RESPONSE_MS = 11 * 60_000; // longer than JOB_MS ; node:http because fetch gives up after 5 minutes without response headers

/** Journal line: counters and the held total only. Never `error`, `held.items` or anything else, which could carry an AN or debt number. */
export function summary(status, body) {
  const counts = Object.fromEntries(Object.entries(body?.counts ?? {}).filter(([, v]) => typeof v === "number"));
  const held = Number.isInteger(body?.held?.total) ? body.held.total : 0;
  return `ar-sync ${status} ${JSON.stringify({ ...counts, held })}`;
}

/** post() -> { status, body } ; returns the process exit code. A thrown post (no response, client timeout) is never retried: the job may still be running. */
export async function run({ post, log, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  for (let i = 1; ; i++) {
    let res;
    try {
      res = await post();
    } catch (e) {
      log(`ar-sync no response (${e?.code ?? "error"}), check the last run on /fund/ar-ledger`);
      return 1;
    }
    const { status, body } = res;
    if (status === 409 && body?.code === "busy") {
      log(`ar-sync busy (try ${i}/${TRIES})`);
      if (i === TRIES) return 1;
      await wait(RETRY_MS);
      continue;
    }
    log(summary(status, body));
    if (status === 200) return 0;
    log("ar-sync failed, see the message on /fund/ar-ledger");
    return 1;
  }
}

async function post() {
  const { encode } = await import("next-auth/jwt");
  const secret = process.env.AUTH_SECRET;
  // Fields the jwt/session callbacks in src/auth.ts read; no userId because there is no users row. name lands in ar_sync_log.
  const token = { name: "ระบบตั้งเวลา", role: "user", sub: "ar-sync-timer" };
  // The cookie name (which is also the encryption salt) depends on useSecureCookies in src/auth.ts (__Secure- in production), so send both. New on every try.
  const names = ["authjs.session-token", "__Secure-authjs.session-token"];
  const cookie = (await Promise.all(names.map(async (salt) => `${salt}=${await encode({ token, secret, salt, maxAge: 300 })}`))).join("; ");
  const url = new URL("/api/fund/ar-sync", process.env.AR_SYNC_URL ?? "http://127.0.0.1:3000");
  return send(url, cookie, RESPONSE_MS);
}

/** POST { mode: "daily" } ; rejects with a code when no complete response arrives within ms. */
export function send(url, cookie, ms) {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(url, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      signal: AbortSignal.timeout(ms),
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (text += chunk));
      res.on("error", reject);
      res.on("end", () => {
        let body = null;
        try {
          body = JSON.parse(text);
        } catch {
          // not JSON, e.g. a proxy error page: the status alone decides
        }
        resolve({ status: res.statusCode, body });
      });
    });
    req.on("error", reject);
    req.end(JSON.stringify({ mode: "daily" }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.AUTH_SECRET) {
    console.error("Missing env: AUTH_SECRET");
    process.exit(1);
  }
  process.exitCode = await run({ post, log: console.log });
}
