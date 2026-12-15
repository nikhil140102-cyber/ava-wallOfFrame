import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { readSession } from "./session";
import { SESSION_COOKIE } from "./session-token";
import { ALL_PERMISSIONS, SUPER_ADMIN_ONLY } from "./permissions";
import { clientIp, logSecurity } from "./security";

// Diagnostic only — never blocks the request. Lets us see in the Security log *why* a sign-in
// didn't stick (cookie missing, cookie present but unverifiable, revoked, stale session version,
// etc.) instead of just "bounced back to /login" with nothing to go on.
async function logSessionRejection(userId, reason) {
  try {
    await logSecurity("login_failed", { email: "", userId: userId ?? null, ip: await clientIp(), detail: `session:${reason}` });
  } catch {
    // never block the request over a diagnostic log
  }
}

// Roles that can change other people's accounts, roles, points or company settings count as "admin".
const ADMIN_PERMISSIONS = ["users.manage", "roles.manage", "settings.manage", "points.manage", "levels.manage"];

async function loadUser(id, sv, jti) {
  // The three look-ups don't depend on each other, so they go to the database together (one wait, not three).
  const [revoked, row, require2fa] = await Promise.all([
    jti
      ? db.select({ jti: schema.revokedSessions.jti }).from(schema.revokedSessions).where(eq(schema.revokedSessions.jti, jti)).get()
      : null,
    db
      .select({
        user: schema.users,
        role: schema.roles,
        department: schema.departments.name,
      })
      .from(schema.users)
      .innerJoin(schema.roles, eq(schema.users.roleId, schema.roles.id))
      .leftJoin(schema.departments, eq(schema.users.departmentId, schema.departments.id))
      .where(eq(schema.users.id, id))
      .get(),
    require2faForAdmins(),
  ]);
  if (revoked) {
    await logSessionRejection(id, "revoked");
    return null;
  }
  if (!row || !row.user.active) {
    await logSessionRejection(id, !row ? "no_such_user" : "inactive");
    return null;
  }
  // Signed in before a password change / reset / sign-out-everywhere → this cookie no longer counts.
  if (sv !== undefined && sv !== (row.user.sessionVersion ?? 0)) {
    await logSessionRejection(id, `sv_mismatch token=${sv} current=${row.user.sessionVersion ?? 0}`);
    return null;
  }
  // Super Admin is the escape hatch: it always holds every permission, even if edited.
  const isSuperAdmin = row.role.name === "Super Admin";
  const perms = new Set(isSuperAdmin ? ALL_PERMISSIONS : row.role.permissions.filter((p) => !SUPER_ADMIN_ONLY.includes(p)));
  const { passwordHash: _omit, totpSecret: _secret, ...user } = row.user;
  const isAdmin = isSuperAdmin || ADMIN_PERMISSIONS.some((p) => perms.has(p));
  // A role can also be made required on its own (Roles & Permissions → "Require two-step sign-in"),
  // regardless of what permissions it has — that doesn't make it "an admin" anywhere else.
  const twoFactorRequired = row.role.requiresTwoFactor || (isAdmin && require2fa);
  return {
    ...user,
    isAdmin,
    twoFactorRequired,
    needs2fa: twoFactorRequired && !user.totpEnabled,
    department: row.department ?? "",
    role: { id: row.role.id, name: row.role.name, color: row.role.color },
    isSuperAdmin,
    permissions: perms,
    can: (p) => perms.has(p),
  };
}

/** The signed-in user for this request, or null. Cached per request. */
export const getCurrentUser = cache(async () => {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession();
  if (!session) {
    // Distinguish "no cookie arrived at all" from "a cookie arrived but didn't verify" (bad
    // signature, expired, malformed) — these point at very different problems.
    if (raw) await logSessionRejection(null, "unverifiable_cookie");
    return null;
  }
  return loadUser(session.id, session.sv, session.jti);
});

export async function require2faForAdmins() {
  const row = await db
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, "require_2fa_admins"))
    .get();
  if (row) return row.value === "true";
  return process.env.NODE_ENV === "production" && process.env.SHOW_DEMO_ACCOUNTS !== "true";
}

/** Use in pages. People who must pick a new password are sent to /change-password first. */
export async function requireUser({ allowPasswordChange = false } = {}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword && !allowPasswordChange) redirect("/change-password");
  if (user.needs2fa && !allowPasswordChange) redirect("/setup-2fa");
  return user;
}

/** Use in pages: redirects people without the permission to Home. */
export async function requirePermission(p) {
  const user = await requireUser();
  if (!user.can(p)) redirect("/home?denied=1");
  return user;
}

/** Use in server actions: throws instead of redirecting so the client gets an error. */
export async function assertPermission(p) {
  const user = await getCurrentUser();
  if (!user) throw new Error("You need to sign in again.");
  if (user.mustChangePassword) throw new Error("Choose a new password first.");
  if (user.needs2fa) throw new Error("Turn on two-step sign-in first (Settings → Two-step sign-in).");
  if (!user.can(p)) {
    await logSecurity("permission_denied", { email: user.email, userId: user.id, ip: await clientIp(), detail: p });
    throw new Error("You don't have permission to do that.");
  }
  return user;
}
