// SDU Score — small charts in plain HTML/CSS (no chart library), used by the team "Аналитика" tab.
// Rules: one hue per chart (var(--accent)); win/draw/loss colours always come with their letter and count,
// because green and red look alike to colour-blind readers; exact numbers are in the labels and tooltips.
// Uses the helpers of app.js (html, esc, fmtDay), loaded before any page opens.

/** 3.75 -> "3,75", 71.7 -> "71,7"; null -> "—". */
const fmtDecimal = (v, digits) => (v == null ? "—" : v.toFixed(digits).replace(".", ","));

const RESULT_LETTER = { W: "В", D: "Н", L: "П" };
const RESULT_NAME = { W: "Победы", D: "Ничьи", L: "Поражения" };

/** Wins / draws / losses as one segmented bar with the letter and count in each segment, plus a legend. */
function resultSplit(wins, draws, losses) {
  const total = wins + draws + losses;
  if (!total) return "";
  const parts = [["W", wins], ["D", draws], ["L", losses]].filter(([, n]) => n > 0);
  const segments = parts.map(([r, n]) => {
    const share = Math.round((n / total) * 1000) / 10;
    const label = `${RESULT_NAME[r]}: ${n} (${String(share).replace(".", ",")}%)`;
    return `<span class="seg ${r}" style="flex-grow:${n}" title="${label}">${share >= 8 ? `${RESULT_LETTER[r]} ${n}` : ""}</span>`;
  }).join("");
  const legend = [["W", wins], ["D", draws], ["L", losses]]
    .map(([r, n]) => `<span><i class="${r}">${RESULT_LETTER[r]}</i>${RESULT_NAME[r]} — ${n}</span>`).join("");
  return `<div class="seg-bar" role="img" aria-label="Победы ${wins}, ничьи ${draws}, поражения ${losses}">${segments}</div>
    <div class="seg-legend form">${legend}</div>`;
}

/** The last results as letter chips, oldest first; each chip opens its match. */
function formChips(results) {
  return `<div class="form form-lg">${results.map((r) => {
    const title = `${fmtDay(r.kickoff)} · ${r.home ? "дома" : "в гостях"} · ${r.opponent_name} · ${r.scored}:${r.conceded}`;
    return html`<a class="${r.result}" href="#/match/${r.match_id}" title="${esc(title)}" aria-label="${esc(title)}">${RESULT_LETTER[r.result]}</a>`;
  }).join("")}</div>`;
}

/** Ranked horizontal bars (one hue). `rows` are player rows; `key` is the number shown. */
function rankBars(rows, key) {
  const max = Math.max(...rows.map((r) => r[key]), 1);
  return `<div class="rank-bars">${rows.map((r) => html`<div class="rank-row" title="${esc(r.player_name)}: ${r[key]}">
      <a href="#/player/${r.player_id}">${esc(r.player_name)}</a>
      <span class="rank-bar"><span style="width:${Math.max(2, Math.round((r[key] / max) * 100))}%"></span></span>
      <b>${r[key]}</b></div>`).join("")}</div>`;
}

/** A single thin bar for a percentage inside a table cell. */
const percentBar = (value) => (value == null ? "—"
  : `<span class="pct"><span class="rank-bar"><span style="width:${Math.max(2, Math.round(value))}%"></span></span>${fmtDecimal(value, 0)}%</span>`);
