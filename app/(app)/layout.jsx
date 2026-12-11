import { after } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { requireUser } from "@/lib/auth";
import { getGivenThisMonth, getPoints, getUnreadCount, levelFor } from "@/lib/queries";
import { cachedAnnouncements, cachedBadges, cachedLevels, cachedPeopleLite, cachedSettings, cachedValues } from "@/lib/cached";
import { AppShell } from "@/components/shell/AppShell";
import { runDailyAutoPoints } from "@/lib/autopoints";
import { sendMemoryReminders } from "@/lib/memories";
import { openSurveysFor, popupSurveyFor } from "@/lib/pulse";

export const dynamic = "force-dynamic";

// The daily jobs (birthday / anniversary points, "On this day" reminders) check the database once a day.
// This server copy remembers the day it last started them, so later page views skip even that check.
let dailyStartedFor = "";

async function countPendingRedemptions() {
  const row = await db
    .select({ n: sql`count(*)` })
    .from(s.redemptions)
    .where(eq(s.redemptions.status, "pending"))
    .get();
  return Number(row?.n ?? 0);
}

async function countOpenReports() {
  const row = await db
    .select({ n: sql`count(distinct ${s.reports.postId})` })
    .from(s.reports)
    .where(and(eq(s.reports.status, "open")))
    .get();
  return Number(row?.n ?? 0);
}

export default async function AppLayout({ children }) {
  const user = await requireUser();

  // Run the daily jobs after the page has been sent, so nobody waits for them.
  const today = new Date().toISOString().slice(0, 10);
  if (dailyStartedFor !== today) {
    dailyStartedFor = today;
    after(async () => {
      try {
        await runDailyAutoPoints();
        await sendMemoryReminders();
      } catch (err) {
        dailyStartedFor = ""; // try again on the next page view
        console.error("Daily jobs failed", err);
      }
    });
  }

  // Everything below goes to the database (or the cache) at the same time.
  const [
    settings,
    levels,
    points,
    used,
    unread,
    people,
    values,
    badges,
    announcements,
    [openSurveys, popup],
    pendingRedemptions,
    openReports,
  ] = await Promise.all([
    cachedSettings(),
    cachedLevels(),
    getPoints([user.id]),
    getGivenThisMonth(user.id),
    getUnreadCount(user.id),
    cachedPeopleLite(),
    cachedValues(),
    cachedBadges(),
    cachedAnnouncements(),
    // Daily pop-up survey: shown once, the first time this person opens the app today.
    openSurveysFor(user.id).then(async (open) => [open, await popupSurveyFor(user.id, open)]),
    user.can("rewards.manage") ? countPendingRedemptions() : 0,
    user.can("moderation.manage") ? countOpenReports() : 0,
  ]);
  const pts = points.get(user.id);
  const lvl = levelFor(pts.lifetime, levels);

  const data = {
    companyName: settings.companyName,
    me: {
      id: user.id,
      name: user.name,
      title: user.title,
      department: user.department,
      roleName: user.role.name,
      roleColor: user.role.color,
    },
    permissions: [...user.permissions],
    level: {
      name: lvl.current.name,
      color: lvl.current.color,
      nextName: lvl.next?.name ?? null,
      progress: lvl.progress,
      toNext: lvl.toNext,
    },
    balance: pts.balance,
    budget: { monthly: settings.monthlyBudget, used },
    appreciationPoints: settings.appreciationPoints,
    allowSelf: settings.allowSelf,
    unread,
    pendingRedemptions,
    openReports,
    people,
    values,
    badges,
    announcements,
    openSurveys: openSurveys.length,
    popup,
  };

  return <AppShell data={data}>{children}</AppShell>;
}
