import { createHash } from "node:crypto";
import * as model from "./cp-model.mjs";

export { judgeProblem, parseCSV, summarize } from "./cp-model.mjs";

// The published cache only needs a stable ID, never the raw URL or row text.
const idOf = (key) => createHash("sha256").update(key).digest("hex").slice(0, 32);

export function buildSheet(tabs, previousDates, today, ratings = {}) {
  return model.buildSheet(tabs, previousDates, today, ratings, idOf);
}

export function snapshot(problems, previous) {
  return model.snapshot(problems, previous, idOf);
}
