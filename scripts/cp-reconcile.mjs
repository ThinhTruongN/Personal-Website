import { judgeProblem, snapshot } from "./cp-stats.mjs";
import { sameHandle, validateHistory } from "./cp-sources.mjs";

const day = 24 * 60 * 60 * 1000;

// Only fresh, account-matched submission feeds may change the spreadsheet.
// Check against both the website snapshot and the last successful local check.
export function reconcile({ tabs, feeds, handles, site, cache, previous = {}, now }) {
  const changes = [], waiting = [], warnings = [];
  const state = {};
  for (const source of ["codeforces", "atcoder", "leetcode"]) {
    if (source === "leetcode" && !feeds.leetcode) continue;
    const handle = handles[source];
    const prior = sameHandle(previous[source]?.handle, handle) ? previous[source] : {};
    state[source] = { handle, accepted: prior.accepted, pending: {} };
    const feed = feeds[source];
    try {
      if (feed instanceof Error) throw feed;
      if (!feed?.size) throw new Error("Empty acceptance history");
      const accepted = snapshot([...feed.keys()].map(key => ({ key, rating: null })));
      const rejected = Object.keys(snapshot([...feed.rejected ?? []].map(key => ({ key }))));
      validateHistory(accepted, prior.accepted, rejected);
      // The list of LeetCode solves can lag behind the profile, and it only adds marks.
      if (source !== "leetcode" && sameHandle(site[source]?.handle, handle)) {
        const dropped = validateHistory(accepted, cache.ratings[source], rejected);
        if (feed.size < site[source].solved - dropped) throw new Error("Submission count dropped");
      }
      state[source].accepted = accepted;
    } catch (error) {
      warnings.push(`${source}: ${error.message}`);
      continue;
    }
    for (const { name: tab, rows } of tabs) {
      for (const [i, row] of rows.entries()) {
        const judge = judgeProblem(row.LINK);
        if (judge?.source !== source || !row.NAME) continue;
        if (!judge.key) {
          warnings.push(`Unrecognized ${source} link on ${tab} row ${i + 2}`);
          continue;
        }
        const from = row.SOLVE || "";
        const solved = feed.has(judge.key);
        if (source === "leetcode" && !solved) continue;
        if (solved ? !/^(no|n)?$/i.test(from) : !/^y(es)?$/i.test(from)) continue;
        const change = { tab, row: i + 2, link: row.LINK, from, to: solved ? "Yes" : "" };
        if (!solved) {
          if (!judge.canClear) {
            warnings.push(`Cannot verify nonpublic problem on ${tab} row ${i + 2}`);
            continue;
          }
          const id = JSON.stringify([tab, i, judge.key, from]);
          const since = prior.pending?.[id] ?? now;
          state[source].pending[id] = since;
          if (now - since < day) {
            waiting.push(change);
            continue;
          }
        }
        changes.push(change);
      }
    }
  }
  return { state, changes, waiting, warnings };
}

// Build a values-only batch from fresh Sheets CellData. The public CSV can
// lag behind edits or omit rows, so a CSV row number alone never authorizes a write.
export function makeBatch(plan, spreadsheet, now) {
  if (plan.id !== spreadsheet.spreadsheetId || now < plan.now || now - plan.now > 10 * 60 * 1000) {
    throw new Error("Wrong spreadsheet or stale plan. Run the comparison again.");
  }
  const requests = [];
  for (const { tab, row, link, from, to } of plan.changes) {
    const sheet = spreadsheet.sheets.find(s => s.properties.title === tab);
    const cells = n => sheet?.data.find(d => !d.startColumn && (d.startRow || 0) === n - 1)?.rowData?.[0]?.values || [];
    const header = cells(1);
    const [url, name, status = {}] = cells(row);
    const rule = status.dataValidation?.condition;
    const value = status.userEnteredValue;
    const allowed = !rule || (rule.type === "ONE_OF_LIST" && (!to || rule.values.some(v => v.userEnteredValue === to)));
    const expected = to === "Yes" ? /^(no|n)?$/i.test(from) : to === "" && /^y(es)?$/i.test(from);
    const judge = judgeProblem(link);
    if (header.slice(0, 3).map(c => c.formattedValue).join(",") !== "LINK,NAME,SOLVE" ||
        !Number.isInteger(row) || row < 2 || !name?.formattedValue || url?.userEnteredValue?.stringValue !== link ||
        (url.hyperlink && url.hyperlink !== link) || !judge?.key || !["atcoder", "codeforces", "leetcode"].includes(judge.source) ||
        (!to && !judge.canClear) || !allowed || !expected || (value && value.stringValue !== from) ||
        (status.formattedValue || "") !== from || (status.effectiveValue && !value)) {
      throw new Error(`Sheet changed or cannot verify ${tab} C${row}. Rerun comparison before writing.`);
    }
    requests.push({ updateCells: {
      start: { sheetId: sheet.properties.sheetId, rowIndex: row - 1, columnIndex: 2 },
      rows: [{ values: [to ? { userEnteredValue: { stringValue: to } } : {}] }],
      fields: "userEnteredValue",
    } });
  }
  return { spreadsheet_id: plan.id, requests };
}
