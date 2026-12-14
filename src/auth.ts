import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest } from "next/server";
import NextAuth, { customFetch, type DefaultSession } from "next-auth";
import type { Provider } from "next-auth/providers";
import Credentials from "next-auth/providers/credentials";
import { insightQuery } from "@/lib/db";
import { isInternalRequest } from "@/lib/internal-host";
import { safePath } from "@/lib/safe-path";
import { parseRedirectUris, pickRedirectUri } from "@/lib/sso-redirect";

// userId = users.id (absent for the super user), role = users.role ("admin" for the super user),
// teams = users.teams (insurance/finance, absent for the super user).
declare module "next-auth" {
  interface User {
    userId?: string;
    role?: string;
    teams?: string[];
  }
  interface Session {
    user: { userId?: string; role?: string; teams?: string[] } & DefaultSession["user"];
  }
}
declare module "@auth/core/jwt" {
  interface JWT {
    userId?: string;
    role?: string;
    teams?: string[];
  }
}

// Hash first so both sides are 32 bytes: timingSafeEqual needs equal lengths and must not leak the real length.
const sha256 = (s: string) => createHash("sha256").update(s).digest();
const safeEqual = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

const providers: Provider[] = [];

// Super user from .env, signs in at /super/login. Off unless both vars are set, so an empty password can never match.
// Internal network only (isInternalRequest): the app is also on the internet through a Cloudflare Tunnel, and outside
// users sign in with SSO. This is the real gate: the password goes to /api/auth/callback/credentials (directly or via
// the /super/login server action, whose request headers signIn() forwards here), not to the page.
const { AUTH_ADMIN_USER: adminUser, AUTH_ADMIN_PASSWORD: adminPassword } = process.env;
export const superUserEnabled = Boolean(adminUser && adminPassword);
if (adminUser && adminPassword) {
  providers.push(
    Credentials({
      credentials: { username: {}, password: {} },
      authorize({ username, password }, request) {
        if (!isInternalRequest(request.headers)) return null; // same "wrong username or password" answer as a bad login
        // Compare both fields every time, so the response time does not tell which one was wrong.
        const userOk = safeEqual(String(username ?? ""), adminUser);
        const passOk = safeEqual(String(password ?? ""), adminPassword);
        return userOk && passOk ? { id: "admin", name: adminUser, role: "admin" } : null;
      },
    }),
  );
}

// SSO: PLK Health ID (OIDC). The IdP only accepts its registered {origin}/auth/callback, not the Auth.js default
// /api/auth/callback/plkhealth, so an entry of AUTH_PLKHEALTH_REDIRECT_URI (one per origin: internal host, Cloudflare
// Tunnel) replaces redirect_uri in both requests that carry it (they must match), and src/app/auth/callback/route.ts
// hands the response on to Auth.js. The entry follows the request host; the callback comes back to that same host.
// /login starts this sign-in by itself (proxy.ts -> /login/sso). More IdPs plug in the same way: push one provider and
// set its env.
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const {
  AUTH_PLKHEALTH_ISSUER: plkIssuer,
  AUTH_PLKHEALTH_ID: plkId,
  AUTH_PLKHEALTH_SECRET: plkSecret,
} = process.env;
const plkRedirectUris = parseRedirectUris(process.env.AUTH_PLKHEALTH_REDIRECT_URI);
export const plkhealthEnabled = Boolean(plkIssuer && plkId && plkSecret && plkRedirectUris.length);
// The request host as Auth.js reads it (createActionURL in @auth/core lib/utils/env.js).
const requestHost = (h: Headers) => h.get("x-forwarded-host") ?? h.get("host");
// Third argument of signIn("plkhealth", ...): the authorize request's redirect_uri for this host (query overrides params).
export const plkAuthorizationParams = (h: Headers) => ({ redirect_uri: pickRedirectUri(plkRedirectUris, requestHost(h))! });
if (plkhealthEnabled) {
  providers.push({
    id: "plkhealth",
    name: "Provider ID",
    type: "oidc",
    issuer: plkIssuer,
    clientId: plkId,
    clientSecret: plkSecret,
    // Authorize request: params override Auth.js's redirect_uri (@auth/core lib/actions/signin/authorization-url.js).
    // Default only; callers pass plkAuthorizationParams so the entry follows the host.
    authorization: { params: { scope: "openid profile email organization", redirect_uri: plkRedirectUris[0] } },
    // Token request: Auth.js always sends provider.callbackUrl (lib/actions/callback/oauth/callback.js), whose origin is
    // the registered origin `handlers` below gave the callback request, so swap in the entry of that host.
    [customFetch]: (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (init?.body instanceof URLSearchParams && init.body.get("grant_type") === "authorization_code") {
        const sent = URL.parse(init.body.get("redirect_uri") ?? "");
        init.body.set("redirect_uri", pickRedirectUri(plkRedirectUris, sent?.host)!);
      }
      return fetch(input, init);
    },
    checks: ["pkce", "state", "nonce"], // the IdP requires nonce with the openid scope
    idToken: false, // the id_token is still verified; the claims come from userinfo, which the IdP documents
    profile(p) {
      const name = `${str(p.prename) ?? ""}${str(p.fname) ?? ""} ${str(p.lname) ?? ""}`.trim();
      return { id: p.sub, name: name || p.sub };
    },
  });
}

// Params: [sub, prename, fname, lname, all claims as a JSON string]; absent claims are null. profile is replaced on every
// sign-in and stays in the DB only (email can hold a ThaiD citizen ID), never in the JWT or session.
// job_position and organizations mirror the profile, so they are overwritten on every sign-in too.
const UPSERT_USER = `
INSERT INTO users (provider_id, pname, fname, lname, profile, job_position, organizations, login_count)
VALUES ($1, $2, coalesce($3, ''), coalesce($4, ''), $5::jsonb, $6, $7::jsonb, 1)
ON CONFLICT (provider_id) DO UPDATE
  SET pname = coalesce($2, users.pname),
      fname = coalesce($3, users.fname),
      lname = coalesce($4, users.lname),
      profile = $5::jsonb,
      job_position = $6,
      organizations = $7::jsonb,
      login_count = users.login_count + 1
RETURNING id, role, to_jsonb(users) -> 'teams' AS teams, permission, is_approve`;

// users.organizations: [{ org_code, org_name, job_position }], never null. Several orgs come in profile.organizations[];
// today the IdP sends one org as flat claims (org_code, org_name, job_position).
type Claims = Record<string, unknown> | null | undefined;
const org = (o: Claims) => ({ org_code: str(o?.org_code), org_name: str(o?.org_name), job_position: str(o?.job_position) });
function organizations(p: Claims) {
  if (Array.isArray(p?.organizations)) return p.organizations.map((o) => org(o as Claims));
  return p?.org_code || p?.org_name ? [org(p)] : [];
}

const nextAuth = NextAuth({
  providers,
  // No DB adapter yet: the session is an encrypted JWT cookie (AUTH_SECRET). 3 days, sliding: proxy.ts re-issues the
  // cookie on every request, so it expires after 3 idle days. jwt.maxAge defaults to this value.
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 3 },
  // Auth.js errors land on /login?error=<type>.
  pages: { signIn: "/login", error: "/login" },
  // Fixed, not from the request: without AUTH_URL each part reads https from X-Forwarded-Proto (the proxy defaults to
  // https when it is missing, pages and route handlers get Next's "http"), and they would look for different cookie names.
  useSecureCookies: process.env.NODE_ENV === "production",
  callbacks: {
    // Paths on this origin only, returned relative so the browser stays on the host it came in on: signIn()/signOut()
    // take the origin from headers, the route handlers from the registered entry, and the protocol may differ.
    redirect({ url, baseUrl }) {
      const u = new URL(url, baseUrl);
      return u.origin === new URL(baseUrl).origin ? safePath(u.pathname + u.search + u.hash) : "/";
    },
    async signIn({ user, account, profile }) {
      if (account?.provider !== "plkhealth") return true;
      const sub = str(profile?.sub);
      if (!sub) return false;
      const [row] = await insightQuery<{ id: string; role: string; teams: string[] | null; is_approve: boolean }>(UPSERT_USER, [
        sub,
        str(profile?.prename),
        str(profile?.fname),
        str(profile?.lname),
        // JSON as strings: pg would turn an array into a PG array literal
        JSON.stringify(profile ?? {}),
        str(profile?.job_position),
        JSON.stringify(organizations(profile)),
      ]);
      // Unapproved: the row stays so an admin can approve it.
      if (!row.is_approve) return "/login?error=pending";
      // ponytail: without a DB adapter jwt() receives this same user object; with an adapter, look the row up in jwt().
      user.userId = row.id;
      user.role = row.role;
      user.teams = Array.isArray(row.teams) ? row.teams : []; // null = ยังไม่รัน migration 202612031400 (login ต้องไม่ล้ม)
      return true;
    },
    // ponytail: role, teams and approval are read at sign-in only, so a change applies at the next sign-in.
    jwt({ token, user }) {
      if (user) {
        token.userId = user.userId;
        token.role = user.role;
        token.teams = user.teams;
      }
      return token;
    },
    session({ session, token }) {
      session.user.userId = token.userId;
      session.user.role = token.role;
      session.user.teams = token.teams;
      return session;
    },
  },
});

export const { auth, signIn, signOut } = nextAuth;

// `next start` gives route handlers a localhost:3000 URL, and AUTH_URL would pin one origin for both hosts (so it must not
// be set). Auth.js builds the callback URL, its absolute redirects and the token request's redirect_uri from the request
// origin, so hand it the registered origin of the host the request came in on. Without SSO entries: the request as is.
const onOrigin = (handler: (req: NextRequest) => Promise<Response>) => (req: NextRequest) => {
  const uri = pickRedirectUri(plkRedirectUris, requestHost(req.headers));
  if (!uri) return handler(req);
  const { pathname, search } = new URL(req.url);
  return handler(new NextRequest(new URL(pathname + search, uri), req));
};
export const handlers = { GET: onOrigin(nextAuth.handlers.GET), POST: onOrigin(nextAuth.handlers.POST) };
