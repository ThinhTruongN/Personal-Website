// Writes the link preview of every page: what Slack, LinkedIn, iMessage and X show for a
// link. The address of the site comes from "site" in config.json. Title and description
// come from the page itself. Run it after changing any of them:
//   node scripts/page-meta.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const preview = name => `assets/img/previews/${name}.png`;
export const PAGES = [
  { file: "index.html", path: "", image: preview("home"), alt: "Thinh Truong Nguyen: research, projects and competitive programming" },
  { file: "research.html", path: "research.html", image: preview("research"), alt: "Research by Thinh Truong Nguyen" },
  { file: "projects.html", path: "projects.html", image: preview("projects"), alt: "Projects by Thinh Truong Nguyen" },
  { file: "competitive-programming.html", path: "competitive-programming.html", image: preview("competitive-programming"), alt: "Competitive programming by Thinh Truong Nguyen" },
];

const START = "  <!-- Link preview, written by scripts/page-meta.mjs -->\n";
const END = "  <!-- End of link preview -->\n";

export function stamp(html, { path, image, alt }, site) {
  if (!/^https:\/\/[\w.-]+(\/[\w.~-]+)*$/.test(site ?? "")) {
    throw new Error('"site" in config.json must look like https://example.org, without a slash at the end');
  }
  // Both are already escaped for HTML.
  const title = html.match(/<title>(.*)<\/title>/)[1];
  const description = html.match(/  <meta name="description" content="([^"]*)">\n/);
  const block = START + [
    ["property", "og:type", "website"],
    ["property", "og:site_name", "Thinh Truong Nguyen"],
    ["property", "og:title", title],
    ["property", "og:description", description[1]],
    ["property", "og:url", `${site}/${path}`],
    ["property", "og:image", `${site}/${image}`],
    ["property", "og:image:width", "1200"],
    ["property", "og:image:height", "630"],
    ["property", "og:image:alt", alt],
    ["name", "twitter:card", "summary_large_image"],
  ].map(([kind, name, content]) => `  <meta ${kind}="${name}" content="${content}">\n`).join("") + END;
  const start = html.indexOf(START), end = html.indexOf(END);
  const clean = start < 0 ? html : html.slice(0, start) + html.slice(end + END.length);
  return clean.replace(description[0], () => description[0] + block);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../", import.meta.url);
  const { site } = JSON.parse(readFileSync(new URL("config.json", root), "utf8"));
  for (const page of PAGES) {
    const url = new URL(page.file, root);
    writeFileSync(url, stamp(readFileSync(url, "utf8"), page, site));
  }
  console.log(`Wrote the link previews for ${site}`);
}
