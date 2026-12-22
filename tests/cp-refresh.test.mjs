import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("the refresh script persists solve dates and updates during an AtCoder outage", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cp-refresh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const OUT = join(dir, "cp.json");
  const fixture = `
    // Skip the retry delay in this isolated process.
    globalThis.setTimeout = (fn) => fn();
    globalThis.fetch = async (url) => {
      if (url.startsWith("https://atcoder.jp/")) {
        if (process.env.OFFLINE) throw new Error("offline");
        return Response.json([]);
      }
      if (url.includes("user/submissions")) {
        if (process.env.PARTIAL) return Response.json([]);
        return Response.json([{ result: "AC", user_id: "test", problem_id: "abc123_a", epoch_second: 1710000000 }]);
      }
      if (url.includes("problem-models")) return Response.json({ abc123_a: { difficulty: 800 } });
      if (!url.startsWith("https://docs.google.com/")) throw new Error("unexpected URL");
      const solved = process.env.OFFLINE ? "Yes" : "";
      return new Response('LINK,NAME,SOLVE,Rating (CF estimate)\\nhttps://cses.fi/problemset/task/1,New,' + solved + ',"1,600"');
    };
    await import("./scripts/fetch-cp-data.mjs");
  `;
  async function refresh(offline, handle = "test", partial = "") {
    execFileSync(process.execPath, ["--input-type=module", "-e", fixture], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: { ...process.env, CF_HANDLE: "", LEETCODE_HANDLE: "", ATCODER_HANDLE: handle, OUT, OFFLINE: offline, PARTIAL: partial },
    });
    return JSON.parse(await readFile(OUT, "utf8"));
  }
  const before = await refresh("");
  assert.equal(before.totalSolved, 1);
  assert.equal(before.errors, undefined);
  const after = await refresh("yes");
  assert.equal(after.errors.atcoder, "offline");
  assert.deepEqual(after.atcoder, before.atcoder);
  assert.equal(after.totalSolved, 2);
  assert.deepEqual(after.ratingDistribution.buckets, { ...before.ratingDistribution.buckets, 1600: { sheet: 1 } });
  assert.deepEqual(Object.values(after.sheet.daily), [1]);
  const again = await refresh("yes");
  assert.deepEqual(again, after, "unchanged polls retain the last change timestamp");
  const recovered = await refresh("");
  assert.equal(recovered.totalSolved, 1);
  assert.equal(recovered.errors, undefined);
  assert.deepEqual(recovered.sheet.daily, {});
  const incomplete = await refresh("", "test", "yes");
  assert.match(incomplete.errors.atcoder, /Incomplete/);
  assert.deepEqual(incomplete.atcoder, before.atcoder);
  const switched = await refresh("yes", "different");
  assert.equal(switched.atcoder, null);
  assert.equal(switched.totalSolved, 1);
  assert.deepEqual(switched.ratingDistribution.buckets, { 1600: { sheet: 1 } });
});
