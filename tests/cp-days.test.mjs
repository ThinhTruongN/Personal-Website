import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildActivity, dayIn, streaks } from "../assets/js/cp-activity.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const { timezone } = JSON.parse(read("config.json"));

test("evening solves count for the local day, so they do not break a streak", () => {
  const solves = ["2026-12-28T22:00-08:00", "2026-12-29T22:00-08:00", "2026-12-30T22:00-08:00", "2026-12-31T12:00-08:00"];
  const daily = {};
  for (const time of solves) {
    const day = dayIn(timezone, new Date(time));
    daily[day] = (daily[day] || 0) + 1;
  }
  assert.deepEqual(Object.keys(daily), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]);
  const today = dayIn(timezone, new Date("2026-12-31T13:00-08:00"));
  assert.equal(streaks(buildActivity({ codeforces: { daily } }), today).current, 4);
});

test("days stay right across the year and both clock changes", () => {
  for (const [time, day] of [
    ["2026-12-31T23:59:59-08:00", "2026-12-31"], ["2027-01-01T00:00:00-08:00", "2027-01-01"],
    ["2027-03-14T01:59:59-08:00", "2027-03-14"], ["2027-03-14T03:00:00-07:00", "2027-03-14"],
    ["2027-03-14T23:30:00-07:00", "2027-03-14"], ["2027-11-07T23:30:00-08:00", "2027-11-07"],
  ]) assert.equal(dayIn(timezone, new Date(time)), day);
});

test("a LeetCode day that is still tomorrow here changes neither streak nor year", () => {
  const days = buildActivity({ codeforces: { daily: { "2026-12-30": 1, "2026-12-31": 1 } }, leetcode: { daily: { "2027-01-01": 3 } } });
  const { current, activeYear } = streaks(days, "2026-12-31");
  assert.deepEqual([current, activeYear], [2, 2]);
});

test("the home page asks no other site for its line of statistics", async () => {
  const asked = [];
  const window = { site: {}, setInterval() {}, addEventListener() {} };
  const document = {
    hidden: false, readyState: "loading", documentElement: { dataset: {} },
    getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {},
  };
  const fetch = async url => { asked.push(url); return { ok: true, json: async () => ({ updatedAt: "x" }) }; };
  vm.runInNewContext(read("assets/js/common.js"), { window, document, fetch, matchMedia: () => ({ matches: false, addEventListener() {} }), localStorage: {}, console, Event: class {} });
  let shown = 0;
  window.site.watchStats(() => shown++, undefined, { live: false });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(shown, 1);
  assert.deepEqual(asked.map(url => url.split("?")[0]), ["config.json", "data/cp.json"]);
  assert.match(read("assets/js/home.js"), /live: false/);
});
