import test from "node:test";
import assert from "node:assert/strict";
import { refreshLive } from "../assets/js/cp-live.mjs";
import { dayIn } from "../assets/js/cp-activity.mjs";
import { snapshot } from "../scripts/cp-stats.mjs";
import { fetchCFSubmissions } from "../scripts/cp-sources.mjs";

test("Codeforces accepts a configured former handle and rejects unrelated submissions", async t => {
  const submission = handle => ({
    author: { members: [{ handle }] }, creationTimeSeconds: 1710000000,
    problem: { contestId: 279, index: "B" }, verdict: "OK",
  });
  let rows = [submission("old"), submission("new")];
  t.mock.method(globalThis, "fetch", async () => Response.json({ result: rows }));
  const solves = await fetchCFSubmissions("new", "old");
  assert.deepEqual([...solves.keys()], ["cf:279B"]);
  rows = [submission("unrelated")];
  await assert.rejects(fetchCFSubmissions("new", "old"), /Unexpected Codeforces submission/);
});

test("live checks pick up new solves between deployments and keep them through an outage", async t => {
  const config = { spreadsheet: { id: "test", cses: "CSES", usacoGuide: ["USACO Gold"] } };
  const published = {
    updatedAt: "2026-12-21T00:00:00Z", timezone: "UTC", totalSolved: 1,
    atcoder: { handle: "test", solved: 1, rating: 100, contests: [] },
    leetcode: { solved: 0 },
  };
  const cache = {
    sheetId: "test", dates: {},
    ratings: { atcoder: snapshot([{ key: "ac:abc123_a", rating: 800 }]), sheet: {} },
  };
  let solved = false;
  let offline = false;
  t.mock.method(globalThis, "fetch", async url => {
    if (offline) throw new Error("offline");
    if (url.includes("user/submissions")) {
      return Response.json([{ result: "AC", user_id: "test", problem_id: "abc123_a", epoch_second: 1710000000 }]);
    }
    if (!url.startsWith("https://docs.google.com/")) throw new Error("unexpected source");
    const row = url.includes("CSES")
      ? `https://cses.fi/problemset/task/1,New,${solved ? "Yes" : ""}`
      : "https://atcoder.jp/contests/abc123/tasks/abc123_a,Linked,Yes";
    return new Response("LINK,NAME,SOLVE\n" + row);
  });
  const first = await refreshLive(published, cache, config);
  assert.equal(first.data.totalSolved, 1);
  assert.equal(first.data.sheet.usacoGuide.solved, 1);
  assert.deepEqual(first.data.errors, {});
  solved = true;
  const second = await refreshLive(published, cache, config, first);
  assert.equal(second.data.totalSolved, 2);
  assert.equal(second.data.sheet.cses.solved, 1);
  assert.deepEqual(second.data.sheet.daily, { [dayIn("UTC")]: 1 });
  assert.equal(second.data.atcoder.rating, 100);
  assert.equal(second.data.ratingDistribution.buckets[800].atcoder, 1);
  offline = true;
  const failed = await refreshLive(published, cache, config, second);
  assert.equal(failed.data.totalSolved, 2);
  assert.deepEqual(failed.data.sheet, second.data.sheet);
  assert.equal(failed.data.errors.sheet, "offline");
  assert.equal(failed.data.errors.atcoder, "offline");
});
