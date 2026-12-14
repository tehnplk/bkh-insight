// AUTH_PLKHEALTH_REDIRECT_URI: comma-separated redirect_uris registered at the IdP, one per origin the app is served on
// (internal host, Cloudflare Tunnel domain). A typo fails at startup instead of at the IdP.
export function parseRedirectUris(env: string | undefined): string[] {
  const list = (env ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const s of list) {
    if (!/^https?:$/.test(URL.parse(s)?.protocol ?? "")) throw new Error(`AUTH_PLKHEALTH_REDIRECT_URI: not an http(s) URL: ${s}`);
  }
  return list;
}

// The entry for the host the request came in on (port ignored: cookies are per host), else the first entry.
// Only ever an entry of the list, never a value from the request (open redirect / code leak).
export function pickRedirectUri(list: string[], host: string | null | undefined): string | undefined {
  const name = host?.trim().toLowerCase().replace(/:\d+$/, "");
  return list.find((u) => new URL(u).hostname === name) ?? list[0];
}
