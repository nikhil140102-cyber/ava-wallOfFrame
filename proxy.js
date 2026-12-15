import { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_RENEW_AFTER, cookieOptions, signSession, verifySession } from "@/lib/session-token";

const isDev = process.env.NODE_ENV !== "production";

function contentSecurityPolicy(nonce) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

export async function proxy(request) {
  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("content-security-policy", csp);

  // Sign-in, sign-out and every other server action arrive as POST. They manage the session
  // cookie themselves (e.g. setting a brand-new one right after a successful sign-in) — if this
  // middleware also deleted or renewed a cookie on that same request, the two Set-Cookie headers
  // could reach the browser in an order neither side intended, and the fresh cookie could lose.
  // Renewing/clearing a stale cookie only matters for normal page loads, so restrict it to GET.
  if (request.method !== "GET") return res;

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return res;
  const session = await verifySession(token);
  if (!session) {
    res.cookies.delete(SESSION_COOKIE);
    return res;
  }
  if (Date.now() / 1000 - session.iat > SESSION_RENEW_AFTER) {
    res.cookies.set(SESSION_COOKIE, await signSession(session.id, session.sv), cookieOptions());
  }
  return res;
}

export const config = {
  matcher: ["/((?!_next/|api/|favicon|icon|apple-icon|manifest|robots|sitemap|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|woff2?|css|js)$).*)"],
};
