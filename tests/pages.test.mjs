import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { MIN_RATED, showsRating } from "../assets/js/cp-activity.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("a rating needs five rated contests", () => {
  const platform = count => ({ rating: 3, contests: Array(count).fill({ rating: 3 }) });
  assert.equal(MIN_RATED, 5);
  assert.deepEqual([0, 1, 4, 5, 27].map(count => showsRating(platform(count))), [false, false, false, true, true]);
  assert.equal(showsRating(undefined), false);
  assert.equal(showsRating({ rating: 3 }), false);
});

test("PDF.js never compiles code from a document", () => {
  // CVE-2024-4367 affects the vendored version unless this is off.
  const calls = read("assets/js/research.js").match(/getDocument\(.*/g);
  assert.deepEqual(calls.length, 1);
  assert.match(calls[0], /getDocument\(\{ url, isEvalSupported: false \}\)/);
});

test("every figure that a page names exists, and every figure is used", () => {
  const folder = "assets/research/conformal-shift";
  const used = JSON.stringify([JSON.parse(read("content/research.json")), JSON.parse(read("content/projects.json"))]);
  for (const [, path] of used.matchAll(/"(assets\/[^"]+)"/g)) {
    assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path);
  }
  for (const file of readdirSync(new URL(`../${folder}`, import.meta.url))) {
    assert.ok(used.includes(`${folder}/${file}`), file);
  }
});
