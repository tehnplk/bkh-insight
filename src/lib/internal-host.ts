// Hosts that reach the app only from inside the hospital network (any port).
const INTERNAL_HOSTS = new Set(["localhost", "127.0.0.1", "10.10.10.159"]);

const hostname = (h: string) => h.trim().toLowerCase().replace(/:\d+$/, "");

// The app is also published through a Cloudflare Tunnel: cloudflared connects to localhost:3000, so every external request
// arrives from 127.0.0.1. Cloudflare always adds its headers (a client cannot remove them), and the tunnel may rewrite Host,
// so those headers decide first; then every Host value present (host, x-forwarded-host from nginx/Next) must be internal.
export function isInternalRequest(headers: { get(name: string): string | null }): boolean {
  if (headers.get("cf-connecting-ip") !== null || headers.get("cf-ray") !== null) return false;
  if (/cloudflare/i.test(headers.get("cdn-loop") ?? "")) return false;
  const host = headers.get("host");
  if (!host) return false;
  const forwarded = headers.get("x-forwarded-host");
  const hosts = forwarded === null ? [host] : [host, ...forwarded.split(",")];
  return hosts.every((h) => INTERNAL_HOSTS.has(hostname(h)));
}
