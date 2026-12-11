import "server-only";
import { cookies } from "next/headers";
import { lt } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { SESSION_COOKIE, cookieOptions, signSession, verifySession } from "./session-token";

export async function createSession(userId, sessionVersion = 0) {
  (await cookies()).set(SESSION_COOKIE, await signSession(userId, sessionVersion), cookieOptions());
}

/** → { id, sv, iat } for a valid cookie, or null. The user's current session version is checked in lib/auth.js. */
export async function readSession() {
  return verifySession((await cookies()).get(SESSION_COOKIE)?.value);
}

export async function destroySession() {
  const jar = await cookies();
  const session = await verifySession(jar.get(SESSION_COOKIE)?.value);
  // Remember this sign-in as cancelled, so a copy of the cookie can't be used after signing out.
  if (session?.jti) {
    try {
      await db
        .insert(s.revokedSessions)
        .values({ jti: session.jti, expiresAt: new Date((session.exp || Date.now() / 1000 + 7 * 86400) * 1000) })
        .onConflictDoNothing();
      if (Math.random() < 0.05) await db.delete(s.revokedSessions).where(lt(s.revokedSessions.expiresAt, new Date()));
    } catch {
      // never block signing out
    }
  }
  jar.delete(SESSION_COOKIE);
}
