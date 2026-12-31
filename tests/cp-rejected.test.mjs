import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { refreshLive } from "../assets/js/cp-live.mjs";
import { fetchACSubmissions, fetchCFSubmissions, validateHistory } from "../scripts/cp-sources.mjs";
import { reconcile } from "../scripts/cp-reconcile.mjs";
import { snapshot } from "../scripts/cp-stats.mjs";

const cf = (contestId, index, verdict = "OK", testset = "TESTS") => ({
  author: { members: [{ handle: "alice" }] }, creationTimeSeconds: 1710000000 + contestId,
  problem: { contestId, index, rating: 1500 }, verdict, testset,
});
const feed = async (t, result) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ result }));
  return fetchCFSubmissions("alice");
};

test("a solution counts only after the final tests, and a failed one is recorded as rejected", async t => {
  const map = await feed(t, [
    cf(1, "A"), cf(2, "A", "OK", "PRETESTS"), cf(3, "A", "WRONG_ANSWER"), cf(4, "A", "CHALLENGED", "CHALLENGES"),
    cf(5, "A", "WRONG_ANSWER"), cf(5, "A"), cf(6, "A", "WRONG_ANSWER"), cf(6, "A", "TESTING"), cf(7, "A", null),
  ]);
  assert.deepEqual([...map.keys()], ["cf:1A", "cf:5A"]);
  // 2, 6 and 7 are still being judged, so nobody knows yet.
  assert.deepEqual([...map.rejected].sort(), ["cf:3A", "cf:4A"]);
});

test("AtCoder rejections are recorded in the same way", async t => {
  const row = (problem_id, result) => ({ user_id: "bob", epoch_second: 1710000000, problem_id, result });
  t.mock.method(globalThis, "fetch", async () => Response.json([row("a", "AC"), row("a", "WA"), row("b", "WA"), row("c", "WJ")]));
  const map = await fetchACSubmissions("bob");
  assert.deepEqual([...map.keys()], ["ac:a"]);
  assert.deepEqual([...map.rejected], ["ac:b"]);
});

test("only a rejected solution may leave the history", () => {
  const previous = { one: null, two: null };
  assert.throws(() => validateHistory({ one: null }, previous), /Missing 1/);
  assert.equal(validateHistory({ one: null }, previous, ["two"]), 1);
  assert.throws(() => validateHistory({}, previous, ["two"]), /Missing 1/);
  assert.equal(validateHistory({ one: null, two: null }, previous, ["three"]), 0);
});

test("the refresh keeps working after an accepted solution is hacked", async t => {
  const dir = await mkdtemp(join(tmpdir(), "cp-rejected-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const OUT = join(dir, "cp.json");
  const fixture = `
    globalThis.setTimeout = fn => fn();
    globalThis.fetch = async url => {
      if (url.includes("user.info")) return Response.json({ result: [{ handle: "alice", rating: +process.env.RATING, rank: "expert" }] });
      if (url.includes("user.rating")) return Response.json({ result: [] });
      if (url.includes("user.status")) return Response.json({ result: JSON.parse(process.env.SUBS) });
      return new Response("LINK,NAME,SOLVE\\nhttps://cses.fi/problemset/task/1,One,Yes");
    };
    await import("./scripts/fetch-cp-data.mjs");`;
  const refresh = async (rating, subs) => {
    execFileSync(process.execPath, ["--input-type=module", "-e", fixture], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: { ...process.env, CF_HANDLE: "alice", LEETCODE_HANDLE: "", ATCODER_HANDLE: "", OUT, RATING: rating, SUBS: JSON.stringify(subs) },
    });
    return JSON.parse(await readFile(OUT, "utf8"));
  };
  const before = await refresh(1600, [cf(1, "A"), cf(2, "C")]);
  assert.equal(before.codeforces.solved, 2);
  const hacked = await refresh(1650, [cf(1, "A"), cf(2, "C", "CHALLENGED", "CHALLENGES")]);
  assert.equal(hacked.errors, undefined);
  assert.deepEqual([hacked.codeforces.solved, hacked.codeforces.rating, hacked.totalSolved], [1, 1650, 2]);
  // A reply that just lacks a problem is still not trusted.
  const partial = await refresh(1700, [cf(3, "A")]);
  assert.match(partial.errors.codeforces, /Incomplete/);
  assert.equal(partial.codeforces.rating, 1650);
});

test("the live check accepts a hacked solution too", async t => {
  t.mock.method(globalThis, "setTimeout", fn => fn());
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("user.info")) return Response.json({ result: [{ handle: "alice", rating: 1650, rank: "expert" }] });
    if (url.includes("user.rating")) return Response.json({ result: [] });
    if (url.includes("user.status")) return Response.json({ result: [cf(1, "A"), cf(2, "C", "WRONG_ANSWER")] });
    throw new Error("offline");
  });
  const published = { updatedAt: "x", timezone: "UTC", codeforces: { handle: "alice", solved: 2, rating: 1600 }, leetcode: { solved: 0 } };
  const cache = { sheetId: "s", dates: {}, ratings: { codeforces: snapshot([{ key: "cf:1A", rating: 1500 }, { key: "cf:2C", rating: 1500 }]) } };
  const { data } = await refreshLive(published, cache, { spreadsheet: { id: "s", cses: "CSES", usacoGuide: [] } });
  assert.equal(data.errors.codeforces, undefined);
  assert.deepEqual([data.codeforces.solved, data.codeforces.rating], [1, 1650]);
});

test("the spreadsheet comparison goes on after a hacked solution", () => {
  const known = snapshot([{ key: "cf:1A", rating: null }, { key: "cf:2C", rating: null }]);
  const codeforces = Object.assign(new Map([["cf:1A", 1]]), { rejected: new Set(["cf:2C"]) });
  const tabs = [{ name: "CSES", rows: [{ NAME: "C", LINK: "https://codeforces.com/contest/2/problem/C", SOLVE: "Yes" }] }];
  const result = reconcile({
    tabs, feeds: { codeforces, atcoder: new Error("offline") }, handles: { codeforces: "alice", atcoder: "bob" }, now: 0,
    site: { codeforces: { handle: "alice", solved: 2 } }, cache: { ratings: { codeforces: known } },
  });
  assert.deepEqual(result.warnings, ["atcoder: offline"]);
  assert.equal(result.waiting.length, 1);
});
