// Daily pop-up surveys: which survey pops up on which day. Pure functions, used on the server
// (to pick today's pop-up) and in HR's builder (to draw the calendar).
//
// Several pop-up surveys can run at the same time: they take turns, one per day, in the order HR
// created them. With "Skip weekends" on, a survey never pops up on Saturday or Sunday.

export const POPUP_MAX_DAYS = 31; // a pop-up schedule can run for at most one month (start + 30 days)

const toDate = (day) => new Date(`${day}T00:00:00Z`);
const toDay = (d) => d.toISOString().slice(0, 10);

export function addDays(day, n) {
  const d = toDate(day);
  d.setUTCDate(d.getUTCDate() + n);
  return toDay(d);
}

export const isWeekend = (day) => [0, 6].includes(toDate(day).getUTCDay());

/** Latest end date allowed for a pop-up schedule that starts on `startsOn`. */
export const popupLastDay = (startsOn) => addDays(startsOn, POPUP_MAX_DAYS - 1);

// Turn order: one step per weekday (weekends included only for surveys that run on weekends),
// counted from a fixed Monday so the order never jumps when HR adds or edits a survey.
const EPOCH = Date.UTC(2026, 0, 5);
function dayNumber(day) {
  const days = Math.round((toDate(day).getTime() - EPOCH) / 86_400_000);
  if (isWeekend(day)) return days;
  const weeks = Math.floor(days / 7);
  return weeks * 5 + (((days % 7) + 7) % 7);
}

/** Pop-up surveys that could show on `day`. */
export function popupCandidates(surveys, day) {
  return surveys
    .filter((sv) => sv.popup && sv.active && sv.startsOn <= day && (!sv.endsOn || day <= sv.endsOn) && !(sv.skipWeekends && isWeekend(day)))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/** The one survey that pops up on `day` (or null). */
export function popupFor(surveys, day) {
  const list = popupCandidates(surveys, day);
  if (!list.length) return null;
  return list[dayNumber(day) % list.length];
}

/** [{ day, survey|null }] for every day from `from` to `to`. */
export function popupCalendar(surveys, from, to) {
  const out = [];
  for (let d = from; d <= to && out.length < 62; d = addDays(d, 1)) out.push({ day: d, survey: popupFor(surveys, d) });
  return out;
}
