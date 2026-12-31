import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { MIN_RATED, showsRating } from "../assets/js/cp-activity.mjs";
import { PAGES, stamp } from "../scripts/page-meta.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const { site } = JSON.parse(read("config.json"));
const meta = (html, name) =>
  html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)">`))?.[1];

test("every page has a title, a description and a link preview", () => {
  const titles = new Set(), images = new Set();
  assert.deepEqual(PAGES.map(page => page.file).sort(), readdirSync(new URL("..", import.meta.url)).filter(f => f.endsWith(".html")).sort());
  for (const { file, path, image } of PAGES) {
    const html = read(file);
    const title = html.match(/<title>(.*)<\/title>/)[1];
    assert.ok(title.includes("Thinh Truong Nguyen"));
    assert.equal(meta(html, "og:title"), title);
    assert.ok(meta(html, "description").length >= 60, file);
    assert.equal(meta(html, "og:description"), meta(html, "description"));
    assert.equal(meta(html, "og:url"), `${site}/${path}`);
    assert.equal(meta(html, "og:image"), `${site}/${image}`);
    assert.ok(meta(html, "og:image:alt"));
    assert.equal(meta(html, "twitter:card"), "summary_large_image");
    titles.add(title);
    images.add(image);
    // The size that Slack, LinkedIn, iMessage and X expect: 1200 x 630
    const png = readFileSync(new URL(`../${image}`, import.meta.url));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
    assert.ok(png.length < 300_000);
  }
  assert.equal(titles.size, PAGES.length);
  assert.equal(images.size, PAGES.length);
});

test("the site address is in config.json only", () => {
  assert.match(site, /^https:\/\/[^ ]+[^/]$/);
  for (const page of PAGES) {
    const html = read(page.file);
    // The pages are up to date, so running the script again changes nothing.
    assert.equal(stamp(html, page, site), html);
    const moved = stamp(html, page, "https://example.org");
    assert.ok(!moved.includes(site) && moved.includes(`content="https://example.org/${page.image}"`));
    // Nothing outside the preview block changes, and there is only one block.
    assert.equal(moved.replaceAll("https://example.org", site), html);
    assert.equal(moved.match(/property="og:image"/g).length, 1);
    assert.equal(stamp(moved, page, site), html);
  }
  const files = execFileSync("git", ["grep", "-I", "-l", "-F", site.replace("https://", "")], { encoding: "utf8" });
  assert.deepEqual(files.trim().split("\n").sort(), ["config.json", ...PAGES.map(page => page.file)].sort());
});

test("the site address cannot break a page", () => {
  const html = read("index.html");
  for (const bad of ["http://example.org", "https://example.org/", "example.org", 'https://a"b', "https://a b", "", undefined]) {
    assert.throws(() => stamp(html, PAGES[0], bad), /site/);
  }
});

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
