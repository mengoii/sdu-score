"use strict";
/* SDU Score — a small single-page site on top of the REST API (hash routing, no build step). */

const view = document.getElementById("view");
const cache = {};

// ------------------------------------------------------------------ session (JWT from POST /auth/login)
const TOKEN_KEY = "sdu_score_token";
let authToken = null;
let currentUser = null;
try { authToken = localStorage.getItem(TOKEN_KEY); } catch (_) { /* storage blocked: stay logged out */ }

function setSession(token, user) {
  authToken = token;
  currentUser = user;
  try { localStorage.setItem(TOKEN_KEY, token); } catch (_) { /* keep it in memory only */ }
  renderAccountNav();
}
function clearSession() {
  authToken = null;
  currentUser = null;
  try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* nothing stored */ }
  renderAccountNav();
}
const isAdmin = () => currentUser?.role === "admin";
const canManageTeam = (team) => !!currentUser && (isAdmin() || team.owner_id === currentUser.id);

// ------------------------------------------------------------------ helpers
const STATUS_TEXT = { 400: "Нарушено правило", 401: "Нужно войти", 403: "Нет доступа", 404: "Не найдено", 409: "Конфликт",
  422: "Ошибка в данных", 500: "Ошибка сервера", 502: "Сервер недоступен", 503: "Сервер недоступен" };
const OFFLINE_TEXT = "Нет связи с сервером. Бесплатный хостинг «засыпает» без посетителей — подождите минуту и обновите страницу.";
const FIELD_RU = { email: "Email", username: "Логин", password: "Пароль", full_name: "Имя", name: "Название",
  first_name: "Имя", last_name: "Фамилия", jersey_number: "Номер", coach_name: "Тренер", role: "Роль" };

class ApiError extends Error {
  constructor(status, data) {
    const err = data && data.error;
    let text = err ? err.message : `Ошибка ${status}`;
    if (err && Array.isArray(err.details) && err.details.length && "field" in err.details[0]) {
      text = err.details.map((d) => `${FIELD_RU[d.field] || d.field || "—"}: ${String(d.message).replace(/^Value error, /, "")}`).join("\n");
    }
    super(`${status} · ${STATUS_TEXT[status] || "Ошибка"} — ${text}`);
    this.status = status;
  }
}

/** Calls the REST API. Sends the JWT when logged in; `json` for JSON bodies, `form` for form data (login). */
async function api(path, { method = "GET", json, form } = {}) {
  const headers = { Accept: "application/json" };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  let body;
  if (json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(json); }
  if (form) body = new URLSearchParams(form);
  let res;
  try { res = await fetch(path, { method, headers, body }); }
  catch (_) { throw new Error(OFFLINE_TEXT); }  // network error: offline, or the server is still starting
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && authToken) clearSession();  // expired or invalid token
    throw new ApiError(res.status, data);
  }
  return data;
}
async function cached(path) {
  if (!cache[path]) cache[path] = api(path);
  return cache[path];
}
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const html = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? values[i] : ""), "");

function hue(text) {
  let h = 0;
  for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}
function badge(name, size = "") {
  const words = String(name).replace(/^fc\s+/i, "").split(/[\s.\-]+/).filter(Boolean);
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2));
  return `<span class="badge ${size}" style="background:hsl(${hue(name)} 55% 38%)">${esc(initials)}</span>`;
}
const teamLink = (id, name) => `<a href="#/team/${id}" class="team-cell">${badge(name)}<span>${esc(name)}</span></a>`;
const playerLink = (id, name) => `<a href="#/player/${id}">${esc(name)}</a>`;

const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
function fmtDay(iso) {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
const fmtShort = (iso) => { const d = new Date(iso); return `${d.getDate()} ${MONTHS[d.getMonth()]} ’${String(d.getFullYear()).slice(2)}`; };

const STAGE_RU = {
  "Qualification": "Квалификация", "Opening match": "Матч открытия", "Super Cup": "Суперкубок",
  "Round of 16": "1/8 финала", "Quarter-final": "1/4 финала", "Semi-final": "1/2 финала",
  "3rd place": "Матч за 3 место", "Final": "Финал", "Play-off": "Плей-офф",
};
function stageName(stage) {
  if (!stage) return "Матчи";
  if (STAGE_RU[stage]) return STAGE_RU[stage];
  const tour = /^Tour (\d+)/.exec(stage);
  return tour ? `${tour[1]} тур` : stage;
}
function matchLabel(m) {
  const parts = [stageName(m.stage)];
  if (m.group_name) parts.push(`группа ${m.group_name}`);
  if (m.leg) parts.push(`${m.leg}-й матч`);
  return parts.join(" · ");
}
function winner(m) {
  if (m.status !== "finished") return null;
  if (m.home_score !== m.away_score) return m.home_score > m.away_score ? "home" : "away";
  if (m.home_penalties != null && m.away_penalties != null && m.home_penalties !== m.away_penalties)
    return m.home_penalties > m.away_penalties ? "home" : "away";
  return "draw";
}
const STATUS_RU = { scheduled: "Запланирован", live: "LIVE", finished: "Завершён", cancelled: "Отменён",
  upcoming: "Приём заявок", ongoing: "Идёт" };
const pad2 = (n) => String(n).padStart(2, "0");
/** "15:30" for a kickoff with a time, "" for date-only history (stored at midnight). */
const fmtTime = (iso) => { const d = new Date(iso); return d.getHours() || d.getMinutes() ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : ""; };
/** Kickoffs are stored without a time zone; datetime-local inputs use the same "YYYY-MM-DDTHH:MM" form. */
const toKickoff = (value) => (value && value.length === 16 ? `${value}:00` : value);
const sideName = (t) => (t.name.includes("Cup") ? "SDU Cup" : t.name.includes("League") ? "SDU League" : t.name);
function refreshTournaments() { delete cache["/tournaments"]; renderSidebar(); }

function card(title, body, extra = "") {
  return `<section class="card"><div class="card-head">${title}${extra ? `<small>${extra}</small>` : ""}</div>${body}</section>`;
}
const empty = (text) => `<div class="empty">${esc(text)}</div>`;
const loading = () => { view.innerHTML = `<div class="muted pad">Загрузка…</div>`; };

// One key per match lets separate tabs save different games independently.
const favoritePrefix = "sdu_score_favorite_";
const favorites = new Set();
try {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(favoritePrefix)) {
      const id = Number(key.slice(favoritePrefix.length));
      if (Number.isSafeInteger(id) && id > 0) favorites.add(id);
    }
  }
} catch (_) { /* Favorites still work in this tab if storage is blocked. */ }

function favoriteButton(m) {
  const saved = favorites.has(m.id);
  const label = m.home_team_name ? `${m.home_team_name} — ${m.away_team_name}` : `Матч №${m.id}`;
  return html`<button class="favorite-star" type="button" data-favorite="${m.id}" aria-pressed="${saved}"
    aria-label="В избранном: ${esc(label)}" title="${saved ? "Убрать из избранного" : "Добавить в избранное"}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9Z"/></svg>
  </button>`;
}

function updateFavorite(id, saved) {
  if (saved) favorites.add(id);
  else favorites.delete(id);
  for (const button of view.querySelectorAll(`[data-favorite="${id}"]`)) {
    button.setAttribute("aria-pressed", String(saved));
    button.title = saved ? "Убрать из избранного" : "Добавить в избранное";
  }
  if (location.hash === "#/favorites") router();
}

view.addEventListener("click", (event) => {
  const button = event.target.closest("[data-favorite]");
  if (!button) return;
  const id = Number(button.dataset.favorite);
  const saved = !favorites.has(id);
  try {
    if (saved) localStorage.setItem(favoritePrefix + id, "1");
    else localStorage.removeItem(favoritePrefix + id);
  } catch (_) { /* Keep the change in memory. */ }
  updateFavorite(id, saved);
});
window.addEventListener("storage", (event) => {
  if (event.key?.startsWith(favoritePrefix)) {
    const id = Number(event.key.slice(favoritePrefix.length));
    if (Number.isSafeInteger(id) && id > 0) updateFavorite(id, event.newValue !== null);
  }
});

async function pageFavorites() {
  view.innerHTML = card("Избранное", '<div id="favorite-list"></div>');
  const list = view.querySelector("#favorite-list");
  if (!favorites.size) {
    list.innerHTML = empty("Нажмите на звезду рядом с матчем, чтобы сохранить его здесь.");
    return;
  }
  list.textContent = "Загрузка…";
  const rows = await Promise.all([...favorites].reverse().map(async (id) => {
    try {
      return matchRow(await api(`/matches/${id}`), { showDate: true });
    } catch (err) {
      return `<div class="match-entry">${favoriteButton({ id })}<div class="pad">${err.status === 404 ? "Матч удалён" : esc(err.message)}</div></div>`;
    }
  }));
  list.innerHTML = rows.join("");
}

// ------------------------------------------------------------------ match list
function matchRow(m, { showDate = false } = {}) {
  const w = winner(m);
  const cls = (side) => (w === side ? "win" : w && w !== "draw" ? "lose" : "");
  const pens = m.home_penalties != null ? `<div class="pens">пен. ${m.home_penalties}:${m.away_penalties}</div>` : "";
  const score = m.status === "scheduled" ? ["–", "–"] : [m.home_score, m.away_score];
  const meta = showDate ? fmtShort(m.kickoff) : (m.status === "finished" ? "FT" : STATUS_RU[m.status]);
  return html`<div class="match-entry">${favoriteButton(m)}<a class="match-row" href="#/match/${m.id}">
    <div class="meta">${esc(meta)}<br>${m.status === "live" ? '<span class="pill live">LIVE</span>' : ""}</div>
    <div class="teams-col">
      <div class="t ${cls("home")}">${badge(m.home_team_name)}<span>${esc(m.home_team_name)}</span></div>
      <div class="t ${cls("away")}">${badge(m.away_team_name)}<span>${esc(m.away_team_name)}</span></div>
    </div>
    <div class="score-col"><div class="${cls("home")}">${score[0]}</div><div class="${cls("away")}">${score[1]}</div>${pens}</div>
  </a></div>`;
}
function matchesByDay(matches) {
  if (!matches.length) return empty("Матчей нет");
  let out = "", day = "";
  for (const m of matches) {
    const d = fmtDay(m.kickoff);
    if (d !== day) { out += `<div class="day">${d} · ${esc(matchLabel(m))}</div>`; day = d; }
    out += matchRow(m);
  }
  return out;
}

// ------------------------------------------------------------------ standings
function computeForm(matches) {
  const form = {};
  const sorted = [...matches].filter((m) => m.status === "finished").sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  for (const m of sorted) {
    const w = winner(m);
    const r = (side) => (w === "draw" ? "D" : w === side ? "W" : "L");
    (form[m.home_team_id] ||= []).push({ r: r("home"), id: m.id });
    (form[m.away_team_id] ||= []).push({ r: r("away"), id: m.id });
  }
  return form;
}
function standingsTable(rows, form = {}, highlight = 1) {
  if (!rows.length) return empty("Таблица пока пуста");
  const body = rows.map((r) => html`<tr>
      <td><span class="pos ${r.position <= highlight ? "top" : ""}">${r.position}</span></td>
      <td class="l">${teamLink(r.team_id, r.team_name)}</td>
      <td>${r.played}</td><td>${r.wins}</td><td>${r.draws}</td><td>${r.losses}</td>
      <td>${r.goals_for}:${r.goals_against}</td><td>${r.goal_difference > 0 ? "+" : ""}${r.goal_difference}</td>
      <td><b>${r.points}</b></td>
      <td class="l"><span class="form">${(form[r.team_id] || []).slice(-5).map((f) => `<a href="#/match/${f.id}"><i class="${f.r}">${{ W: "В", D: "Н", L: "П" }[f.r]}</i></a>`).join("")}</span></td>
    </tr>`).join("");
  return `<div class="table-wrap"><table>
    <thead><tr><th>#</th><th class="l">Команда</th><th>И</th><th>В</th><th>Н</th><th>П</th><th>Голы</th><th>±</th><th>О</th><th class="l">Форма</th></tr></thead>
    <tbody>${body}</tbody></table></div>`;
}
function scorersList(rows, { showTeam = true } = {}) {
  if (!rows.length) return empty("Голов пока нет");
  const medals = ["🥇", "🥈", "🥉"];
  return rows.map((r) => html`<div class="list-row">
      ${medals[r.rank - 1]
        ? `<span class="pos medal" role="img" aria-label="${r.rank}-е место">${medals[r.rank - 1]}</span>`
        : `<span class="pos">${r.rank}</span>`}
      ${badge(r.team_name)}
      <div class="grow">${playerLink(r.player_id, r.player_name)}${showTeam ? `<div class="muted">${esc(r.team_name)}</div>` : ""}</div>
      <span class="num" title="Голы">${r.goals} ⚽</span>
    </div>`).join("");
}

// ------------------------------------------------------------------ pages
async function featuredMatch() {
  const [live, upcoming, finished] = await Promise.all([
    api("/matches?status=live&newest_first=true&limit=1"),
    api(`/matches?status=scheduled&date_from=${encodeURIComponent(new Date().toISOString())}&limit=1`),
    api("/matches?status=finished&newest_first=true&limit=1"),
  ]);
  return live[0] || upcoming[0] || finished[0];
}

function featuredCard(m, tournaments) {
  if (!m) return "";
  const tournament = tournaments.find((t) => t.id === m.tournament_id);
  const competition = tournament ? `${sideName(tournament)} ${tournament.season}` : "";
  const context = [competition, m.stage || m.group_name || m.leg ? matchLabel(m) : ""].filter(Boolean).join(" · ");
  const scheduled = m.status === "scheduled";
  const kickoff = new Date(m.kickoff + "Z"); // The matches API returns naive UTC datetimes.
  const date = scheduled
    ? kickoff.toLocaleString("ru-RU", { timeZone: "Asia/Almaty", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) + " (Алматы)"
    : fmtDay(m.kickoff);
  const status = { live: "LIVE", scheduled: "Ближайший матч", finished: "Последний результат" }[m.status];
  const pens = m.home_penalties != null && m.away_penalties != null
    ? `<small>пен. ${m.home_penalties} : ${m.away_penalties}</small>` : "";
  return html`<div class="featured-entry">${favoriteButton(m)}<a class="featured-match" href="#/match/${m.id}">
    <div class="featured-meta"><strong class="featured-status ${m.status}">${status}</strong><span>${esc(context)}</span></div>
    <div class="featured-fixture">
      <div class="featured-team">${badge(m.home_team_name)}<strong>${esc(m.home_team_name)}</strong></div>
      <div class="featured-score">${scheduled ? "– : –" : `${m.home_score} : ${m.away_score}`}${pens}</div>
      <div class="featured-team">${badge(m.away_team_name)}<strong>${esc(m.away_team_name)}</strong></div>
    </div>
    <div class="featured-footer"><span>${esc(date)}</span><b>${scheduled ? "О матче" : "Обзор матча"} →</b></div>
  </a></div>`;
}

async function pageHome() {
  const [latest, scorers, tournaments, featured] = await Promise.all([
    api("/matches?newest_first=true&limit=40"),
    api("/stats/top-scorers?limit=10"),
    cached("/tournaments"),
    featuredMatch(),
  ]);
  const finals = await api("/matches?stage=Final&limit=100");
  const leagues = tournaments.filter((t) => t.name.includes("League"));
  const leagueTables = await Promise.all(leagues.map((t) => api(`/tournaments/${t.id}/standings?stage_prefix=Tour`).catch(() => [])));
  const champions = [];
  for (const t of tournaments) {
    let champ = null;
    const final = finals.filter((m) => m.tournament_id === t.id).pop();
    if (final) { const w = winner(final); if (w && w !== "draw") champ = w === "home" ? [final.home_team_id, final.home_team_name] : [final.away_team_id, final.away_team_name]; }
    const li = leagues.indexOf(t);
    if (!champ && li >= 0 && leagueTables[li][0]) champ = [leagueTables[li][0].team_id, leagueTables[li][0].team_name];
    if (champ) champions.push({ t, champ });
  }
  const champsHtml = champions.map(({ t, champ }) => html`<div class="list-row">
      <span class="icon">🏆</span>
      <div class="grow"><a href="#/tournament/${t.id}">${esc(short(t))}</a></div>
      ${teamLink(champ[0], champ[1])}
    </div>`).join("");
  view.innerHTML = html`
    <div id="featured">${featuredCard(featured, tournaments)}</div>
    <div class="grid-2">
      <div>${card("Последние матчи", matchesByDay(latest))}</div>
      <div>
        ${card("Бомбардиры за всё время", scorersList(scorers))}
        ${card("Чемпионы", champsHtml || empty("Нет данных"))}
      </div>
    </div>`;
  if (featured?.status === "live") {
    const slot = view.querySelector("#featured");
    async function refreshFeatured() {
      if (!slot.isConnected) return;
      try {
        const match = await featuredMatch();
        if (!slot.isConnected) return;
        const markup = featuredCard(match, tournaments);
        if (slot.innerHTML !== markup) slot.innerHTML = markup;
        if (match?.status !== "live") return;
      } catch (_) { /* Keep the last score until the next update. */ }
      if (slot.isConnected) liveTimer = setTimeout(refreshFeatured, 20000);
    }
    liveTimer = setTimeout(refreshFeatured, 20000);
  }
}

function short(t) {
  return `${t.name.includes("Cup") ? "SFC" : t.name.includes("League") ? "SFL" : t.name} ${t.season}`;
}

async function pageTournaments() {
  const tournaments = await cached("/tournaments");
  const list = card("Все турниры", tournaments.map((t) => html`<a class="list-row" href="#/tournament/${t.id}">
      ${badge(short(t))}<div class="grow"><b>${esc(t.name)}</b> <span class="muted">${esc(t.season)}</span>
      <div class="muted">${fmtDay(t.start_date)} — ${fmtDay(t.end_date)}</div></div>
      <span class="pill ${t.status === "finished" ? "ok" : ""}">${STATUS_RU[t.status]}</span></a>`).join("") || empty("Турниров пока нет"),
    `${tournaments.length}`);
  if (!isAdmin()) { view.innerHTML = list; return; }
  const today = new Date().toISOString().slice(0, 10);
  view.innerHTML = html`<div class="grid-2"><div>${list}</div><div>
    ${card("Новый турнир", html`<form class="form" id="tournament-form">
      <label>Название<input name="name" required minlength="3" maxlength="100" placeholder="SDU Football Cup"></label>
      <div class="row">
        <label>Сезон<input name="season" required pattern="[0-9]{4}(/[0-9]{4})?" placeholder="2026/2027" title="Например 2026 или 2026/2027"></label>
        <label>Макс. команд<input name="max_teams" type="number" min="2" max="64" value="8"></label>
      </div>
      <div class="row">
        <label>Начало<input name="start_date" type="date" required value="${today}"></label>
        <label>Конец<input name="end_date" type="date" required></label>
      </div>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Создать турнир</button>
      <div class="hint">Дальше: заявите команды, начните турнир и назначайте матчи на вкладке «Управление».</div>
    </form>`)}</div></div>`;
  onSubmit(view.querySelector("#tournament-form"), async (data) => {
    const body = compact(data);
    if (body.max_teams) body.max_teams = Number(body.max_teams);
    const t = await api("/tournaments", { method: "POST", json: body });
    refreshTournaments();
    location.hash = `#/tournament/${t.id}/manage`;
  });
}

// ------------------------------------------------------------------ admin: running a tournament
function tournamentAdmin(t, enrolled, allTeams) {
  const enrolledIds = new Set(enrolled.map((x) => x.id));
  const open = t.status === "upcoming";
  const next = { upcoming: ["start", "Начать турнир"], ongoing: ["finish", "Завершить турнир"] }[t.status];
  const hint = {
    upcoming: "Идёт приём заявок. Начните турнир, когда заявлено хотя бы 2 команды — после этого состав участников закрывается.",
    ongoing: "Турнир идёт: назначайте матчи и ведите их в live. Завершить можно, когда не осталось запланированных матчей.",
    finished: "Турнир завершён, изменения закрыты.",
  }[t.status];
  const statusCard = card("Статус турнира", html`
    <div class="pad"><span class="pill ${t.status === "finished" ? "ok" : ""}">${STATUS_RU[t.status]}</span>
      · команд ${enrolled.length} из ${t.max_teams} · матчей ${t.match_count}<div class="hint">${hint}</div></div>
    <div class="actions-bar">${next ? `<button class="btn primary" data-t-action="${next[0]}">${next[1]}</button>` : ""}
      <button class="btn danger" data-t-action="delete">Удалить турнир</button></div>
    <div class="alert alert-box" id="t-alert" hidden></div>`);

  const rows = enrolled.map((x) => html`<div class="list-row">${badge(x.name)}<div class="grow"><a href="#/team/${x.id}">${esc(x.name)}</a></div>
      ${open ? `<button class="btn small danger" data-withdraw="${x.id}">Снять</button>` : ""}</div>`).join("");
  const options = allTeams.filter((x) => !enrolledIds.has(x.id)).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
  const teamsCard = card("Участники", (rows || empty("Пока никто не заявлен")) + (open ? html`
    <form class="form" id="enroll-form">
      <label>Заявить команду<select name="team_id" required><option value="">— выберите команду —</option>${options}</select></label>
      <div class="alert" hidden></div>
      <button class="btn" type="submit">Заявить</button>
    </form>` : ""), `${enrolled.length}/${t.max_teams}`);

  const teamOptions = enrolled.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
  const scheduleCard = t.status === "finished" ? "" : card("Назначить матч", enrolled.length < 2 ? empty("Сначала заявите хотя бы 2 команды") : html`
    <form class="form" id="match-form">
      <div class="row">
        <label>Хозяева<select name="home_team_id" required><option value="">—</option>${teamOptions}</select></label>
        <label>Гости<select name="away_team_id" required><option value="">—</option>${teamOptions}</select></label>
      </div>
      <div class="row">
        <label>Начало<input name="kickoff" type="datetime-local" required min="${t.start_date}T00:00" max="${t.end_date}T23:59"></label>
        <label>Стадион<input name="venue" value="SDU Arena" minlength="2" maxlength="100"></label>
      </div>
      <div class="row">
        <label>Тур / стадия<input name="stage" maxlength="40" placeholder="Tour 1, Semi-final, Final"></label>
        <label>Группа <span class="hint">(необязательно)</span><input name="group_name" maxlength="10" pattern="[A-Za-z0-9]{1,10}" placeholder="A"></label>
      </div>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Назначить матч</button>
      <div class="hint">Дата — в пределах турнира (${fmtDay(t.start_date)} — ${fmtDay(t.end_date)}); у одной команды матчи минимум через 2 часа.</div>
    </form>`);
  return `<div class="grid-2"><div>${statusCard}${scheduleCard}</div><div>${teamsCard}</div></div>`;
}

function wireTournamentAdmin(t) {
  const alertBox = view.querySelector("#t-alert");
  const reload = () => pageTournament(t.id, "manage");
  view.querySelectorAll("[data-t-action]").forEach((b) => b.onclick = async () => {
    const action = b.dataset.tAction;
    if (action === "delete" && !confirm(`Удалить турнир «${t.name} ${t.season}»?`)) return;
    if (action === "finish" && !confirm("Завершить турнир? После этого матчи назначать нельзя.")) return;
    b.disabled = true;
    try {
      if (action === "delete") {
        await api(`/tournaments/${t.id}`, { method: "DELETE" });
        refreshTournaments();
        location.hash = "#/tournaments";
        return;
      }
      await api(`/tournaments/${t.id}/${action}`, { method: "POST" });
      refreshTournaments();
      await reload();
    } catch (err) { showAlert(alertBox, err.message); b.disabled = false; }
  });
  view.querySelectorAll("[data-withdraw]").forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await api(`/tournaments/${t.id}/teams/${b.dataset.withdraw}`, { method: "DELETE" }); await reload(); }
    catch (err) { showAlert(alertBox, err.message); b.disabled = false; }
  });
  const enrollForm = view.querySelector("#enroll-form");
  if (enrollForm) onSubmit(enrollForm, async ({ team_id }) => {
    await api(`/tournaments/${t.id}/teams`, { method: "POST", json: { team_id: Number(team_id) } });
    await reload();
  });
  const matchForm = view.querySelector("#match-form");
  if (matchForm) onSubmit(matchForm, async (data) => {
    const body = compact(data);
    body.home_team_id = Number(body.home_team_id);
    body.away_team_id = Number(body.away_team_id);
    body.kickoff = toKickoff(body.kickoff);
    const m = await api(`/tournaments/${t.id}/matches`, { method: "POST", json: body });
    location.hash = `#/match/${m.id}`;
  });
}

async function pageTournament(id, tab = "matches") {
  const [t, matches] = await Promise.all([api(`/tournaments/${id}`), api(`/tournaments/${id}/matches`)]);
  const tabs = [["matches", "Матчи"], ["table", "Таблица"], ["scorers", "Бомбардиры"]];
  if (isAdmin()) tabs.push(["manage", "Управление"]);
  else if (tab === "manage") tab = "matches";
  let body = "";
  if (tab === "manage") {
    const [enrolled, allTeams] = await Promise.all([api(`/tournaments/${id}/teams`), cached("/teams")]);
    body = tournamentAdmin(t, enrolled, allTeams);
  } else if (tab === "matches") {
    const stages = t.stages.length ? t.stages : [null];
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const current = params.get("stage") || "";
    const chips = `<div class="chips">${[["", "Все"], ...stages.filter(Boolean).map((s) => [s, stageName(s)])]
      .map(([v, l]) => `<button data-stage="${esc(v)}" class="${v === current ? "active" : ""}">${esc(l)}</button>`).join("")}</div>`;
    const shown = matches.filter((m) => !current || m.stage === current).reverse();
    body = card("Матчи", chips + matchesByDay(shown), `${matches.length} матчей`);
  } else if (tab === "table") {
    const hasTours = t.stages.some((s) => s.startsWith("Tour"));
    const parts = [];
    if (hasTours) {
      const rows = await api(`/tournaments/${id}/standings?stage_prefix=Tour`);
      parts.push(card(t.name.includes("Cup") ? "Групповой этап" : "Регулярный чемпионат", standingsTable(rows, computeForm(matches.filter((m) => (m.stage || "").startsWith("Tour"))), 1)));
    }
    if (t.groups.length) {
      const tables = await Promise.all(t.groups.map((g) => api(`/tournaments/${id}/standings?group=${encodeURIComponent(g)}`)));
      t.groups.forEach((g, i) => parts.push(card(`Группа ${esc(g)}`, standingsTable(tables[i], computeForm(matches.filter((m) => m.group_name === g)), 2))));
    }
    if (!parts.length) parts.push(card("Таблица", standingsTable(await api(`/tournaments/${id}/standings`), computeForm(matches))));
    const playoff = matches.filter((m) => ["Round of 16", "Quarter-final", "Semi-final", "3rd place", "Final"].includes(m.stage));
    if (playoff.length) parts.push(card("Плей-офф", matchesByDay(playoff.reverse())));
    body = parts.join("");
  } else {
    body = card("Бомбардиры", scorersList(await api(`/tournaments/${id}/top-scorers?limit=30`)));
  }
  view.innerHTML = html`
    <div class="hero">${badge(short(t), "lg")}<div><h1>${esc(t.name)} ${esc(t.season)}</h1>
      <div class="sub">${fmtDay(t.start_date)} — ${fmtDay(t.end_date)} · ${t.team_count} команд · ${t.match_count} матчей
      · <span class="pill ${t.status === "finished" ? "ok" : ""}">${STATUS_RU[t.status]}</span></div></div></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? "active" : ""}">${l}</button>`).join("")}</div>
    ${body}`;
  view.querySelectorAll("[data-tab]").forEach((b) => b.onclick = () => { location.hash = `#/tournament/${id}/${b.dataset.tab}`; });
  view.querySelectorAll("[data-stage]").forEach((b) => b.onclick = () => {
    location.hash = `#/tournament/${id}/matches` + (b.dataset.stage ? `?stage=${encodeURIComponent(b.dataset.stage)}` : "");
  });
  if (tab === "manage") wireTournamentAdmin(t);
  markSidebar(id);
}

async function pageMatch(id) {
  const m = await api(`/matches/${id}`);
  const tournament = (await cached("/tournaments")).find((t) => t.id === m.tournament_id);
  const admin = isAdmin();
  const editingEvents = admin && m.status === "live";
  const [homePlayers, awayPlayers] = editingEvents
    ? await Promise.all([api(`/teams/${m.home_team_id}/players`), api(`/teams/${m.away_team_id}/players`)])
    : [[], []];
  const w = winner(m);
  const events = [...m.events].sort((a, b) => (a.minute ?? 999) - (b.minute ?? 999) || a.id - b.id);
  let h = 0, a = 0, halfShown = false;
  halfShown = !events.some((e) => e.minute && e.minute <= 20);  // no divider if nothing happened before half-time
  const rows = events.map((e) => {
    const playerSide = e.team_id === m.home_team_id ? "home" : "away";
    let icon = "", extra = "";
    if (e.type === "goal" || e.type === "own_goal") {
      const scoringSide = e.type === "goal" ? playerSide : (playerSide === "home" ? "away" : "home");
      scoringSide === "home" ? h++ : a++;
      icon = "⚽";
      extra = `<b>${h}:${a}</b>`;
    } else icon = e.type === "yellow_card" ? '<span class="card-y"></span>' : '<span class="card-r"></span>';
    const og = e.type === "own_goal" ? ' <span class="og">(автогол)</span>' : "";
    const assist = e.assist_player_name ? `<span class="assist">пас: ${playerLink(e.assist_player_id, e.assist_player_name)}</span>` : "";
    const who = `<span class="who">${playerSide === "home" ? `<span>${playerLink(e.player_id, e.player_name)}${og}${assist}</span><span class="icon">${icon}</span>` : `<span class="icon">${icon}</span><span>${playerLink(e.player_id, e.player_name)}${og}${assist}</span>`}</span>`;
    let half = "";
    if (!halfShown && e.minute && e.minute > 20) { half = `<div class="ht">Перерыв</div>`; halfShown = true; }  // 2 × 20 min
    const remove = editingEvents && !e.is_auto ? `<button class="btn small ghost danger" data-del-event="${e.id}" title="Удалить событие">✕</button>` : "";
    return html`${half}<div class="ev">
      <div class="home">${playerSide === "home" ? who : ""}</div>
      <div class="min">${e.minute ? `${e.minute}'` : "—"}${extra ? `<div>${extra}</div>` : ""}${remove}</div>
      <div class="away">${playerSide === "away" ? who : ""}</div></div>`;
  }).join("");
  const h2h = (await api(`/matches?team_id=${m.home_team_id}&limit=1000&newest_first=true`))
    .filter((x) => x.id !== m.id && [x.home_team_id, x.away_team_id].includes(m.away_team_id));
  const pens = m.home_penalties != null ? `<div class="status">Серия пенальти ${m.home_penalties}:${m.away_penalties}</div>` : "";
  view.innerHTML = html`
    <section class="card">
      <div class="card-head"><a href="#/tournament/${m.tournament_id}">${esc(tournament ? `${tournament.name} ${tournament.season}` : "Турнир")}</a>
        <small>${esc(matchLabel(m))} · ${fmtDay(m.kickoff)}${fmtTime(m.kickoff) ? `, ${fmtTime(m.kickoff)}` : ""} · ${esc(m.venue)}</small>${favoriteButton(m)}</div>
      <div class="scoreboard">
        <a class="side" href="#/team/${m.home_team_id}">${badge(m.home_team_name, "xl")}${esc(m.home_team_name)}</a>
        <div><div class="big">${m.status === "scheduled" ? "– : –" : `${m.home_score} : ${m.away_score}`}</div>
          <div class="status">${STATUS_RU[m.status]}${w && w !== "draw" ? "" : ""}</div>${pens}</div>
        <a class="side" href="#/team/${m.away_team_id}">${badge(m.away_team_name, "xl")}${esc(m.away_team_name)}</a>
      </div>
    </section>
    ${admin ? matchAdminCard(m, homePlayers, awayPlayers) : ""}
    <div class="grid-2">
      <div>${card("События матча", events.length ? `<div class="timeline">${rows}</div>` : empty("Событий нет"))}</div>
      <div>${card("Личные встречи", h2h.length ? h2h.slice(0, 10).map((x) => matchRow(x, { showDate: true })).join("") : empty("Раньше не встречались"))}</div>
    </div>`;
  if (admin) wireMatchAdmin(m);
  markSidebar(m.tournament_id);
  clearTimeout(liveTimer);
  if (m.status === "live" && !admin) {  // visitors see new goals and cards without reloading
    liveTimer = setTimeout(() => { if (location.hash === `#/match/${id}`) pageMatch(id).catch(() => {}); }, 20000);
  }
}

// ------------------------------------------------------------------ admin: running a match live
let liveTimer;
let lastMinute = "";
const EVENT_TYPES = [["goal", "⚽ Гол"], ["own_goal", "⚽ Автогол"], ["yellow_card", "🟨 Жёлтая карточка"], ["red_card", "🟥 Красная карточка"]];

function matchAdminCard(m, homePlayers, awayPlayers) {
  const alertBox = `<div class="alert alert-box" id="m-alert" hidden></div>`;
  let body;
  if (m.status === "scheduled") {
    body = html`<div class="pad muted">Матч запланирован. Нажмите «Начать матч» в день игры — после этого можно вносить голы и карточки.
        Турнир должен быть в статусе «Идёт».</div>
      <div class="actions-bar">
        <button class="btn primary" data-m-action="start">▶ Начать матч</button>
        <button class="btn" data-m-action="cancel">Отменить матч</button>
        <button class="btn danger" data-m-action="delete">Удалить</button>
      </div>${alertBox}
      <div class="card-sub">Перенести матч</div>
      <form class="form" id="reschedule-form">
        <div class="row">
          <label>Начало<input name="kickoff" type="datetime-local" required value="${m.kickoff.slice(0, 16)}"></label>
          <label>Стадион<input name="venue" value="${esc(m.venue)}" minlength="2" maxlength="100"></label>
        </div>
        <div class="alert" hidden></div>
        <button class="btn" type="submit">Сохранить</button>
      </form>`;
  } else if (m.status === "live") {
    const option = (p) => `<option value="${p.id}">${p.jersey_number ? `#${p.jersey_number} ` : ""}${esc(p.full_name)}</option>`;
    const players = html`<optgroup label="${esc(m.home_team_name)}">${homePlayers.map(option).join("")}</optgroup>
      <optgroup label="${esc(m.away_team_name)}">${awayPlayers.map(option).join("")}</optgroup>`;
    const noRoster = !homePlayers.length || !awayPlayers.length
      ? `<div class="hint">У одной из команд пустой состав — добавьте игроков на странице команды.</div>` : "";
    body = html`<form class="form" id="event-form">
        <div class="row">
          <label>Событие<select name="type">${EVENT_TYPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
          <label>Минута<input name="minute" type="number" min="1" max="130" required value="${esc(lastMinute)}"></label>
        </div>
        <label>Игрок<select name="player_id" required><option value="">— выберите игрока —</option>${players}</select></label>
        <label>Ассист <span class="hint">(только для гола)</span><select name="assist_player_id"><option value="">— нет —</option>${players}</select></label>
        ${noRoster}
        <div class="alert" hidden></div>
        <button class="btn primary" type="submit">Добавить событие</button>
        <div class="hint">Счёт считается по голам автоматически. Вторая жёлтая сама даёт красную. Ошибочное событие удаляется кнопкой ✕ в ленте.</div>
      </form>
      <div class="actions-bar"><button class="btn primary" data-m-action="finish">⏹ Финальный свисток</button></div>${alertBox}`;
  } else {
    body = `<div class="pad muted">Матч ${m.status === "finished" ? "завершён" : "отменён"} — изменения закрыты.</div>`;
  }
  return card(`Управление матчем <span class="pill ${m.status === "live" ? "live" : ""}">${STATUS_RU[m.status]}</span>`, body, "администратор");
}

function wireMatchAdmin(m) {
  const alertBox = view.querySelector("#m-alert");
  const reload = () => pageMatch(m.id);
  const confirmText = { delete: "Удалить матч?", cancel: "Отменить матч?", finish: "Завершить матч? После этого счёт изменить нельзя." };
  view.querySelectorAll("[data-m-action]").forEach((b) => b.onclick = async () => {
    const action = b.dataset.mAction;
    if (confirmText[action] && !confirm(confirmText[action])) return;
    b.disabled = true;
    try {
      if (action === "delete") {
        await api(`/matches/${m.id}`, { method: "DELETE" });
        location.hash = `#/tournament/${m.tournament_id}/manage`;
        return;
      }
      await api(`/matches/${m.id}/${action}`, { method: "POST" });
      lastMinute = "";
      await reload();
    } catch (err) { showAlert(alertBox, err.message); b.disabled = false; }
  });
  const eventForm = view.querySelector("#event-form");
  if (eventForm) onSubmit(eventForm, async (data) => {
    const body = compact(data);
    for (const key of ["minute", "player_id", "assist_player_id"]) if (body[key]) body[key] = Number(body[key]);
    await api(`/matches/${m.id}/events`, { method: "POST", json: body });
    lastMinute = String(body.minute);
    await reload();
  });
  const rescheduleForm = view.querySelector("#reschedule-form");
  if (rescheduleForm) onSubmit(rescheduleForm, async (data) => {
    const body = compact(data);
    body.kickoff = toKickoff(body.kickoff);
    await api(`/matches/${m.id}`, { method: "PATCH", json: body });
    await reload();
  });
  view.querySelectorAll("[data-del-event]").forEach((b) => b.onclick = async () => {
    if (!confirm("Удалить это событие?")) return;
    b.disabled = true;
    try { await api(`/matches/${m.id}/events/${b.dataset.delEvent}`, { method: "DELETE" }); await reload(); }
    catch (err) { showAlert(view.querySelector("#event-form .alert"), err.message); b.disabled = false; }
  });
}

async function pageTeam(id) {
  const [team, stats, matches, scorers, tournaments, users] = await Promise.all([
    api(`/teams/${id}`), api(`/teams/${id}/stats`), api(`/teams/${id}/matches`),
    api(`/teams/${id}/top-scorers?limit=15`), cached("/tournaments"), isAdmin() ? api("/users") : [],
  ]);
  const recent = [...matches].reverse();
  const form = computeForm(matches)[team.id] || [];
  const their = tournaments.filter((t) => team.tournament_ids.includes(t.id));
  view.innerHTML = html`
    <div class="hero">${badge(team.name, "xl")}<div><h1>${esc(team.name)}</h1>
      <div class="sub">${team.faculty ? esc(team.faculty.name) + " · " : ""}${their.length} турниров · ${team.players.length} игроков
      ${form.length ? ` · форма <span class="form">${form.slice(-5).map((f) => `<i class="${f.r}">${{ W: "В", D: "Н", L: "П" }[f.r]}</i>`).join("")}</span>` : ""}</div></div></div>
    ${card("Статистика за всё время", `<div class="stat-grid">
      ${[["Матчи", stats.played], ["Победы", stats.wins], ["Ничьи", stats.draws], ["Поражения", stats.losses],
        ["Забито", stats.goals_for], ["Пропущено", stats.goals_against], ["Сухие", stats.clean_sheets],
        ["Жёлтые", stats.yellow_cards], ["Красные", stats.red_cards]]
        .map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("")}</div>`)}
    ${teamManageCard(team, users, tournaments)}
    <div class="grid-2">
      <div>${card("Матчи", recent.length ? recent.slice(0, 40).map((m) => matchRow(m, { showDate: true })).join("") : empty("Матчей нет"), `${matches.length}`)}</div>
      <div>
        ${card("Лучшие бомбардиры", scorersList(scorers, { showTeam: false }))}
        ${card("Турниры", their.map((t) => `<a class="list-row" href="#/tournament/${t.id}">${badge(short(t))}<div class="grow">${esc(t.name)} ${esc(t.season)}</div></a>`).join("") || empty("—"))}
      </div>
    </div>`;
  wireTeamManage(team);
}

async function pagePlayer(id) {
  const player = await api(`/players/${id}`);
  const [stats, matches, team] = await Promise.all([
    api(`/players/${id}/stats`), api(`/players/${id}/matches`), api(`/teams/${player.team_id}`),
  ]);
  view.innerHTML = html`
    <div class="hero">${badge(player.full_name, "xl")}<div><h1>${esc(player.full_name)}</h1>
      <div class="sub">${teamLink(team.id, team.name)}${player.position ? ` · ${esc(player.position)}` : ""}${player.jersey_number ? ` · #${player.jersey_number}` : ""}</div>
      ${stats.teams.length > 1 ? `<div class="sub">Также играл за: ${stats.teams.slice(1).map((t) => `<a href="#/team/${t.id}">${esc(t.name)}</a>`).join(", ")}</div>` : ""}</div></div>
    ${card("Статистика", `<div class="stat-grid">
      ${[["Голы", stats.goals], ["Ассисты", stats.assists], ["Гол+пас", stats.goals + stats.assists], ["Матчи с событиями", stats.matches_with_events],
        ["Жёлтые", stats.yellow_cards], ["Красные", stats.red_cards], ["Автоголы", stats.own_goals]]
        .map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("")}</div>`)}
    ${card("Матчи", matches.length ? matches.map((m) => matchRow(m, { showDate: true })).join("") : empty("Нет матчей"))}`;
}

async function pageTeams() {
  const teams = await cached("/teams");
  view.innerHTML = card("Команды", html`
    <div class="team-filter">
      <input id="team-filter" type="search" aria-label="Поиск команды по названию"
        placeholder="Поиск команды по названию…" aria-controls="team-results">
    </div>
    <div id="team-results"></div>`, '<span id="team-count" aria-live="polite"></span>');
  const input = view.querySelector("#team-filter");
  const results = view.querySelector("#team-results");
  const count = view.querySelector("#team-count");

  function filterTeams() {
    const query = input.value.trim().toLowerCase();
    const matches = teams.filter((team) => team.name.toLowerCase().includes(query));
    count.textContent = query ? `${matches.length} из ${teams.length}` : String(teams.length);
    results.innerHTML = matches.length
      ? `<div class="team-grid">${matches.map((t) => teamLink(t.id, t.name)).join("")}</div>`
      : empty(query ? "Команды не найдены" : "Команд пока нет");
  }
  input.addEventListener("input", filterTeams);
  filterTeams();
}

// ------------------------------------------------------------------ accounts: forms
function showAlert(box, message, ok = false) {
  box.textContent = message;
  box.className = `alert ${ok ? "ok" : "error"}`;
  box.hidden = false;
}
/** Wires a form: collects its fields, runs `handler`, shows API errors (401/403/409/422) under the form. */
function onSubmit(form, handler) {
  const box = form.querySelector(".alert");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = form.querySelector("button[type=submit]");
    box.hidden = true;
    button.disabled = true;
    try { await handler(Object.fromEntries(new FormData(form))); }
    catch (err) { showAlert(box, err.message); }
    finally { button.disabled = false; }
  });
}
const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== "" && v != null));
const authBox = (title, body) => `<div class="auth-wrap">${card(title, body)}</div>`;

async function pageLogin() {
  if (currentUser) { location.hash = "#/account"; return; }
  view.innerHTML = authBox("Вход", html`<form class="form" id="login-form">
      <label>Логин или email<input name="username" autocomplete="username" required></label>
      <label>Пароль<input name="password" type="password" autocomplete="current-password" required></label>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Войти</button>
      <div class="muted">Нет аккаунта? <a class="link" href="#/register">Зарегистрироваться</a></div>
    </form>`);
  onSubmit(view.querySelector("#login-form"), async (data) => {
    const res = await api("/auth/login", { method: "POST", form: data });
    setSession(res.access_token, res.user);
    location.hash = "#/account";
  });
}

async function pageRegister() {
  if (currentUser) { location.hash = "#/account"; return; }
  view.innerHTML = authBox("Регистрация", html`<form class="form" id="register-form">
      <label>Email<input name="email" type="email" autocomplete="email" required></label>
      <label>Логин<input name="username" autocomplete="username" required minlength="3" maxlength="30"
        pattern="[A-Za-z0-9_.]+" title="Латинские буквы, цифры, _ и ."></label>
      <label>Имя и фамилия <span class="hint">(необязательно)</span><input name="full_name" maxlength="100"></label>
      <label>Пароль<input name="password" type="password" autocomplete="new-password" required minlength="8"></label>
      <label>Повторите пароль<input name="password2" type="password" autocomplete="new-password" required></label>
      <div class="hint">Минимум 8 символов, хотя бы одна буква и одна цифра.</div>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Создать аккаунт</button>
      <div class="muted">Уже есть аккаунт? <a class="link" href="#/login">Войти</a></div>
    </form>`);
  onSubmit(view.querySelector("#register-form"), async ({ password2, ...data }) => {
    if (data.password !== password2) throw new Error("Пароли не совпадают");
    await api("/auth/register", { method: "POST", json: compact(data) });
    const res = await api("/auth/login", { method: "POST", form: { username: data.username, password: data.password } });
    setSession(res.access_token, res.user);
    location.hash = "#/account";
  });
}

const ROLE_RU = { admin: "Администратор", user: "Менеджер команды" };
const rolePill = (role) => `<span class="pill ${role === "admin" ? "admin" : ""}">${ROLE_RU[role] || esc(role)}</span>`;

async function pageAccount() {
  if (!authToken) { location.hash = "#/login"; return; }
  const me = await api("/auth/me");
  currentUser = me;
  renderAccountNav();
  const admin = me.role === "admin";
  const [faculties, users] = await Promise.all([cached("/faculties"), admin ? api("/users") : []]);
  const rights = admin
    ? "Полный доступ: факультеты, турниры, расписание, live-события, создание и удаление команд, назначение менеджеров, аккаунты пользователей."
    : "Вы можете управлять только командами, которые вам назначил администратор: состав, данные команды, заявка на турнир.";
  const teams = me.teams.length
    ? me.teams.map((t) => `<a class="list-row" href="#/team/${t.id}">${badge(t.name)}<div class="grow">${esc(t.name)}</div><span class="muted">управлять →</span></a>`).join("")
    : empty(admin ? "Вы не менеджер ни одной команды (как администратор вы управляете всеми)" : "Вам пока не назначена ни одна команда");
  const newTeam = admin
    ? card("Новая команда", html`<form class="form" id="team-form">
        <label>Название<input name="name" required minlength="2" maxlength="60"></label>
        <div class="row">
          <label>Факультет<select name="faculty_id"><option value="">—</option>
            ${faculties.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select></label>
          <label>Тренер<input name="coach_name" maxlength="60"></label>
        </div>
        <label>Менеджер команды${managerSelect(users)}</label>
        <div class="alert" hidden></div>
        <button class="btn primary" type="submit">Создать команду</button>
        <div class="hint">Менеджер сможет менять данные команды, её состав и заявки на турниры.</div>
      </form>`)
    : card("Как получить команду", html`<div class="pad">
        Команды создаёт <b>администратор</b>. Если вы капитан или менеджер команды, попросите администратора
        создать её и назначить вас менеджером — после этого она появится в «Мои команды», и вы сможете
        управлять составом.</div>`);
  view.innerHTML = html`
    <div class="hero">${badge(me.username, "lg")}<div><h1>${esc(me.full_name || me.username)}</h1>
      <div class="sub">@${esc(me.username)} · ${esc(me.email)} · ${rolePill(me.role)}</div></div>
      <button class="btn ghost push" id="logout-btn">Выйти</button></div>
    <div class="grid-2">
      <div>
        ${card("Мои команды", teams, `${me.teams.length}`)}
        ${newTeam}
      </div>
      <div>
        ${card("Профиль", html`<div class="kv">
            <div class="muted">Логин</div><div>${esc(me.username)}</div>
            <div class="muted">Email</div><div>${esc(me.email)}</div>
            <div class="muted">Имя</div><div>${esc(me.full_name || "—")}</div>
            <div class="muted">Роль</div><div>${rolePill(me.role)}</div>
            <div class="muted">С нами с</div><div>${fmtDay(me.created_at)}</div>
          </div><div class="pad muted">${rights}</div>`)}
      </div>
    </div>
    ${admin ? usersCard(me, users) : ""}
    ${admin ? facultiesCard(faculties) : ""}`;

  view.querySelector("#logout-btn").onclick = logout;
  if (admin) wireFaculties();
  const teamForm = view.querySelector("#team-form");
  if (teamForm) onSubmit(teamForm, async (data) => {
    const body = compact(data);
    for (const key of ["faculty_id", "owner_id"]) if (body[key]) body[key] = Number(body[key]);
    const team = await api("/teams", { method: "POST", json: body });
    delete cache["/teams"];
    location.hash = `#/team/${team.id}`;
  });
  wireUserActions();
}

function managerSelect(users, selected = null) {
  const options = users.filter((u) => u.is_active).map((u) =>
    `<option value="${u.id}" ${u.id === selected ? "selected" : ""}>${esc(u.username)}${u.full_name ? ` — ${esc(u.full_name)}` : ""}${u.role === "admin" ? " (admin)" : ""}</option>`);
  return `<select name="owner_id"><option value="">— без менеджера —</option>${options.join("")}</select>`;
}

function usersCard(me, users) {
  const rows = users.map((u) => {
    const self = u.id === me.id;
    const actions = self ? `<span class="muted">это вы</span>` : html`
      <button class="btn small" data-user="${u.id}" data-set-role="${u.role === "admin" ? "user" : "admin"}">
        ${u.role === "admin" ? "Снять админа" : "Сделать админом"}</button>
      <button class="btn small ${u.is_active ? "danger" : ""}" data-user="${u.id}" data-set-active="${!u.is_active}">
        ${u.is_active ? "Заблокировать" : "Разблокировать"}</button>`;
    return html`<tr>
      <td>${u.id}</td><td class="l"><b>${esc(u.username)}</b><div class="muted">${esc(u.email)}</div></td>
      <td>${rolePill(u.role)}</td>
      <td>${u.is_active ? '<span class="pill ok">активен</span>' : '<span class="pill live">заблокирован</span>'}</td>
      <td class="l actions">${actions}</td></tr>`;
  }).join("");
  return card("Пользователи (администратор)", html`<div class="table-wrap"><table>
      <thead><tr><th>ID</th><th class="l">Пользователь</th><th>Роль</th><th>Статус</th><th class="l">Действия</th></tr></thead>
      <tbody>${rows}</tbody></table></div><div class="alert" id="users-alert" hidden></div>`, `${users.length}`);
}
function wireUserActions() {
  view.querySelectorAll("[data-user]").forEach((b) => b.onclick = async () => {
    const body = b.dataset.setRole ? { role: b.dataset.setRole } : { is_active: b.dataset.setActive === "true" };
    b.disabled = true;
    try { await api(`/users/${b.dataset.user}`, { method: "PATCH", json: body }); await pageAccount(); }
    catch (err) { showAlert(view.querySelector("#users-alert"), err.message); b.disabled = false; }
  });
}

function facultiesCard(faculties) {
  const rows = faculties.map((f) => html`<div class="list-row">${badge(f.code)}
      <div class="grow"><b>${esc(f.code)}</b> <span class="muted">${esc(f.name)}</span></div>
      <button class="btn small danger" data-del-faculty="${f.id}">Удалить</button></div>`).join("");
  return card("Факультеты (администратор)", (rows || empty("Факультетов пока нет")) + html`
    <form class="form" id="faculty-form">
      <div class="row">
        <label>Название<input name="name" required minlength="2" maxlength="100" placeholder="Engineering and Natural Sciences"></label>
        <label>Код<input name="code" required pattern="[A-Za-z]{2,10}" placeholder="ENS" title="2–10 латинских букв"></label>
      </div>
      <div class="alert" hidden></div>
      <button class="btn" type="submit">Добавить факультет</button>
    </form>`, `${faculties.length}`);
}
function wireFaculties() {
  const form = view.querySelector("#faculty-form");
  const reload = () => { delete cache["/faculties"]; return pageAccount(); };
  onSubmit(form, async (data) => { await api("/faculties", { method: "POST", json: data }); await reload(); });
  view.querySelectorAll("[data-del-faculty]").forEach((b) => b.onclick = async () => {
    if (!confirm("Удалить факультет?")) return;
    b.disabled = true;
    try { await api(`/faculties/${b.dataset.delFaculty}`, { method: "DELETE" }); await reload(); }
    catch (err) { showAlert(form.querySelector(".alert"), err.message); b.disabled = false; }
  });
}

function logout() {
  clearSession();
  location.hash = "#/";
}

// ------------------------------------------------------------------ accounts: managing a team (owner or admin)
const POSITIONS = [["GK", "Вратарь"], ["DF", "Защитник"], ["MF", "Полузащитник"], ["FW", "Нападающий"]];

function teamManageCard(team, users = [], tournaments = []) {
  if (!canManageTeam(team)) return "";
  const open = tournaments.filter((t) => t.status === "upcoming");
  const entries = open.length ? open.map((t) => {
    const entered = team.tournament_ids.includes(t.id);
    return html`<div class="list-row">${badge(short(t))}
      <div class="grow"><a href="#/tournament/${t.id}">${esc(t.name)} ${esc(t.season)}</a>
        <div class="muted">${entered ? "Команда заявлена" : `Приём заявок до старта · ${fmtDay(t.start_date)}`}</div></div>
      <button class="btn small ${entered ? "danger" : "primary"}" data-entry="${t.id}" data-entered="${entered}">
        ${entered ? "Отозвать заявку" : "Подать заявку"}</button></div>`;
  }).join("") : empty("Сейчас нет турниров с открытой регистрацией");
  const details = html`
    <div class="card-sub">Данные команды</div>
    <form class="form" id="team-edit-form">
      <div class="row">
        <label>Название<input name="name" required minlength="2" maxlength="60" value="${esc(team.name)}"></label>
        <label>Тренер<input name="coach_name" minlength="2" maxlength="60" value="${esc(team.coach_name || "")}"></label>
      </div>
      <div class="alert" hidden></div>
      <button class="btn" type="submit">Сохранить</button>
    </form>
    <div class="card-sub">Заявки на турниры</div>
    ${entries}
    <div class="alert alert-box" id="entry-alert" hidden></div>`;
  const adminTools = isAdmin() ? html`
    <div class="card-sub">Администратор</div>
    <form class="form" id="owner-form">
      <label>Менеджер команды${managerSelect(users, team.owner_id)}</label>
      <div class="alert" hidden></div>
      <div class="row"><button class="btn" type="submit">Сохранить менеджера</button>
        <button class="btn danger" type="button" id="delete-team">Удалить команду</button></div>
    </form>` : "";
  const who = team.owner_id === currentUser.id ? "Вы менеджер этой команды." : "Вы администратор: можете управлять любой командой.";
  const roster = team.players.length ? team.players.map((p) => html`<div class="list-row">
      <span class="pos">${p.jersey_number ?? "–"}</span>
      <div class="grow">${playerLink(p.id, p.full_name)}${p.position ? ` <span class="muted">· ${esc(p.position)}</span>` : ""}</div>
      <button class="btn small danger" data-remove-player="${p.id}">Удалить</button></div>`).join("") : empty("В составе пока никого нет");
  return card("Управление командой", html`
    <div class="pad muted">${who}</div>
    <form class="form" id="player-form">
      <div class="row">
        <label>Имя<input name="first_name" required maxlength="50"></label>
        <label>Фамилия<input name="last_name" required maxlength="50"></label>
      </div>
      <div class="row">
        <label>Номер<input name="jersey_number" type="number" min="1" max="99"></label>
        <label>Позиция<select name="position"><option value="">—</option>
          ${POSITIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
      </div>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Добавить игрока</button>
    </form>
    <div class="card-sub">Состав</div>
    ${roster}
    ${details}
    ${adminTools}`, `${team.players.length} игроков`);
}

function wireTeamManage(team) {
  const form = view.querySelector("#player-form");
  if (!form) return;
  onSubmit(form, async (data) => {
    const body = compact(data);
    if (body.jersey_number) body.jersey_number = Number(body.jersey_number);
    await api(`/teams/${team.id}/players`, { method: "POST", json: body });
    await pageTeam(team.id);
  });
  onSubmit(view.querySelector("#team-edit-form"), async (data) => {
    await api(`/teams/${team.id}`, { method: "PATCH", json: compact(data) });
    delete cache["/teams"];
    await pageTeam(team.id);
  });
  view.querySelectorAll("[data-entry]").forEach((b) => b.onclick = async () => {
    const tid = b.dataset.entry;
    b.disabled = true;
    try {
      if (b.dataset.entered === "true") await api(`/tournaments/${tid}/teams/${team.id}`, { method: "DELETE" });
      else await api(`/tournaments/${tid}/teams`, { method: "POST", json: { team_id: team.id } });
      await pageTeam(team.id);
    } catch (err) { showAlert(view.querySelector("#entry-alert"), err.message); b.disabled = false; }
  });
  const ownerForm = view.querySelector("#owner-form");
  if (ownerForm) {
    onSubmit(ownerForm, async ({ owner_id }) => {
      await api(`/teams/${team.id}`, { method: "PATCH", json: { owner_id: owner_id ? Number(owner_id) : null } });
      await pageTeam(team.id);
      showAlert(view.querySelector("#owner-form .alert"), "Менеджер сохранён", true);
    });
    view.querySelector("#delete-team").onclick = async () => {
      if (!confirm(`Удалить команду «${team.name}»?`)) return;
      try {
        await api(`/teams/${team.id}`, { method: "DELETE" });
        delete cache["/teams"];
        location.hash = "#/account";
      } catch (err) { showAlert(ownerForm.querySelector(".alert"), err.message); }
    };
  }
  view.querySelectorAll("[data-remove-player]").forEach((b) => b.onclick = async () => {
    if (!confirm("Удалить игрока из состава?")) return;
    b.disabled = true;
    try { await api(`/players/${b.dataset.removePlayer}`, { method: "DELETE" }); await pageTeam(team.id); }
    catch (err) { showAlert(form.querySelector(".alert"), err.message); b.disabled = false; }
  });
}

// ------------------------------------------------------------------ top bar account area
function renderAccountNav() {
  const box = document.getElementById("account-nav");
  if (!box) return;
  if (!currentUser) {
    box.innerHTML = `<a class="header-button login-link" href="#/login">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M3 21v-2c0-4 4-6 9-6s9 2 9 6v2Z"/></svg>Войти</a>`;
    return;
  }
  box.innerHTML = html`<a class="user-chip" href="#/account" title="Мой аккаунт">${badge(currentUser.username)}
      <span class="name">${esc(currentUser.username)}</span>${currentUser.role === "admin" ? '<span class="pill admin">admin</span>' : ""}</a>
    <button class="btn ghost" id="nav-logout">Выйти</button>`;
  box.querySelector("#nav-logout").onclick = logout;
}

async function initSession() {
  if (authToken) {
    try { currentUser = await api("/auth/me"); }
    catch (err) { if (err.status === 401 || err.status === 403) clearSession(); }
  }
  renderAccountNav();
}

// ------------------------------------------------------------------ sidebar, search, router
async function renderSidebar() {
  const box = document.getElementById("side-tournaments");
  try {
    const tournaments = await cached("/tournaments");
    box.innerHTML = tournaments.map((t) => `<a href="#/tournament/${t.id}" data-tid="${t.id}"><span>${esc(sideName(t))}</span><span class="year">${esc(t.season)}</span></a>`).join("")
      || `<div class="muted pad">Турниров пока нет</div>`;
  } catch (e) {
    box.innerHTML = `<div class="muted pad">${esc(e.message)}</div>`;
  }
}
function markSidebar(tid) {
  document.querySelectorAll("#side-tournaments a").forEach((a) => a.classList.toggle("active", a.dataset.tid === String(tid)));
}

const search = document.getElementById("search");
const results = document.getElementById("search-results");
const themeSwitch = document.getElementById("dark-mode");
themeSwitch.checked = document.documentElement.dataset.theme !== "light";
themeSwitch.addEventListener("change", () => {
  const theme = themeSwitch.checked ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("sdu_score_theme", theme); } catch (_) { /* Keep this tab's choice. */ }
});

const headerPanels = document.querySelectorAll(".header-actions details");
const searchPanel = search.closest("details");
searchPanel.addEventListener("toggle", () => {
  if (searchPanel.open) search.focus();
});
document.addEventListener("click", (event) => {
  for (const panel of headerPanels) {
    if (!panel.contains(event.target) || event.target.closest("a")) panel.open = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  for (const panel of headerPanels) {
    if (panel.open) {
      panel.open = false;
      panel.querySelector("summary").focus();
    }
  }
});
let searchTimer;
search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = search.value.trim();
  if (q.length < 2) { results.hidden = true; return; }
  searchTimer = setTimeout(async () => {
    const [teams, players] = await Promise.all([
      api(`/teams?search=${encodeURIComponent(q)}`), api(`/players?search=${encodeURIComponent(q)}`),
    ]);
    const teamNames = Object.fromEntries((await cached("/teams")).map((t) => [t.id, t.name]));
    results.innerHTML =
      (teams.length ? `<div class="group">Команды</div>` + teams.slice(0, 6).map((t) => `<a href="#/team/${t.id}">${badge(t.name)}${esc(t.name)}</a>`).join("") : "") +
      (players.length ? `<div class="group">Игроки</div>` + players.slice(0, 10).map((p) => `<a href="#/player/${p.id}">${badge(p.full_name)}<span>${esc(p.full_name)} <span class="muted">· ${esc(teamNames[p.team_id] || "")}</span></span></a>`).join("") : "") ||
      `<div class="group">Ничего не найдено</div>`;
    results.hidden = false;
  }, 250);
});
results.addEventListener("click", () => { results.hidden = true; search.value = ""; });

const routes = [
  [/^#?\/?$/, pageHome],
  [/^#\/tournaments$/, pageTournaments],
  [/^#\/tournament\/(\d+)(?:\/(matches|table|scorers|manage))?/, pageTournament],
  [/^#\/match\/(\d+)$/, pageMatch],
  [/^#\/team\/(\d+)$/, pageTeam],
  [/^#\/teams$/, pageTeams],
  [/^#\/favorites$/, pageFavorites],
  [/^#\/player\/(\d+)$/, pagePlayer],
  [/^#\/login$/, pageLogin],
  [/^#\/register$/, pageRegister],
  [/^#\/account$/, pageAccount],
];
async function router() {
  for (const panel of headerPanels) panel.open = false;
  clearTimeout(liveTimer);
  const hash = location.hash || "#/";
  document.querySelectorAll(".topnav a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === hash));
  for (const [re, page] of routes) {
    const m = re.exec(hash.split("?")[0]);
    if (m) {
      loading();
      try { await page(...m.slice(1).filter((x) => x !== undefined)); }
      catch (e) { view.innerHTML = card("Ошибка", `<div class="empty">${esc(e.message)}</div>`); }
      window.scrollTo(0, 0);
      if (!/tournament|match/.test(hash)) markSidebar(null);
      return;
    }
  }
  view.innerHTML = card("Страница не найдена", empty("Такой страницы нет"));
}
window.addEventListener("hashchange", router);
renderSidebar();
initSession().then(router);
