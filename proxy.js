import { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_RENEW_AFTER, cookieOptions, signSession, verifySession } from "@/lib/session-token";

const isDev = process.env.NODE_ENV !== "production";

// What the browser may load. A fresh random nonce each request means only the scripts the app
// itself put on the page can run; anything an attacker managed to inject (stored XSS) has no
// nonce, so the browser refuses it. ('strict-dynamic' lets the app's own scripts load the rest.)
function contentSecurityPolicy(nonce) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // Next.js and the app still use a few inline styles; styles can't run code, so this is safe.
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

// Keeps active people signed in: once a sign-in cookie is a day old it's renewed for another 7 days.
// Someone who doesn't open the app for 7 days is signed out. (Password changes, resets and
// deactivation still sign people out immediately — that's checked against the database in lib/auth.js.)
export async function proxy(request) {
  // One-time nonce for this page's scripts. Next.js reads it from the request header and stamps
  // it onto every script tag it renders.
  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("content-security-policy", csp);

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
  // Pages only — not static files, images or the photo API.
  matcher: ["/((?!_next/|api/|favicon|icon|apple-icon|manifest|robots|sitemap|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|woff2?|css|js)$).*)"],
};
