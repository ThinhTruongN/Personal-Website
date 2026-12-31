#!/usr/bin/env node
// Fetches competitive-programming stats and writes data/cp.json.
// No dependencies — needs Node 18+ (built-in fetch).
//
//   node scripts/fetch-cp-data.mjs
//
// Handles come from config.json; override any of them for a quick test with
// CF_HANDLE / ATCODER_HANDLE / LEETCODE_HANDLE env vars, and redirect the
// output with OUT=path/to/file.json.
//
// If a platform fails to fetch, its previous data in data/cp.json is kept so a
// flaky API never wipes the site.

import { sleep, getJSON, getText, loadTabs, validateHistory, sameHandle } from "./cp-sources.mjs";
import { fetchCodeforces, fetchAtCoder } from "./cp-platforms.mjs";
import { buildSheet, snapshot, summarize } from "./cp-stats.mjs";
import { isDeepStrictEqual } from "node:util";
import { dayIn } from "../assets/js/cp-activity.mjs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, process.env.OUT || "data/cp.json");
const config = JSON.parse(await readFile(resolve(ROOT, "config.json"), "utf8"));
const handles = {
  codeforces: process.env.CF_HANDLE ?? config.handles.codeforces,
  atcoder: process.env.ATCODER_HANDLE ?? config.handles.atcoder,
  leetcode: process.env.LEETCODE_HANDLE ?? config.handles.leetcode,
};
const TZ = config.timezone || "UTC";

// "YYYY-MM-DD" for a unix-seconds timestamp, in the configured timezone.
const dayOf = (sec) => dayIn(TZ, new Date(sec * 1000));

function bump(map, key, n = 1) {
  map[key] = (map[key] || 0) + n;
}

// ------------------------------------------------------------------ LeetCode
async function leetcodeQuery(query, variables) {
  const body = await getJSON("https://leetcode.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Referer: "https://leetcode.com" },
    body: JSON.stringify({ query, variables }),
  });
  if (body.errors?.length) throw new Error(`LeetCode: ${body.errors[0].message}`);
  return body.data;
}

async function fetchLeetCode(handle) {
  const base = await leetcodeQuery(
    `query($u: String!) {
      matchedUser(username: $u) {
        username
        submitStatsGlobal { acSubmissionNum { difficulty count } }
        userCalendar { activeYears }
      }
      userContestRanking(username: $u) { rating attendedContestsCount topPercentage badge { name } }
      userContestRankingHistory(username: $u) { attended rating ranking contest { title startTime } }
    }`,
    { u: handle },
  );
  if (!base.matchedUser) throw new Error(`LeetCode user "${handle}" not found`);

  // The calendar is per-year; LeetCode buckets submissions by UTC day.
  const daily = {};
  for (const year of base.matchedUser.userCalendar.activeYears || []) {
    const d = await leetcodeQuery(
      `query($u: String!, $y: Int) { matchedUser(username: $u) { userCalendar(year: $y) { submissionCalendar } } }`,
      { u: handle, y: year },
    );
    const cal = JSON.parse(d.matchedUser.userCalendar.submissionCalendar || "{}");
    for (const [sec, n] of Object.entries(cal)) bump(daily, new Date(Number(sec) * 1000).toISOString().slice(0, 10), n);
    await sleep(800);
  }

  const ac = Object.fromEntries(base.matchedUser.submitStatsGlobal.acSubmissionNum.map((x) => [x.difficulty.toLowerCase(), x.count]));
  const contests = (base.userContestRankingHistory || []).filter((c) => c.attended);
  const rank = base.userContestRanking;
  let prev = 1500; // LeetCode's starting rating
  return {
    handle: base.matchedUser.username,
    url: `https://leetcode.com/u/${base.matchedUser.username}/`,
    rating: rank ? Math.round(rank.rating) : null,
    maxRating: contests.length ? Math.round(Math.max(...contests.map((c) => c.rating))) : null,
    topPercentage: rank?.topPercentage ?? null,
    badge: rank?.badge?.name ?? null,
    contests: contests.map((c) => {
      const r = Math.round(c.rating);
      const out = { name: c.contest.title, t: c.contest.startTime, rating: r, delta: r - prev, place: c.ranking };
      prev = r;
      return out;
    }),
    solved: ac.all ?? 0,
    solvedByDifficulty: { easy: ac.easy ?? 0, medium: ac.medium ?? 0, hard: ac.hard ?? 0 },
    daily, // NOTE: submissions per day, not unique solves (LeetCode does not expose the latter publicly)
    _rated: await leetcodeRatedProblems(base.matchedUser.username),
  };
}

// Per-problem list from data/leetcode-solved.json (created once by
// scripts/leetcode-backfill.mjs), topped up with the public "recent 20 accepted"
// list on every run. Ratings come from zerotrac's LeetCode contest-problem
// ratings; problems that never appeared in a contest stay unrated.
const LC_STORE = resolve(ROOT, "data/leetcode-solved.json");
async function leetcodeRatedProblems(username) {
  let store;
  try { store = JSON.parse(await readFile(LC_STORE, "utf8")); } catch { return undefined; }
  if (store.username?.toLowerCase() !== username.toLowerCase()) return undefined;

  const bySlug = new Map(store.problems.map((p) => [p.slug, p]));
  const { recentAcSubmissionList: recent } = await leetcodeQuery(
    `query($u: String!) { recentAcSubmissionList(username: $u, limit: 20) { title titleSlug timestamp } }`,
    { u: username },
  );
  let added = 0;
  for (const r of recent || []) {
    if (bySlug.has(r.titleSlug)) continue;
    const { question } = await leetcodeQuery(`query($s: String!) { question(titleSlug: $s) { difficulty } }`, { s: r.titleSlug });
    bySlug.set(r.titleSlug, { slug: r.titleSlug, title: r.title, difficulty: question?.difficulty ?? null, t: Number(r.timestamp) });
    added++;
    await sleep(300);
  }
  if (added) {
    store.problems = [...bySlug.values()].sort((a, b) => (a.t ?? 0) - (b.t ?? 0) || a.slug.localeCompare(b.slug));
    store.updatedAt = new Date().toISOString();
    await writeFile(LC_STORE, JSON.stringify(store, null, 1) + "\n");
  }

  const ratings = new Map();
  try {
    const tsv = await getText("https://raw.githubusercontent.com/zerotrac/leetcode_problem_rating/main/ratings.txt");
    for (const line of tsv.split("\n").slice(1)) {
      const cols = line.split("\t");
      if (cols[4]) ratings.set(cols[4].trim(), parseFloat(cols[0]));
    }
  } catch { out.errors.leetcode = "Difficulty estimates unavailable"; }
  return [...bySlug.values()].map((p) => ({ key: `lc:${p.slug}`, rating: leetcodeToCF(ratings.get(p.slug)) }));
}

// zerotrac rating (LeetCode contest scale) -> Codeforces-equivalent (rough):
// LeetCode contest ratings run ~400 above Codeforces for the same skill.
function leetcodeToCF(r) {
  if (r == null || !Number.isFinite(r)) return null;
  return Math.min(3500, Math.max(800, Math.round((r - 400) / 100) * 100));
}

// --------------------------------------------------------------- Spreadsheet
async function fetchSheet() {
  const tabs = await loadTabs(config.spreadsheet);
  return buildSheet(tabs, state.dates, dayOf(Date.parse(out.updatedAt) / 1000), ratings);
}

// ---------------------------------------------------------------------- main
async function readOptional(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}
const previous = await readOptional(OUT);
const statePath = OUT.replace(/(\.json)?$/, "-state.json");
const state = await readOptional(statePath);
const ratings = state.ratings ??= {};
// A fallback must belong to the same account and curriculum.
const newSheet = state.sheetId && state.sheetId !== config.spreadsheet.id;
let changed = newSheet;
for (const [name, handle] of Object.entries(handles)) {
  if (sameHandle(previous[name]?.handle, handle) || (!previous[name] && !ratings[name])) continue;
  delete previous[name];
  delete ratings[name];
  changed = true;
}
if (changed) {
  delete previous.sheet;
  delete ratings.sheet;
  delete state.estimates;
  if (newSheet) delete state.dates;
}
state.sheetId = config.spreadsheet.id;

const out = { updatedAt: new Date().toISOString(), timezone: TZ, errors: {} };
const jobs = {
  codeforces: () => fetchCodeforces(handles.codeforces, TZ, config.codeforcesAliases?.[handles.codeforces]),
  atcoder: () => fetchAtCoder(handles.atcoder, TZ),
  leetcode: () => fetchLeetCode(handles.leetcode),
  sheet: () => fetchSheet(),
};

for (const [name, job] of Object.entries(jobs)) {
  if (name !== "sheet" && !handles[name]) {
    out[name] = null;
    delete ratings[name];
    continue;
  }
  try {
    process.stdout.write(`Fetching ${name}… `);
    const { _rated, _rejected = [], _dates, _estimates, _warning, ...data } = await job();
    if (_warning) out.errors[name] = _warning;
    if (name !== "sheet" && !sameHandle(data.handle, handles[name])) throw new Error("Unexpected account");
    const next = snapshot(_rated, out.errors[name] ? ratings[name] : undefined);
    const rejected = Object.keys(snapshot(_rejected.map(key => ({ key }))));
    const dropped = name === "codeforces" || name === "atcoder" ? validateHistory(next, ratings[name], rejected) : 0;
    if (name !== "sheet" && data.solved < (previous[name]?.solved ?? 0) - dropped) {
      throw new Error("Incomplete submission history");
    }
    ratings[name] = next;
    if (_dates) state.dates = _dates;
    if (_estimates) state.estimates = _estimates;
    out[name] = data;
    console.log("ok");
  } catch (err) {
    console.log(`FAILED: ${err.message}`);
    out.errors[name] = err.message;
    out[name] = previous[name] ?? null;
  }
}

Object.assign(out, summarize(out, state, previous));
if (!Object.keys(out.errors).length) delete out.errors;

await mkdir(dirname(OUT), { recursive: true });
await writeFile(statePath, JSON.stringify(state, null, 1) + "\n");
// A poll that only changes the clock should not create a commit or deployment.
const comparable = JSON.parse(JSON.stringify({ ...out, updatedAt: previous.updatedAt }));
if (!isDeepStrictEqual(previous, comparable)) {
  await writeFile(OUT, JSON.stringify(out, null, 1) + "\n");
}
console.log(`Checked ${OUT} — ${out.totalSolved} unique problems solved.`);
