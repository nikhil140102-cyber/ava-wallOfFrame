"use server";

import { revalidatePath as nextRevalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db, schema as s } from "@/db";
import { assertPermission, getCurrentUser } from "@/lib/auth";
import { createSession, destroySession } from "@/lib/session";
import { MFA_COOKIE, mfaCookieOptions, signMfaTicket, verifyMfaTicket } from "@/lib/session-token";
import { newTotpSecret, openSecret, otpauthUrl, sealSecret, verifyTotp } from "@/lib/totp";
import {
  DEMO_MODE,
  DUMMY_HASH,
  PASSWORD_MAX,
  clearLoginFailures,
  clientIp,
  logSecurity,
  loginWaitMs,
  passwordProblem,
  temporaryPassword,
  withinRateLimit,
} from "@/lib/security";
import { getGivenThisMonth, getPoints, getSettings } from "@/lib/queries";
import { isPermission, SUPER_ADMIN_ONLY } from "@/lib/permissions";
import { isLocale } from "@/lib/i18n/locales";
import { QUESTION_TYPES, isOpen, istToday, periodFor } from "@/lib/pulse";
import { addDays as addDaysTo, popupLastDay } from "@/lib/pulse-schedule";
const addDaysIst = (n) => addDaysTo(istToday(), n);
import { grantWelcome, runDailyAutoPoints } from "@/lib/autopoints";
import { COMPANY_TAG } from "@/lib/cached";
import { attachImages, attachMemoryImage, MAX_PER_POST, removeImagesFor, removeUpload, saveUpload } from "@/lib/uploads";

// Every change refreshes the pages it touches and also clears the cached company data
// (settings, levels, values, badges, staff list, announcements) so nobody sees stale menus.
function revalidatePath(...args) {
  nextRevalidatePath(...args);
  updateTag(COMPANY_TAG);
}

async function audit(actorId, action, target = "") {
  await db.insert(s.auditLogs).values({ actorId, action, target });
}

async function me() {
  const u = await getCurrentUser();
  if (!u) throw new Error("You need to sign in again.");
  if (u.mustChangePassword) throw new Error("Choose a new password first.");
  if (u.needs2fa) throw new Error("Turn on two-step sign-in first (Settings → Two-step sign-in).");
  return u;
}

function fail(e) {
  if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the form and try again." };
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong." };
}

async function notify(userIds, n) {
  const uniq = [...new Set(userIds)];
  if (uniq.length) await db.insert(s.notifications).values(uniq.map((userId) => ({ ...n, userId })));
}

async function usersWith(permission) {
  const roles = await db.select().from(s.roles);
  const roleIds = roles.filter((r) => r.name === "Super Admin" || r.permissions.includes(permission)).map((r) => r.id);
  if (!roleIds.length) return [];
  const rows = await db
    .select({ id: s.users.id })
    .from(s.users)
    .where(and(inArray(s.users.roleId, roleIds), eq(s.users.active, true)));
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------- Auth

export async function login(prev, form) {
  // Step 2 of two-step sign-in: the 6-digit code from the authenticator app.
  if (form.get("code") !== null) return loginWithCode(form);
  const email = String(form.get("email") ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 200);
  const password = String(form.get("password") ?? "").slice(0, PASSWORD_MAX);
  const ip = await clientIp();

  // Too many wrong tries for this email (or from this network) in the last 15 minutes → wait.
  const wait = await loginWaitMs(email, ip);
  if (wait) {
    await logSecurity("login_blocked", { email, ip });
    const mins = Math.ceil(wait / 60000);
    return {
      ok: false,
      error: `Too many tries. Please wait ${mins} minute${mins === 1 ? "" : "s"} and try again, or ask HR to reset your password.`,
    };
  }

  const user = email ? await db.select().from(s.users).where(eq(s.users.email, email)).get() : null;
  // Always run bcrypt (against a dummy hash for unknown emails) so the reply time doesn't reveal who has an account.
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    await logSecurity("login_failed", { email, userId: user?.id ?? null, ip });
    if (user && (await loginWaitMs(email, ""))) {
      await logSecurity("login_locked", { email, userId: user.id, ip, detail: "5 wrong passwords in 15 minutes" });
      await audit(null, "Sign-in paused after 5 wrong passwords", user.name);
      // Alert: someone may be guessing this person's password.
      await notify(await usersWith("roles.manage"), {
        kind: "system",
        title: `Security: sign-in for ${user.name} paused after 5 wrong passwords${ip ? ` (network ${ip})` : ""}. If it wasn't them, reset their password.`,
        link: "/admin/audit",
      });
    }
    return { ok: false, error: "That email and password don't match." };
  }
  if (!user.active) return { ok: false, error: "This account has been deactivated. Contact HR." };

  // Two-step sign-in is on: hold the sign-in until the 6-digit code is checked (5 minutes).
  if (user.totpEnabled && user.totpSecret) {
    (await cookies()).set(MFA_COOKIE, await signMfaTicket(user.id, user.sessionVersion ?? 0), mfaCookieOptions());
    return { ok: false, needCode: true, email };
  }
  return finishLogin(user, email, password, ip);
}

async function finishLogin(user, email, password, ip) {
  await clearLoginFailures(email);
  // A weak password (e.g. the old shared demo password) must be replaced before using the live app.
  const mustChange = user.mustChangePassword || (password !== null && !DEMO_MODE && passwordProblem(password, user) !== null);
  await db
    .update(s.users)
    .set({ lastSeenAt: new Date(), ...(mustChange && !user.mustChangePassword ? { mustChangePassword: true } : {}) })
    .where(eq(s.users.id, user.id));
  await createSession(user.id, user.sessionVersion ?? 0);
  await logSecurity("login_ok", { email, userId: user.id, ip });
  redirect(mustChange ? "/change-password" : "/home");
}

async function loginWithCode(form) {
  const jar = await cookies();
  const ticket = await verifyMfaTicket(jar.get(MFA_COOKIE)?.value);
  const ip = await clientIp();
  if (!ticket) return { ok: false, error: "That took too long. Please sign in again." };
  const user = await db.select().from(s.users).where(eq(s.users.id, ticket.id)).get();
  if (!user || !user.active || (user.sessionVersion ?? 0) !== ticket.sv) {
    jar.delete(MFA_COOKIE);
    return { ok: false, error: "Please sign in again." };
  }
  const wait = await loginWaitMs(user.email, ip);
  if (wait) {
    jar.delete(MFA_COOKIE);
    await logSecurity("login_blocked", { email: user.email, ip, detail: "2-step code" });
    return { ok: false, error: `Too many tries. Please wait ${Math.ceil(wait / 60000)} minutes and try again.` };
  }
  const secret = openSecret(user.totpSecret);
  if (!secret || !verifyTotp(secret, form.get("code"))) {
    await logSecurity("login_failed", { email: user.email, userId: user.id, ip, detail: "wrong 2-step code" });
    return { ok: false, needCode: true, email: user.email, error: "That code didn't work. Check your authenticator app and try again." };
  }
  jar.delete(MFA_COOKIE);
  // The password was already checked in step 1; pass null so the weak-password check keeps its earlier result.
  return finishLogin(user, user.email, null, ip);
}

export async function logout() {
  await destroySession();
  redirect("/login");
}

// ---------------------------------------------------------------- Recognition

const appreciationSchema = z.object({
  recipientIds: z.array(z.string()).min(1, "Choose at least one person."),
  valueId: z.string().min(1, "Choose a company value."),
  badgeId: z.string().nullable(),
  body: z.string().trim().min(3, "Write a short message.").max(500),
  pointsEach: z.number().int().optional(), // ignored — the Super Admin sets this in Points Rules
  imageIds: z.array(z.string()).max(MAX_PER_POST, `Add up to ${MAX_PER_POST} photos.`).optional().default([]),
});

export async function giveAppreciation(input) {
  try {
    const user = await assertPermission("recognition.give");
    const data = appreciationSchema.parse(input);
    const settings = await getSettings();
    if (!settings.allowSelf && data.recipientIds.includes(user.id)) throw new Error("You can't recognise yourself.");
    // Points are given automatically at the amount the Super Admin set — the giver doesn't choose.
    data.pointsEach = settings.appreciationPoints;
    const used = await getGivenThisMonth(user.id);
    const cost = data.pointsEach * data.recipientIds.length;
    if (used + cost > settings.monthlyBudget) {
      throw new Error(`That's ${cost} points — you have ${settings.monthlyBudget - used} left to give this month.`);
    }
    if (data.badgeId && !user.can("badges.award")) {
      // Anyone can attach a "thank you" badge from the Culture group; other badges need badges.award.
      const b = await db.select().from(s.badges).where(eq(s.badges.id, data.badgeId)).get();
      if (!b || b.category !== "Culture") throw new Error("Only managers can attach that badge.");
    }
    if (data.badgeId) {
      const b = await db.select().from(s.badges).where(eq(s.badges.id, data.badgeId)).get();
      if (!b?.active) throw new Error("That badge has been retired.");
    }

    const postId = crypto.randomUUID();
    await db.insert(s.posts).values({
      id: postId,
      authorId: user.id,
      kind: "appreciation",
      body: data.body,
      valueId: data.valueId,
      badgeId: data.badgeId,
      pointsEach: data.pointsEach,
    });
    try {
      await attachImages(postId, data.imageIds, user.id);
    } catch (e) {
      await db.delete(s.posts).where(eq(s.posts.id, postId));
      throw e;
    }
    await db.insert(s.postRecipients).values(data.recipientIds.map((userId) => ({ postId, userId })));
    if (data.pointsEach) {
      await db
        .insert(s.pointLedger)
        .values(data.recipientIds.map((userId) => ({ userId, delta: data.pointsEach, reason: "appreciation", refId: postId })));
    }
    if (data.badgeId) {
      await db
        .insert(s.userBadges)
        .values(data.recipientIds.map((userId) => ({ userId, badgeId: data.badgeId, awardedById: user.id })))
        .onConflictDoNothing();
    }
    const value = await db.select().from(s.companyValues).where(eq(s.companyValues.id, data.valueId)).get();
    await notify(data.recipientIds, {
      kind: "appreciation",
      actorId: user.id,
      title: `${user.name} appreciated you for ${value?.name ?? "great work"}${data.pointsEach ? ` (+${data.pointsEach} points)` : ""}`,
      link: `/posts/${postId}`,
    });
    revalidatePath("/", "layout");
    return { ok: true, data: { postId } };
  } catch (e) {
    return fail(e);
  }
}

/** Undo within two minutes — the Apple way: let people act, then let them take it back. */
export async function undoAppreciation(postId) {
  try {
    const user = await me();
    const post = await db.select().from(s.posts).where(eq(s.posts.id, postId)).get();
    if (!post || post.authorId !== user.id) throw new Error("You can only undo your own post.");
    if (Date.now() - post.createdAt.getTime() > 120_000) throw new Error("Too late to undo — you can still delete it from the post menu.");
    await db.delete(s.pointLedger).where(and(eq(s.pointLedger.refId, postId), eq(s.pointLedger.reason, "appreciation")));
    if (post.badgeId) {
      const recips = await db.select().from(s.postRecipients).where(eq(s.postRecipients.postId, postId));
      for (const r of recips) {
        await db
          .delete(s.userBadges)
          .where(and(eq(s.userBadges.userId, r.userId), eq(s.userBadges.badgeId, post.badgeId), eq(s.userBadges.awardedById, user.id)));
      }
    }
    await db.delete(s.notifications).where(eq(s.notifications.link, `/posts/${postId}`));
    await removeImagesFor(postId);
    await db.delete(s.posts).where(eq(s.posts.id, postId));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function postAnnouncement(body, imageIds = []) {
  try {
    const user = await assertPermission("feed.announce");
    const text = z.string().trim().min(3, "Write something first.").max(800).parse(body);
    const ids = z.array(z.string()).max(MAX_PER_POST, `Add up to ${MAX_PER_POST} photos.`).parse(imageIds);
    const id = crypto.randomUUID();
    await db.insert(s.posts).values({ id, authorId: user.id, kind: "announcement", body: text });
    try {
      await attachImages(id, ids, user.id);
    } catch (e) {
      await db.delete(s.posts).where(eq(s.posts.id, id));
      throw e;
    }
    revalidatePath("/home");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Announcement bar (HR / admins only)

const announcementSchema = z.object({
  text: z.string().trim().min(3, "Write the announcement first.").max(200, "Keep it under 200 characters — it scrolls past quickly."),
  tone: z.enum(["info", "celebrate", "urgent"]).default("info"),
  // "YYYY-MM-DD" (shown until the end of that day, India time) or empty for "until I end it".
  endsOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid end date.")
    .optional()
    .or(z.literal("")),
});

export async function saveAnnouncement(input) {
  try {
    const actor = await assertPermission("feed.announce");
    const d = announcementSchema.parse(input);
    let endsAt = null;
    if (d.endsOn) {
      endsAt = new Date(`${d.endsOn}T23:59:59+05:30`);
      if (endsAt.getTime() <= Date.now()) throw new Error("The end date is already past.");
    }
    await db.insert(s.announcements).values({ text: d.text, tone: d.tone, endsAt, createdBy: actor.id });
    await audit(actor.id, "Posted to the announcement bar", d.text.slice(0, 80));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function endAnnouncement(id) {
  try {
    const actor = await assertPermission("feed.announce");
    const row = await db
      .select()
      .from(s.announcements)
      .where(eq(s.announcements.id, String(id)))
      .get();
    if (!row) throw new Error("That announcement no longer exists.");
    await db.update(s.announcements).set({ active: false }).where(eq(s.announcements.id, row.id));
    await audit(actor.id, "Took down an announcement", row.text.slice(0, 80));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteAnnouncement(id) {
  try {
    const actor = await assertPermission("feed.announce");
    const row = await db
      .select()
      .from(s.announcements)
      .where(eq(s.announcements.id, String(id)))
      .get();
    if (!row) throw new Error("That announcement no longer exists.");
    await db.delete(s.announcements).where(eq(s.announcements.id, row.id));
    await audit(actor.id, "Deleted an announcement", row.text.slice(0, 80));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Open Talk (everyone)

export async function postTalk(input) {
  try {
    const user = await me();
    const d = z
      .object({
        body: z.string().trim().min(1, "Write something first.").max(1000, "Keep it under 1,000 characters."),
        anonymous: z.boolean().default(false),
        replyToId: z.string().max(64).nullish(),
      })
      .parse(input);
    // Flood guard: at most 10 messages a minute per person.
    if (!(await withinRateLimit(user.id, "talk", 10))) throw new Error("You're posting very fast — wait a minute and try again.");
    let replyToId = null;
    if (d.replyToId) {
      const parent = await db.select({ id: s.talkMessages.id }).from(s.talkMessages).where(eq(s.talkMessages.id, d.replyToId)).get();
      replyToId = parent?.id ?? null;
    }
    await db.insert(s.talkMessages).values({ authorId: user.id, anonymous: d.anonymous, body: d.body, replyToId });
    revalidatePath("/talk");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteTalk(id) {
  try {
    const user = await me();
    const msg = await db
      .select()
      .from(s.talkMessages)
      .where(eq(s.talkMessages.id, String(id)))
      .get();
    if (!msg) throw new Error("That message no longer exists.");
    if (msg.authorId !== user.id && !user.can("moderation.manage")) throw new Error("You can only delete your own messages.");
    await db.update(s.talkMessages).set({ replyToId: null }).where(eq(s.talkMessages.replyToId, msg.id));
    await db.delete(s.talkMessages).where(eq(s.talkMessages.id, msg.id));
    // The audit log never records who wrote an anonymous message.
    if (msg.authorId !== user.id) await audit(user.id, "Removed an Open Talk message", msg.body.slice(0, 60));
    revalidatePath("/talk");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function reportTalk(id) {
  try {
    await me();
    const msg = await db
      .select()
      .from(s.talkMessages)
      .where(eq(s.talkMessages.id, String(id)))
      .get();
    if (!msg) throw new Error("That message no longer exists.");
    await db
      .update(s.talkMessages)
      .set({ reports: sql`${s.talkMessages.reports} + 1` })
      .where(eq(s.talkMessages.id, msg.id));
    await notify(await usersWith("moderation.manage"), {
      kind: "system",
      title: "An Open Talk message was reported",
      link: `/talk#m-${msg.id}`,
    });
    return { ok: true, message: "Thanks — HR will take a look." };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Pulse surveys

const questionSchema = z
  .object({
    id: z.string().max(64).optional(),
    type: z.enum(QUESTION_TYPES),
    prompt: z.string().trim().min(3, "Every question needs some text.").max(200),
    options: z.array(z.string().trim().min(1).max(60)).max(8).default([]),
    required: z.boolean().default(true),
  })
  .refine((q) => !["choice", "multi"].includes(q.type) || q.options.length >= 2, {
    message: "Multiple-choice questions need at least 2 options.",
  });

const surveySchema = z
  .object({
    title: z.string().trim().min(3, "Give the survey a title.").max(80),
    intro: z.string().trim().max(300).default(""),
    anonymous: z.boolean().default(true),
    frequency: z.enum(["once", "daily", "weekly"]),
    popup: z.boolean().default(false),
    skipWeekends: z.boolean().default(true),
    startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a start date."),
    endsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish()
      .or(z.literal("")),
    questions: z.array(questionSchema).min(1, "Add at least one question.").max(12, "Keep it to 12 questions or fewer."),
  })
  .refine((d) => !d.endsOn || d.endsOn >= d.startsOn, { message: "The end date is before the start date." })
  .refine((d) => !d.popup || d.frequency === "daily", { message: "Pop-up surveys run daily." })
  .refine((d) => !d.popup || d.endsOn, { message: "Pick an end date. A pop-up survey runs for at most 1 month." })
  .refine((d) => !d.popup || !d.endsOn || d.endsOn <= popupLastDay(d.startsOn), {
    message: "A pop-up survey can run for at most 1 month. Pick an earlier end date.",
  });

// Choice questions keep their options; stars and 0–10 keep HR's two end labels (low, high).
const optionsFor = (q) =>
  ["choice", "multi"].includes(q.type)
    ? q.options
    : ["scale", "nps"].includes(q.type) && q.options.length >= 2
      ? q.options.slice(0, 2)
      : [];

export async function saveSurvey(input) {
  try {
    const actor = await assertPermission("surveys.manage");
    const d = surveySchema.parse(input);
    const id = crypto.randomUUID();
    await db.insert(s.surveys).values({
      id,
      title: d.title,
      intro: d.intro,
      anonymous: d.anonymous,
      frequency: d.frequency,
      popup: d.popup,
      skipWeekends: d.skipWeekends,
      startsOn: d.startsOn,
      endsOn: d.endsOn || null,
      createdBy: actor.id,
    });
    await db.insert(s.surveyQuestions).values(
      d.questions.map((q, i) => ({
        surveyId: id,
        position: i,
        type: q.type,
        prompt: q.prompt,
        options: optionsFor(q),
        required: q.required,
      }))
    );
    await audit(actor.id, "Created pulse survey", d.title);
    if (d.startsOn <= istToday()) {
      const everyone = await db.select({ id: s.users.id }).from(s.users).where(eq(s.users.active, true));
      await notify(
        everyone.map((u) => u.id),
        { kind: "system", title: `New pulse survey: ${d.title}`, link: "/pulse" }
      );
    }
    revalidatePath("/", "layout");
    return { ok: true, id };
  } catch (e) {
    return fail(e);
  }
}

// HR edits a survey. Before anyone answers, everything can change. After people have answered,
// the wording, dates and labels can still change and new questions can be added, but answered
// questions keep their type and choices, and "how often" / "anonymous" stay as they were —
// otherwise old answers would be counted wrongly or lose their anonymity.
export async function updateSurvey(id, input) {
  try {
    const actor = await assertPermission("surveys.manage");
    const sv = await db
      .select()
      .from(s.surveys)
      .where(eq(s.surveys.id, String(id)))
      .get();
    if (!sv) throw new Error("Survey not found.");
    const d = surveySchema.parse(input);
    const existing = await db.select().from(s.surveyQuestions).where(eq(s.surveyQuestions.surveyId, sv.id));
    const answered = await db
      .select({ id: s.surveyResponses.id })
      .from(s.surveyResponses)
      .where(eq(s.surveyResponses.surveyId, sv.id))
      .limit(1);
    const locked = answered.length > 0;
    if (locked) {
      if (d.frequency !== sv.frequency)
        throw new Error("People have already answered, so “How often” can't change. Create a new survey instead.");
      if (d.anonymous !== sv.anonymous)
        throw new Error("People have already answered, so anonymous can't be switched. Create a new survey instead.");
      for (const ex of existing) {
        const q = d.questions.find((x) => x.id === ex.id);
        if (!q) throw new Error("Questions that already have answers can't be removed.");
        if (q.type !== ex.type) throw new Error("Questions that already have answers can't change their answer type.");
        if (["choice", "multi"].includes(ex.type) && (ex.options ?? []).some((o) => !q.options.includes(o)))
          throw new Error("Answered choices can't be renamed or removed. You can add new ones.");
      }
    }
    const known = new Set(existing.map((q) => q.id));
    await db
      .update(s.surveys)
      .set({
        title: d.title,
        intro: d.intro,
        anonymous: d.anonymous,
        frequency: d.frequency,
        popup: d.popup,
        skipWeekends: d.skipWeekends,
        startsOn: d.startsOn,
        endsOn: d.endsOn || null,
      })
      .where(eq(s.surveys.id, sv.id));
    const keep = new Set();
    for (const [i, q] of d.questions.entries()) {
      const values = { position: i, type: q.type, prompt: q.prompt, options: optionsFor(q), required: q.required };
      if (q.id && known.has(q.id)) {
        keep.add(q.id);
        await db.update(s.surveyQuestions).set(values).where(eq(s.surveyQuestions.id, q.id));
      } else {
        await db.insert(s.surveyQuestions).values({ surveyId: sv.id, ...values });
      }
    }
    const gone = existing.filter((q) => !keep.has(q.id)).map((q) => q.id);
    if (gone.length) await db.delete(s.surveyQuestions).where(inArray(s.surveyQuestions.id, gone));
    await audit(actor.id, "Edited pulse survey", d.title);
    revalidatePath("/", "layout");
    return { ok: true, id: sv.id };
  } catch (e) {
    return fail(e);
  }
}

export async function setSurveyActive(id, active) {
  try {
    const actor = await assertPermission("surveys.manage");
    const sv = await db
      .select()
      .from(s.surveys)
      .where(eq(s.surveys.id, String(id)))
      .get();
    if (!sv) throw new Error("Survey not found.");
    await db
      .update(s.surveys)
      .set({ active: Boolean(active) })
      .where(eq(s.surveys.id, sv.id));
    await audit(actor.id, active ? "Resumed pulse survey" : "Paused pulse survey", sv.title);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteSurvey(id) {
  try {
    const actor = await assertPermission("surveys.manage");
    const sv = await db
      .select()
      .from(s.surveys)
      .where(eq(s.surveys.id, String(id)))
      .get();
    if (!sv) throw new Error("Survey not found.");
    const responses = await db.select({ id: s.surveyResponses.id }).from(s.surveyResponses).where(eq(s.surveyResponses.surveyId, sv.id));
    if (responses.length)
      await db.delete(s.surveyAnswers).where(
        inArray(
          s.surveyAnswers.responseId,
          responses.map((r) => r.id)
        )
      );
    await db.delete(s.surveyResponses).where(eq(s.surveyResponses.surveyId, sv.id));
    await db.delete(s.surveyQuestions).where(eq(s.surveyQuestions.surveyId, sv.id));
    await db.delete(s.surveys).where(eq(s.surveys.id, sv.id));
    await audit(actor.id, "Deleted pulse survey", sv.title);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// The daily pop-up has been shown to this person today: don't show it again until tomorrow.
export async function markPopupSeen() {
  try {
    const user = await me();
    await db.insert(s.pulsePopupSeen).values({ userId: user.id, day: istToday() }).onConflictDoNothing();
    // Keep 60 days of "seen" marks.
    if (Math.random() < 0.02) await db.delete(s.pulsePopupSeen).where(lt(s.pulsePopupSeen.day, addDaysIst(-60)));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function submitSurvey(surveyId, answers) {
  try {
    const user = await me();
    const sv = await db
      .select()
      .from(s.surveys)
      .where(eq(s.surveys.id, String(surveyId)))
      .get();
    if (!sv || !isOpen(sv)) throw new Error("This survey is closed.");
    const period = periodFor(sv.frequency);
    const already = await db
      .select({ id: s.surveyResponses.id })
      .from(s.surveyResponses)
      .where(and(eq(s.surveyResponses.surveyId, sv.id), eq(s.surveyResponses.userId, user.id), eq(s.surveyResponses.period, period)))
      .get();
    if (already) throw new Error("You've already answered this one — thank you!");
    const questions = await db.select().from(s.surveyQuestions).where(eq(s.surveyQuestions.surveyId, sv.id));
    const given = answers && typeof answers === "object" ? answers : {};
    const rows = [];
    for (const q of questions) {
      const raw = given[q.id];
      const empty = raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0);
      if (empty) {
        if (q.required) throw new Error(`Please answer: “${q.prompt}”`);
        continue;
      }
      let value;
      if (q.type === "scale" || q.type === "mood") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error("Pick a value from 1 to 5.");
        value = String(n);
      } else if (q.type === "nps") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0 || n > 10) throw new Error("Pick a value from 0 to 10.");
        value = String(n);
      } else if (q.type === "yesno") {
        if (raw !== "yes" && raw !== "no") throw new Error("Answer yes or no.");
        value = raw;
      } else if (q.type === "choice") {
        if (!(q.options ?? []).includes(raw)) throw new Error("Pick one of the options.");
        value = raw;
      } else if (q.type === "multi") {
        const picked = [...new Set([].concat(raw))].filter((o) => (q.options ?? []).includes(o));
        if (!picked.length) throw new Error("Pick at least one option.");
        value = JSON.stringify(picked);
      } else {
        value = z.string().trim().min(1).max(1000, "Keep written answers under 1,000 characters.").parse(String(raw));
      }
      rows.push({ questionId: q.id, value });
    }
    const responseId = crypto.randomUUID();
    await db.insert(s.surveyResponses).values({ id: responseId, surveyId: sv.id, userId: user.id, period });
    if (rows.length) await db.insert(s.surveyAnswers).values(rows.map((r) => ({ ...r, responseId })));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function toggleReaction(postId) {
  try {
    const user = await assertPermission("feed.comment");
    const existing = await db
      .select()
      .from(s.reactions)
      .where(and(eq(s.reactions.postId, postId), eq(s.reactions.userId, user.id)))
      .get();
    if (existing) await db.delete(s.reactions).where(and(eq(s.reactions.postId, postId), eq(s.reactions.userId, user.id)));
    else await db.insert(s.reactions).values({ postId, userId: user.id });
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function addComment(postId, body) {
  try {
    const user = await assertPermission("feed.comment");
    const text = z.string().trim().min(1, "Write a comment first.").max(500).parse(body);
    // Flood guard: at most 20 comments a minute per person (stops scripted spam of the feed and notifications).
    if (!(await withinRateLimit(user.id, "comment", 20))) throw new Error("You're commenting very fast — wait a minute and try again.");
    await db.insert(s.comments).values({ postId, authorId: user.id, body: text });
    const post = await db.select().from(s.posts).where(eq(s.posts.id, postId)).get();
    const recips = await db.select().from(s.postRecipients).where(eq(s.postRecipients.postId, postId));
    if (post) {
      await notify(
        [post.authorId, ...recips.map((r) => r.userId)].filter((id) => id !== user.id),
        {
          kind: "comment",
          actorId: user.id,
          title: `${user.name} commented: “${text.slice(0, 60)}${text.length > 60 ? "…" : ""}”`,
          link: `/posts/${postId}`,
        }
      );
    }
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteComment(commentId) {
  try {
    const user = await me();
    const c = await db.select().from(s.comments).where(eq(s.comments.id, commentId)).get();
    if (!c) throw new Error("Comment not found.");
    if (c.authorId !== user.id && !user.can("moderation.manage")) throw new Error("You can only delete your own comments.");
    await db.delete(s.comments).where(eq(s.comments.id, commentId));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function reportPost(postId, reason) {
  try {
    const user = await me();
    const text = z.string().trim().min(3, "Tell us briefly what's wrong.").max(200).parse(reason);
    // Flood guard: at most 10 reports a minute per person.
    if (!(await withinRateLimit(user.id, "report", 10))) throw new Error("You're reporting very fast — wait a minute and try again.");
    await db.insert(s.reports).values({ postId, reporterId: user.id, reason: text });
    await notify(await usersWith("moderation.manage"), {
      kind: "system",
      title: "A post was reported and needs review",
      link: "/admin/moderation",
    });
    return { ok: true, message: "Thanks — the HR team will take a look." };
  } catch (e) {
    return fail(e);
  }
}

export async function deletePost(postId) {
  try {
    const user = await me();
    const post = await db.select().from(s.posts).where(eq(s.posts.id, postId)).get();
    if (!post) throw new Error("Post not found.");
    if (post.authorId !== user.id && !user.can("moderation.manage")) throw new Error("You can only delete your own posts.");
    // Points already received stay with the recipients — deleting a post never takes points back.
    await db.delete(s.notifications).where(eq(s.notifications.link, `/posts/${postId}`));
    await removeImagesFor(postId);
    await db.delete(s.posts).where(eq(s.posts.id, postId));
    if (post.authorId !== user.id) await audit(user.id, "Deleted post", postId);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Notifications

export async function markNotificationsRead(ids) {
  try {
    const user = await me();
    const cond = ids?.length
      ? and(eq(s.notifications.userId, user.id), inArray(s.notifications.id, ids))
      : eq(s.notifications.userId, user.id);
    await db.update(s.notifications).set({ read: true }).where(cond);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Rewards

export async function redeemReward(rewardId) {
  try {
    const user = await assertPermission("rewards.redeem");
    const reward = await db
      .select()
      .from(s.rewards)
      .where(and(eq(s.rewards.id, rewardId), eq(s.rewards.active, true)))
      .get();
    if (!reward) throw new Error("That reward isn't available any more.");
    const pts = (await getPoints([user.id])).get(user.id);
    if (pts.balance < reward.cost) throw new Error(`You need ${reward.cost - pts.balance} more points for this.`);
    const id = crypto.randomUUID();
    await db.insert(s.redemptions).values({ id, userId: user.id, rewardId, cost: reward.cost });
    await db.insert(s.pointLedger).values({ userId: user.id, delta: -reward.cost, reason: "redemption", refId: id });
    await notify(await usersWith("rewards.manage"), {
      kind: "reward",
      actorId: user.id,
      title: `${user.name} requested ${reward.name}`,
      link: "/admin/rewards",
    });
    revalidatePath("/", "layout");
    return { ok: true, data: undefined, message: `${reward.name} requested. Points are held until HR approves.` };
  } catch (e) {
    return fail(e);
  }
}

export async function cancelRedemption(id) {
  try {
    const user = await me();
    const r = await db.select().from(s.redemptions).where(eq(s.redemptions.id, id)).get();
    if (!r || r.userId !== user.id) throw new Error("Redemption not found.");
    if (r.status !== "pending") throw new Error("Only pending requests can be cancelled.");
    await db.delete(s.pointLedger).where(and(eq(s.pointLedger.refId, id), eq(s.pointLedger.reason, "redemption")));
    await db.delete(s.redemptions).where(eq(s.redemptions.id, id));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function decideRedemption(id, approve, note) {
  try {
    const user = await assertPermission("rewards.manage");
    const r = await db
      .select({ red: s.redemptions, reward: s.rewards, userName: s.users.name })
      .from(s.redemptions)
      .innerJoin(s.rewards, eq(s.redemptions.rewardId, s.rewards.id))
      .innerJoin(s.users, eq(s.redemptions.userId, s.users.id))
      .where(eq(s.redemptions.id, id))
      .get();
    if (!r || r.red.status !== "pending") throw new Error("This request was already handled.");
    await db
      .update(s.redemptions)
      .set({ status: approve ? "approved" : "rejected", decidedById: user.id, decidedAt: new Date(), note: note ?? null })
      .where(eq(s.redemptions.id, id));
    if (!approve) await db.insert(s.pointLedger).values({ userId: r.red.userId, delta: r.red.cost, reason: "refund", refId: id });
    await notify([r.red.userId], {
      kind: "reward",
      actorId: user.id,
      title: approve
        ? `Your ${r.reward.name} request was approved 🎉`
        : `Your ${r.reward.name} request was declined — ${r.red.cost} points refunded`,
      link: "/rewards",
    });
    await audit(user.id, approve ? "Approved redemption" : "Declined redemption", `${r.reward.name} · ${r.userName}`);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const rewardSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Give the reward a name."),
  description: z.string().trim().max(200),
  category: z.string().trim().min(2),
  icon: z.string().min(1),
  cost: z.number().int().min(10, "Cost must be at least 10 points.").max(100000),
  active: z.boolean(),
});

export async function saveReward(input) {
  try {
    const user = await assertPermission("rewards.manage");
    const data = rewardSchema.parse(input);
    if (data.id) await db.update(s.rewards).set(data).where(eq(s.rewards.id, data.id));
    else await db.insert(s.rewards).values({ ...data, id: undefined });
    await audit(user.id, data.id ? "Updated reward" : "Created reward", data.name);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Badges & team

export async function awardBadge(userId, badgeId, message) {
  try {
    const user = await assertPermission("badges.award");
    const badge = await db.select().from(s.badges).where(eq(s.badges.id, badgeId)).get();
    if (!badge || !badge.active) throw new Error("That badge isn't available.");
    if (userId === user.id) throw new Error("You can't award a badge to yourself.");
    const exists = await db
      .select()
      .from(s.userBadges)
      .where(and(eq(s.userBadges.userId, userId), eq(s.userBadges.badgeId, badgeId)))
      .get();
    if (exists) throw new Error("They already have this badge.");
    await db.insert(s.userBadges).values({ userId, badgeId, awardedById: user.id });
    await db.insert(s.pointLedger).values({ userId, delta: badge.points, reason: "badge", refId: badgeId });
    const postId = crypto.randomUUID();
    await db
      .insert(s.posts)
      .values({ id: postId, authorId: user.id, kind: "badge", badgeId, body: message.trim() || `Awarded the ${badge.name} badge.` });
    await db.insert(s.postRecipients).values({ postId, userId });
    await notify([userId], {
      kind: "badge",
      actorId: user.id,
      title: `${user.name} awarded you the ${badge.name} badge (+${badge.points} points)`,
      link: `/posts/${postId}`,
    });
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function nudge(userId) {
  try {
    const user = await assertPermission("team.nudge");
    const target = await db.select().from(s.users).where(eq(s.users.id, userId)).get();
    if (!target || (target.managerId !== user.id && !user.can("users.manage"))) throw new Error("You can only nudge your own team.");
    const recent = await db
      .select({ n: sql`count(*)` })
      .from(s.notifications)
      .where(
        and(
          eq(s.notifications.userId, userId),
          eq(s.notifications.kind, "nudge"),
          gte(s.notifications.createdAt, new Date(Date.now() - 7 * 86_400_000))
        )
      )
      .get();
    if (Number(recent?.n) > 0) throw new Error(`${target.name.split(" ")[0]} was already nudged this week.`);
    await notify([userId], {
      kind: "nudge",
      actorId: user.id,
      title: `${user.name}: who helped you this week? Take a minute to recognise them.`,
      link: "/home?recognize=1",
    });
    return { ok: true, message: `Nudge sent to ${target.name.split(" ")[0]}.` };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Users

const MD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const userSchema = z.object({
  name: z.string().trim().min(2, "Enter a full name.").max(80),
  email: z.string().trim().toLowerCase().email("Enter a valid email."),
  title: z.string().trim().max(80),
  departmentId: z.string().nullable(),
  managerId: z.string().nullable(),
  roleId: z.string().min(1),
  employeeCode: z.string().trim().max(20).optional().default(""),
  phone: z
    .string()
    .trim()
    .max(20)
    .regex(/^[+\d\s()-]*$/, "Phone can only have numbers, spaces and + ( ) -.")
    .optional()
    .default(""),
  city: z.string().trim().max(60).optional().default(""),
  birthday: z
    .string()
    .refine((v) => v === "" || MD.test(v), "Pick a valid birthday.")
    .optional()
    .default(""),
  joinedAt: z.number().int().optional(),
});

/** Roles only someone with "Manage roles" may hand out or edit people in. */
function isProtectedRole(role) {
  return role.name === "Super Admin" || role.permissions.includes("roles.manage");
}

async function guardRoleAssignment(actor, roleId) {
  const role = await db.select().from(s.roles).where(eq(s.roles.id, roleId)).get();
  if (!role) throw new Error("Role not found.");
  // Without roles.manage (e.g. HR) you can assign any role except Super Admin or a role that can itself manage roles.
  if (!actor.can("roles.manage") && isProtectedRole(role)) {
    throw new Error(`Only someone who manages roles can assign “${role.name}”.`);
  }
  return role;
}

export async function inviteUser(input) {
  try {
    const actor = await assertPermission("users.manage");
    const { joinedAt, ...data } = userSchema.parse(input);
    await guardRoleAssignment(actor, data.roleId);
    const exists = await db.select().from(s.users).where(eq(s.users.email, data.email)).get();
    if (exists) throw new Error("Someone with that email already exists.");
    const password = temporaryPassword();
    const id = crypto.randomUUID();
    await db.insert(s.users).values({
      ...data,
      id,
      joinedAt: joinedAt ? new Date(joinedAt) : new Date(),
      passwordHash: await bcrypt.hash(password, 10),
      mustChangePassword: true,
    });
    await audit(actor.id, "Invited user", data.name);
    const welcomed = await grantWelcome(id);
    revalidatePath("/", "layout");
    return { ok: true, data: { password, welcomed } };
  } catch (e) {
    return fail(e);
  }
}

const FIELD_LABELS = {
  name: "name",
  email: "email",
  title: "job title",
  employeeCode: "employee ID",
  phone: "phone",
  city: "city",
  birthday: "birthday",
  joinedAt: "joining date",
  departmentId: "department",
  managerId: "manager",
};

/** HR and the Super Admin (anyone with users.manage) can edit every detail of a person. */
export async function updateUser(id, input) {
  try {
    const actor = await assertPermission("users.manage");
    const target = await db.select().from(s.users).where(eq(s.users.id, id)).get();
    if (!target) throw new Error("User not found.");
    // HR can edit everyone except the Super Admin (and anyone else who manages roles).
    if (id !== actor.id && !actor.can("roles.manage")) {
      const targetRole = await db.select().from(s.roles).where(eq(s.roles.id, target.roleId)).get();
      if (targetRole && isProtectedRole(targetRole)) throw new Error(`Only the Super Admin can edit ${target.name}'s details.`);
    }
    const patch = {};
    if (input.roleId && input.roleId !== target.roleId) {
      if (id === actor.id) throw new Error("You can't change your own role.");
      const role = await guardRoleAssignment(actor, input.roleId);
      patch.roleId = input.roleId;
      await audit(actor.id, "Changed role", `${target.name} → ${role.name}`);
      await logSecurity("role_changed", {
        email: target.email,
        userId: target.id,
        ip: await clientIp(),
        detail: `${role.name} by ${actor.name}`,
      });
      if (
        role.name === "Super Admin" ||
        ["users.manage", "roles.manage", "settings.manage", "points.manage"].some((p) => role.permissions.includes(p))
      ) {
        await notify(
          (await usersWith("roles.manage")).filter((u) => u !== actor.id),
          { kind: "system", title: `Security: ${target.name} is now ${role.name} (changed by ${actor.name})`, link: "/admin/users" }
        );
      }
    }
    if (input.active !== undefined && input.active !== target.active) {
      if (id === actor.id) throw new Error("You can't deactivate yourself.");
      patch.active = input.active;
      if (!input.active) patch.sessionVersion = (target.sessionVersion ?? 0) + 1;
      await audit(actor.id, input.active ? "Reactivated user" : "Deactivated user", target.name);
    }

    const details = userSchema.partial().parse(Object.fromEntries(Object.entries(input).filter(([k]) => k in FIELD_LABELS)));
    if (details.managerId !== undefined && details.managerId === id) throw new Error("Someone can't be their own manager.");
    if (details.email && details.email !== target.email) {
      const clash = await db.select().from(s.users).where(eq(s.users.email, details.email)).get();
      if (clash) throw new Error("Someone else already uses that email.");
    }
    if (details.joinedAt !== undefined) {
      if (details.joinedAt > Date.now()) throw new Error("The joining date can't be in the future.");
      details.joinedAt = new Date(details.joinedAt);
    }
    const changed = [];
    for (const [k, v] of Object.entries(details)) {
      const before = target[k] instanceof Date ? target[k].getTime() : target[k];
      const after = v instanceof Date ? v.getTime() : v;
      if ((before ?? null) !== (after ?? null)) {
        patch[k] = v;
        changed.push(FIELD_LABELS[k]);
      }
    }
    if (changed.length) await audit(actor.id, "Edited details", `${target.name}: ${changed.join(", ")}`);
    if (Object.keys(patch).length) await db.update(s.users).set(patch).where(eq(s.users.id, id));
    revalidatePath("/", "layout");
    return { ok: true, data: { changed } };
  } catch (e) {
    return fail(e);
  }
}

export async function resetPassword(id) {
  try {
    const actor = await assertPermission("users.manage");
    const target = await db.select().from(s.users).where(eq(s.users.id, id)).get();
    if (!target) throw new Error("User not found.");
    // HR can't take over a Super Admin (or anyone who manages roles) by resetting their password.
    if (id !== actor.id && !actor.can("roles.manage")) {
      const targetRole = await db.select().from(s.roles).where(eq(s.roles.id, target.roleId)).get();
      if (targetRole && isProtectedRole(targetRole)) throw new Error(`Only the Super Admin can reset ${target.name}'s password.`);
    }
    const password = temporaryPassword();
    await db
      .update(s.users)
      .set({
        passwordHash: await bcrypt.hash(password, 10),
        mustChangePassword: true,
        // A reset also turns off two-step sign-in (e.g. a lost phone); they set it up again after signing in.
        totpEnabled: false,
        totpSecret: null,
        // Signs them out everywhere: whoever had their old password loses access now.
        sessionVersion: (target.sessionVersion ?? 0) + 1,
      })
      .where(eq(s.users.id, id));
    await audit(actor.id, "Reset password", target.name);
    await logSecurity("password_reset", { email: target.email, userId: target.id, ip: await clientIp(), detail: `by ${actor.name}` });
    return { ok: true, data: { password } };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Roles

const roleSchema = z.object({
  name: z.string().trim().min(2, "Give the role a name.").max(40),
  description: z.string().trim().max(160),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  permissions: z
    .array(z.string())
    .refine((ps) => ps.every((p) => isPermission(p)), "Unknown permission.")
    // Some permissions (like Points Rules) belong to the Super Admin alone and are never stored on other roles.
    .transform((ps) => ps.filter((p) => !SUPER_ADMIN_ONLY.includes(p))),
  requiresTwoFactor: z.boolean().optional().default(false),
});

export async function createRole(input) {
  try {
    const actor = await assertPermission("roles.manage");
    const data = roleSchema.parse(input);
    const exists = await db.select().from(s.roles).where(eq(s.roles.name, data.name)).get();
    if (exists) throw new Error("A role with that name already exists.");
    const id = crypto.randomUUID();
    await db.insert(s.roles).values({ ...data, id });
    await audit(actor.id, "Created role", data.name);
    revalidatePath("/admin/roles");
    return { ok: true, data: { id } };
  } catch (e) {
    return fail(e);
  }
}

export async function updateRole(id, input) {
  try {
    const actor = await assertPermission("roles.manage");
    const role = await db.select().from(s.roles).where(eq(s.roles.id, id)).get();
    if (!role) throw new Error("Role not found.");
    if (role.name === "Super Admin" && (input.permissions || (input.name && input.name !== role.name))) {
      throw new Error("Super Admin always has every permission and can't be renamed.");
    }
    if (role.id === actor.role.id && input.permissions && !input.permissions.includes("roles.manage")) {
      throw new Error("You can't remove “Manage roles” from your own role — you'd lock yourself out.");
    }
    const data = roleSchema.partial().parse(input);
    await db.update(s.roles).set(data).where(eq(s.roles.id, id));
    if (data.permissions) {
      const added = data.permissions.filter((p) => !role.permissions.includes(p));
      const removed = role.permissions.filter((p) => !data.permissions.includes(p));
      await audit(
        actor.id,
        "Changed permissions",
        `${role.name}: ${[...added.map((p) => `+${p}`), ...removed.map((p) => `−${p}`)].join(", ")}`
      );
    }
    if (data.requiresTwoFactor !== undefined && data.requiresTwoFactor !== role.requiresTwoFactor) {
      await audit(actor.id, data.requiresTwoFactor ? "Required two-step sign-in" : "Made two-step sign-in optional", role.name);
    }
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteRole(id) {
  try {
    const actor = await assertPermission("roles.manage");
    const role = await db.select().from(s.roles).where(eq(s.roles.id, id)).get();
    if (!role) throw new Error("Role not found.");
    if (role.isSystem) throw new Error("System roles can't be deleted.");
    const fallback = await db.select().from(s.roles).where(eq(s.roles.name, "Employee")).get();
    if (!fallback) throw new Error("The Employee role is missing.");
    const moved = await db.update(s.users).set({ roleId: fallback.id }).where(eq(s.users.roleId, id)).returning({ id: s.users.id });
    await db.delete(s.roles).where(eq(s.roles.id, id));
    await audit(actor.id, "Deleted role", `${role.name}${moved.length ? ` (${moved.length} moved to Employee)` : ""}`);
    revalidatePath("/admin/roles");
    return {
      ok: true,
      message: moved.length ? `${moved.length} ${moved.length === 1 ? "person" : "people"} moved to Employee.` : undefined,
    };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Levels, values, settings

const levelSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string().trim().min(2),
    minPoints: z.number().int().min(0),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    perk: z.string().trim().max(120),
  })
);

export async function saveLevels(input) {
  try {
    const actor = await assertPermission("levels.manage");
    const levels = levelSchema.parse(input).sort((a, b) => a.minPoints - b.minPoints);
    if (levels[0]?.minPoints !== 0) throw new Error("The first level must start at 0 points.");
    for (let i = 1; i < levels.length; i++)
      if (levels[i].minPoints === levels[i - 1].minPoints) throw new Error("Two levels can't start at the same points.");
    for (const l of levels) await db.update(s.levels).set(l).where(eq(s.levels.id, l.id));
    await audit(actor.id, "Updated levels", levels.map((l) => `${l.name} ${l.minPoints}`).join(" · "));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const settingsSchema = z.object({
  companyName: z.string().trim().min(2),
  allowSelf: z.boolean(),
  require2faAdmins: z.boolean().optional(),
});

export async function saveSettings(input) {
  try {
    const actor = await assertPermission("settings.manage");
    const d = settingsSchema.parse(input);
    const rows = [
      { key: "company_name", value: d.companyName },
      { key: "allow_self", value: String(d.allowSelf) },
      ...(d.require2faAdmins === undefined ? [] : [{ key: "require_2fa_admins", value: String(d.require2faAdmins) }]),
    ];
    for (const r of rows)
      await db
        .insert(s.settings)
        .values(r)
        .onConflictDoUpdate({ target: s.settings.key, set: { value: r.value } });
    await audit(actor.id, "Updated company settings");
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function saveValue(input) {
  try {
    const actor = await assertPermission("settings.manage");
    const name = z.string().trim().min(2, "Name the value.").max(40).parse(input.name);
    if (input.id)
      await db
        .update(s.companyValues)
        .set({ name, description: input.description, active: input.active })
        .where(eq(s.companyValues.id, input.id));
    else await db.insert(s.companyValues).values({ name, description: input.description });
    await audit(actor.id, input.id ? "Updated value" : "Added value", name);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Moderation

export async function resolveReport(reportId, action) {
  try {
    const actor = await assertPermission("moderation.manage");
    const r = await db.select().from(s.reports).where(eq(s.reports.id, reportId)).get();
    if (!r) throw new Error("Report not found.");
    await db
      .update(s.reports)
      .set({ status: action === "hide" ? "hidden" : "dismissed" })
      .where(eq(s.reports.postId, r.postId));
    if (action === "hide") await db.update(s.posts).set({ hidden: true }).where(eq(s.posts.id, r.postId));
    await audit(actor.id, action === "hide" ? "Hid reported post" : "Dismissed report", r.reason);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function restorePost(postId) {
  try {
    const actor = await assertPermission("moderation.manage");
    await db.update(s.posts).set({ hidden: false }).where(eq(s.posts.id, postId));
    await audit(actor.id, "Restored post", postId);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Personal settings

export async function updateProfile(input) {
  try {
    const user = await me();
    const d = z.object({ title: z.string().trim().max(80), bio: z.string().trim().max(240), city: z.string().trim().max(60) }).parse(input);
    await db.update(s.users).set(d).where(eq(s.users.id, user.id));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const prefsSchema = z
  .object({
    theme: z.enum(["system", "light", "dark"]).optional(),
    emailNotifications: z.boolean().optional(),
    locale: z
      .string()
      .refine((v) => isLocale(v), "Unknown language.")
      .optional(),
  })
  .strict(); // only these fields — never role, points or anything else

export async function setPreferences(input) {
  try {
    const user = await me();
    const data = prefsSchema.parse(input);
    if (Object.keys(data).length) await db.update(s.users).set(data).where(eq(s.users.id, user.id));
    const jar = await cookies();
    if (data.theme) jar.set("wof_theme", data.theme, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
    if (data.locale) jar.set("wof_locale", data.locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function changePassword(current, next) {
  try {
    // Uses getCurrentUser (not me()) because people who must change their password can still do this.
    const user = await getCurrentUser();
    if (!user) throw new Error("You need to sign in again.");
    const ip = await clientIp();
    if (await loginWaitMs(user.email, "")) throw new Error("Too many wrong tries. Please wait 15 minutes and try again.");
    const row = await db.select().from(s.users).where(eq(s.users.id, user.id)).get();
    if (!row || !(await bcrypt.compare(String(current ?? "").slice(0, PASSWORD_MAX), row.passwordHash))) {
      await logSecurity("login_failed", { email: user.email, userId: user.id, ip, detail: "wrong current password" });
      throw new Error("Your current password isn't right.");
    }
    const problem = passwordProblem(next, row);
    if (problem) throw new Error(problem);
    if (await bcrypt.compare(next, row.passwordHash)) throw new Error("Pick a password that's different from your current one.");
    const sessionVersion = (row.sessionVersion ?? 0) + 1;
    await db
      .update(s.users)
      .set({ passwordHash: await bcrypt.hash(next, 10), mustChangePassword: false, sessionVersion, passwordChangedAt: new Date() })
      .where(eq(s.users.id, user.id));
    // Every other device is signed out; this one gets a fresh sign-in.
    await createSession(user.id, sessionVersion);
    await logSecurity("password_changed", { email: user.email, userId: user.id, ip });
    revalidatePath("/", "layout");
    return { ok: true, message: "Password changed. You've been signed out on your other devices." };
  } catch (e) {
    return fail(e);
  }
}

/** Settings → "Sign out on all other devices". */
export async function signOutEverywhere() {
  try {
    const user = await me();
    const row = await db.select({ v: s.users.sessionVersion }).from(s.users).where(eq(s.users.id, user.id)).get();
    const sessionVersion = (row?.v ?? 0) + 1;
    await db.update(s.users).set({ sessionVersion }).where(eq(s.users.id, user.id));
    await createSession(user.id, sessionVersion);
    await logSecurity("sessions_revoked", { email: user.email, userId: user.id, ip: await clientIp() });
    return { ok: true, message: "Signed out on all your other devices." };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Badge catalogue

const badgeSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Give the badge a name.").max(40, "Keep the name under 40 characters."),
  description: z.string().trim().min(3, "Add a one-line description.").max(120),
  criteria: z.string().trim().max(300),
  category: z.string().trim().min(2, "Choose or type a category.").max(30),
  icon: z.string().min(1),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Pick a colour."),
  points: z.number().int().min(0).max(1000),
  active: z.boolean(),
});

export async function saveBadge(input) {
  try {
    const actor = await assertPermission("badges.manage");
    const data = badgeSchema.parse(input);
    // How many points a badge is worth is the Super Admin's call. Others keep the current value (or the default for new badges).
    if (!actor.can("points.manage")) {
      const existing = data.id ? await db.select().from(s.badges).where(eq(s.badges.id, data.id)).get() : null;
      data.points = existing ? existing.points : (await getSettings()).badgeDefaultPoints;
    }
    const clash = await db.select().from(s.badges).where(eq(s.badges.name, data.name)).get();
    if (clash && clash.id !== data.id) throw new Error("A badge with that name already exists.");
    let id = data.id;
    if (id) {
      const before = await db.select().from(s.badges).where(eq(s.badges.id, id)).get();
      if (!before) throw new Error("Badge not found.");
      await db
        .update(s.badges)
        .set({ ...data, id: undefined })
        .where(eq(s.badges.id, id));
      const what = before.active !== data.active ? (data.active ? "Restored badge" : "Retired badge") : "Updated badge";
      await audit(actor.id, what, data.name);
    } else {
      id = crypto.randomUUID();
      await db.insert(s.badges).values({ ...data, id, createdById: actor.id });
      await audit(actor.id, "Created badge", `${data.name} · ${data.category} · ${data.points} pts`);
    }
    revalidatePath("/", "layout");
    return { ok: true, data: { id } };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteBadge(id) {
  try {
    const actor = await assertPermission("badges.manage");
    const badge = await db.select().from(s.badges).where(eq(s.badges.id, id)).get();
    if (!badge) throw new Error("Badge not found.");
    const held = await db
      .select({ n: sql`count(*)` })
      .from(s.userBadges)
      .where(eq(s.userBadges.badgeId, id))
      .get();
    if (Number(held?.n) > 0) throw new Error("People already hold this badge — retire it instead so their profiles keep it.");
    await db.update(s.posts).set({ badgeId: null }).where(eq(s.posts.badgeId, id));
    await db.delete(s.badges).where(eq(s.badges.id, id));
    await audit(actor.id, "Deleted badge", badge.name);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Points rules (Super Admin only)

const ruleSchema = z.object({ on: z.boolean(), points: z.number().int().min(0).max(5000) });
const pointRulesSchema = z.object({
  appreciationPoints: z.number().int().min(0, "Points can't be negative.").max(500, "Keep it under 500 points per appreciation."),
  monthlyBudget: z.number().int().min(0).max(100000),
  badgeDefaultPoints: z.number().int().min(0).max(1000),
  rules: z.object({ welcome: ruleSchema, birthday: ruleSchema, anniversary: ruleSchema }),
});

export async function savePointRules(input) {
  try {
    const actor = await assertPermission("points.manage");
    const d = pointRulesSchema.parse(input);
    const before = await getSettings();
    const rows = [
      ["appreciation_points", d.appreciationPoints],
      ["monthly_budget", d.monthlyBudget],
      ["badge_default_points", d.badgeDefaultPoints],
      ...["welcome", "birthday", "anniversary"].flatMap((k) => [
        [`auto_${k}_on`, d.rules[k].on],
        [`auto_${k}_points`, d.rules[k].points],
      ]),
    ];
    for (const [key, v] of rows)
      await db
        .insert(s.settings)
        .values({ key, value: String(v) })
        .onConflictDoUpdate({ target: s.settings.key, set: { value: String(v) } });

    const label = { welcome: "Welcome bonus", birthday: "Birthday", anniversary: "Work anniversary" };
    const changes = [];
    if (before.appreciationPoints !== d.appreciationPoints)
      changes.push(`Per appreciation ${before.appreciationPoints} → ${d.appreciationPoints}`);
    if (before.monthlyBudget !== d.monthlyBudget) changes.push(`Monthly budget ${before.monthlyBudget} → ${d.monthlyBudget}`);
    if (before.badgeDefaultPoints !== d.badgeDefaultPoints)
      changes.push(`New badge default ${before.badgeDefaultPoints} → ${d.badgeDefaultPoints}`);
    for (const k of Object.keys(label)) {
      const b = before.rules[k];
      const a = d.rules[k];
      if (b.on !== a.on) changes.push(`${label[k]} ${a.on ? "on" : "off"}`);
      if (b.points !== a.points) changes.push(`${label[k]} ${b.points} → ${a.points}`);
    }
    await audit(actor.id, "Changed point rules", changes.join(" · ") || "No changes");
    // Apply straight away, so a birthday today is celebrated without waiting for tomorrow.
    const given = await runDailyAutoPoints({ force: true });
    revalidatePath("/", "layout");
    return { ok: true, data: { given } };
  } catch (e) {
    return fail(e);
  }
}

/** Manually give or take points — e.g. a spot bonus or correcting a mistake. Always needs a reason. */
export async function adjustPoints(userId, input) {
  try {
    const actor = await assertPermission("points.manage");
    const { delta, note } = z
      .object({
        delta: z
          .number()
          .int()
          .refine((n) => n !== 0, "Enter an amount.")
          .refine((n) => Math.abs(n) <= 10000, "That's too many points at once."),
        note: z.string().trim().min(3, "Add a short reason — the person will see it.").max(120),
      })
      .parse(input);
    const target = await db.select().from(s.users).where(eq(s.users.id, userId)).get();
    if (!target) throw new Error("User not found.");
    if (delta < 0) {
      const bal = (await getPoints([userId])).get(userId)?.balance ?? 0;
      if (bal + delta < 0) throw new Error(`${target.name.split(" ")[0]} only has ${bal} points.`);
    }
    await db.insert(s.pointLedger).values({ userId, delta, reason: "adjustment", note, refId: `manual:${crypto.randomUUID()}` });
    await notify([userId], {
      kind: "points",
      actorId: actor.id,
      title: delta > 0 ? `You received ${delta} bonus points — ${note}` : `${-delta} points were adjusted — ${note}`,
      link: "/rewards",
    });
    await audit(actor.id, delta > 0 ? "Gave points" : "Took points", `${target.name}: ${delta > 0 ? "+" : ""}${delta} · ${note}`);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Recent point movements for one person — shown in the Edit Person sheet. */
export async function getUserLedger(userId) {
  try {
    await assertPermission("users.manage");
    const rows = await db
      .select({
        id: s.pointLedger.id,
        delta: s.pointLedger.delta,
        reason: s.pointLedger.reason,
        note: s.pointLedger.note,
        at: s.pointLedger.createdAt,
      })
      .from(s.pointLedger)
      .where(eq(s.pointLedger.userId, userId))
      .orderBy(sql`${s.pointLedger.createdAt} desc`)
      .limit(6);
    const balance = (await getPoints([userId])).get(userId)?.balance ?? 0;
    return { ok: true, data: { balance, rows: rows.map((r) => ({ ...r, at: r.at.getTime() })) } };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Photos

/** Upload one photo before posting. The browser resizes it first; the server checks type and size again. */
export async function uploadImage(form) {
  try {
    const user = await me();
    if (!user.can("recognition.give") && !user.can("feed.announce")) throw new Error("You don't have permission to do that.");
    const file = form.get("file");
    const img = await saveUpload(file, user.id, { width: form.get("width"), height: form.get("height") });
    return { ok: true, data: img };
  } catch (e) {
    return fail(e);
  }
}

export async function discardImage(id) {
  try {
    const user = await me();
    await removeUpload(String(id), user.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------------------------------------------------------------- Memory Wall

const memorySchema = z.object({
  userId: z.string().optional(),
  kind: z.enum(["skill", "certification", "achievement", "moment"]),
  title: z.string().trim().min(2, "Give it a short title.").max(80, "Keep the title under 80 characters."),
  detail: z.string().trim().max(400, "Keep the note under 400 characters.").optional().default(""),
  occurredAt: z.number().int().optional(),
  imageId: z.string().nullable().optional(),
  private: z.boolean().optional().default(false),
  share: z.boolean().optional().default(false),
});

/** Who may pin a moment on someone's wall: the person, their manager, or HR / Super Admin. */
async function canPinFor(actor, userId) {
  if (userId === actor.id || actor.can("users.manage")) return true;
  if (!actor.can("team.view")) return false;
  const target = await db.select({ managerId: s.users.managerId }).from(s.users).where(eq(s.users.id, userId)).get();
  return target?.managerId === actor.id;
}

export async function addMemory(input) {
  try {
    const actor = await me();
    const d = memorySchema.parse(input);
    const userId = d.userId || actor.id;
    const target = await db.select({ id: s.users.id, name: s.users.name }).from(s.users).where(eq(s.users.id, userId)).get();
    if (!target) throw new Error("Person not found.");
    if (!(await canPinFor(actor, userId))) throw new Error("You can add moments to your own wall, or your team's if you manage them.");
    const occurredAt = d.occurredAt ? new Date(d.occurredAt) : new Date();
    if (occurredAt.getTime() > Date.now() + 86_400_000) throw new Error("That date is in the future.");
    const share = d.share && !d.private;

    const id = crypto.randomUUID();
    let postId = null;
    if (share) {
      const lead = {
        skill: "🎓 Learned a new skill",
        certification: "📜 Earned a certification",
        achievement: "🏆 Achievement unlocked",
        moment: "📸 A moment to remember",
      }[d.kind];
      const who = userId === actor.id ? "" : ` — ${target.name}`;
      postId = crypto.randomUUID();
      await db.insert(s.posts).values({
        id: postId,
        authorId: actor.id,
        kind: "milestone",
        body: `${lead}${who}: ${d.title}${d.detail ? `\n${d.detail}` : ""}`,
      });
    }
    await db.insert(s.memories).values({
      id,
      userId,
      kind: d.kind,
      title: d.title,
      detail: d.detail,
      imageId: d.imageId || null,
      postId,
      private: d.private,
      occurredAt,
      createdById: actor.id,
    });
    if (d.imageId) {
      try {
        await attachMemoryImage(d.imageId, id, actor.id, postId);
      } catch (e) {
        await db.delete(s.memories).where(eq(s.memories.id, id));
        if (postId) await db.delete(s.posts).where(eq(s.posts.id, postId));
        throw e;
      }
    }
    if (userId !== actor.id)
      await notify([userId], {
        kind: "system",
        actorId: actor.id,
        title: `${actor.name} pinned “${d.title}” on your Memory Wall`,
        link: "/wall",
      });
    revalidatePath("/", "layout");
    return { ok: true, data: { id, postId } };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteMemory(id) {
  try {
    const actor = await me();
    const m = await db.select().from(s.memories).where(eq(s.memories.id, id)).get();
    if (!m) throw new Error("That moment was already removed.");
    if (m.userId !== actor.id && m.createdById !== actor.id && !actor.can("users.manage"))
      throw new Error("Only the person, whoever added it, or HR can remove this.");
    // A photo that only lived on the wall goes with it; a photo shared in the feed stays with the post.
    await db.delete(s.postImages).where(and(eq(s.postImages.memoryId, id), sql`${s.postImages.postId} is null`));
    await db.update(s.postImages).set({ memoryId: null }).where(eq(s.postImages.memoryId, id));
    await db.delete(s.memories).where(eq(s.memories.id, id));
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** “On this day”: share an old memory to the feed again (its photo comes along as a copy). */
export async function shareOnThisDay(itemId) {
  try {
    const user = await assertPermission("recognition.give");
    const { getOnThisDay } = await import("@/lib/memories");
    const groups = await getOnThisDay({ userId: user.id, viewer: user });
    const group = groups.find((g) => g.items.some((i) => i.id === itemId));
    const item = group?.items.find((i) => i.id === itemId);
    if (!item) throw new Error("That memory isn't from this day any more.");
    if (item.private) throw new Error("This memory is private — make it public before sharing.");
    const ago = `${group.yearsAgo} year${group.yearsAgo > 1 ? "s" : ""} ago today`;
    const postId = crypto.randomUUID();
    await db.insert(s.posts).values({
      id: postId,
      authorId: user.id,
      kind: "milestone",
      body: `🕰️ ${ago}: ${item.title}${item.detail ? `\n“${item.detail}”` : ""}`,
    });
    if (item.photo) {
      const srcId = item.photo.url.split("/").pop();
      const img = await db.select().from(s.postImages).where(eq(s.postImages.id, srcId)).get();
      if (img) {
        const id = crypto.randomUUID();
        await db
          .insert(s.postImages)
          .values({ ...img, id, postId, memoryId: null, uploaderId: user.id, position: 0, createdAt: new Date() });
      }
    }
    revalidatePath("/", "layout");
    return { ok: true, data: { postId } };
  } catch (e) {
    return fail(e);
  }
}

/** Sign-in page language choice (before anyone is signed in). */
export async function setGuestLocale(locale) {
  if (!isLocale(locale)) return { ok: false, error: "Unknown language." };
  (await cookies()).set("wof_locale", locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  return { ok: true };
}

// ---------------------------------------------------------------- Two-step sign-in

/** Step 1 of turning it on: a new secret + QR code. Not active until confirmTwoFactor() checks a code. */
export async function startTwoFactor() {
  try {
    const user = await getCurrentUser();
    if (!user) throw new Error("You need to sign in again.");
    if (user.totpEnabled) throw new Error("Two-step sign-in is already on.");
    const secret = newTotpSecret();
    await db
      .update(s.users)
      .set({ totpSecret: sealSecret(secret), totpEnabled: false })
      .where(eq(s.users.id, user.id));
    const { default: QRCode } = await import("qrcode");
    const url = otpauthUrl(secret, user.email);
    const svg = await QRCode.toString(url, { type: "svg", margin: 1, color: { dark: "#0f1633", light: "#ffffff" } });
    return {
      ok: true,
      data: { qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, secret: secret.match(/.{1,4}/g).join(" ") },
    };
  } catch (e) {
    return fail(e);
  }
}

export async function confirmTwoFactor(code) {
  try {
    const user = await getCurrentUser();
    if (!user) throw new Error("You need to sign in again.");
    const row = await db.select({ secret: s.users.totpSecret }).from(s.users).where(eq(s.users.id, user.id)).get();
    const secret = openSecret(row?.secret);
    if (!secret) throw new Error("Start again: scan a new QR code.");
    if (!verifyTotp(secret, code)) throw new Error("That code didn't work. Check the 6 digits in your app and try again.");
    await db.update(s.users).set({ totpEnabled: true }).where(eq(s.users.id, user.id));
    await logSecurity("2fa_enabled", { email: user.email, userId: user.id, ip: await clientIp() });
    await audit(user.id, "Turned on two-step sign-in");
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function disableTwoFactor(code) {
  try {
    const user = await me();
    if (user.twoFactorRequired) throw new Error("Your role requires two-step sign-in to stay on.");
    const row = await db.select({ secret: s.users.totpSecret }).from(s.users).where(eq(s.users.id, user.id)).get();
    const secret = openSecret(row?.secret);
    if (!secret || !verifyTotp(secret, code)) throw new Error("That code didn't work.");
    await db.update(s.users).set({ totpEnabled: false, totpSecret: null }).where(eq(s.users.id, user.id));
    await logSecurity("2fa_disabled", { email: user.email, userId: user.id, ip: await clientIp() });
    await audit(user.id, "Turned off two-step sign-in");
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
