import "server-only";
import { unstable_cache } from "next/cache";
import { eq } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { getActiveAnnouncements, getLevels, getPeopleLite, getSettings } from "./queries";

// Company-wide data that every page shows but that changes only when someone edits it
// (settings, levels, values, badges, the staff list, announcements). It is kept in the
// Next.js data cache instead of being read from the database on every page view.
// Any server action that changes data clears it straight away (see `refresh` in app/actions.js);
// the 5-minute limit is only a safety net for changes made outside the app (scripts, seeding).
export const COMPANY_TAG = "company";
const opts = { tags: [COMPANY_TAG], revalidate: 300 };

export const cachedSettings = unstable_cache(getSettings, ["company-settings"], opts);
export const cachedLevels = unstable_cache(getLevels, ["company-levels"], opts);
export const cachedPeopleLite = unstable_cache(getPeopleLite, ["company-people"], opts);
// Announcements can end at a set time, so they are kept for one minute at most.
export const cachedAnnouncements = unstable_cache(getActiveAnnouncements, ["company-announcements"], {
  tags: [COMPANY_TAG],
  revalidate: 60,
});
export const cachedValues = unstable_cache(
  () =>
    db
      .select({ id: s.companyValues.id, name: s.companyValues.name, description: s.companyValues.description })
      .from(s.companyValues)
      .where(eq(s.companyValues.active, true)),
  ["company-values"],
  opts
);
export const cachedBadges = unstable_cache(
  () =>
    db
      .select({ id: s.badges.id, name: s.badges.name, icon: s.badges.icon, color: s.badges.color, category: s.badges.category })
      .from(s.badges)
      .where(eq(s.badges.active, true))
      .orderBy(s.badges.category, s.badges.name),
  ["company-badges"],
  opts
);
