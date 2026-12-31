import test from "node:test";
import assert from "node:assert/strict";
import { buildSheet, judgeProblem, snapshot, summarize } from "../scripts/cp-stats.mjs";
import { reconcile, makeBatch } from "../scripts/cp-reconcile.mjs";
import { validateHistory } from "../scripts/cp-sources.mjs";

const day = 86400000;
const cf = "https://codeforces.com/contest/279/problem/B";
const ac = "https://atcoder.jp/contests/abc321/tasks/abc321_f";
const gym = "https://codeforces.com/problemset/gymProblem/100551/D";
const row = (LINK, SOLVE = "") => ({ NAME: "Task", LINK, SOLVE });
const tab = rows => ({ name: "USACO Gold", rows });
const handles = { codeforces: "alice", atcoder: "bob" };
const feeds = { codeforces: new Map([["cf:279B", 1]]), atcoder: new Map([["ac:abc123_a", 1]]) };
function run(rows, now = 0, previous, options = {}) {
  return reconcile({ tabs: [tab(rows)], site: {}, cache: { ratings: {} }, handles, feeds, previous, now, ...options });
}

test("Codeforces standard, Gym, group and EDU links map to API IDs and reject lookalikes", () => {
  for (const [link, key] of [
    [cf + "?locale=en", "cf:279B"], ["https://codeforces.com/problemset/problem/279/B/", "cf:279B"],
    [gym, "cf:100551D"], ["https://codeforces.com/gym/100551/problem/D", "cf:100551D"],
    ["https://ioi.contest.codeforces.com/group/32KGsXgiKA/contest/103699/problem/A", "cf:103699A"],
    ["https://codeforces.com/group/R2SERIff4f/contest/213171/problem/R", "cf:213171R"],
    ["https://codeforces.com/edu/course/2/lesson/2/2/practice/contest/269103/problem/A", "cf:269103A"],
    ["https://ioi.contest.codeforces.com/group/32KGsXgiKA/contest/103747/problem/E", "cf:103747E"],
    [ac, "ac:abc321_f"],
  ]) assert.equal(judgeProblem(link).key, key);
  assert.equal(judgeProblem("https://fakecodeforces.com/contest/279/problem/B"), null);
  assert.equal(judgeProblem("https://example.org/?url=" + cf), null);
});

test("verified platform tasks give curriculum credit exactly once without fabricating activity", () => {
  const ratings = { codeforces: snapshot([{ key: "cf:279B", rating: 1400 }]),
    leetcode: snapshot([{ key: "lc:two-sum", rating: null }]) };
  const tabs = [{ name: "CSES", rows: [] }, tab([row(cf), row(ac, "Yes"), row("https://leetcode.com/problems/two-sum/"),
    row("https://leetcode.com/problems/unverified/", "Yes"), row("https://codeforces.com/unknown", "Yes")])];
  const sheet = buildSheet(tabs, {}, "2026-12-22", ratings);
  assert.equal(sheet.usacoGuide.solved, 2);
  assert.equal(sheet._rated.length, 0);
  const stats = summarize({ sheet, leetcode: { solved: 1 } }, { ratings: { ...ratings, sheet: {} }, dates: sheet._dates });
  assert.equal(stats.totalSolved, 2);
  assert.deepEqual(stats.ratingDistribution.buckets, { 1400: { codeforces: 1 } });
  assert.deepEqual(sheet.daily, {});
});

test("mark only blank or No rows, preserve Skip, unknown values, other judges and nonpublic claims", () => {
  const rows = [row(cf), row(cf, "No"), row(cf, "Skip"), row(cf, "review"), row(cf, "Yes"),
    row(gym, "Yes"), row("https://cses.fi/problemset/task/1", "Yes"), row("https://leetcode.com/problems/two-sum/")];
  const result = run(rows);
  assert.deepEqual(result.changes.map(c => [c.row, c.to]), [[2, "Yes"], [3, "Yes"]]);
  assert.equal(result.waiting.length, 0);
  assert.equal(result.warnings.length, 1);
});

test("clear only after 24h, cancel on a late acceptance and restart after errors or a handle change", () => {
  const rows = [row(ac, "Yes")];
  const first = run(rows);
  assert.equal(first.waiting.length, 1);
  assert.equal(run(rows, day - 1, first.state).changes.length, 0);
  assert.equal(run(rows, day, first.state).changes[0].to, "");
  const late = run(rows, day, first.state, { feeds: { ...feeds, atcoder: new Map([...feeds.atcoder, ["ac:abc321_f", 1]]) } });
  assert.deepEqual(late.changes, []);
  assert.deepEqual(late.waiting, []);
  const outage = run(rows, day, first.state, { feeds: { ...feeds, atcoder: new Error("offline") } });
  assert.equal(outage.changes.length, 0);
  assert.equal(run(rows, 2 * day, outage.state).waiting.length, 1);
  assert.equal(run(rows, day, first.state, { handles: { ...handles, atcoder: "new" } }).waiting.length, 1);
});

test("partial results never unmark a solve even when the overall count is unchanged", () => {
  assert.throws(() => validateHistory({ newer: 1 }, { older: 1 }), /Incomplete/);
  const rows = [row(ac, "Yes"), row(cf)];
  const previous = run(rows).state;
  const partial = run(rows, day, previous, { feeds: { ...feeds, atcoder: new Map([["ac:other", 1]]) } });
  assert.equal(partial.warnings.length, 1);
  assert.deepEqual(partial.changes.map(c => c.link), [cf]);
});

test("write only the SOLVE value and reject edited, moved, stale, formula or invalid cells", () => {
  const cell = s => ({ formattedValue: s, userEnteredValue: { stringValue: s } });
  const plan = { id: "sheet", now: 0, changes: run([row(cf)]).changes };
  const native = (status, link = cf) => ({ spreadsheetId: "sheet", sheets: [{
    properties: { sheetId: 4, title: "USACO Gold" }, data: [
      { rowData: [{ values: ["LINK", "NAME", "SOLVE"].map(cell) }] },
      { startRow: 1, rowData: [{ values: [cell(link), cell("Task"), status] }] },
    ],
  }] });
  const request = makeBatch(plan, native({}), 1).requests[0].updateCells;
  assert.deepEqual(request.start, { sheetId: 4, rowIndex: 1, columnIndex: 2 });
  assert.equal(request.fields, "userEnteredValue");
  assert.equal(request.rows[0].values[0].userEnteredValue.stringValue, "Yes");
  for (const status of [cell("Skip"), cell("No"), { userEnteredValue: { formulaValue: '=IF(TRUE,"","")' } },
    { dataValidation: { condition: { type: "BOOLEAN" } } }]) {
    assert.throws(() => makeBatch(plan, native(status), 1));
  }
  assert.throws(() => makeBatch(plan, native({}, ac), 1));
  assert.throws(() => makeBatch(plan, native({}), day));
  const rows = [row(ac, "Yes")];
  plan.changes = run(rows, day, run(rows).state).changes;
  const clear = makeBatch(plan, native(cell("Yes"), ac), 1).requests[0].updateCells;
  assert.deepEqual(clear.rows[0].values, [{}]);
  assert.equal(clear.fields, "userEnteredValue");
});

test("LeetCode solves only add marks, and a missing or short list changes nothing", () => {
  const lc = slug => `https://leetcode.com/problems/${slug}/`;
  const rows = [row(lc("ipo")), row(lc("ipo"), "No"), row(lc("ipo"), "Skip"), row(lc("other"), "Yes"), row(lc("other"))];
  const list = { ...feeds, leetcode: new Map([["lc:ipo", 1]]) };
  const names = { ...handles, leetcode: "carol" };
  const site = { leetcode: { handle: "carol", solved: 500 } };
  const result = run(rows, 0, undefined, { feeds: list, handles: names, site });
  assert.deepEqual(result.changes.map(c => [c.row, c.from, c.to]), [[2, "", "Yes"], [3, "No", "Yes"]]);
  assert.deepEqual([result.waiting, result.warnings], [[], []]);
  // Two days later, the unverified Yes is still not cleared.
  assert.equal(run(rows, 2 * day, result.state, { feeds: list, handles: names, site }).changes.length, 2);
  for (const leetcode of [undefined, new Error("offline"), new Map()]) {
    const none = run(rows, 0, undefined, { feeds: { ...feeds, leetcode }, handles: names, site });
    assert.equal(none.changes.length, 0);
    assert.equal(none.warnings.length, leetcode ? 1 : 0);
  }
});
