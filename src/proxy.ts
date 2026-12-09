import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { auth, plkhealthEnabled } from "@/auth";
import { logAccess } from "@/lib/access-log";
import { isInternalRequest } from "@/lib/internal-host";

// /admin and /api/admin, whole path segments only (/administrator is not admin).
const ADMIN_PATH = /^\/(api\/)?admin(\/|$)/;

// Route protection for the whole app (Next 16 proxy, Auth.js `auth` wrapper). Every route the matcher
// lets through needs a session: pages redirect to /login, /api/* gets 401 JSON. Everything under /admin and
// /api/admin also needs role "admin" (from the JWT, no DB read): pages redirect to /, /api/admin/* gets 403.
// The admin layout and each admin route handler check again; the proxy is not the only gate.
const authProxy = auth((req, event) => {
  const { pathname, search } = req.nextUrl;
  // Only reached without ?error= / ?logged_out= (see matcher): go straight to SSO, keeping callbackUrl.
  // With either param /login renders its message and a retry button, so a failed or just-ended sign-in cannot loop.
  if (pathname === "/login") {
    return plkhealthEnabled ? NextResponse.redirect(new URL(`/login/sso${search}`, req.nextUrl)) : undefined;
  }
  const isApi = pathname.startsWith("/api/");
  if (req.auth) {
    // บันทึกการเข้าถึงข้อมูล (PDPA) ทุก /api/* ที่มี session หลังตอบแล้ว (ไม่หน่วง request)
    // auth() ส่ง argument ที่สองของ proxy (NextFetchEvent) ต่อให้ตรง แต่ type ประกาศเป็น context ของ route handler
    if (isApi) (event as unknown as NextFetchEvent).waitUntil(logAccess(req.auth.user, req.method, pathname, search.slice(1)));
    if (!ADMIN_PATH.test(pathname) || req.auth.user.role === "admin") return;
    if (isApi) return Response.json({ error: "forbidden" }, { status: 403 });
    return NextResponse.redirect(new URL("/", req.nextUrl));
  }
  if (isApi) return Response.json({ error: "unauthorized" }, { status: 401 });

  // callbackUrl is a path on this origin only; the login action re-checks it before redirecting.
  const login = new URL("/login", req.nextUrl);
  login.searchParams.set("callbackUrl", pathname + search);
  return NextResponse.redirect(login);
});

// Super-user sign-in: the page and the Credentials endpoints (matcher entries below). Internal network only, because the
// app is also published through a Cloudflare Tunnel; authorize() in auth.ts checks again and is the real gate.
const SUPER_LOGIN = /^\/(super\/login|api\/auth\/(signin|callback)\/credentials)$/;

export function proxy(req: NextRequest, event: NextFetchEvent) {
  const { pathname } = req.nextUrl;
  if (!SUPER_LOGIN.test(pathname)) return authProxy(req, event as never); // auth() passes event through as-is
  // Public as before and outside auth(), which would append a refreshed session cookie to the sign-in response.
  if (isInternalRequest(req.headers)) return;
  if (pathname.startsWith("/api/")) return Response.json({ error: "not found" }, { status: 404 });
  // Plain 404, not the app's 404 page: a rewrite to an unmatched path goes through this proxy again and is redirected
  // to /login. Fine, since the Cloudflare WAF blocks these paths too.
  return new NextResponse("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}

export const config = {
  // Public: the login pages (/login, /login/sso which starts SSO, /super/login for the super user), the SSO redirect_uri
  // (/auth/callback, forwards to Auth.js), Auth.js endpoints, build assets and static files. New routes are protected
  // by default. The second entry sends a bare /login (no error, not logged out) through the proxy for auto-SSO. The last
  // three are public too; they come in only so external requests (Cloudflare) can be refused (SUPER_LOGIN).
  matcher: [
    "/((?!login$|login/sso$|super/login$|auth/callback$|api/auth/|_next/static|_next/image|favicon\\.ico|sitemap\\.xml|robots\\.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
    {
      source: "/login",
      missing: [
        { type: "query", key: "error" },
        { type: "query", key: "logged_out" },
      ],
    },
    "/super/login",
    "/api/auth/signin/credentials",
    "/api/auth/callback/credentials",
  ],
};
