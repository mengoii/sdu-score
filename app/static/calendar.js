// SDU Score — the Matches section: tabs "Все матчи | Предстоящие | Календарь", the upcoming list and the month
// calendar. Only GET /matches is used (date_from / date_to are inclusive, Almaty time). A kick-off time is shown
// only when it is known: imported matches have just their date. Uses the helpers of app.js (api, cached, html,
// esc, card, matchesByDay, matchRow, kickoffTime, fmtDay, pad2, MATCH_FILTERS).

const MATCH_TABS = [["#/matches", "Все матчи"], ["#/matches/upcoming", "Предстоящие"], ["#/matches/calendar", "Календарь"]];
const MONTH_NAMES = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь",
  "ноябрь", "декабрь"];
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

const hashParams = () => new URLSearchParams(location.hash.split("?")[1] || "");
const monthKey = (year, month) => `${year}-${pad2(month + 1)}`;  // month is 0-11
const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** The section tabs; the tournament and team filters go along to the other tab. */
function matchesTabs(active) {
  const params = hashParams(), keep = new URLSearchParams();
  for (const key of ["tournament", "team"]) if (params.get(key)) keep.set(key, params.get(key));
  const suffix = keep.toString() ? `?${keep}` : "";
  return `<nav class="tabs" aria-label="Раздел матчей">${MATCH_TABS.map(([href, label]) => `<a href="${href}${suffix}"
    class="${href === active ? "active" : ""}"${href === active ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
}

/** Tournament and team selects (and status, when `withStatus`). `go({key: value})` changes the address. */
async function matchFilterSelects(values, withStatus = false) {
  const [tournaments, teams] = await Promise.all([cached("/tournaments"), cached("/teams")]);
  const option = (value, label, current) => `<option value="${value}"${String(value) === current ? " selected" : ""}>${esc(label)}</option>`;
  return html`<select id="mf-tournament" class="select" aria-label="Турнир"><option value="">Все турниры</option>
      ${tournaments.map((t) => option(t.id, `${t.name} ${t.season}`, values.tournament)).join("")}</select>
    <select id="mf-team" class="select" aria-label="Команда"><option value="">Все команды</option>
      ${[...teams].sort((x, y) => x.name.localeCompare(y.name)).map((t) => option(t.id, t.name, values.team)).join("")}</select>
    ${withStatus ? `<select id="mf-status" class="select" aria-label="Статус"><option value="">Все статусы</option>
      ${MATCH_FILTERS.slice(1).map(([v, l]) => option(v, l, values.status)).join("")}</select>` : ""}`;
}
function wireMatchFilters(go) {
  for (const [id, key] of [["mf-tournament", "tournament"], ["mf-team", "team"], ["mf-status", "status"]]) {
    view.querySelector(`#${id}`)?.addEventListener("change", (e) => go({ [key]: e.target.value }));
  }
}
/** /matches query parameters for the tournament / team / status filters. */
function matchApiFilters(values) {
  const q = new URLSearchParams();
  if (values.tournament) q.set("tournament_id", values.tournament);
  if (values.team) q.set("team_id", values.team);
  if (values.status) q.set("status", values.status);
  return q;
}

/** "Предстоящие": live and scheduled matches, soonest first. */
async function pageUpcoming() {
  const params = hashParams();
  const values = { tournament: params.get("tournament") || "", team: params.get("team") || "" };
  const ask = (status) => api(`/matches?${new URLSearchParams([...matchApiFilters(values), ["status", status], ["limit", "1000"]])}`);
  const [live, scheduled, selects] = await Promise.all([ask("live"), ask("scheduled"), matchFilterSelects(values)]);
  // Sorted together, so a day never appears twice (a scheduled match may be older than a live one).
  const list = [...live, ...scheduled].sort((x, y) => x.kickoff.localeCompare(y.kickoff) || x.id - y.id);
  const go = (changes) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...values, ...changes })) if (value) next.set(key, value);
    location.hash = "#/matches/upcoming" + (next.toString() ? `?${next}` : "");
  };
  view.innerHTML = matchesTabs("#/matches/upcoming") + card("Предстоящие матчи", html`
    <div class="filters">${selects}</div>
    ${list.length ? matchesByDay(list) : html`<div class="empty">Запланированных матчей нет.<br>
      Они появятся здесь, когда администратор добавит их в турнир.<br><br>
      <a href="#/matches?status=finished">Последние результаты →</a></div>`}`, `${list.length}`);
  wireMatchFilters(go);
}

/** One line in a calendar day: time (if known), teams and score. Text only: the day cell is one button. */
function calendarLine(m) {
  const time = kickoffTime(m);
  const score = m.status === "scheduled" ? "–:–" : m.status === "cancelled" ? "отм." : `${m.home_score}:${m.away_score}`;
  return html`<span class="cal-line ${m.status === "live" ? "live" : ""}">${time ? `${time} ` : ""}${esc(m.home_team_name)}
    <b>${score}</b> ${esc(m.away_team_name)}</span>`;
}

/** "Календарь": a month grid (Monday first) with the matches of each day; the chosen day's matches below it.
 *  Phones get the month as a list instead of the grid. */
async function pageCalendar() {
  const params = hashParams();
  const values = { tournament: params.get("tournament") || "", team: params.get("team") || "", status: params.get("status") || "" };
  const today = new Date();
  const asked = /^(\d{4})-(\d{2})$/.exec(params.get("month") || "");
  const valid = asked && +asked[2] >= 1 && +asked[2] <= 12;
  const year = valid ? +asked[1] : today.getFullYear(), month = valid ? +asked[2] - 1 : today.getMonth();
  const key = monthKey(year, month);
  const days = new Date(year, month + 1, 0).getDate();
  const go = (changes) => {
    const next = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...values, month: key, ...changes })) if (v) next.set(k, v);
    location.hash = `#/matches/calendar?${next}`;
  };
  const shift = (delta) => { const d = new Date(year, month + delta, 1); return monthKey(d.getFullYear(), d.getMonth()); };

  const query = matchApiFilters(values);
  query.set("date_from", `${key}-01T00:00:00`);
  query.set("date_to", `${key}-${pad2(days)}T23:59:59.999999`);
  query.set("limit", "1000");
  const [list, selects] = await Promise.all([api(`/matches?${query}`), matchFilterSelects(values, true)]);
  const byDay = new Map();
  for (const m of list) {
    const day = m.kickoff.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(m);
  }

  // The day shown under the grid: the one in the address, else today, else the latest day with matches.
  const withMatches = [...byDay.keys()];
  let selected = [params.get("day"), dayKey(today)].find((d) => d && byDay.has(d)) || withMatches.at(-1) || null;

  let empty_ = "";
  if (!list.length) {
    const latest = await api(`/matches?${new URLSearchParams([...matchApiFilters(values), ["newest_first", "true"], ["limit", "1"]])}`);
    const target = latest[0] && latest[0].kickoff.slice(0, 7);
    const [ty, tm] = target ? target.split("-").map(Number) : [];
    empty_ = html`<div class="empty">В этом месяце матчей нет.${target && target !== key
      ? `<br><br><button type="button" class="btn" data-month="${target}">Перейти к последнему месяцу с матчами (${MONTH_NAMES[tm - 1]} ${ty})</button>`
      : target ? "" : "<br>С такими фильтрами матчей нет."}</div>`;
  }

  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push('<div class="cal-day blank" aria-hidden="true"></div>');
  for (let d = 1; d <= days; d++) {
    const day = `${key}-${pad2(d)}`, games = byDay.get(day) || [];
    const shown = games.slice(0, 2).map(calendarLine).join("");
    const more = games.length > 2 ? `<span class="cal-more">+${games.length - 2}</span>` : "";
    const label = `${fmtDay(`${day}T00:00:00`)}: ${games.length ? `матчей — ${games.length}` : "матчей нет"}`;
    cells.push(html`<button type="button" class="cal-day ${games.length ? "has" : ""} ${day === dayKey(today) ? "today" : ""}"
      data-day="${day}" aria-label="${label}" ${games.length ? "" : "disabled"}><span class="num">${d}</span>${shown}${more}</button>`);
  }
  while (cells.length % 7) cells.push('<div class="cal-day blank" aria-hidden="true"></div>');

  view.innerHTML = matchesTabs("#/matches/calendar") + card("Календарь матчей", html`
    <div class="filters">${selects}</div>
    <div class="cal-nav">
      <button type="button" class="btn small" data-month="${shift(-1)}" aria-label="Предыдущий месяц">‹</button>
      <h3>${MONTH_NAMES[month]} ${year}</h3>
      <button type="button" class="btn small" data-month="${shift(1)}" aria-label="Следующий месяц">›</button>
      <button type="button" class="btn small ghost" data-month="${monthKey(today.getFullYear(), today.getMonth())}">Сегодня</button>
    </div>
    <div class="cal-grid" role="group" aria-label="${MONTH_NAMES[month]} ${year}">
      ${WEEKDAYS.map((w) => `<div class="cal-head">${w}</div>`).join("")}${cells.join("")}</div>
    <div class="cal-day-panel" aria-live="polite"></div>
    <div class="cal-list">${list.length ? matchesByDay(list) : ""}</div>
    ${empty_}
    <div class="legend">Время указано по Алматы, только если оно известно: у импортированных матчей записана лишь дата.</div>`,
    `матчей — ${list.length}`);

  const panel = view.querySelector(".cal-day-panel");
  function showDay(day) {
    selected = day;
    view.querySelectorAll(".cal-day[data-day]").forEach((b) => {
      b.classList.toggle("selected", b.dataset.day === day);
      b.setAttribute("aria-pressed", String(b.dataset.day === day));
    });
    const games = byDay.get(day) || [];
    panel.innerHTML = games.length ? `<div class="card-sub">${fmtDay(`${day}T00:00:00`)} · матчей — ${games.length}</div>
      ${games.map((m) => matchRow(m)).join("")}` : "";
    const next = hashParams();
    next.set("month", key);
    if (day) next.set("day", day); else next.delete("day");
    history.replaceState(null, "", `#/matches/calendar?${next}`);
  }
  view.querySelectorAll(".cal-day[data-day]").forEach((b) => b.onclick = () => showDay(b.dataset.day));
  view.querySelectorAll("[data-month]").forEach((b) => b.onclick = () => go({ month: b.dataset.month, day: "" }));
  wireMatchFilters((changes) => go({ ...changes, day: "" }));
  if (selected) showDay(selected);
}
