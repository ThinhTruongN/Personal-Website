import { parseCSV } from "./cp-model.mjs";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = "personal-website-cp-stats (github actions)";
const browser = typeof window !== "undefined";
const headers = browser ? {} : { "User-Agent": UA };

export async function getJSON(url, init = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(30000),
        ...init,
        cache: "no-store",
        headers: { ...headers, ...(init.headers || {}) },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      if (browser || attempt >= 3) throw err;
      await sleep(2000 * attempt);
    }
  }
}

export async function getText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000), cache: "no-store", headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

export const sameHandle = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

export function validateHistory(next, previous = {}, rejected = []) {
  // Comparing IDs catches incomplete responses even when new solves mask a loss.
  // A solution that was hacked or failed the final tests may leave the history.
  const failed = new Set(rejected);
  const gone = Object.keys(previous).filter(id => !Object.hasOwn(next, id));
  const missing = gone.filter(id => !failed.has(id));
  if (missing.length) throw new Error(`Incomplete history. Missing ${missing.length} previously accepted problems`);
  return gone.length;
}

// Problems whose submissions are all judged, and none of them is accepted.
function rejectedProblems(tried, pending, accepted) {
  return new Set([...tried].filter(key => !pending.has(key) && !accepted.has(key)));
}

export async function fetchCFSubmissions(handle, previousHandle = handle) {
  const subs = (await getJSON(`https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}`)).result;

  const firstAC = new Map(); // key -> {t, rating, tags}
  const tried = new Set(), pending = new Set();
  for (const s of subs) {
    // After a rename, older submissions can still list the previous handle.
    const matches = s.author?.members?.some(m => sameHandle(m.handle, handle) || sameHandle(m.handle, previousHandle));
    if (!matches || !Number.isFinite(s.creationTimeSeconds)) {
      throw new Error("Unexpected Codeforces submission");
    }
    const p = s.problem;
    if (!(p.contestId ?? p.problemsetName) || !p.index) {
      if (s.verdict !== "OK") continue;
      throw new Error("Missing Codeforces problem ID");
    }
    const key = `cf:${p.contestId ?? p.problemsetName}${p.index}`;
    tried.add(key);
    // During a contest, OK only means that the pretests passed.
    const final = s.verdict && s.verdict !== "TESTING" && !(s.verdict === "OK" && s.testset === "PRETESTS");
    if (!final) pending.add(key);
    if (!final || s.verdict !== "OK") continue;
    const prev = firstAC.get(key);
    if (!prev || s.creationTimeSeconds < prev.t) {
      firstAC.set(key, { t: s.creationTimeSeconds, rating: p.rating ?? null, tags: p.tags || [] });
    }
  }

  firstAC.rejected = rejectedProblems(tried, pending, firstAC);
  return firstAC;
}

export async function fetchACSubmissions(handle) {
  // Submissions via the community AtCoder Problems API (kenkoooo), 500 per page.
  const kapi = "https://kenkoooo.com/atcoder/atcoder-api/v3";
  const firstAC = new Map();
  const tried = new Set(), pending = new Set();
  let from = 0;
  for (;;) {
    const batch = await getJSON(`${kapi}/user/submissions?user=${encodeURIComponent(handle)}&from_second=${from}`);
    if (!Array.isArray(batch)) throw new Error("Invalid AtCoder response");
    for (const s of batch) {
      if (!sameHandle(s.user_id, handle) || !Number.isInteger(s.epoch_second) || !s.problem_id || !s.result) {
        throw new Error("Unexpected AtCoder submission");
      }
      const key = `ac:${s.problem_id}`;
      tried.add(key);
      if (s.result === "WJ" || s.result === "WR") pending.add(key); // Still in the queue
      if (s.result !== "AC") continue;
      const prev = firstAC.get(key);
      if (!prev || s.epoch_second < prev) firstAC.set(key, s.epoch_second);
    }
    if (batch.length < 500) break;
    // Include the boundary second again so ties aren't skipped. firstAC deduplicates.
    const next = Math.max(...batch.map((s) => s.epoch_second));
    if (next <= from) throw new Error("AtCoder pagination stalled");
    from = next;
    await sleep(1100);
  }

  firstAC.rejected = rejectedProblems(tried, pending, firstAC);
  return firstAC;
}

async function fetchSheetTab(id, tab) {
  const url = `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`;
  const rows = parseCSV(await getText(url));
  if (Object.keys(rows[0] || {}).slice(0, 3).join(",") !== "LINK,NAME,SOLVE" || !rows.some(r => r.NAME)) throw new Error(`Invalid sheet tab ${tab}`);
  return { name: tab, rows };
}

export async function loadTabs({ id, cses, usacoGuide }) {
  const tabs = [];
  for (const tab of [cses, ...usacoGuide]) tabs.push(await fetchSheetTab(id, tab));
  return tabs;
}
