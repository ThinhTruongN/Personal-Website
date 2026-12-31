// Read-only comparison against the public site, independent of the local checkout's data files.
import { readFile } from "node:fs/promises";
import { getJSON, fetchCFSubmissions, fetchACSubmissions, loadTabs, sameHandle, sleep, validateHistory } from "./cp-sources.mjs";
import { buildSheet, snapshot } from "./cp-stats.mjs";
import { sheetProblem } from "./cp-model.mjs";
import { dayIn, buildActivity, streaks } from "../assets/js/cp-activity.mjs";

const { site } = JSON.parse(await readFile(new URL("../config.json", import.meta.url), "utf8"));
const read = path => getJSON(`${site}/${path}`);

async function checkCodeforces(handle, previousHandle) {
  const url = "https://codeforces.com/api/user.info?handles=" + encodeURIComponent(handle);
  const [profile] = (await getJSON(url)).result;
  if (!sameHandle(handle, profile.handle)) {
    console.log(`Codeforces lists ${handle} as ${profile.handle}. Checking the current handle.`);
  }
  await sleep(2100);
  return fetchCFSubmissions(profile.handle, previousHandle ?? handle);
}

async function checkLeetCode(handle) {
  const query = `query($u: String!) {
    matchedUser(username: $u) { username submitStatsGlobal { acSubmissionNum { difficulty count } } }
    recentAcSubmissionList(username: $u, limit: 20) { titleSlug }
  }`;
  const { data, errors } = await getJSON("https://leetcode.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Referer: "https://leetcode.com" },
    body: JSON.stringify({ query, variables: { u: handle } }),
  });
  const user = data?.matchedUser;
  if (errors?.length || !sameHandle(user?.username, handle)) throw new Error("LeetCode profile unavailable");
  const counts = Object.fromEntries(user.submitStatsGlobal.acSubmissionNum.map(({ difficulty, count }) => [difficulty, count]));
  if (!Number.isInteger(counts.All) || counts.All !== counts.Easy + counts.Medium + counts.Hard) {
    throw new Error("LeetCode difficulty counts do not add up");
  }
  return { solved: counts.All, recent: data.recentAcSubmissionList };
}

function compare(label, actual, published) {
  const difference = actual === published ? "matches" : `published ${published}`;
  console.log(`${label}  ${actual}  (${difference})`);
}

async function check() {
  const [config, published, cache, list] = await Promise.all([
    read("config.json"), read("data/cp.json"), read("data/cp-state.json"), read("data/leetcode-solved.json"),
  ]);
  const { handles, spreadsheet } = config;
  const sameAccounts = Object.entries(handles).every(([name, handle]) => sameHandle(published[name]?.handle, handle));
  if (!sameAccounts || cache.sheetId !== spreadsheet.id || !sameHandle(list.username, handles.leetcode)) {
    throw new Error("Published files refer to different accounts or spreadsheets");
  }
  console.log(`Published ${published.updatedAt}  •  ${published.totalSolved} total`);
  for (const [name, error] of Object.entries(published.errors || {})) console.log(`Site warning for ${name}  ${error}`);
  const [cf, ac, lc, tabs] = await Promise.all([
    checkCodeforces(handles.codeforces, config.codeforcesAliases?.[handles.codeforces]), fetchACSubmissions(handles.atcoder),
    checkLeetCode(handles.leetcode), loadTabs(spreadsheet),
  ]);
  const ratings = {};
  const today = dayIn(config.timezone);
  const activity = { leetcode: published.leetcode };
  const countDay = (daily, day) => { daily[day] = (daily[day] || 0) + 1; };
  for (const [name, feed] of Object.entries({ codeforces: cf, atcoder: ac })) {
    const problems = [...feed.keys()].map(key => ({ key, rating: null }));
    ratings[name] = snapshot(problems, cache.ratings[name]);
    const rejected = Object.keys(snapshot([...feed.rejected].map(key => ({ key }))));
    const dropped = validateHistory(ratings[name], cache.ratings[name], rejected);
    if (feed.size < published[name].solved - dropped) throw new Error(`Incomplete ${name} history`);
    compare(name === "codeforces" ? "Codeforces" : "AtCoder", feed.size, published[name].solved);
    const daily = {};
    for (const entry of feed.values()) {
      const day = dayIn(config.timezone, new Date((entry.t ?? entry) * 1000));
      countDay(daily, day);
    }
    activity[name] = { daily };
  }
  compare("LeetCode", lc.solved, published.leetcode.solved);
  const slugs = new Set([...list.problems.map(p => p.slug), ...lc.recent.map(p => p.titleSlug)]);
  if (slugs.size !== lc.solved) {
    console.log(`LeetCode has ${slugs.size} known problem names. Curriculum credit may be incomplete.`);
  }
  ratings.leetcode = snapshot([...slugs].map(slug => ({ key: "lc:" + slug, rating: null })));
  const sheet = buildSheet(tabs, cache.dates, today, ratings);
  const manual = new Set(sheet._rated.map(p => p.key));
  const marked = tabs.flatMap(({ name, rows }) => rows.filter(row =>
    row.NAME && /^y(es)?$/i.test(row.SOLVE) && !sheetProblem(name, row).judge));
  console.log(`Sheet  ${marked.length} manual marks, ${manual.size} unique problems`);
  compare("CSES", sheet.cses.solved, published.sheet.cses.solved);
  compare("USACO Guide", sheet.usacoGuide.solved, published.sheet.usacoGuide.solved);
  const total = cf.size + ac.size + lc.solved + manual.size;
  compare("Total", total, published.totalSolved);

  // Recompute activity from first acceptances and tracked sheet dates.
  activity.sheet = { daily: {} };
  for (const day of Object.values(sheet._dates)) {
    if (day) countDay(activity.sheet.daily, day);
  }
  const stats = streaks(buildActivity(activity), today);
  const saved = streaks(buildActivity(published), today);
  console.log("Activity using published LeetCode dates");
  compare("Current streak in days", stats.current, saved.current);
  compare("Longest streak in days", stats.longest, saved.longest);
  compare("Active days in the past year", stats.activeYear, saved.activeYear);

  const solved = { codeforces: cf, atcoder: ac, leetcode: new Set([...slugs].map(slug => "lc:" + slug)) };
  for (const { name, rows } of tabs) {
    for (const [index, row] of rows.entries()) {
      if (!row.NAME) continue;
      const { judge, key } = sheetProblem(name, row);
      if (!judge) continue;
      const accepted = solved[judge.source].has(key);
      const marked = /^y(es)?$/i.test(row.SOLVE);
      if (marked === accepted) continue;
      const status = accepted ? `accepted, sheet says ${row.SOLVE || "blank"}` : "marked Yes, no matching acceptance";
      console.log(`${name} C${index + 2}  ${row.NAME}  (${status})`);
    }
  }
}

check().catch(error => {
  console.error(`Check incomplete. ${error.message}`);
  process.exitCode = 1;
});
