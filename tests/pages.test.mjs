import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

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
