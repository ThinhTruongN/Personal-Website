export const PLATFORMS = [
  { id: "codeforces", name: "Codeforces", color: "--cf", unit: "solved" },
  { id: "atcoder", name: "AtCoder", color: "--ac", unit: "solved" },
  { id: "leetcode", name: "LeetCode", color: "--lc", unit: "submissions" },
];

// A rating says little after a few contests, so it stays hidden until there are enough.
export const MIN_RATED = 5;
export const showsRating = (platform) => (platform?.contests?.length ?? 0) >= MIN_RATED;

// Locales can use different orders or separators on different browsers.
export function dayIn(timeZone, date = new Date()) {
  if (!timeZone || timeZone === "UTC") return date.toISOString().slice(0, 10);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return [fields.year, fields.month, fields.day].join("-");
}

// Days are "YYYY-MM-DD" strings; arithmetic happens in UTC so it never drifts.
export const toUTC = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const fromUTC = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => fromUTC(toUTC(d) + n * 86400000);

// ---------------------------------------------------------- activity model
export const ACTIVITY = [
  ...PLATFORMS,
  { id: "sheet", name: "CSES & USACO", color: "--sheet", unit: "solved" },
];
export function buildActivity(data) {
  const days = {};
  for (const p of ACTIVITY) {
    for (const [d, n] of Object.entries(data[p.id]?.daily || {})) {
      (days[d] ||= {})[p.id] = n;
    }
  }
  return days;
}
export const dayTotal = (entry, filter) =>
  !entry ? 0 : filter === "all" ? ACTIVITY.reduce((a, p) => a + (entry[p.id] || 0), 0) : entry[filter] || 0;

export function streaks(days, today) {
  const active = Object.keys(days).filter((d) => dayTotal(days[d], "all") > 0).sort();
  if (!active.length) return { current: 0, longest: 0, activeYear: 0 };
  let longest = 1, run = 1;
  for (let i = 1; i < active.length; i++) {
    run = active[i] === addDays(active[i - 1], 1) ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  // A streak is still alive if you practiced yesterday but not yet today.
  let current = 0;
  let d = dayTotal(days[today], "all") > 0 ? today : addDays(today, -1);
  while (dayTotal(days[d], "all") > 0) { current++; d = addDays(d, -1); }
  const yearAgo = addDays(today, -364);
  const activeYear = active.filter((x) => x >= yearAgo && x <= today).length;
  return { current, longest, activeYear };
}
