#!/usr/bin/env node
// Compare submissions locally. The scheduled task uses the authorized Sheets
// connector for CellData and applies the batch returned by --requests.
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { fetchCFSubmissions, fetchACSubmissions, getJSON, loadTabs, sameHandle } from "./cp-sources.mjs";
import { reconcile, makeBatch } from "./cp-reconcile.mjs";

const file = path => new URL("../" + path, import.meta.url);
const read = async path => JSON.parse(await readFile(file(path), "utf8"));
const { site: address, spreadsheet, handles, codeforcesAliases } = await read("config.json");

// LeetCode shows a visitor only the last 20 solves, so use the list on the website.
async function leetcodeSolves() {
  const { username, problems } = await getJSON(`${address}/data/leetcode-solved.json`);
  if (!sameHandle(username, handles.leetcode)) throw new Error("Unexpected LeetCode account");
  return new Map(problems.map(({ slug, t }) => [`lc:${slug}`, t]));
}

const local = ".cp-sync/check.json";
const check = await read(local).catch(error => {
  if (error.code !== "ENOENT") throw error;
  return {};
});
const sameSheet = check.id === spreadsheet.id;
if (process.argv[2] === "--requests") {
  if (!sameSheet || check.handles.codeforces !== handles.codeforces || check.handles.atcoder !== handles.atcoder) {
    throw new Error("Configuration changed. Rerun comparison.");
  }
  let input = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
  console.log(JSON.stringify(makeBatch(check, JSON.parse(input), Date.now())));
} else {
  const [site, cache, tabs, cf, ac, lc] = await Promise.all([
    read("data/cp.json"), read("data/cp-state.json"), loadTabs(spreadsheet),
    fetchCFSubmissions(handles.codeforces, codeforcesAliases?.[handles.codeforces]).catch(error => error),
    fetchACSubmissions(handles.atcoder).catch(error => error),
    leetcodeSolves().catch(error => error),
  ]);
  const now = Date.now();
  const feeds = { codeforces: cf, atcoder: ac, leetcode: lc };
  const { state, changes, waiting, warnings } = reconcile({
    tabs, feeds, handles, site, cache, previous: sameSheet ? check.state : undefined, now,
  });
  const plan = { id: spreadsheet.id, handles, now, changes, waiting, warnings };
  await mkdir(file(".cp-sync"), { recursive: true });
  await writeFile(file(local + ".tmp"), JSON.stringify({ ...plan, state }), { mode: 0o600 });
  await rename(file(local + ".tmp"), file(local));
  console.log(JSON.stringify(plan));
}
