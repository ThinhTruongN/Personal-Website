import { sleep, getJSON, fetchCFSubmissions, fetchACSubmissions } from "./cp-sources.mjs";
import { dayIn } from "../assets/js/cp-activity.mjs";

function bump(map, key) {
  map[key] = (map[key] || 0) + 1;
}

// ---------------------------------------------------------------- Codeforces
export async function fetchCodeforces(handle, timezone, previousHandle) {
  const api = "https://codeforces.com/api";
  const [info] = (await getJSON(`${api}/user.info?handles=${encodeURIComponent(handle)}`)).result;
  await sleep(2100); // CF asks for at most one call per 2s
  const rating = (await getJSON(`${api}/user.rating?handle=${encodeURIComponent(handle)}`)).result;
  await sleep(2100);
  const firstAC = await fetchCFSubmissions(handle, previousHandle);
  const daily = {};
  const byRating = {};
  const tags = {};
  for (const { t, rating: r, tags: tg } of firstAC.values()) {
    bump(daily, dayIn(timezone, new Date(t * 1000)));
    bump(byRating, r ? String(r) : "unrated");
    for (const x of tg) bump(tags, x);
  }

  return {
    handle: info.handle,
    url: `https://codeforces.com/profile/${info.handle}`,
    rating: info.rating ?? null,
    maxRating: info.maxRating ?? null,
    rank: info.rank ?? "unrated",
    maxRank: info.maxRank ?? "unrated",
    contests: rating.map((c) => ({
      name: c.contestName,
      url: `https://codeforces.com/contest/${c.contestId}`,
      t: c.ratingUpdateTimeSeconds,
      rating: c.newRating,
      delta: c.newRating - c.oldRating,
      place: c.rank,
    })),
    solved: firstAC.size,
    solvedByRating: byRating,
    tags,
    daily,
    _rated: [...firstAC].map(([key, v]) => ({ key, rating: v.rating })),
    _rejected: [...firstAC.rejected],
  };
}

// ------------------------------------------------------------------- AtCoder
export async function fetchAtCoder(handle, timezone, previous) {
  // The browser can read AtCoder Problems, but AtCoder's contest history
  // is only available to the server-side refresh.
  const history = previous ? [] : await getJSON(`https://atcoder.jp/users/${encodeURIComponent(handle)}/history/json`);
  const rated = history.filter((c) => c.IsRated);
  const firstAC = await fetchACSubmissions(handle);

  const daily = {};
  for (const t of firstAC.values()) bump(daily, dayIn(timezone, new Date(t * 1000)));

  // Problem difficulties (AtCoder scale) from AtCoder Problems' model, converted
  // to a Codeforces-equivalent estimate.
  const needsModels = !previous || firstAC.size !== previous.solved;
  let models = {};
  if (needsModels) {
    await sleep(1100);
    try { models = await getJSON("https://kenkoooo.com/atcoder/resources/problem-models.json"); }
    catch { models = null; }
  }
  const _warning = models ? undefined : "Difficulty estimates unavailable";
  const _rated = [...firstAC.keys()].map((key) => ({ key, rating: atcoderToCF(models?.[key.slice(3)]?.difficulty) }));

  const _rejected = [...firstAC.rejected];

  if (previous) return { ...previous, solved: firstAC.size, daily, _rated, _rejected, _warning };

  const last = rated.at(-1);
  return {
    handle,
    url: `https://atcoder.jp/users/${handle}`,
    rating: last ? last.NewRating : null,
    maxRating: rated.length ? Math.max(...rated.map((c) => c.NewRating)) : null,
    contests: rated.map((c) => ({
      name: c.ContestNameEn || c.ContestName,
      url: `https://atcoder.jp/contests/${c.ContestScreenName.split(".")[0]}`,
      t: Math.floor(new Date(c.EndTime).getTime() / 1000),
      rating: c.NewRating,
      delta: c.NewRating - c.OldRating,
      performance: c.Performance,
      place: c.Place,
    })),
    solved: firstAC.size,
    daily,
    _rated, _rejected, _warning,
  };
}

// AtCoder difficulty -> Codeforces-equivalent rating (rough estimate).
// Low difficulties are first un-clipped the way AtCoder Problems displays them,
// then mapped linearly: CF ≈ 0.85 × AtCoder + 550 (AtCoder green 800 ≈ CF 1200,
// blue 1600 ≈ CF 1900, yellow 2000 ≈ CF 2250, orange 2400 ≈ CF 2600), since
// AtCoder's scale sits a few hundred points below Codeforces at the high end.
// Clamped to CF's 800–3500 range.
function atcoderToCF(d) {
  if (d == null) return null;
  if (d < 400) d = 400 / Math.exp((400 - d) / 400);
  return Math.min(3500, Math.max(800, Math.round((0.85 * d + 550) / 100) * 100));
}
