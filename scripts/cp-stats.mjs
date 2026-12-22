import { createHash } from "node:crypto";

// Canonical keys so the same problem linked from different places counts once.
export function judgeProblem(link) {
  if (!link) return null;
  let url;
  try { url = new URL(/^https?:\/\//i.test(link) ? link : "https://" + link); }
  catch { return null; }
  const path = url.pathname.replace(/\/+$/, "");
  const domain = url.hostname;
  if (/(^|\.)codeforces\.com$|^codeforc\.es$/.test(domain)) {
    const m = path.match(/^\/(?:problemset\/(?:problem|gymProblem)\/(\d+)\/|(?:(?:group\/\w+|edu\/course\/\d+\/lesson\/\d+\/\d+\/practice)\/)?(?:contest|gym)\/(\d+)\/problem\/)(\w+)$/i);
    // Group, Gym and EDU submissions may be private. A missing result is inconclusive.
    return { source: "codeforces", key: m && `cf:${m[1] || m[2]}${m[3].toUpperCase()}`,
      canClear: /^\/(?:contest\/|problemset\/problem\/)/i.test(path) };
  }
  if (/(^|\.)atcoder\.jp$/.test(domain)) {
    const m = path.match(/^\/contests\/[\w-]+\/tasks\/([\w-]+)$/) || path.match(/^\/tasks\/([\w-]+)$/);
    return { source: "atcoder", key: m && `ac:${m[1]}`, canClear: Boolean(m) };
  }
  if (/^(?:www\.)?leetcode\.(com|cn)$/.test(domain)) {
    const m = path.match(/^\/problems\/([\w-]+)/);
    return { source: "leetcode", key: m && `lc:${m[1]}`, canClear: false };
  }
  return null;
}

function problemKey(url) {
  if (!url) return null;
  let m;
  if ((m = url.match(/cses\.fi\/problemset\/task\/(\d+)/))) return `cses:${m[1]}`;
  if ((m = url.match(/usaco\.org\/.*cpid=(\d+)/))) return `usaco:${m[1]}`;
  return url.trim().replace(/\/+$/, "");
}

export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

// The published cache only needs a stable ID, never the raw URL or row text.
const idOf = (key) => createHash("sha256").update(key).digest("hex").slice(0, 32);

function sheetRating(value) {
  const text = (value || "").trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.test(text)) return null;
  const n = Number(text.replaceAll(",", ""));
  return n > 0 ? n : null;
}

function solveDate(value, today) {
  if (!value) return null;
  // Google Sheets may export a formatted date in US month/day/year order.
  const date = value.replace(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, (_, m, d, y) =>
    `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) return null;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? date : null;
}

export function buildSheet(tabs, previousDates, today, ratings = {}) {
  const solved = new Map();
  const estimates = {};
  const rowsByTab = tabs.map(({ name, rows }) => {
    const entries = [];
    for (const row of rows) {
      if (!row.NAME) continue;
      const category = row.CATEGORY || "Other";
      const judge = judgeProblem(row.LINK);
      if (judge) {
        // These tasks already contribute to platform totals, ratings and activity.
        // Never turn an unchecked or unverified row into a second sheet solve.
        const id = judge.key && idOf(judge.key);
        const verified = Boolean(id && Object.hasOwn(ratings[judge.source] || {}, id));
        const estimate = sheetRating(row["Rating (CF estimate)"]);
        if (verified && ratings[judge.source][id] == null && estimate != null) estimates[id] ??= estimate;
        entries.push({ category, verified });
        continue;
      }
      // Without a URL, don't merge unrelated same-name tasks across curricula.
      const fallback = JSON.stringify([name, category, row.NAME]);
      const key = problemKey(row.LINK) || fallback;
      const rating = sheetRating(row["Rating (CF estimate)"]);
      entries.push({ category, key, rating });
      if (!/^y(es)?$/i.test(row.SOLVE)) continue;
      const date = solveDate(row["SOLVE DATE"] || row.DATE, today);
      const problem = solved.get(key) || { key, rating: null, date: null };
      // Filling in a previously blank URL should not move a solve to today.
      if (previousDates && key !== fallback && Object.hasOwn(previousDates, idOf(fallback))) {
        problem.previousId = idOf(fallback);
      }
      problem.rating ??= rating;
      if (date && (!problem.date || date < problem.date)) problem.date = date;
      solved.set(key, problem);
    }
    return { name, entries };
  });

  // Award curriculum credit for every occurrence, even if a later tab has the Yes.
  const [cses, ...tiers] = rowsByTab.map(({ name, entries }) => {
    const groups = new Map();
    let count = 0;
    for (const { category, key, rating, verified } of entries) {
      const group = groups.get(category) || { name: category, solved: 0, total: 0 };
      groups.set(category, group);
      group.total++;
      const problem = solved.get(key);
      if (!verified && !problem) continue;
      if (problem) problem.rating ??= rating;
      group.solved++;
      count++;
    }
    return { name: name.replace(/^USACO\s+/i, ""), solved: count, total: entries.length, categories: [...groups.values()] };
  });

  // A null date means "solved before tracking began". Never put the entire
  // backlog on the first day. Rebuilding this map also removes unchecked solves.
  const dates = {};
  for (const { key, date, previousId } of solved.values()) {
    const id = idOf(key);
    const priorId = previousDates && Object.hasOwn(previousDates, id) ? id : previousId;
    if (date) dates[id] = date;
    else if (priorId) dates[id] = previousDates[priorId];
    else dates[id] = previousDates ? today : null;
  }
  return {
    cses,
    usacoGuide: {
      solved: tiers.reduce((n, t) => n + t.solved, 0),
      total: tiers.reduce((n, t) => n + t.total, 0),
      tiers,
    },
    _rated: [...solved.values()],
    _dates: dates,
    _estimates: estimates,
  };
}

// Retain enough detail to deduplicate across sources even during an outage.
export function snapshot(problems, previous) {
  if (!problems) return undefined;
  return Object.fromEntries(problems.map(({ key, rating }) => {
    const id = idOf(key);
    return [id, rating ?? previous?.[id] ?? null];
  }));
}

function increment(counts, key, n = 1) {
  counts[key] = (counts[key] || 0) + n;
}

export function summarize(out, { ratings, dates, estimates = {} }, previous = {}) {
  const seen = new Set();
  const buckets = {}, unrated = {}, daily = {};
  let totalSolved = out.leetcode?.solved || 0;
  for (const source of ["codeforces", "atcoder", "leetcode", "sheet"]) {
    const problems = ratings[source];
    if (!problems) {
      // Older checkouts only have aggregate counts until the first successful
      // refresh. Preserve just the unavailable source's share on that run.
      if (!out.errors?.[source] || !out[source]) continue;
      const old = previous.ratingDistribution;
      let count = old?.unrated?.[source] || 0;
      if (count) unrated[source] = count;
      for (const [bucket, parts] of Object.entries(old?.buckets || {})) {
        if (!parts[source]) continue;
        (buckets[bucket] ??= {})[source] = parts[source];
        count += parts[source];
      }
      if (source !== "leetcode") totalSolved += count;
      continue;
    }
    for (const [id, platformRating] of Object.entries(problems)) {
      const rating = platformRating ?? estimates[id];
      if (seen.has(id)) continue;
      seen.add(id);
      // LeetCode's profile count includes solves missing from the local list.
      if (source !== "leetcode") totalSolved++;
      if (source === "sheet" && dates[id]) increment(daily, dates[id]);
      if (rating == null) {
        increment(unrated, source);
      } else {
        const bucket = Math.min(3500, Math.max(800, Math.round(rating / 100) * 100));
        increment(buckets[bucket] ??= {}, source);
      }
    }
  }
  if (out.sheet && ratings.sheet) out.sheet.daily = daily;
  const includesLeetCode = Boolean(ratings.leetcode || (out.errors?.leetcode && previous.ratingDistribution?.includesLeetCode));
  return { totalSolved, ratingDistribution: { buckets, unrated, includesLeetCode } };
}
