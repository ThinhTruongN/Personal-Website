import test from "node:test";
import assert from "node:assert/strict";
import { buildSheet, parseCSV, snapshot, summarize } from "../scripts/cp-stats.mjs";
import { buildActivity, dayIn, dayTotal, streaks } from "../assets/js/cp-activity.mjs";

const today = "2026-12-21";
const row = {
  NAME: "Hotel Queries", LINK: "https://cses.fi/problemset/task/1143", SOLVE: "Yes",
  CATEGORY: "Range Queries", "Rating (CF estimate)": "1,600",
};

function sheetRun(rows, dates, second = [], day = today) {
  const { _rated, _dates, ...sheet } = buildSheet([
    { name: "CSES", rows }, { name: "USACO Platinum", rows: second },
  ], dates, day);
  const state = { ratings: { sheet: snapshot(_rated) }, dates: _dates };
  return { sheet, state, ...summarize({ sheet }, state) };
}

test("a Yes in either tab credits both categories and contributes one solve", () => {
  const other = { ...row, LINK: row.LINK + "/", CATEGORY: "Segment trees", SOLVE: "Skip" };
  for (const pair of [[row, other], [other, row], [row, row]]) {
    const result = sheetRun([pair[0]], {}, [pair[1]]);
    assert.equal(result.sheet.cses.categories[0].solved, 1);
    assert.equal(result.sheet.usacoGuide.tiers[0].categories[0].solved, 1);
    assert.equal(result.sheet.usacoGuide.solved, 1);
    assert.equal(result.totalSolved, 1);
    assert.deepEqual(result.ratingDistribution.buckets, { 1600: { sheet: 1 } });
    assert.deepEqual(result.sheet.daily, { [today]: 1 });
  }
});

test("quoted thousands separators survive CSV, malformed ratings stay unrated", () => {
  const rows = parseCSV('NAME,SOLVE,Rating (CF estimate)\r\n"A, B",Yes,"2,400"\r\nC,Y,1600\r\nD,yes,"1,6"');
  const { ratingDistribution } = sheetRun(rows);
  assert.deepEqual(ratingDistribution.buckets, { 1600: { sheet: 1 }, 2400: { sheet: 1 } });
  assert.deepEqual(ratingDistribution.unrated, { sheet: 1 });
});

test("missing links still count consistently and do not merge same names in different tabs", () => {
  const missing = { ...row, LINK: "" };
  const result = sheetRun([missing], {}, [missing]);
  assert.equal(result.totalSolved, 2);
  assert.equal(result.ratingDistribution.buckets[1600].sheet, 2);
  assert.equal(result.sheet.cses.solved + result.sheet.usacoGuide.solved, 2);
  assert.equal(result.sheet.daily[today], 2);
});

test("a failed API retains its cached ratings while new sheet solves update the graph", () => {
  const linked = { ...row, LINK: "https://atcoder.jp/contests/abc123/tasks/abc123_a" };
  const { sheet, state } = sheetRun([row, linked], {});
  state.ratings.atcoder = snapshot([{ key: "ac:abc123_a", rating: 900 }]);
  const out = { atcoder: { solved: 1 }, sheet, errors: { atcoder: "timeout" } };
  const result = summarize(out, JSON.parse(JSON.stringify(state)));
  assert.equal(result.totalSolved, 2);
  assert.deepEqual(result.ratingDistribution.buckets, { 900: { atcoder: 1 }, 1600: { sheet: 1 } });
  assert.deepEqual(sheet.daily, { [today]: 1 });
});

test("a failed rating provider reuses known estimates and keeps new solves", () => {
  const cached = snapshot([{ key: "ac:x", rating: 1200 }]);
  const refreshed = snapshot([{ key: "ac:x", rating: null }, { key: "ac:y", rating: null }], cached);
  assert.deepEqual(Object.values(refreshed), [1200, null]);
});

test("the first refresh does not date old solves, new dates persist and unchecking removes activity", () => {
  const baseline = sheetRun([row]);
  assert.deepEqual(baseline.sheet.daily, {});
  const next = { ...row, LINK: "https://cses.fi/problemset/task/1068" };
  const result = sheetRun([row, next], baseline.state.dates);
  assert.deepEqual(result.sheet.daily, { [today]: 1 });
  const later = sheetRun([next, row], result.state.dates, [], "2026-12-23");
  assert.deepEqual(later.sheet.daily, result.sheet.daily);
  const undone = sheetRun([row, { ...next, SOLVE: "No" }], later.state.dates);
  assert.equal(undone.totalSolved, 1);
  assert.deepEqual(undone.sheet.daily, {});
});

test("explicit solve dates backfill the earliest valid day and can correct estimates", () => {
  const dated = { ...row, "SOLVE DATE": "12/18/2026" };
  const first = sheetRun([dated], undefined, [{ ...row, DATE: "2026-12-19" }]);
  assert.deepEqual(first.sheet.daily, { "2026-12-18": 1 });
  const estimate = sheetRun([row], {});
  assert.deepEqual(sheetRun([dated], estimate.state.dates).sheet.daily, first.sheet.daily);
  for (const DATE of ["2026-02-30", "2027-01-01"]) {
    assert.deepEqual(sheetRun([{ ...row, DATE }]).sheet.daily, {});
  }
});

test("a sheet-only day connects two platform days in the heatmap and streaks", () => {
  const { sheet } = sheetRun([{ ...row, DATE: "2026-12-20" }]);
  const days = buildActivity({ sheet, codeforces: { daily: { "2026-12-19": 1, [today]: 2 } } });
  assert.equal(dayTotal(days["2026-12-20"], "sheet"), 1);
  assert.equal(dayTotal(days["2026-12-20"], "all"), 1);
  assert.equal(dayTotal(days["2026-12-20"], "codeforces"), 0);
  assert.deepEqual(streaks(days, today), { current: 3, longest: 3, activeYear: 3 });
});

test("adding a missing link preserves the original activity date", () => {
  const first = sheetRun([{ ...row, LINK: "" }], {});
  const corrected = sheetRun([row], first.state.dates, [], "2026-12-22");
  assert.deepEqual(corrected.sheet.daily, { [today]: 1 });
  assert.equal(corrected.totalSolved, 1);
});

test("calendar days use ISO order even across timezone boundaries", () => {
  const instant = new Date("2026-01-01T02:03:00Z");
  assert.equal(dayIn("UTC", instant), "2026-01-01");
  assert.equal(dayIn("America/Los_Angeles", instant), "2025-12-31");
});

test("a sheet estimate fills a missing native rating without creating another solve", () => {
  const ratings = { codeforces: snapshot([{ key: "cf:123A", rating: null }]) };
  const sheet = buildSheet([{ name: "CSES", rows: [{ ...row, LINK: "https://codeforces.com/gym/123/problem/A" }] }], {}, today, ratings);
  const stats = summarize({ sheet }, { ratings, estimates: sheet._estimates });
  assert.equal(stats.totalSolved, 1);
  assert.deepEqual(stats.ratingDistribution.buckets, { 1600: { codeforces: 1 } });
  ratings.codeforces = snapshot([{ key: "cf:123A", rating: 1800 }]);
  assert.deepEqual(summarize({ sheet }, { ratings, estimates: sheet._estimates }).ratingDistribution.buckets, { 1800: { codeforces: 1 } });
});
