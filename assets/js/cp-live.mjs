import { dayIn } from "./cp-activity.mjs";
import { buildSheet, sheetProblem, snapshot, summarize } from "../../scripts/cp-model.mjs";
import { fetchAtCoder, fetchCodeforces } from "../../scripts/cp-platforms.mjs";
import { loadTabs, sameHandle, validateHistory } from "../../scripts/cp-sources.mjs";

// Match the IDs in cp-state.json using the browser's asynchronous Web Crypto API.
async function problemIds(keys) {
  const encoder = new TextEncoder();
  const ids = new Map();
  await Promise.all([...keys].map(async key => {
    const hash = await crypto.subtle.digest("SHA-256", encoder.encode(key));
    const bytes = new Uint8Array(hash, 0, 16);
    ids.set(key, Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(""));
  }));
  return key => ids.get(key);
}

async function updatePlatform(name, fetchPlatform, data, ratings) {
  try {
    const { _rated, _rejected = [], _warning, ...platform } = await fetchPlatform();
    if (!sameHandle(platform.handle, data[name].handle)) throw new Error("Unexpected account");
    const idOf = await problemIds(new Set([..._rated.map(problem => problem.key), ..._rejected]));
    const next = snapshot(_rated, ratings[name], idOf);
    const dropped = validateHistory(next, ratings[name], _rejected.map(idOf));
    if (platform.solved < data[name].solved - dropped) throw new Error("Incomplete submission history");
    ratings[name] = next;
    data[name] = platform;
    if (_warning) data.errors[name] = _warning;
    else delete data.errors[name];
  } catch (error) {
    data.errors[name] = error.message;
  }
}

async function updateSheet(tabs, data, state) {
  const keys = new Set();
  for (const { name, rows } of tabs) {
    for (const row of rows) {
      if (!row.NAME) continue;
      const { key, fallback } = sheetProblem(name, row);
      if (key) keys.add(key);
      if (fallback) keys.add(fallback);
    }
  }
  const idOf = await problemIds(keys);
  const today = dayIn(data.timezone);
  const { _rated, _dates, _estimates, ...sheet } = buildSheet(tabs, state.dates, today, state.ratings, idOf);
  state.ratings.sheet = snapshot(_rated, undefined, idOf);
  state.dates = _dates;
  state.estimates = _estimates;
  data.sheet = sheet;
  delete data.errors.sheet;
}

// Keep the last good result for each source between checks. Published dates
// take precedence over dates inferred while the tab was open.
export async function refreshLive(published, cache, config, previous) {
  const sameSnapshot = previous?.data.updatedAt === published.updatedAt;
  const data = structuredClone(sameSnapshot ? previous.data : published);
  const state = structuredClone(sameSnapshot ? previous.state : cache);
  if (state.sheetId !== config.spreadsheet.id) throw new Error("Spreadsheet changed");
  if (!sameSnapshot && previous?.state.sheetId === state.sheetId) {
    state.dates = { ...previous.state.dates, ...state.dates };
  }
  data.errors ??= {};
  const jobs = [];
  if (data.codeforces) {
    const handle = data.codeforces.handle;
    const previousHandle = config.codeforcesAliases?.[handle];
    jobs.push(updatePlatform("codeforces", () => fetchCodeforces(handle, data.timezone, previousHandle), data, state.ratings));
  }
  if (data.atcoder) {
    jobs.push(updatePlatform("atcoder", () => fetchAtCoder(data.atcoder.handle, data.timezone, data.atcoder), data, state.ratings));
  }
  const sheet = loadTabs(config.spreadsheet).catch(error => {
    data.errors.sheet = error.message;
    return null;
  });
  await Promise.all(jobs);
  const tabs = await sheet;
  if (tabs) await updateSheet(tabs, data, state);
  Object.assign(data, summarize(data, state, published));
  return { data, state };
}
