// SDU Score — the "Сетка" tab of a tournament: the knockout bracket from GET /tournaments/{id}/bracket.
// The server decides every winner from the records (score, penalties, or the round a team played next);
// this file only draws it. It uses the helpers of app.js (html, esc, card, empty, teamBadge, fmtShort, …),
// which are loaded by the time the tab is opened.

/** Knockout rounds that make a bracket worth showing (a tournament with only a final has no "Сетка" tab). */
const BRACKET_STAGES = ["Round of 16", "Quarter-final", "Semi-final"];
const hasBracket = (t) => t.stages.some((s) => BRACKET_STAGES.includes(s));

/** One match of a tie, as a link: the date and the score in the order of the two teams shown above it. */
function bracketMatchLink(m, tie) {
  const topIsHome = m.home_team_id === tie.teams[0].id;
  const [a, b] = topIsHome ? [m.home_score, m.away_score] : [m.away_score, m.home_score];
  const score = m.status === "finished" ? `${a}:${b}`
    : m.status === "live" ? `<span class="pill live">LIVE</span> ${a}:${b}`
    : m.status === "cancelled" ? "отменён" : "–:–";
  const name = (id) => tie.teams.find((team) => team.id === id)?.name || "";
  const time = kickoffTime(m);  // empty for imported matches: only their date is known
  const title = `${name(m.home_team_id)} — ${name(m.away_team_id)}, ${fmtDay(m.kickoff)}${time ? `, ${time}` : ""}`;
  return html`<a href="#/match/${m.id}" title="${esc(title)}">${esc(fmtShort(m.kickoff))} · ${score}</a>`;
}

function bracketTie(tie) {
  const decided = tie.winner_team_id != null;
  const unknown = tie.status === "finished" && !decided;
  const rows = tie.teams.map((team) => {
    const cls = decided ? (team.winner ? "win" : "lose") : "";
    const pens = team.penalties != null ? ` <small title="Серия пенальти">(${team.penalties})</small>` : "";
    return html`<div class="b-team ${cls}">
      <a href="#/team/${team.id}" class="team-cell">${teamBadge(team.name, "sm")}<span>${esc(team.name)}</span></a>
      <b>${team.score ?? ""}${pens}</b></div>`;
  }).join("");
  const flags = [
    tie.record_incomplete ? '<span class="b-flag" title="Счёт записан не полностью: дальше прошла другая команда">* счёт неполный</span>' : "",
    unknown ? '<span class="b-flag" title="Ничья без серии пенальти, и команды больше не играли">? победитель не записан</span>' : "",
  ].join("");
  const foot = tie.matches.length ? tie.matches.map((m) => bracketMatchLink(m, tie)).join("")
    : '<span>Матч не записан</span>';
  return html`<div class="b-tie ${tie.status === "not_recorded" ? "missing" : ""}">${rows}
    <div class="b-foot">${foot}${flags}</div></div>`;
}

/** Ties next to each other that feed the same tie of the next round are drawn as one pair with a connector. */
function bracketGroups(ties) {
  const groups = [];
  for (const tie of ties) {
    const last = groups.at(-1);
    if (last && tie.feeds != null && last.length === 1 && last[0].feeds === tie.feeds) last.push(tie);
    else groups.push([tie]);
  }
  return groups;
}

function bracketRound(round, previous) {
  const fed = new Set((previous?.ties || []).map((tie) => tie.feeds).filter((i) => i != null));
  const slots = round.ties.length ? bracketGroups(round.ties).map((group) => {
    const link = group.length === 2 ? "pair" : group[0].feeds != null ? "linked" : "";
    return html`<div class="b-group ${link}">${group.map((tie) => {
      const index = round.ties.indexOf(tie);
      return `<div class="b-cell ${fed.has(index) ? "fed" : ""}">${bracketTie(tie)}</div>`;
    }).join("")}</div>`;
  }).join("") : '<div class="b-group"><div class="b-cell"><div class="b-tie missing"><div class="b-foot"><span>Матчи не записаны</span></div></div></div></div>';
  return html`<div class="b-round"><h3>${esc(round.name)}</h3><div class="b-slots">${slots}</div></div>`;
}

/** The "Сетка" tab: the rounds side by side (stacked on phones), the 3rd-place match and the notes. */
async function bracketTab(t) {
  const data = await api(`/tournaments/${t.id}/bracket`);
  const legend = "Счёт пары — сумма её матчей. Под парой — каждый матч: дата и счёт в том же порядке команд.";
  const notes = `<ul class="b-notes">${[legend, ...data.notes].map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
  if (!data.rounds.length) return card("Сетка плей-офф", empty(data.notes[0] || "В этом турнире нет матчей на вылет"));
  const final = data.rounds.at(-1).ties[0];
  const champion = final?.teams.find((team) => team.winner);
  const rounds = data.rounds.map((round, i) => bracketRound(round, data.rounds[i - 1])).join("");
  const third = data.third_place ? html`<div class="b-third"><h3>Матч за 3 место</h3>${bracketTie(data.third_place)}</div>` : "";
  const winnerLine = champion ? html`<div class="b-champion"><span aria-hidden="true">🏆</span>
    Победитель: ${teamLink(champion.id, champion.name)}</div>` : "";
  return card("Сетка плей-офф", html`<div class="bracket">${rounds}</div>${winnerLine}${third}${notes}`);
}
