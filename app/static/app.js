"use strict";
/* SDU Score — a small single-page site on top of the REST API (hash routing, no build step). */

const view = document.getElementById("view");
const cache = {};

// ------------------------------------------------------------------ session (JWT from POST /auth/login)
const TOKEN_KEY = "sdu_score_token";
let authToken = null;
let currentUser = null;
try { authToken = localStorage.getItem(TOKEN_KEY); } catch (_) { /* storage blocked: stay logged out */ }

async function setSession(token, user) {
  authToken = token;
  currentUser = user;
  try { localStorage.setItem(TOKEN_KEY, token); } catch (_) { /* keep it in memory only */ }
  renderAccountNav();
  toast(`Вы вошли как ${user.username}`);
  try { await loadFavorites(); } catch (_) { /* Retry when opening favorites or clicking a star. */ }
  if (authToken === token) location.hash = favoriteReturnTo || "#/account";
}
function clearSession() {
  authToken = null;
  currentUser = null;
  favoriteRequest = null;
  favorites.clear();
  forgetAvatars();
  renderStars();
  try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* nothing stored */ }
  renderAccountNav();
}
const isAdmin = () => currentUser?.role === "admin";
// Same rule as the API: admins manage every team, a manager the teams they own (a viewer none).
const canManageTeam = (team) => !!currentUser && (isAdmin() || (currentUser.role === "manager" && team.owner_id === currentUser.id));

// ------------------------------------------------------------------ helpers
const STATUS_TEXT = { 400: "Нарушено правило", 401: "Нужно войти", 403: "Нет доступа", 404: "Не найдено", 409: "Конфликт",
  422: "Ошибка в данных", 429: "Слишком много запросов", 500: "Ошибка сервера", 502: "Сервис не ответил", 503: "Сервис недоступен" };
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

/** Calls the REST API. Sends the JWT when logged in; `json` for JSON bodies, `form` for form data (login),
 *  `upload` for a FormData with a file (the browser then sets the multipart Content-Type itself). */
async function api(path, { method = "GET", json, form, upload } = {}) {
  const headers = { Accept: "application/json" };
  const token = authToken;
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(json); }
  if (form) body = new URLSearchParams(form);
  if (upload) body = upload;
  let res;
  try { res = await fetch(path, { method, headers, body }); }
  catch (_) { throw new Error(OFFLINE_TEXT); }  // network error: offline, or the server is still starting
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && token && token === authToken) clearSession();  // expired or invalid token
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
function teamInitials(name) {
  const words = String(name).replace(/^fc\s+/i, "").split(/[\s.\-]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2));
}
function badge(name, size = "") {
  return `<span class="badge ${size}" style="background:hsl(${hue(name)} 55% 38%)">${esc(teamInitials(name))}</span>`;
}

// ------------------------------------------------------------------ profile photos
// Photos are private (yours, or anyone's for admins), so <img src> can't load them directly: the browser
// would not send the JWT. We fetch them with the token and show them through a temporary blob: URL.
const avatarUrls = new Map();  // "userId:avatar_updated_at" -> Promise<blob URL | null>
let avatarSeq = 0;
function avatarUrl(user) {
  if (!user?.avatar_updated_at || !authToken) return Promise.resolve(null);
  const key = `${user.id}:${user.avatar_updated_at}`;
  if (!avatarUrls.has(key)) {
    avatarUrls.set(key, fetch(`/users/${user.id}/avatar`, { headers: { Authorization: `Bearer ${authToken}` } })
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .catch(() => null));
  }
  return avatarUrls.get(key);
}
function forgetAvatars() {
  for (const url of avatarUrls.values()) url.then((u) => u && URL.revokeObjectURL(u));
  avatarUrls.clear();
}
/** The user's photo; their initials until it loads, and when they have no photo. */
function userAvatar(user, size = "") {
  const id = `avatar-${++avatarSeq}`;
  avatarUrl(user).then((url) => {
    const slot = document.getElementById(id);
    if (url && slot) slot.replaceWith(Object.assign(new Image(), { className: `badge avatar ${size}`, src: url, alt: "" }));
  });
  return badge(user.username, size).replace('<span class="badge', `<span id="${id}" class="badge`);
}
/** Crops a photo to a square and shrinks it to a 256x256 JPEG (about 20 KB) before it is uploaded. */
async function shrinkPhoto(file) {
  let image;
  try { image = await createImageBitmap(file); }
  catch (_) { throw new Error("Не удалось открыть картинку. Выберите фото JPEG, PNG или WebP."); }
  const size = 256, side = Math.min(image.width, image.height);
  const canvas = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";  // JPEG has no transparency: transparent pixels become white, not black
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
  image.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("Не удалось обработать фото");
  return blob;
}
// Teams in the supplied crest sheet, in reading order.
const crestTeams = [
  "snow kids", "mpg", "barabar", "bestebes",
  "sunkar", "rivayet", "amanat", "inter united",
  "nomad", "old school", "nrg", "sib",
  "inter fc", "qurbaqalar", "turan", "qaganat",
];
function teamCrest(name) {
  const key = name.trim().toLowerCase();
  if (key === "furia") return { src: "/static/crests/furia.jpg" };
  const index = crestTeams.indexOf(key);
  if (index < 0) return null;
  // The original sheet has margins and uneven row spacing.
  const x = [7.46, 35.98, 64.31, 92.65][index % 4];
  const y = [5.57, 34.59, 63.82, 92.65][Math.floor(index / 4)];
  return { src: "/static/crests/team-crests.jpg", x, y };
}
function teamBadge(name, size = "") {
  const crest = teamCrest(name);
  if (!crest) return badge(name, size);
  if (crest.x == null) return `<img class="badge crest ${size}" src="${crest.src}" alt="">`;
  return `<span class="badge crest crest-tile ${size}" style="background-position:${crest.x}% ${crest.y}%" aria-hidden="true"></span>`;
}
const teamLink = (id, name) => `<a href="#/team/${id}" class="team-cell">${teamBadge(name)}<span>${esc(name)}</span></a>`;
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
/** The kick-off time, or "" when it is unknown: imported matches only have the time the result was posted. */
const kickoffTime = (m) => (m.kickoff_time_known ? fmtTime(m.kickoff) : "");
/** Kickoffs are Almaty wall-clock times without a zone (the API says so); datetime-local inputs use the same
 *  "YYYY-MM-DDTHH:MM" form, and new Date("…T15:00:00") keeps 15:00 in any browser, so no conversion is needed. */
const toKickoff = (value) => (value && value.length === 16 ? `${value}:00` : value);
const sideName = (t) => (t.name.includes("Cup") ? "SDU Cup" : t.name.includes("League") ? "SDU League" : t.name);
function refreshTournaments() { delete cache["/tournaments"]; renderSidebar(); }

function card(title, body, extra = "") {
  return `<section class="card"><div class="card-head">${title}${extra ? `<small>${extra}</small>` : ""}</div>${body}</section>`;
}
const empty = (text) => `<div class="empty">${esc(text)}</div>`;
const moreLink = (href, text) => `<a class="more" href="${href}">${esc(text)} →</a>`;
const tourPill = (status) => `<span class="pill ${esc(status)}">${STATUS_RU[status] || esc(status)}</span>`;
const POSITION_RU = { GK: "Вратарь", DF: "Защитник", MF: "Полузащитник", FW: "Нападающий" };

// ------------------------------------------------------------------ loading skeletons, toasts, confirm dialog
const skeletonRows = (n = 5) => `<div aria-busy="true" aria-label="Загрузка">${'<div class="sk sk-line"></div>'.repeat(n)}</div>`;
const loading = () => {
  view.innerHTML = `<div aria-busy="true" aria-label="Загрузка"><div class="sk sk-hero"></div>
    <div class="grid-2"><div class="sk sk-block"></div><div class="sk sk-block"></div></div></div>`;
};

/** A short message in the corner (success or error) that disappears by itself. */
function toast(message, type = "ok") {
  let box = document.getElementById("toasts");
  if (!box) {
    box = document.createElement("div");
    box.id = "toasts";
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    document.body.append(box);
  }
  const item = document.createElement("div");
  item.className = `toast ${type}`;
  item.textContent = message;
  box.append(item);
  setTimeout(() => item.remove(), type === "error" ? 6000 : 3500);
}

/** Our own confirmation window (instead of the browser's confirm()). Resolves to true or false. */
function confirmDialog(message, { confirmText = "Удалить", danger = true } = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-dialog";
    dialog.innerHTML = html`<form method="dialog">
      <p>${esc(message)}</p>
      <div class="actions-bar"><button class="btn" value="cancel">Отмена</button>
        <button class="btn ${danger ? "danger-solid" : "primary"}" value="ok">${esc(confirmText)}</button></div>
    </form>`;
    document.body.append(dialog);
    dialog.addEventListener("close", () => { resolve(dialog.returnValue === "ok"); dialog.remove(); });
    dialog.showModal();
    dialog.querySelector('[value="cancel"]').focus();  // the safe choice is focused first
  });
}

const favorites = new Set();
const pendingStars = new Set();
const favoriteChanges = typeof BroadcastChannel === "function" ? new BroadcastChannel("sdu-favorites") : null;
let favoriteRequest = null;
let favoriteReturnTo = null;

function promptFavoriteLogin() {
  favoriteReturnTo = location.hash || "#/";
  location.hash = "#/login";
}

function loadFavorites(refresh = false) {
  if (favoriteRequest && !refresh) return favoriteRequest;
  const request = api("/favorites").then((matches) => {
    if (favoriteRequest === request) {
      favorites.clear();
      for (const match of matches) favorites.add(match.id);
      renderStars();
    }
    return matches;
  }).catch((err) => {
    if (favoriteRequest === request) favoriteRequest = null;
    throw err;
  });
  favoriteRequest = request;
  return request;
}

function starTitle(saved) {
  if (!currentUser) return "Войдите, чтобы сохранить матч";
  return saved ? "Убрать из избранного" : "Добавить в избранное";
}

function favoriteButton(m) {
  const saved = favorites.has(m.id);
  const label = m.home_team_name ? `${m.home_team_name} — ${m.away_team_name}` : `Матч №${m.id}`;
  return html`<button class="favorite-star" type="button" data-favorite="${m.id}" aria-pressed="${saved}"
    aria-label="В избранном: ${esc(label)}" title="${starTitle(saved)}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9Z"/></svg>
  </button>`;
}

function renderStars() {
  for (const button of view.querySelectorAll("[data-favorite]")) {
    const id = Number(button.dataset.favorite);
    const saved = favorites.has(id);
    button.setAttribute("aria-pressed", String(saved));
    button.title = starTitle(saved);
    button.disabled = pendingStars.has(id);
  }
}

view.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-favorite]");
  if (!button) return;
  if (!currentUser) { promptFavoriteLogin(); return; }
  const id = Number(button.dataset.favorite);
  if (pendingStars.has(id)) return;
  const token = authToken;
  pendingStars.add(id);
  renderStars();
  try {
    await loadFavorites();
    if (authToken !== token) return;
    const saved = favorites.has(id);
    await api(`/favorites/${id}`, { method: saved ? "DELETE" : "PUT" });
    if (authToken !== token) return;
    favoriteRequest = null;
    if (saved) favorites.delete(id);
    else favorites.add(id);
    favoriteChanges?.postMessage(currentUser.id);
    toast(saved ? "Матч убран из избранного" : "Матч добавлен в избранное");
    if (location.hash === "#/favorites") await pageFavorites();
  } catch (err) {
    if (err.status === 401 && !authToken) promptFavoriteLogin();
    else if (token === authToken) toast(err.message, "error");
  } finally {
    pendingStars.delete(id);
    renderStars();
  }
});

favoriteChanges?.addEventListener("message", ({ data: userId }) => {
  if (currentUser?.id !== userId) return;
  if (location.hash === "#/favorites") pageFavorites();
  else loadFavorites(true).catch(() => { /* Retry on the next interaction. */ });
});

window.addEventListener("storage", (event) => {
  if (event.key === TOKEN_KEY || event.key === null) location.reload();
});

async function pageFavorites() {
  if (!currentUser) { promptFavoriteLogin(); return; }
  view.innerHTML = card("Избранные матчи", `<div id="favorite-list">${skeletonRows(4)}</div>`, '<span id="favorite-count"></span>');
  const list = view.querySelector("#favorite-list");
  const token = authToken;
  try {
    const matches = await loadFavorites(true);
    if (authToken !== token) return;
    view.querySelector("#favorite-count").textContent = matches.length ? String(matches.length) : "";
    list.innerHTML = matches.length ? matches.map(m => matchRow(m, { showDate: true })).join("")
      : `<div class="empty">☆ Здесь будут ваши матчи.<br>Нажмите на звезду рядом с матчем, чтобы сохранить его.
          <br><br><a href="#/matches">Открыть все матчи →</a></div>`;
  } catch (err) {
    if (!list.isConnected) return;
    if (err.status === 401 && !authToken) promptFavoriteLogin();
    else list.textContent = err.message;
  }
}

// ------------------------------------------------------------------ match list
function matchRow(m, { showDate = false } = {}) {
  const w = winner(m);
  const cls = (side) => (w === side ? "win" : w && w !== "draw" ? "lose" : "");
  const pens = m.home_penalties != null ? `<div class="pens">пен. ${m.home_penalties}:${m.away_penalties}</div>` : "";
  const score = m.status === "scheduled" ? ["–", "–"] : [m.home_score, m.away_score];
  // A scheduled match shows its kick-off time when it is known; otherwise its status.
  const meta = showDate ? fmtShort(m.kickoff)
    : m.status === "finished" ? "FT" : (m.status === "scheduled" && kickoffTime(m)) || STATUS_RU[m.status];
  return html`<div class="match-entry">${favoriteButton(m)}<a class="match-row" href="#/match/${m.id}">
    <div class="meta">${esc(meta)}<br>${m.status === "live" ? '<span class="pill live">LIVE</span>' : ""}</div>
    <div class="teams-col">
      <div class="t ${cls("home")}">${teamBadge(m.home_team_name)}<span>${esc(m.home_team_name)}</span></div>
      <div class="t ${cls("away")}">${teamBadge(m.away_team_name)}<span>${esc(m.away_team_name)}</span></div>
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
/** League table. `form` (W/D/L per team) adds the "Форма" column; pass null to leave it out. */
function standingsTable(rows, form = {}, highlight = 1) {
  if (!rows.length) return empty("Таблица пока пуста");
  const withForm = form != null;
  const body = rows.map((r) => html`<tr>
      <td><span class="pos ${r.position <= highlight ? "top" : ""}">${r.position}</span></td>
      <td class="l">${teamLink(r.team_id, r.team_name)}</td>
      <td>${r.played}</td><td>${r.wins}</td><td>${r.draws}</td><td>${r.losses}</td>
      <td>${r.goals_for}</td><td>${r.goals_against}</td><td>${r.goal_difference > 0 ? "+" : ""}${r.goal_difference}</td>
      <td><b>${r.points}</b></td>
      ${withForm ? `<td class="l"><span class="form">${(form[r.team_id] || []).slice(-5).map((f) => `<a href="#/match/${f.id}"><i class="${f.r}">${{ W: "В", D: "Н", L: "П" }[f.r]}</i></a>`).join("")}</span></td>` : ""}
    </tr>`).join("");
  return `<div class="table-wrap"><table>
    <thead><tr><th>#</th><th class="l">Команда</th><th title="Игры">И</th><th title="Победы">В</th><th title="Ничьи">Н</th>
      <th title="Поражения">П</th><th title="Забито">ЗМ</th><th title="Пропущено">ПМ</th><th title="Разница">±</th><th title="Очки">О</th>
      ${withForm ? '<th class="l">Форма</th>' : ""}</tr></thead>
    <tbody>${body}</tbody></table></div>`;
}
function scorersList(rows, { showTeam = true } = {}) {
  if (!rows.length) return empty("Голов пока нет");
  const medals = ["🥇", "🥈", "🥉"];
  const playerRows = rows.map((r) => html`<a class="list-row" href="#/player/${r.player_id}">
      ${medals[r.rank - 1]
        ? `<span class="pos medal" role="img" aria-label="${r.rank}-е место">${medals[r.rank - 1]}</span>`
        : `<span class="pos">${r.rank}</span>`}
      ${badge(r.player_name)}
      <div class="grow"><b>${esc(r.player_name)}</b>${showTeam ? `<div class="sub-line">${teamBadge(r.team_name, "sm")}<span>${esc(r.team_name)}</span></div>` : ""}</div>
      <span class="num" title="Голы">${r.goals}</span>
    </a>`).join("");
  return `<div class="scorer-heading">Голы</div>${playerRows}`;
}
/** Small cards for the best players of a season: goals, assists, goals + assists. */
function playerCards(rows) {
  if (!rows.length) return empty("Голов в этом сезоне пока нет");
  return `<div class="player-cards">${rows.map((r) => html`<a class="player-card" href="#/player/${r.player_id}">
      ${badge(r.player_name)}<strong>${esc(r.player_name)}</strong>
      <span class="sub-line">${teamBadge(r.team_name, "sm")}${esc(r.team_name)}</span>
      <span class="nums"><span><b>${r.goals}</b>голы</span><span><b>${r.assists}</b>пасы</span><span><b>${r.goals + r.assists}</b>г+п</span></span>
    </a>`).join("")}</div>`;
}
/** Tournament cards; numbers of teams and matches are filled in afterwards by fillTournamentCounts(). */
function tournamentCards(tournaments) {
  return tournaments.map((t) => html`<a class="tour-card ${esc(t.status)}" href="#/tournament/${t.id}">
      <div class="top">${tourPill(t.status)}<span class="muted">${esc(t.season)}</span></div>
      <h3>${esc(t.name)}</h3>
      <div class="tour-meta">${fmtDay(t.start_date)} — ${fmtDay(t.end_date)}</div>
      <div class="tour-meta" data-counts="${t.id}"><span>Команд: <b>…</b></span><span>Матчей: <b>…</b></span></div>
      <span class="go">Открыть турнир →</span>
    </a>`).join("");
}
/** `known` keeps the answers for one page visit, so re-filtering the cards doesn't ask the API again. */
function fillTournamentCounts(root, known = new Map()) {
  root.querySelectorAll("[data-counts]").forEach(async (box) => {
    const id = box.dataset.counts;
    try {
      if (!known.has(id)) known.set(id, api(`/tournaments/${id}`));  // fresh: counts change when teams enter
      const t = await known.get(id);
      box.innerHTML = `<span>Команд: <b>${t.team_count}</b></span><span>Матчей: <b>${t.match_count}</b></span>`;
    } catch (_) { box.remove(); }
  });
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
  if (!m) return `<div class="featured-empty"><strong>⚽ Матчей пока нет</strong>Как только администратор назначит матч, он появится здесь.</div>`;
  const tournament = tournaments.find((t) => t.id === m.tournament_id);
  const competition = tournament ? `${sideName(tournament)} ${tournament.season}` : "";
  const context = [competition, m.stage || m.group_name || m.leg ? matchLabel(m) : ""].filter(Boolean).join(" · ");
  const scheduled = m.status === "scheduled";
  const time = scheduled ? kickoffTime(m) : "";
  const date = fmtDay(m.kickoff) + (time ? `, ${time} (Алматы)` : "");
  const status = { live: "LIVE", scheduled: "Ближайший матч", finished: "Последний результат" }[m.status];
  const pens = m.home_penalties != null && m.away_penalties != null
    ? `<small>пен. ${m.home_penalties} : ${m.away_penalties}</small>` : "";
  return html`<div class="featured-entry">${favoriteButton(m)}<a class="featured-match" href="#/match/${m.id}">
    <div class="featured-meta"><strong class="featured-status ${m.status}">${status}</strong><span>${esc(context)}</span></div>
    <div class="featured-fixture">
      <div class="featured-team">${teamBadge(m.home_team_name)}<strong>${esc(m.home_team_name)}</strong></div>
      <div class="featured-score">${scheduled ? "– : –" : `${m.home_score} : ${m.away_score}`}${pens}</div>
      <div class="featured-team">${teamBadge(m.away_team_name)}<strong>${esc(m.away_team_name)}</strong></div>
    </div>
    <div class="featured-footer"><span>${esc(date)}</span><b>${scheduled ? "О матче" : "Обзор матча"} →</b></div>
  </a></div>`;
}

async function pageHome() {
  const pageSize = 8;
  const recentPage = (offset) => api(`/matches?newest_first=true&limit=${pageSize + 1}&offset=${offset}`);
  const [latest, scorers, tournaments, featured] = await Promise.all([
    recentPage(0),
    api("/stats/top-scorers?limit=10"),
    cached("/tournaments"),
    featuredMatch(),
  ]);
  const leagues = tournaments.filter((t) => t.name.includes("League"));
  const seasons = [...new Set(tournaments.map(t => t.season))].sort().reverse();
  const season = seasons[0];
  // These requests don't depend on each other, so they run at the same time.
  const [finals, leagueTables, seasonBest] = await Promise.all([
    api("/matches?stage=Final&limit=100"),
    Promise.all(leagues.map((t) => api(`/tournaments/${t.id}/standings?stage_prefix=Tour`).catch(() => []))),
    season ? api(`/stats/top-scorers?limit=4&season=${encodeURIComponent(season)}`).catch(() => []) : [],
  ]);
  const champions = [];
  for (const t of tournaments) {
    let champ = finalWinner(finals.filter((m) => m.tournament_id === t.id));
    const li = leagues.indexOf(t);
    if (!champ && li >= 0 && leagueTables[li][0]) champ = [leagueTables[li][0].team_id, leagueTables[li][0].team_name];
    if (champ) champions.push({ t, champ });
  }
  const champsHtml = champions.length ? `<div class="champ-grid">${champions.map(({ t, champ }) => html`<div class="champ">
      <span class="icon" aria-hidden="true">🏆</span>
      <div class="grow"><a href="#/tournament/${t.id}" class="muted">${esc(short(t))}</a>${teamLink(champ[0], champ[1])}</div>
    </div>`).join("")}</div>` : "";
  // The newest league has a regular table; reuse the standings already loaded for "Чемпионы".
  const byStart = [...tournaments].sort((x, y) => y.start_date.localeCompare(x.start_date));
  const league = byStart.find((t) => leagues.includes(t));
  const leagueRows = league ? leagueTables[leagues.indexOf(league)] : [];
  let recent = latest.slice(0, pageSize);
  view.innerHTML = html`
    <div id="featured">${featuredCard(featured, tournaments)}</div>
    <div class="grid-2">
      <div>${card("Последние матчи", html`
        <div id="recent-matches">${matchesByDay(recent)}</div>
        <div id="recent-error" class="alert error" role="alert" hidden></div>
        <button class="recent-more" type="button" aria-controls="recent-matches"
          ${latest.length > pageSize ? "" : "hidden"}>Показать ещё</button>`, moreLink("#/matches", "Все матчи"))}</div>
      <div>
        ${card("Бомбардиры", `<div id="season-scorers" aria-live="polite">${scorersList(scorers)}</div>
          <a class="card-foot" href="#/players">Статистика всех игроков →</a>`,
          `<select id="scorer-season" aria-label="Сезон бомбардиров"><option value="">Все сезоны</option>
            ${seasons.map(season => `<option value="${esc(season)}">${esc(season)}</option>`).join("")}</select>`)}
      </div>
    </div>
    ${league ? html`<div class="grid-2">
      <div>${card(`Таблица · ${esc(league.name)} ${esc(league.season)}`, standingsTable(leagueRows.slice(0, 8), null, 3),
        moreLink(`#/tournament/${league.id}/table`, "Полная таблица"))}</div>
      <div>${card(`Лучшие игроки сезона ${esc(season)}`, playerCards(seasonBest), moreLink("#/players", "Все игроки"))}</div>
    </div>` : ""}
    <div class="section-title"><h2>Турниры</h2>${moreLink("#/tournaments", "Все турниры")}</div>
    <div class="tour-grid fit" id="home-tournaments">${tournamentCards(byStart.slice(0, 4))}</div>
    ${card("Чемпионы", champsHtml || empty("Нет данных"), `${champions.length} турниров`)}`;
  fillTournamentCounts(view.querySelector("#home-tournaments"));
  const seasonSelect = view.querySelector("#scorer-season");
  const ranking = view.querySelector("#season-scorers");
  seasonSelect.onchange = async () => {
    const season = seasonSelect.value;
    ranking.innerHTML = skeletonRows(6);
    try {
      const rows = season ? await api(`/stats/top-scorers?limit=10&season=${encodeURIComponent(season)}`) : scorers;
      if (seasonSelect.value === season) ranking.innerHTML = scorersList(rows);
    } catch (err) {
      if (seasonSelect.value === season) ranking.innerHTML = empty(err.message);
    }
  };
  // Example questions use real names from the scorers list (the assistant looks players up by name).
  const lastFinished = tournaments.find((t) => t.status === "finished");  // newest first
  view.querySelector("#featured").after(assistantPanel({ examples: [
    ...scorers.slice(0, 2).map((r, i) => i ? `Расскажи статистику игрока ${r.player_name}` : `Сколько голов забил ${r.player_name} в этом году?`),
    ...(lastFinished ? [`Кто стал чемпионом ${lastFinished.name} ${lastFinished.season}?`] : []),
  ] }));
  const list = view.querySelector("#recent-matches");
  const more = view.querySelector(".recent-more");
  const errorBox = view.querySelector("#recent-error");
  let offset = recent.length;
  more.onclick = async () => {
    more.disabled = true;
    errorBox.hidden = true;
    try {
      const next = await recentPage(offset);
      const batch = next.slice(0, pageSize);
      offset += batch.length;
      const seen = new Set(recent.map((m) => m.id));
      recent = recent.concat(batch.filter((m) => !seen.has(m.id)));
      list.innerHTML = matchesByDay(recent);
      more.hidden = next.length <= pageSize;
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
    } finally {
      more.disabled = false;
    }
  };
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

const TOURNAMENT_FILTERS = [["", "Все"], ["upcoming", "Предстоящие"], ["ongoing", "Идут"], ["finished", "Завершённые"]];
const STATUS_ORDER = { ongoing: 0, upcoming: 1, finished: 2 };  // running tournaments are shown first

async function pageTournaments() {
  const tournaments = await cached("/tournaments");
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const status = params.get("status") || "";
  const state = { q: params.get("q") || "", sort: params.get("sort") === "old" ? "old" : "new" };
  // Search and sort change the list in place; the address keeps them (without a page reload) for the back button.
  const address = (changes = {}) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ status, q: state.q.trim(), sort: state.sort === "old" ? "old" : "", ...changes }))
      if (value) next.set(key, value);
    return "#/tournaments" + (next.toString() ? `?${next}` : "");
  };
  const chips = `<div class="chips" role="group" aria-label="Фильтр по статусу">${TOURNAMENT_FILTERS.map(([value, label]) => {
    const count = value ? tournaments.filter((t) => t.status === value).length : tournaments.length;
    return `<button type="button" data-status="${value}" class="${value === status ? "active" : ""}" aria-pressed="${value === status}">${label} · ${count}</button>`;
  }).join("")}</div>`;
  const list = card("Турниры", html`<div class="filters">${chips}
      <input id="tour-search" class="input" type="search" placeholder="Поиск турнира или сезона…" aria-label="Поиск турнира"
        value="${esc(state.q)}" aria-controls="tour-results">
      <select id="tour-sort" class="select" aria-label="Сортировка по дате">
        <option value="new">Сначала новые</option><option value="old" ${state.sort === "old" ? "selected" : ""}>Сначала старые</option></select>
    </div><div id="tour-results"></div>`, '<span id="tour-count" aria-live="polite"></span>');
  const counts = new Map();
  const show = () => {
    const needle = state.q.trim().toLowerCase();
    const byDate = (x, y) => (state.sort === "old" ? x.start_date.localeCompare(y.start_date) : y.start_date.localeCompare(x.start_date));
    const shown = tournaments
      .filter((t) => (!status || t.status === status) && (!needle || `${t.name} ${t.season}`.toLowerCase().includes(needle)))
      .sort((x, y) => (STATUS_ORDER[x.status] ?? 3) - (STATUS_ORDER[y.status] ?? 3) || byDate(x, y));
    const box = view.querySelector("#tour-results");
    view.querySelector("#tour-count").textContent = `${shown.length} из ${tournaments.length}`;
    box.innerHTML = shown.length ? `<div class="tour-grid">${tournamentCards(shown)}</div>`
      : empty(needle ? "Турниры не найдены" : status ? "Турниров с таким статусом нет" : "Турниров пока нет");
    fillTournamentCounts(box, counts);
  };
  const wire = () => {
    view.querySelectorAll("[data-status]").forEach((b) => b.onclick = () => { location.hash = address({ status: b.dataset.status }); });
    const search = view.querySelector("#tour-search");
    const sort = view.querySelector("#tour-sort");
    search.addEventListener("input", () => { state.q = search.value; history.replaceState(null, "", address()); show(); });
    sort.addEventListener("change", () => { state.sort = sort.value; history.replaceState(null, "", address()); show(); });
    show();
  };
  if (!isAdmin()) { view.innerHTML = list; wire(); return; }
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
  wire();
  onSubmit(view.querySelector("#tournament-form"), async (data) => {
    const body = compact(data);
    if (body.max_teams) body.max_teams = Number(body.max_teams);
    const t = await api("/tournaments", { method: "POST", json: body });
    refreshTournaments();
    toast(`Турнир «${t.name}» создан`);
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
    <div class="pad">${tourPill(t.status)}
      · команд ${enrolled.length} из ${t.max_teams} · матчей ${t.match_count}<div class="hint">${hint}</div></div>
    <div class="actions-bar">${next ? `<button class="btn primary" data-t-action="${next[0]}">${next[1]}</button>` : ""}
      <button class="btn danger" data-t-action="delete">Удалить турнир</button></div>
    <div class="alert alert-box" id="t-alert" hidden></div>`);

  const rows = enrolled.map((x) => html`<div class="list-row">${teamBadge(x.name)}<div class="grow"><a href="#/team/${x.id}">${esc(x.name)}</a></div>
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
  const done = { start: "Турнир начат", finish: "Турнир завершён" };
  view.querySelectorAll("[data-t-action]").forEach((b) => b.onclick = async () => {
    const action = b.dataset.tAction;
    if (action === "delete" && !(await confirmDialog(`Удалить турнир «${t.name} ${t.season}»?`))) return;
    if (action === "finish" && !(await confirmDialog("Завершить турнир? После этого матчи назначать нельзя.",
      { confirmText: "Завершить", danger: false }))) return;
    b.disabled = true;
    try {
      if (action === "delete") {
        await api(`/tournaments/${t.id}`, { method: "DELETE" });
        refreshTournaments();
        toast("Турнир удалён");
        location.hash = "#/tournaments";
        return;
      }
      await api(`/tournaments/${t.id}/${action}`, { method: "POST" });
      refreshTournaments();
      toast(done[action]);
      await reload();
    } catch (err) { showAlert(alertBox, err.message); b.disabled = false; }
  });
  view.querySelectorAll("[data-withdraw]").forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await api(`/tournaments/${t.id}/teams/${b.dataset.withdraw}`, { method: "DELETE" }); toast("Команда снята с турнира"); await reload(); }
    catch (err) { showAlert(alertBox, err.message); b.disabled = false; }
  });
  const enrollForm = view.querySelector("#enroll-form");
  if (enrollForm) onSubmit(enrollForm, async ({ team_id }) => {
    await api(`/tournaments/${t.id}/teams`, { method: "POST", json: { team_id: Number(team_id) } });
    toast("Команда заявлена");
    await reload();
  });
  const matchForm = view.querySelector("#match-form");
  if (matchForm) onSubmit(matchForm, async (data) => {
    const body = compact(data);
    body.home_team_id = Number(body.home_team_id);
    body.away_team_id = Number(body.away_team_id);
    body.kickoff = toKickoff(body.kickoff);
    const m = await api(`/tournaments/${t.id}/matches`, { method: "POST", json: body });
    toast("Матч назначен");
    location.hash = `#/match/${m.id}`;
  });
}

/** The champion: winner of the last final, otherwise the top of a league table (null if neither is known). */
/** [team id, name] of the winner of the tournament's final, or null. Only when exactly one final pair is
 *  recorded: some leagues label their last matchday "Final", and those matches don't name a champion. */
function finalWinner(matches) {
  const finals = matches.filter((m) => m.stage === "Final");
  if (new Set(finals.map((m) => [m.home_team_id, m.away_team_id].sort().join("-"))).size !== 1) return null;
  const final = finals.filter((m) => m.status === "finished").pop();
  const w = final ? winner(final) : null;
  if (!w || w === "draw") return null;
  return w === "home" ? [final.home_team_id, final.home_team_name] : [final.away_team_id, final.away_team_name];
}
async function tournamentChampion(t, matches) {
  const fromFinal = finalWinner(matches);
  if (fromFinal) return fromFinal;
  // A cup whose final is not recorded (yet) has no champion: its group-stage leader is not the winner.
  if (t.stages.some((s) => ["Round of 16", "Quarter-final", "Semi-final", "Final"].includes(s))) return null;
  if (!t.stages.some((s) => s.startsWith("Tour"))) return null;
  const table = await api(`/tournaments/${t.id}/standings?stage_prefix=Tour`).catch(() => []);
  return table[0] ? [table[0].team_id, table[0].team_name] : null;
}

/** "Обзор" tab: the key numbers, the champion or leader, the best scorers and the latest / next matches. */
async function tournamentOverview(t, matches) {
  const finished = matches.filter((m) => m.status === "finished");
  const goals = finished.reduce((sum, m) => sum + m.home_score + m.away_score, 0);
  const [champion, scorers] = await Promise.all([
    t.status === "upcoming" ? null : tournamentChampion(t, matches),
    api(`/tournaments/${t.id}/top-scorers?limit=3`),
  ]);
  const upcoming = matches.filter((m) => m.status === "scheduled" || m.status === "live").slice(0, 5);
  const latest = finished.slice(-5).reverse();
  const myTeam = currentUser?.role === "manager" && currentUser.teams?.[0];
  const entry = t.status === "upcoming" && myTeam ? card("Заявка на турнир", html`<div class="pad">
      Идёт приём заявок. Подать или отозвать заявку можно на странице вашей команды
      <a class="link" href="#/team/${myTeam.id}">${esc(myTeam.name)} →</a></div>`) : "";
  const numbers = [["Команд", t.team_count], ["Матчей", t.match_count], ["Сыграно", t.finished_match_count],
    ["Голов", goals], ["Голов за матч", finished.length ? (goals / finished.length).toFixed(1) : "—"]];
  const championTitle = t.status === "finished" ? "Чемпион" : "Лидер";
  const bracketLink = hasBracket(t) ? moreLink(`#/tournament/${t.id}/bracket`, "Сетка") : "";
  return html`<div class="grid-2">
    <div>
      ${card("О турнире", `<div class="stat-grid fit">${numbers.map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("")}</div>
        <div class="legend">${fmtDay(t.start_date)} — ${fmtDay(t.end_date)} · голы по официальному счёту завершённых матчей</div>`)}
      ${entry}
      ${upcoming.length ? card("Ближайшие матчи", upcoming.map((m) => matchRow(m, { showDate: true })).join("")) : ""}
      ${card("Последние результаты", latest.length ? latest.map((m) => matchRow(m, { showDate: true })).join("") : empty("Матчей ещё не было"),
        moreLink(`#/tournament/${t.id}/matches`, "Все матчи"))}
    </div>
    <div>
      ${champion ? card(championTitle, html`<div class="champ"><span class="icon" aria-hidden="true">🏆</span>
          <div class="grow">${teamLink(champion[0], champion[1])}</div></div>`, bracketLink)
        : t.status === "finished" && hasBracket(t) ? card("Чемпион", empty("Финал не записан в протоколах"), bracketLink) : ""}
      ${card("Лучшие бомбардиры", scorersList(scorers), moreLink(`#/tournament/${t.id}/scorers`, "Все бомбардиры"))}
    </div>
  </div>`;
}

async function pageTournament(id, tab = "overview") {
  const [t, matches] = await Promise.all([api(`/tournaments/${id}`), api(`/tournaments/${id}/matches`)]);
  const tabs = [["overview", "Обзор"], ["matches", "Матчи"], ["table", "Таблица"], ["scorers", "Бомбардиры"]];
  if (hasBracket(t)) tabs.splice(2, 0, ["bracket", "Сетка"]);
  else if (tab === "bracket") tab = "overview";
  if (isAdmin()) tabs.push(["manage", "Управление"]);
  else if (tab === "manage") tab = "overview";
  let body = "";
  if (tab === "overview") {
    body = await tournamentOverview(t, matches);
  } else if (tab === "bracket") {
    body = await bracketTab(t);
  } else if (tab === "manage") {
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
      · ${tourPill(t.status)}</div></div></div>
    <div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? "active" : ""}">${l}</button>`).join("")}</div>
    ${body}`;
  view.querySelectorAll("[data-tab]").forEach((b) => b.onclick = () => { location.hash = `#/tournament/${id}/${b.dataset.tab}`; });
  view.querySelectorAll("[data-stage]").forEach((b) => b.onclick = () => {
    location.hash = `#/tournament/${id}/matches` + (b.dataset.stage ? `?stage=${encodeURIComponent(b.dataset.stage)}` : "");
  });
  if (tab === "manage") wireTournamentAdmin(t);
  if (tab === "overview" && t.status !== "upcoming") {
    const name = `${t.name} ${t.season}`;
    view.querySelector(".tabs").after(assistantPanel({ tournamentId: t.id, title: "Спросить о турнире", examples: [
      t.status === "finished" ? `Кто стал чемпионом ${name}?` : `Кто лидирует в ${name}?`,
      `Кто лучший бомбардир ${name}?`,
      ...(hasBracket(t) ? ["Как прошли полуфиналы?"] : []),
    ] }));
  }
  markSidebar(id);
}

/** The collapsible AI assistant (POST /assistant/ask). The page it is on goes with every question — `matchId`,
 *  `teamId`, `tournamentId`, or `playerId` (sent as the player "he" refers to) — so "this team" or "he" can be
 *  understood. `examples` are clickable sample questions with real names from the page. */
function assistantPanel({ matchId, teamId, tournamentId, playerId, title = "Спросить о турнирах, командах и игроках",
  examples = [] } = {}) {
  const panel = document.createElement("details");
  panel.className = "card match-assistant";
  panel.dataset.match = String(matchId);
  panel.innerHTML = html`<summary>
      <span class="assistant-mark" aria-hidden="true">✦</span>
      <span class="assistant-heading"><small>ИИ-помощник</small><strong>${esc(title)}</strong></span>
    </summary>
    <form class="form">
      <label>Ваш вопрос<input type="text" name="question" maxlength="600" required
        placeholder="${esc(examples[0] || "Задайте вопрос о турнире, команде или игроке")}" autocomplete="off"></label>
      ${examples.length ? `<div class="assistant-examples" aria-label="Примеры вопросов">${examples.map((q) =>
        `<button type="button" data-example="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : ""}
      <button class="btn primary" type="submit">Спросить</button>
      <div class="alert" role="alert" hidden></div>
    </form>
    <div class="assistant-result" aria-live="polite"></div>`;
  const output = panel.querySelector(".assistant-result");
  const input = panel.querySelector("input[name=question]");
  panel.querySelectorAll("[data-example]").forEach((b) => b.onclick = () => { input.value = b.dataset.example; input.focus(); });
  let previousPlayerId = playerId;
  onSubmit(panel.querySelector("form"), async ({ question }) => {
    output.innerHTML = '<div class="thinking"><span class="spinner" aria-hidden="true"></span>Ищу ответ в базе SDU Score…</div>';
    try {
      const { answer, sources } = await api("/assistant/ask", {
        method: "POST", json: { match_id: matchId, team_id: teamId, tournament_id: tournamentId,
          previous_player_id: previousPlayerId, question: question.trim() },
      });
      const playerSource = sources.length === 1 && /^#\/player\/(\d+)$/.exec(sources[0].href);
      previousPlayerId = playerSource ? Number(playerSource[1]) : playerId;
      output.innerHTML = html`<p>${esc(answer)}</p>${sources.length ? `<div class="assistant-sources">Источник:
        ${sources.map((s) => `<a class="link" href="${esc(s.href)}">${esc(s.label)}</a>`).join(" · ")}</div>` : ""}`;
    } catch (err) {
      output.textContent = "";
      throw err;
    }
  });
  return panel;
}

async function pageMatch(id) {
  const m = await api(`/matches/${id}`);
  const tournament = (await cached("/tournaments")).find((t) => t.id === m.tournament_id);
  const admin = isAdmin();
  const editingEvents = admin && m.status === "live";
  const [homePlayers, awayPlayers] = editingEvents
    ? await Promise.all([api(`/teams/${m.home_team_id}/players`), api(`/teams/${m.away_team_id}/players`)])
    : [[], []];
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
  if (location.hash.split("?")[0] !== `#/match/${id}`) return;
  // The scoreboard refreshes during live matches. Keep the question and answer mounted.
  if (view.querySelector(".match-assistant")?.dataset.match !== String(m.id)) {
    view.innerHTML = '<div id="match-header"></div><div id="match-body"></div>';
    view.querySelector("#match-header").after(assistantPanel({ matchId: m.id, title: "Спросить о матче или игроке",
      examples: ["Кто забил в этом матче?", "Кто получил карточку в этом матче?", "Кто лучший бомбардир турнира?"] }));
  }
  const statusText = m.status === "live" ? '<span class="pill live">● LIVE</span>' : STATUS_RU[m.status];
  view.querySelector("#match-header").innerHTML = html`
    <section class="card match-card">
      <div class="card-head"><a href="#/tournament/${m.tournament_id}">${esc(tournament ? `${tournament.name} ${tournament.season}` : "Турнир")}</a>
        <small>${esc(matchLabel(m))} · ${fmtDay(m.kickoff)}${kickoffTime(m) ? `, ${kickoffTime(m)}` : ""} · ${esc(m.venue)}</small>${favoriteButton(m)}</div>
      <div class="scoreboard">
        <a class="side" href="#/team/${m.home_team_id}">${teamBadge(m.home_team_name, "xl")}${esc(m.home_team_name)}</a>
        <div><div class="big">${m.status === "scheduled" ? "– : –" : `${m.home_score} : ${m.away_score}`}</div>
          <div class="status">${statusText}</div>${pens}</div>
        <a class="side" href="#/team/${m.away_team_id}">${teamBadge(m.away_team_name, "xl")}${esc(m.away_team_name)}</a>
      </div>
      ${["scheduled", "finished"].includes(m.status) ? `<div class="actions-bar fixture-actions">
        <button type="button" class="btn" id="preview-match">✦ Предматчевый ИИ-обзор</button>
        ${m.status === "finished" ? '<button type="button" class="btn" id="share-result">Поделиться результатом</button>' : ""}
      </div><div id="fixture-preview" class="assistant-result" aria-live="polite"></div>` : ""}
    </section>`;
  const preview = view.querySelector("#preview-match");
  if (preview) preview.onclick = async () => {
    const output = view.querySelector("#fixture-preview");
    preview.disabled = true;
    output.innerHTML = '<div class="thinking"><span class="spinner" aria-hidden="true"></span>Готовлю обзор…</div>';
    try {
      const { answer, sources } = await api(`/assistant/matches/${m.id}/preview`, { method: "POST" });
      output.innerHTML = `<p>${esc(answer)}</p>${sources.length ? `<details class="assistant-sources">
        <summary>Матчи для обзора (${sources.length})</summary>${sources.map(source =>
          `<div><a class="link" href="${esc(source.href)}">${esc(source.label)}</a></div>`).join("")}</details>` : ""}`;
      preview.hidden = true;
    } catch (err) { output.textContent = err.message; preview.disabled = false; }
  };
  const share = view.querySelector("#share-result");
  if (share) share.onclick = () => openResultCard(m, tournament);
  view.querySelector("#match-body").innerHTML = html`
    ${admin ? matchAdminCard(m, homePlayers, awayPlayers) : ""}
    <div class="grid-2">
      <div>${card("События матча", events.length ? `<div class="timeline">${rows}</div>
        <div class="legend"><span>⚽ гол</span><span><span class="card-y"></span> жёлтая</span><span><span class="card-r"></span> красная</span>
          <span>пас — голевая передача</span></div>` : empty(m.status === "scheduled" ? "Матч ещё не начался" : "Событий нет"))}</div>
      <div>
        ${events.length ? card("Статистика матча", matchStats(m, events) +
          '<div class="legend">Посчитано по событиям в протоколе; счёт на табло — официальный.</div>') : ""}
        ${card("Личные встречи", h2h.length ? h2h.slice(0, 10).map((x) => matchRow(x, { showDate: true })).join("") : empty("Раньше не встречались"))}
      </div>
    </div>`;
  if (admin) wireMatchAdmin(m);
  markSidebar(m.tournament_id);
  clearTimeout(liveTimer);
  if (m.status === "live" && !admin) {  // visitors see new goals and cards without reloading
    liveTimer = setTimeout(() => { if (location.hash === `#/match/${id}`) pageMatch(id).catch(() => {}); }, 20000);
  }
}

/** Home vs away numbers counted from the recorded events (goals, assists, own goals, cards). */
function matchStats(m, events) {
  const side = (e) => (e.team_id === m.home_team_id ? "home" : "away");
  const other = (s) => (s === "home" ? "away" : "home");
  const rows = [
    ["Голы в протоколе", (e) => (e.type === "goal" ? side(e) : e.type === "own_goal" ? other(side(e)) : null)],
    ["Голевые передачи", (e) => (e.type === "goal" && e.assist_player_id ? side(e) : null)],
    ["Автоголы", (e) => (e.type === "own_goal" ? side(e) : null)],
    ["Жёлтые карточки", (e) => (e.type === "yellow_card" ? side(e) : null)],
    ["Красные карточки", (e) => (e.type === "red_card" ? side(e) : null)],
  ];
  return `<div class="mstats">${rows.map(([label, pick]) => {
    const n = { home: 0, away: 0 };
    for (const e of events) { const s = pick(e); if (s) n[s]++; }
    const bar = n.home + n.away ? `<i style="flex:${n.home}"></i><i style="flex:${n.away}"></i>` : '<i class="none" style="flex:1"></i>';
    return `<div class="mstat"><b>${n.home}</b><span>${label}</span><b>${n.away}</b><div class="bar" aria-hidden="true">${bar}</div></div>`;
  }).join("")}</div>`;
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
  const confirmText = {
    delete: ["Удалить матч?", "Удалить", true],
    cancel: ["Отменить матч?", "Отменить матч", true],
    finish: ["Завершить матч? После этого счёт изменить нельзя.", "Завершить", false],
  };
  const done = { start: "Матч начался", cancel: "Матч отменён", finish: "Матч завершён" };
  view.querySelectorAll("[data-m-action]").forEach((b) => b.onclick = async () => {
    const action = b.dataset.mAction;
    const ask = confirmText[action];
    if (ask && !(await confirmDialog(ask[0], { confirmText: ask[1], danger: ask[2] }))) return;
    b.disabled = true;
    try {
      if (action === "delete") {
        await api(`/matches/${m.id}`, { method: "DELETE" });
        toast("Матч удалён");
        location.hash = `#/tournament/${m.tournament_id}/manage`;
        return;
      }
      await api(`/matches/${m.id}/${action}`, { method: "POST" });
      lastMinute = "";
      toast(done[action]);
      await reload();
    } catch (err) { showAlert(alertBox, err.message); b.disabled = false; }
  });
  const eventForm = view.querySelector("#event-form");
  if (eventForm) onSubmit(eventForm, async (data) => {
    const body = compact(data);
    for (const key of ["minute", "player_id", "assist_player_id"]) if (body[key]) body[key] = Number(body[key]);
    await api(`/matches/${m.id}/events`, { method: "POST", json: body });
    lastMinute = String(body.minute);
    toast("Событие добавлено");
    await reload();
  });
  const rescheduleForm = view.querySelector("#reschedule-form");
  if (rescheduleForm) onSubmit(rescheduleForm, async (data) => {
    const body = compact(data);
    body.kickoff = toKickoff(body.kickoff);
    await api(`/matches/${m.id}`, { method: "PATCH", json: body });
    toast("Матч перенесён");
    await reload();
  });
  view.querySelectorAll("[data-del-event]").forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog("Удалить это событие?"))) return;
    b.disabled = true;
    try { await api(`/matches/${m.id}/events/${b.dataset.delEvent}`, { method: "DELETE" }); toast("Событие удалено"); await reload(); }
    catch (err) { showAlert(view.querySelector("#event-form .alert"), err.message); b.disabled = false; }
  });
}

const TEAM_TABS = [["overview", "Обзор"], ["players", "Игроки"], ["matches", "Матчи"], ["analytics", "Аналитика"]];

async function pageTeam(id, tab = "overview") {
  const [team, matches, tournaments] = await Promise.all([api(`/teams/${id}`), api(`/teams/${id}/matches`), cached("/tournaments")]);
  const form = computeForm(matches)[team.id] || [];
  const their = tournaments.filter((t) => team.tournament_ids.includes(t.id));
  let body;
  if (tab === "players") body = await teamPlayersTab(team);
  else if (tab === "matches") body = teamMatchesTab(matches);
  else if (tab === "analytics") body = await teamAnalyticsTab(team, their);
  else {
    tab = "overview";
    const [stats, scorers, users] = await Promise.all([
      api(`/teams/${id}/stats`), api(`/teams/${id}/top-scorers?limit=5`), isAdmin() ? api("/users") : [],
    ]);
    body = html`
      ${card("Статистика за всё время", `<div class="stat-grid">
        ${[["Матчи", stats.played], ["Победы", stats.wins], ["Ничьи", stats.draws], ["Поражения", stats.losses],
          ["Забито", stats.goals_for], ["Пропущено", stats.goals_against], ["Сухие", stats.clean_sheets],
          ["Жёлтые", stats.yellow_cards], ["Красные", stats.red_cards]]
          .map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("")}</div>`)}
      ${teamManageCard(team, users, tournaments)}
      <div class="grid-2">
        <div>${card("Последние матчи", matches.length ? [...matches].reverse().slice(0, 5).map((m) => matchRow(m, { showDate: true })).join("")
          : empty("Матчей нет"), moreLink(`#/team/${id}/matches`, "Все матчи"))}</div>
        <div>
          ${card("Лучшие бомбардиры", scorersList(scorers, { showTeam: false }), moreLink(`#/team/${id}/players`, "Все игроки"))}
          ${card("Турниры", their.map((t) => `<a class="list-row" href="#/tournament/${t.id}">${badge(short(t))}<div class="grow">${esc(t.name)} ${esc(t.season)}</div></a>`).join("") || empty("—"))}
        </div>
      </div>`;
  }
  view.innerHTML = html`
    <div class="hero">${teamBadge(team.name, "xl")}<div><h1>${esc(team.name)}</h1>
      <div class="sub">${team.faculty ? esc(team.faculty.name) + " · " : ""}${team.coach_name ? `тренер ${esc(team.coach_name)} · ` : ""}${their.length} турниров · ${team.players.length} игроков
      ${form.length ? ` · форма <span class="form">${form.slice(-5).map((f) => `<i class="${f.r}">${{ W: "В", D: "Н", L: "П" }[f.r]}</i>`).join("")}</span>` : ""}</div></div></div>
    <nav class="tabs" aria-label="Раздел команды">${TEAM_TABS.map(([k, l]) =>
      `<a href="#/team/${id}${k === "overview" ? "" : `/${k}`}" class="${k === tab ? "active" : ""}"${k === tab ? ' aria-current="page"' : ""}>${l}</a>`).join("")}</nav>
    ${body}`;
  if (tab === "overview") {
    wireTeamManage(team);
    const latest = [...their].sort((x, y) => y.start_date.localeCompare(x.start_date))[0];
    view.querySelector(".tabs").after(assistantPanel({ teamId: team.id, title: "Спросить о команде", examples: [
      `Как выступает ${team.name} за всё время?`, `Кто лучший бомбардир ${team.name}?`,
      ...(latest ? [`Как ${team.name} сыграла в ${latest.name} ${latest.season}?`] : []),
    ] }));
  }
  view.querySelector("#analytics-tournament")?.addEventListener("change", (e) => {
    location.hash = `#/team/${id}/analytics${e.target.value ? `?tournament=${e.target.value}` : ""}`;
  });
}

/** "Игроки": the current roster and what every player did for this team (GET /stats/players?team_id=). */
async function teamPlayersTab(team) {
  const page = await api(`/stats/players?team_id=${team.id}&limit=100`);
  const roster = card("Состав", team.players.length
    ? `<div class="roster">${[...team.players].sort((x, y) => (x.jersey_number ?? 999) - (y.jersey_number ?? 999)).map((p) => html`
        <a class="list-row" href="#/player/${p.id}"><span class="pos">${p.jersey_number ?? "–"}</span>
          <div class="grow"><b>${esc(p.full_name)}</b></div>
          ${p.position ? `<span class="pill">${esc(POSITION_RU[p.position] || p.position)}</span>` : ""}</a>`).join("")}</div>`
    : empty("Состав пока не заполнен"), `${team.players.length} игроков`);
  const more = page.total > page.items.length ? `<div class="legend">Показаны ${page.items.length} из ${page.total} игроков с наибольшим числом голов.</div>` : "";
  return `<div class="grid-2"><div>${card("Статистика игроков за команду", page.items.length
    ? playerStatsTable(page.items, { showTeam: false }) + more + PLAYER_STATS_LEGEND : empty("Игроков пока нет"), `${page.total}`)}</div>
    <div>${roster}</div></div>`;
}

/** "Аналитика" (GET /teams/{id}/analytics): rates, the last results, results by tournament and the leading
 *  players, for all time or for one tournament (?tournament=ID in the address). Charts come from charts.js. */
async function teamAnalyticsTab(team, their) {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const chosen = their.find((t) => String(t.id) === params.get("tournament"));
  const a = await api(`/teams/${team.id}/analytics${chosen ? `?tournament_id=${chosen.id}` : ""}`);
  const options = [...their].sort((x, y) => y.start_date.localeCompare(x.start_date)).map((t) =>
    `<option value="${t.id}"${t === chosen ? " selected" : ""}>${esc(t.name)} ${esc(t.season)}</option>`).join("");
  const filter = `<div class="filters"><select id="analytics-tournament" class="select" aria-label="Турнир">
    <option value="">Все турниры</option>${options}</select></div>`;
  const title = chosen ? `Итоги · ${esc(chosen.name)} ${esc(chosen.season)}` : "Итоги за всё время";
  if (!a.played) return card(title, filter + empty("Сыгранных матчей нет"));

  const numbers = [["Матчей", a.played], ["Побед", `${fmtDecimal(a.win_rate, 1)}%`], ["Забито за матч", fmtDecimal(a.goals_for_per_match, 2)],
    ["Пропущено за матч", fmtDecimal(a.goals_against_per_match, 2)], ["Сухих матчей", a.clean_sheets]];
  const summary = card(title, html`${filter}
    <div class="stat-grid fit">${numbers.map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("")}</div>
    <div class="pad">${resultSplit(a.wins, a.draws, a.losses)}</div>
    <div class="legend">Результаты — по официальному счёту завершённых матчей: ничья с серией пенальти считается ничьей.
      Цифры игроков — только за эту команду; матчи игрока — те, где у него есть гол, пас или карточка.</div>`);
  const form = card("Последние матчи", `<div class="pad">${formChips(a.last_matches)}</div>
    <div class="legend">Слева — раньше, справа — последний матч. Нажмите на букву, чтобы открыть матч.</div>`, `${a.last_matches.length}`);
  const byTournament = a.by_tournament.length > 1 ? card("По турнирам", html`<div class="table-wrap"><table class="by-tournament">
      <thead><tr><th class="l">Турнир</th><th title="Матчи">И</th><th title="Победы">В</th><th title="Ничьи">Н</th>
        <th title="Поражения">П</th><th title="Забито : пропущено">Голы</th><th class="l">Победы, %</th></tr></thead>
      <tbody>${[...a.by_tournament].reverse().map((t) => html`<tr>
        <td class="l"><a href="#/team/${team.id}/analytics?tournament=${t.tournament_id}">${esc(t.tournament_name)} ${esc(t.season)}</a></td>
        <td>${t.played}</td><td>${t.wins}</td><td>${t.draws}</td><td>${t.losses}</td><td>${t.goals_for}:${t.goals_against}</td>
        <td class="l">${percentBar(t.played ? (t.wins / t.played) * 100 : null)}</td></tr>`).join("")}</tbody></table></div>`,
    `${a.by_tournament.length}`) : "";
  const leaders = (titleText, list, key) => card(titleText, a[list].length ? rankBars(a[list], key) : empty("Нет данных"));
  const cards = card("Карточки", a.most_cards.length ? a.most_cards.map((p) => html`<a class="list-row" href="#/player/${p.player_id}">
      <span class="grow">${esc(p.player_name)}</span>
      <span title="Жёлтые карточки"><span class="card-y"></span> ${p.yellow_cards}</span>
      <span title="Красные карточки"><span class="card-r"></span> ${p.red_cards}</span></a>`).join("") : empty("Карточек нет"),
    `${a.yellow_cards} ЖК · ${a.red_cards} КК`);
  return html`${summary}${byTournament}
    <div class="grid-2">
      <div>${form}${leaders("Бомбардиры", "top_scorers", "goals")}${cards}</div>
      <div>${leaders("Ассистенты", "top_assists", "assists")}${leaders("Больше всего матчей", "most_matches", "matches")}</div>
    </div>`;
}

/** "Матчи": upcoming fixtures first, then every played match (newest first). */
function teamMatchesTab(matches) {
  const upcoming = matches.filter((m) => m.status === "scheduled" || m.status === "live");
  const played = matches.filter((m) => m.status === "finished" || m.status === "cancelled").reverse();
  return `${upcoming.length ? card("Предстоящие матчи", upcoming.map((m) => matchRow(m, { showDate: true })).join(""), `${upcoming.length}`) : ""}
    ${card("Сыгранные матчи", played.length ? played.map((m) => matchRow(m, { showDate: true })).join("") : empty("Матчей ещё не было"), `${played.length}`)}`;
}

async function pagePlayer(id) {
  const player = await api(`/players/${id}`);
  const [stats, matches, team] = await Promise.all([
    api(`/players/${id}/stats`), api(`/players/${id}/matches`), api(`/teams/${player.team_id}`),
  ]);
  view.innerHTML = html`
    <div class="hero">${badge(player.full_name, "xl")}<div><h1>${esc(player.full_name)}
        ${player.jersey_number ? `<span class="jersey" title="Номер">${player.jersey_number}</span>` : ""}</h1>
      <div class="sub">${teamLink(team.id, team.name)}${player.position ? ` · ${esc(POSITION_RU[player.position] || player.position)}` : ""}</div>
      ${stats.teams.length > 1 ? `<div class="sub">Также играл за: ${stats.teams.slice(1).map((t) => `<a href="#/team/${t.id}">${esc(t.name)}</a>`).join(", ")}</div>` : ""}</div></div>
    ${card("Статистика", `<div class="stat-grid">
      ${[["Голы", stats.goals], ["Ассисты", stats.assists], ["Гол+пас", stats.goals + stats.assists], ["Матчи с событиями", stats.matches_with_events],
        ["Жёлтые", stats.yellow_cards], ["Красные", stats.red_cards], ["Автоголы", stats.own_goals]]
        .map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("")}</div>`,
      moreLink(`#/players/compare?a=${player.id}`, "Сравнить"))}
    ${card("История матчей", matches.length ? matches.map((m) => matchRow(m, { showDate: true })).join("") : empty("Нет матчей"), `${matches.length}`)}`;
  view.querySelector(".hero").after(assistantPanel({ playerId: player.id, title: "Спросить об игроке", examples: [
    `Сколько голов забил ${player.full_name} в этом году?`, `Какая статистика у ${player.full_name} за карьеру?`,
  ] }));
}

/** Switch between the Teams, Players and player comparison pages. */
const peopleTabs = (active) => `<nav class="tabs" aria-label="Раздел">${[["#/teams", "Команды"], ["#/players", "Игроки"], ["#/players/compare", "Сравнение"]]
  .map(([href, label]) => `<a href="${href}" class="${href === active ? "active" : ""}"${href === active ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;

const winShare = (t) => (t.played ? t.wins / t.played : -1);
const TEAM_SORTS = [
  ["name", "По названию", (x, y) => x.team_name.localeCompare(y.team_name)],
  ["played", "По числу матчей", (x, y) => y.played - x.played],
  ["wins", "По победам", (x, y) => y.wins - x.wins],
  ["share", "По проценту побед", (x, y) => winShare(y) - winShare(x) || y.played - x.played],
];

async function pageTeams() {
  // GET /stats/teams: every team with roster size and all-time results in one request.
  const [teams, faculties] = await Promise.all([api("/stats/teams"), cached("/faculties")]);
  const facultyCode = Object.fromEntries(faculties.map((f) => [f.id, f.code]));
  view.innerHTML = peopleTabs("#/teams") + card("Команды", html`
    <div class="filters">
      <input id="team-filter" class="input" type="search" aria-label="Поиск команды по названию"
        placeholder="Поиск команды по названию…" aria-controls="team-results">
      ${faculties.length ? `<select id="team-faculty" class="select" aria-label="Факультет"><option value="">Все факультеты</option>
        ${faculties.map((f) => `<option value="${f.id}">${esc(f.code)} — ${esc(f.name)}</option>`).join("")}</select>` : ""}
      <select id="team-sort" class="select" aria-label="Сортировка">${TEAM_SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
    </div>
    <div id="team-results"></div>
    <div class="legend">Матчи и результаты — по официальному счёту завершённых матчей; игроки — текущий состав.</div>`,
    '<span id="team-count" aria-live="polite"></span>');
  const input = view.querySelector("#team-filter");
  const faculty = view.querySelector("#team-faculty");
  const sort = view.querySelector("#team-sort");
  const results = view.querySelector("#team-results");
  const count = view.querySelector("#team-count");

  function filterTeams() {
    const query = input.value.trim().toLowerCase();
    const fid = faculty?.value || "";
    const order = TEAM_SORTS.find(([v]) => v === sort.value)[2];
    const shown = teams.filter((team) => team.team_name.toLowerCase().includes(query) && (!fid || String(team.faculty_id) === fid))
      .sort((x, y) => order(x, y) || x.team_name.localeCompare(y.team_name));
    count.textContent = shown.length === teams.length ? String(teams.length) : `${shown.length} из ${teams.length}`;
    results.innerHTML = shown.length
      ? `<div class="team-grid">${shown.map((t) => html`<a href="#/team/${t.team_id}">${teamBadge(t.team_name)}
          <span>${esc(t.team_name)}${facultyCode[t.faculty_id] ? `<small>${esc(facultyCode[t.faculty_id])}</small>` : ""}
            <small class="team-numbers">Игроков ${t.players} · Матчей ${t.played}</small>
            <small class="team-numbers"><span class="w">${t.wins} В</span> · ${t.draws} Н · <span class="l">${t.losses} П</span></small>
          </span></a>`).join("")}</div>`
      : empty(query || fid ? "Команды не найдены" : "Команд пока нет");
  }
  input.addEventListener("input", filterTeams);
  faculty?.addEventListener("change", filterTeams);
  sort.addEventListener("change", filterTeams);
  filterTeams();
}

const PLAYER_SORTS = [["goals", "По голам"], ["assists", "По передачам"], ["goal_contributions", "По голам + передачам"],
  ["matches", "По матчам"], ["yellow_cards", "По жёлтым"], ["red_cards", "По красным"], ["name", "По имени"]];
const PLAYER_STATS_LEGEND = `<div class="legend">М — матчи, в которых у игрока есть гол, пас или карточка: составов в протоколах нет.
  ЖК / КК — жёлтые и красные карточки.</div>`;

/** Players with goals, assists, matches and cards (rows of GET /stats/players). `start` numbers the rows. */
function playerStatsTable(rows, { showTeam = true, start = 0, sort = "goals" } = {}) {
  const cols = [["goals", "Г", "Голы"], ["assists", "П", "Голевые передачи"], ["matches", "М", "Матчи с событиями"],
    ["yellow_cards", "ЖК", "Жёлтые карточки"], ["red_cards", "КК", "Красные карточки"]];
  const sorted = (key) => (key === sort || (sort === "goal_contributions" && (key === "goals" || key === "assists")) ? ' class="sorted"' : "");
  return `<div class="table-wrap"><table class="player-stats">
    <thead><tr><th>#</th><th class="l">Игрок</th>${cols.map(([key, short, title]) => `<th title="${title}"${sorted(key)}>${short}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r, i) => html`<tr>
      <td><span class="pos ${start + i < 3 && sort !== "name" ? "top" : ""}">${start + i + 1}</span></td>
      <td class="l"><div class="team-cell player-cell">${badge(r.player_name)}<div>
        <a href="#/player/${r.player_id}"><b>${esc(r.player_name)}</b></a>
        ${showTeam ? `<a class="sub-line" href="#/team/${r.team_id}">${teamBadge(r.team_name, "sm")}${esc(r.team_name)}</a>` : ""}</div></div></td>
      ${cols.map(([key]) => `<td${sorted(key)}>${key === "goals" ? `<b>${r[key]}</b>` : r[key]}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

async function pagePlayers() {
  const [teams, tournaments] = await Promise.all([cached("/teams"), cached("/tournaments")]);
  const seasons = [...new Set(tournaments.map((t) => t.season))].sort().reverse();
  view.innerHTML = peopleTabs("#/players") + card("Игроки", html`
    <div class="filters">
      <input id="player-search" class="input" type="search" placeholder="Поиск игрока по имени…" aria-label="Поиск игрока по имени">
      <select id="player-team" class="select" aria-label="Команда"><option value="">Все команды</option>
        ${[...teams].sort((x, y) => x.name.localeCompare(y.name)).map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select>
      <select id="player-season" class="select" aria-label="Сезон"><option value="">Все сезоны</option>
        ${seasons.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select>
      <select id="player-sort" class="select" aria-label="Сортировка">${PLAYER_SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
    </div>
    <div id="player-results" aria-live="polite">${skeletonRows(8)}</div>
    <div class="alert error alert-box" role="alert" hidden></div>
    <button class="recent-more" type="button" hidden>Показать ещё</button>
    ${PLAYER_STATS_LEGEND}<div class="legend">Под именем — команда, где игрок играет сейчас; цифры — за все его команды
      (если выбрана команда — только за неё).</div>`, '<span id="player-count" aria-live="polite"></span>');
  const search = view.querySelector("#player-search");
  const team = view.querySelector("#player-team");
  const season = view.querySelector("#player-season");
  const sort = view.querySelector("#player-sort");
  const box = view.querySelector("#player-results");
  const count = view.querySelector("#player-count");
  const errorBox = view.querySelector(".alert");
  const more = view.querySelector(".recent-more");
  const pageSize = 25;
  let request = 0, timer, shown = [];

  // GET /stats/players: one page at a time; "Показать ещё" adds the next page.
  async function load(reset) {
    const mine = reset ? ++request : request;  // only the newest filter's answers are shown
    if (reset) { shown = []; box.innerHTML = skeletonRows(6); }
    more.disabled = true;
    errorBox.hidden = true;
    try {
      const q = search.value.trim();
      const params = new URLSearchParams({ sort: sort.value, limit: String(pageSize), offset: String(shown.length) });
      if (q.length >= 2) params.set("search", q);
      if (team.value) params.set("team_id", team.value);
      if (season.value) params.set("season", season.value);
      const page = await api(`/stats/players?${params}`);
      if (mine !== request) return;
      shown = shown.concat(page.items);
      count.textContent = page.total ? `${shown.length} из ${page.total}` : "0";
      box.innerHTML = shown.length ? playerStatsTable(shown, { sort: sort.value }) : empty(q.length >= 2 ? "Игроки не найдены" : "С такими фильтрами игроков нет");
      more.hidden = shown.length >= page.total;
    } catch (err) {
      if (mine !== request) return;
      if (!shown.length) box.innerHTML = "";
      errorBox.textContent = err.message;
      errorBox.hidden = false;
    } finally {
      more.disabled = false;
    }
  }
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => load(true), 300); });
  [team, season, sort].forEach((select) => select.addEventListener("change", () => load(true)));
  more.onclick = () => load(false);
  await load(true);
}

const MATCH_FILTERS = [["", "Все"], ["finished", "Завершённые"], ["live", "Live"], ["scheduled", "Запланированные"], ["cancelled", "Отменённые"]];

async function pageMatches() {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
  const values = { status: params.get("status") || "", tournament: params.get("tournament") || "",
    team: params.get("team") || "", from: isDate(params.get("from")) ? params.get("from") : "",
    to: isDate(params.get("to")) ? params.get("to") : "" };
  const { status } = values;
  const go = (changes) => {  // filters live in the address, so the back button and links keep them
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...values, ...changes })) if (value) next.set(key, value);
    location.hash = "#/matches" + (next.toString() ? `?${next}` : "");
  };
  const selects = await matchFilterSelects(values);  // tournament and team (calendar.js)
  const filtered = Object.values(values).some(Boolean);
  view.innerHTML = matchesTabs("#/matches") + card("Все матчи", html`
    <div class="filters">
      <div class="chips" role="group" aria-label="Статус матча">${MATCH_FILTERS.map(([value, label]) =>
        `<button type="button" data-mstatus="${value}" class="${value === status ? "active" : ""}" aria-pressed="${value === status}">${label}</button>`).join("")}</div>
      ${selects}
      <span class="date-range"><label for="mf-from">С</label><input id="mf-from" class="input date" type="date" value="${values.from}"
          max="${values.to}"><label for="mf-to">по</label><input id="mf-to" class="input date" type="date" value="${values.to}" min="${values.from}"></span>
      ${filtered ? '<a class="btn small ghost" href="#/matches">Сбросить</a>' : ""}
    </div>
    <div id="all-matches">${skeletonRows(8)}</div>
    <div class="alert error alert-box" role="alert" hidden></div>
    <button class="recent-more" type="button" hidden>Показать ещё</button>`);
  view.querySelectorAll("[data-mstatus]").forEach((b) => b.onclick = () => go({ status: b.dataset.mstatus }));
  wireMatchFilters(go);
  view.querySelector("#mf-from").onchange = (e) => go({ from: e.target.value });
  view.querySelector("#mf-to").onchange = (e) => go({ to: e.target.value });
  const list = view.querySelector("#all-matches");
  const errorBox = view.querySelector(".alert");
  const more = view.querySelector(".recent-more");
  const pageSize = 20;
  let shown = [];
  async function loadMore() {
    more.disabled = true;
    errorBox.hidden = true;
    try {
      const query = new URLSearchParams({ newest_first: "true", limit: String(pageSize + 1), offset: String(shown.length) });
      for (const [key, value] of matchApiFilters(values)) query.set(key, value);
      if (values.from) query.set("date_from", `${values.from}T00:00:00`);  // both days are included
      if (values.to) query.set("date_to", `${values.to}T23:59:59.999999`);
      const next = await api(`/matches?${query}`);
      shown = shown.concat(next.slice(0, pageSize));
      list.innerHTML = matchesByDay(shown);
      more.hidden = next.length <= pageSize;
    } catch (err) {
      if (!shown.length) list.innerHTML = "";
      errorBox.textContent = err.message;
      errorBox.hidden = false;
    } finally {
      more.disabled = false;
    }
  }
  more.onclick = loadMore;
  await loadMore();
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
const authBox = (title, body) => `<div class="auth-wrap">${card(title, html`
  ${favoriteReturnTo ? '<p class="pad">Войдите в аккаунт, чтобы сохранять матчи в избранное.</p>' : ""}
  <div class="auth-provider">
    <div id="google-button"><button class="google-unavailable" type="button" disabled>Продолжить с Google</button></div>
    <div class="hint" role="status"></div>
    <div class="auth-divider">или через email</div>
  </div>${body}`)}</div>`;

let googleLibrary;
async function finishGoogleLogin({ credential }) {
  const button = view.querySelector("#google-button");
  if (!button) return;
  const message = button.nextElementSibling;
  try {
    message.textContent = "Выполняется вход…";
    const result = await api("/auth/google", { method: "POST", json: { credential } });
    if (!button.isConnected) return;
    await setSession(result.access_token, result.user);
  } catch (err) { message.textContent = err.message; }
}

function loadGoogleLibrary(clientId) {
  if (!googleLibrary) {
    googleLibrary = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.onload = () => {
        const identity = window.google.accounts.id;
        identity.initialize({ client_id: clientId, ux_mode: "popup", callback: finishGoogleLogin });
        resolve(identity);
      };
      script.onerror = () => {
        script.remove();
        googleLibrary = null;
        reject(new Error("Не удалось загрузить вход через Google. Можно войти через email."));
      };
      document.head.append(script);
    });
  }
  return googleLibrary;
}

async function renderGoogleLogin() {
  const button = view.querySelector("#google-button");
  const message = button.nextElementSibling;
  try {
    const { client_id } = await api("/auth/google/config");
    if (!client_id) {
      message.textContent = "Вход через Google пока не настроен.";
      return;
    }
    const googleId = await loadGoogleLibrary(client_id);
    if (!button.isConnected) return;
    button.replaceChildren();
    googleId.renderButton(button, { type: "standard", text: "continue_with", locale: "ru",
      theme: "outline", size: "large", width: Math.min(400, button.clientWidth) });
  } catch (err) { message.textContent = err.message; }
}

async function pageLogin() {
  if (currentUser) { location.hash = "#/account"; return; }
  view.innerHTML = authBox("Вход", html`<form class="form" id="login-form">
      <label>Логин или email<input name="username" autocomplete="username" required></label>
      <label>Пароль<input name="password" type="password" autocomplete="current-password" required></label>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Войти</button>
      <div class="muted">Нет аккаунта? <a class="link" href="#/register">Зарегистрироваться</a></div>
    </form>`);
  renderGoogleLogin();
  onSubmit(view.querySelector("#login-form"), async (data) => {
    const res = await api("/auth/login", { method: "POST", form: data });
    await setSession(res.access_token, res.user);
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
      <div class="hint">Новый аккаунт — «Зритель»: смотрите все матчи и сохраняйте избранное.
        Менеджером команды вас может сделать администратор.</div>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Создать аккаунт</button>
      <div class="muted">Уже есть аккаунт? <a class="link" href="#/login">Войти</a></div>
    </form>`);
  renderGoogleLogin();
  onSubmit(view.querySelector("#register-form"), async ({ password2, ...data }) => {
    if (data.password !== password2) throw new Error("Пароли не совпадают");
    await api("/auth/register", { method: "POST", json: compact(data) });
    const res = await api("/auth/login", { method: "POST", form: { username: data.username, password: data.password } });
    await setSession(res.access_token, res.user);
  });
}

const ROLES = ["viewer", "manager", "admin"];
const ROLE_RU = { viewer: "Зритель", manager: "Менеджер команды", admin: "Администратор" };
const rolePill = (role) => `<span class="pill ${role === "admin" ? "admin" : role === "manager" ? "upcoming" : ""}">${ROLE_RU[role] || esc(role)}</span>`;
const RIGHTS_RU = {
  admin: "Полный доступ: факультеты, турниры, расписание, live-события, команды и их менеджеры, роли и блокировка пользователей.",
  manager: "Вы можете создать одну свою команду (или получить её от администратора), менять её данные и состав и подавать заявки на турниры.",
  viewer: "Вы можете смотреть все матчи, турниры, команды и игроков и добавлять матчи в избранное. Чтобы вести свою команду, попросите администратора сделать вас менеджером.",
};

async function pageAccount() {
  if (!authToken) { location.hash = "#/login"; return; }
  const me = await api("/auth/me");
  currentUser = me;
  renderAccountNav();
  const admin = me.role === "admin";
  const manager = me.role === "manager";
  const [faculties, users, favorites] = await Promise.all([
    cached("/faculties"), admin ? api("/users") : [], api("/favorites").catch(() => null),
  ]);
  const teams = me.teams.length
    ? me.teams.map((t) => `<a class="list-row" href="#/team/${t.id}">${teamBadge(t.name)}<div class="grow">${esc(t.name)}</div><span class="muted">${admin || manager ? "управлять →" : "открыть →"}</span></a>`).join("")
    : empty(admin ? "Вы не менеджер ни одной команды (как администратор вы управляете всеми)"
      : manager ? "У вас пока нет команды — создайте её ниже" : "Зрители не управляют командами");
  let teamTools = "";
  if (admin) teamTools = card("Новая команда", teamForm(faculties, managerSelect(users)));
  else if (manager && !me.teams.length) teamTools = card("Создать свою команду", teamForm(faculties));
  else if (!manager) teamTools = card("Как стать менеджером команды", html`<div class="pad">
      Менеджер создаёт свою команду, ведёт её состав и подаёт заявки на турниры. Эту роль даёт
      <b>администратор</b>: попросите его сделать вас менеджером — после этого здесь появится форма
      «Создать свою команду».</div>`);
  view.innerHTML = html`
    <div class="hero">${userAvatar(me, "lg")}<div><h1>${esc(me.full_name || me.username)}</h1>
      <div class="sub">@${esc(me.username)} · ${esc(me.email)} · ${rolePill(me.role)}</div></div>
      <button class="btn ghost push" id="logout-btn">Выйти</button></div>
    <div class="grid-2">
      <div>
        ${accountShortcuts(me)}
        ${card("Мои команды", teams, `${me.teams.length}`)}
        ${teamTools}
        ${favoritesCard(favorites)}
      </div>
      <div>
        ${profileCard(me)}
        ${passwordCard(me)}
      </div>
    </div>
    ${admin ? `<div id="users-card">${usersCard(me, users)}</div>` : ""}
    ${admin ? `<div id="faculties-card">${facultiesCard(faculties)}</div>` : ""}`;

  view.querySelector("#logout-btn").onclick = logout;
  view.querySelectorAll("[data-jump]").forEach((b) => b.onclick = () => document.getElementById(b.dataset.jump)?.scrollIntoView({ block: "start" }));
  if (admin) wireFaculties();
  const teamFormEl = view.querySelector("#team-form");
  if (teamFormEl) onSubmit(teamFormEl, async (data) => {
    const body = compact(data);
    for (const key of ["faculty_id", "owner_id"]) if (body[key]) body[key] = Number(body[key]);
    const team = await api("/teams", { method: "POST", json: body });
    delete cache["/teams"];
    toast(`Команда «${team.name}» создана`);
    location.hash = `#/team/${team.id}`;
  });
  wireProfile(me);
  wireUserActions();
}

/** Shortcuts on the account page: the admin panel for administrators, the own team for managers. */
function accountShortcuts(me) {
  const row = (label, hint, arrow) => `<div class="grow"><b>${label}</b><div class="muted">${hint}</div></div><span class="muted" aria-hidden="true">${arrow}</span>`;
  const link = (href, label, hint) => `<a class="list-row" href="${href}">${row(label, hint, "→")}</a>`;
  const jump = (id, label, hint) => `<button type="button" class="list-row as-link" data-jump="${id}">${row(label, hint, "↓")}</button>`;
  if (me.role === "admin") return card("Админ-панель", [
    jump("users-card", "Пользователи и роли", "Сделать менеджером, заблокировать, удалить"),
    link("#/tournaments", "Турниры", "Создать турнир, принять заявки, назначить матчи — вкладка «Управление»"),
    link("#/matches?status=scheduled", "Запланированные матчи", "Начать матч и вести счёт в live"),
    jump("faculties-card", "Факультеты", "Добавить, переименовать или удалить факультет"),
  ].join(""), "администратор");
  const team = me.teams[0];
  if (me.role === "manager" && team) return card("Моя команда", [
    link(`#/team/${team.id}`, esc(team.name), "Данные команды, состав и заявки на турниры"),
    link(`#/team/${team.id}/players`, "Игроки", "Состав и статистика игроков за команду"),
    link("#/tournaments?status=upcoming", "Открытые турниры", "Турниры, на которые можно подать заявку"),
  ].join(""), "менеджер");
  return "";
}

/** The newest favourite matches (GET /favorites); `favorites` is null if they could not be loaded. */
function favoritesCard(favorites) {
  if (favorites == null) return "";
  const body = favorites.length ? favorites.slice(0, 5).map((m) => matchRow(m, { showDate: true })).join("")
    : empty("Добавляйте матчи звёздочкой ☆ — они появятся здесь");
  return card("Избранные матчи", body, favorites.length > 5 ? moreLink("#/favorites", `Все ${favorites.length}`) : `${favorites.length}`);
}

function teamForm(faculties, ownerSelect = "") {
  return html`<form class="form" id="team-form">
    <label>Название<input name="name" required minlength="2" maxlength="60"></label>
    <div class="row">
      <label>Факультет<select name="faculty_id"><option value="">—</option>
        ${faculties.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select></label>
      <label>Тренер<input name="coach_name" maxlength="60"></label>
    </div>
    ${ownerSelect ? `<label>Менеджер команды${ownerSelect}</label>` : ""}
    <div class="alert" hidden></div>
    <button class="btn primary" type="submit">Создать команду</button>
    <div class="hint">${ownerSelect
      ? "Менеджер сможет менять данные команды, её состав и заявки на турниры. Команду можно дать только менеджеру."
      : "У менеджера может быть только одна команда — вы станете её менеджером."}</div>
  </form>`;
}

function profileCard(me) {
  return card("Профиль", html`
    <div class="profile-photo">${userAvatar(me, "xl")}
      <div class="grow"><b>Фото профиля</b>
        <div class="hint">JPEG, PNG или WebP — мы обрежем его до квадрата 256×256. Фото видите только вы и администраторы.</div>
        <div class="row-actions">
          <label class="btn small">Загрузить фото<input type="file" id="avatar-input" accept="image/jpeg,image/png,image/webp" hidden></label>
          ${me.avatar_updated_at ? '<button class="btn small danger" type="button" id="avatar-remove">Удалить фото</button>' : ""}
        </div></div></div>
    <div class="alert alert-box" id="avatar-alert" hidden></div>
    <form class="form" id="profile-form">
      <label>Логин<input name="username" required minlength="3" maxlength="30" pattern="[A-Za-z0-9_.]+"
        title="Латинские буквы, цифры, _ и ." autocomplete="username" value="${esc(me.username)}"></label>
      <label>Имя и фамилия<input name="full_name" maxlength="100" autocomplete="name" value="${esc(me.full_name || "")}"></label>
      <div class="alert" hidden></div>
      <button class="btn primary" type="submit">Сохранить профиль</button>
    </form>
    <div class="kv">
      <div class="muted">Email</div><div>${esc(me.email)}</div>
      <div class="muted">Роль</div><div>${rolePill(me.role)}</div>
      <div class="muted">Вход</div><div>${me.google_account ? "через Google" : "логин и пароль"}</div>
      <div class="muted">С нами с</div><div>${fmtDay(me.created_at)}</div>
    </div><div class="pad muted">${RIGHTS_RU[me.role] || ""}</div>`);
}

function passwordCard(me) {
  if (me.google_account) return card("Пароль", `<div class="pad muted">Вы входите через Google — пароль для этого аккаунта не нужен.</div>`);
  return card("Сменить пароль", html`<form class="form" id="password-form">
    <label>Текущий пароль<input name="current_password" type="password" autocomplete="current-password" required></label>
    <label>Новый пароль<input name="new_password" type="password" autocomplete="new-password" required minlength="8"></label>
    <label>Повторите новый пароль<input name="new_password2" type="password" autocomplete="new-password" required></label>
    <div class="hint">Минимум 8 символов, хотя бы одна буква и одна цифра.</div>
    <div class="alert" hidden></div>
    <button class="btn" type="submit">Сменить пароль</button>
  </form>`);
}

function wireProfile(me) {
  onSubmit(view.querySelector("#profile-form"), async (data) => {
    await api("/auth/me", { method: "PATCH", json: { username: data.username.trim(), full_name: data.full_name.trim() || null } });
    toast("Профиль сохранён");
    await pageAccount();
  });
  const passwordForm = view.querySelector("#password-form");
  if (passwordForm) onSubmit(passwordForm, async ({ new_password2, ...data }) => {
    if (data.new_password !== new_password2) throw new Error("Пароли не совпадают");
    await api("/auth/me/password", { method: "POST", json: data });
    passwordForm.reset();
    showAlert(passwordForm.querySelector(".alert"), "Пароль изменён. На других устройствах входите с новым паролем.", true);
  });
  const photoAlert = view.querySelector("#avatar-alert");
  const input = view.querySelector("#avatar-input");
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    photoAlert.hidden = true;
    try {
      const upload = new FormData();
      upload.append("file", await shrinkPhoto(file), "avatar.jpg");
      await api("/auth/me/avatar", { method: "PUT", upload });
      toast("Фото обновлено");
      await pageAccount();
    } catch (err) { showAlert(photoAlert, err.message); }
    finally { input.value = ""; }
  };
  const remove = view.querySelector("#avatar-remove");
  if (remove) remove.onclick = async () => {
    if (!(await confirmDialog("Удалить фото профиля?"))) return;
    remove.disabled = true;
    try { await api("/auth/me/avatar", { method: "DELETE" }); toast("Фото удалено"); await pageAccount(); }
    catch (err) { showAlert(photoAlert, err.message); remove.disabled = false; }
  };
}

/** Teams go only to managers (or admins); the current owner stays in the list even if they are a viewer now. */
function managerSelect(users, selected = null) {
  const options = users.filter((u) => u.id === selected || (u.is_active && u.role !== "viewer")).map((u) =>
    `<option value="${u.id}" ${u.id === selected ? "selected" : ""}>${esc(u.username)}${u.full_name ? ` — ${esc(u.full_name)}` : ""}${u.role === "manager" ? "" : ` (${ROLE_RU[u.role].toLowerCase()})`}</option>`);
  return `<select name="owner_id"><option value="">— без менеджера —</option>${options.join("")}</select>`;
}

function usersCard(me, users) {
  const rows = users.map((u) => {
    const self = u.id === me.id;
    const role = self ? rolePill(u.role) : html`<select class="role-select" data-set-role="${u.id}" aria-label="Роль ${esc(u.username)}">
        ${ROLES.map((r) => `<option value="${r}" ${r === u.role ? "selected" : ""}>${ROLE_RU[r]}</option>`).join("")}</select>`;
    const actions = self ? `<span class="muted">это вы</span>` : html`
      <button class="btn small ${u.is_active ? "danger" : ""}" data-user="${u.id}" data-set-active="${!u.is_active}">
        ${u.is_active ? "Заблокировать" : "Разблокировать"}</button>`;
    return html`<tr>
      <td>${u.id}</td>
      <td class="l"><div class="user-cell">${userAvatar(u)}<div><b>${esc(u.username)}</b>
        <div class="muted">${esc(u.email)}${u.google_account ? " · Google" : ""} · с ${fmtDay(u.created_at)}</div></div></div></td>
      <td>${role}</td>
      <td>${u.is_active ? '<span class="pill ok">активен</span>' : '<span class="pill live">заблокирован</span>'}</td>
      <td class="l actions">${actions}</td></tr>`;
  }).join("");
  return card("Пользователи (администратор)", html`<div class="table-wrap"><table>
      <thead><tr><th>ID</th><th class="l">Пользователь</th><th>Роль</th><th>Статус</th><th class="l">Действия</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <div class="pad hint">Зритель — только смотрит; менеджер — ведёт одну свою команду; администратор — управляет всем.</div>
      <div class="alert" id="users-alert" hidden></div>`, `${users.length}`);
}
function wireUserActions() {
  const save = async (control, userId, body) => {
    control.disabled = true;
    try {
      await api(`/users/${userId}`, { method: "PATCH", json: body });
      toast("Изменения сохранены");
      await pageAccount();
    }
    catch (err) { showAlert(view.querySelector("#users-alert"), err.message); control.disabled = false; }
  };
  view.querySelectorAll("[data-set-active]").forEach((b) => b.onclick = () =>
    save(b, b.dataset.user, { is_active: b.dataset.setActive === "true" }));
  view.querySelectorAll("[data-set-role]").forEach((select) => select.onchange = () =>
    save(select, select.dataset.setRole, { role: select.value }));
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
  onSubmit(form, async (data) => { await api("/faculties", { method: "POST", json: data }); toast("Факультет добавлен"); await reload(); });
  view.querySelectorAll("[data-del-faculty]").forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog("Удалить факультет?"))) return;
    b.disabled = true;
    try { await api(`/faculties/${b.dataset.delFaculty}`, { method: "DELETE" }); toast("Факультет удалён"); await reload(); }
    catch (err) { showAlert(form.querySelector(".alert"), err.message); b.disabled = false; }
  });
}

function logout() {
  clearSession();
  toast("Вы вышли из аккаунта");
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
    toast("Игрок добавлен в состав");
    await pageTeam(team.id);
  });
  onSubmit(view.querySelector("#team-edit-form"), async (data) => {
    await api(`/teams/${team.id}`, { method: "PATCH", json: compact(data) });
    delete cache["/teams"];
    toast("Данные команды сохранены");
    await pageTeam(team.id);
  });
  view.querySelectorAll("[data-entry]").forEach((b) => b.onclick = async () => {
    const tid = b.dataset.entry;
    const entered = b.dataset.entered === "true";
    b.disabled = true;
    try {
      if (entered) await api(`/tournaments/${tid}/teams/${team.id}`, { method: "DELETE" });
      else await api(`/tournaments/${tid}/teams`, { method: "POST", json: { team_id: team.id } });
      toast(entered ? "Заявка отозвана" : "Заявка подана");
      await pageTeam(team.id);
    } catch (err) { showAlert(view.querySelector("#entry-alert"), err.message); b.disabled = false; }
  });
  const ownerForm = view.querySelector("#owner-form");
  if (ownerForm) {
    onSubmit(ownerForm, async ({ owner_id }) => {
      await api(`/teams/${team.id}`, { method: "PATCH", json: { owner_id: owner_id ? Number(owner_id) : null } });
      await pageTeam(team.id);
      toast("Менеджер сохранён");
    });
    view.querySelector("#delete-team").onclick = async () => {
      if (!(await confirmDialog(`Удалить команду «${team.name}»?`))) return;
      try {
        await api(`/teams/${team.id}`, { method: "DELETE" });
        delete cache["/teams"];
        toast("Команда удалена");
        location.hash = "#/account";
      } catch (err) { showAlert(ownerForm.querySelector(".alert"), err.message); }
    };
  }
  view.querySelectorAll("[data-remove-player]").forEach((b) => b.onclick = async () => {
    if (!(await confirmDialog("Удалить игрока из состава?"))) return;
    b.disabled = true;
    try { await api(`/players/${b.dataset.removePlayer}`, { method: "DELETE" }); toast("Игрок удалён"); await pageTeam(team.id); }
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
  box.innerHTML = html`<a class="user-chip" href="#/account" title="Мой аккаунт">${userAvatar(currentUser)}
      <span class="name">${esc(currentUser.username)}</span>${currentUser.role === "admin" ? '<span class="pill admin">admin</span>' : ""}</a>
    <button class="btn ghost" id="nav-logout">Выйти</button>`;
  box.querySelector("#nav-logout").onclick = logout;
}

async function initSession() {
  if (authToken) {
    try {
      currentUser = await api("/auth/me");
      if (location.hash !== "#/favorites") await loadFavorites();
    }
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
themeSwitch.checked = document.documentElement.dataset.theme === "dark";  // light is the default theme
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
// Global search: teams and players come from the API (?search=), tournaments are filtered here (only ~10 of them),
// and for the first team found we show its latest matches (the API has no text search for matches).
let searchTimer;
let searchRequest = 0;
search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = search.value.trim();
  if (q.length < 2) { results.hidden = true; return; }
  results.innerHTML = '<div class="state thinking"><span class="spinner" aria-hidden="true"></span>Поиск…</div>';
  results.hidden = false;
  searchTimer = setTimeout(async () => {
    const mine = ++searchRequest;  // ignore answers to older, slower requests
    try {
      const [teams, players, tournaments, allTeams] = await Promise.all([
        api(`/teams?search=${encodeURIComponent(q)}`), api(`/players?search=${encodeURIComponent(q)}`),
        cached("/tournaments"), cached("/teams"),
      ]);
      const needle = q.toLowerCase();
      const foundTournaments = tournaments.filter((t) => `${t.name} ${t.season}`.toLowerCase().includes(needle));
      const teamMatches = teams.length ? await api(`/matches?team_id=${teams[0].id}&newest_first=true&limit=3`) : [];
      if (mine !== searchRequest) return;
      const teamNames = Object.fromEntries(allTeams.map((t) => [t.id, t.name]));
      const group = (title, items) => (items.length ? `<div class="group">${title}</div>${items.join("")}` : "");
      results.innerHTML = [
        group("Команды", teams.slice(0, 6).map((t) => `<a href="#/team/${t.id}">${teamBadge(t.name)}${esc(t.name)}</a>`)),
        group("Игроки", players.slice(0, 8).map((p) => `<a href="#/player/${p.id}">${badge(p.full_name)}<span>${esc(p.full_name)} <span class="muted">· ${esc(teamNames[p.team_id] || "")}</span></span></a>`)),
        group("Турниры", foundTournaments.slice(0, 5).map((t) => `<a href="#/tournament/${t.id}">🏆<span>${esc(t.name)} <span class="muted">· ${esc(t.season)}</span></span></a>`)),
        group(teams.length ? `Матчи · ${esc(teams[0].name)}` : "Матчи", teamMatches.map((m) => `<a href="#/match/${m.id}"><span class="muted">${fmtShort(m.kickoff)}</span>
          <span>${esc(m.home_team_name)} ${m.status === "scheduled" ? "–" : `${m.home_score}:${m.away_score}`} ${esc(m.away_team_name)}</span></a>`)),
      ].join("") || `<div class="state">Ничего не найдено по запросу «${esc(q)}»</div>`;
    } catch (err) {
      if (mine === searchRequest) results.innerHTML = `<div class="state">${esc(err.message)}</div>`;
    }
  }, 250);
});
results.addEventListener("click", () => { results.hidden = true; search.value = ""; });

const routes = [
  [/^#?\/?$/, pageHome],
  [/^#\/tournaments$/, pageTournaments],
  [/^#\/tournament\/(\d+)(?:\/(overview|matches|bracket|table|scorers|manage))?/, pageTournament],
  [/^#\/match\/(\d+)$/, pageMatch],
  [/^#\/team\/(\d+)(?:\/(overview|players|matches|analytics))?$/, pageTeam],
  [/^#\/teams$/, pageTeams],
  [/^#\/favorites$/, pageFavorites],
  [/^#\/player\/(\d+)$/, pagePlayer],
  [/^#\/players$/, pagePlayers],
  [/^#\/players\/compare$/, pagePlayersCompare],
  [/^#\/matches$/, pageMatches],
  [/^#\/matches\/upcoming$/, pageUpcoming],
  [/^#\/matches\/calendar$/, pageCalendar],
  [/^#\/login$/, pageLogin],
  [/^#\/register$/, pageRegister],
  [/^#\/account$/, pageAccount],
];
/** The menu item to highlight. Tournament pages belong to "Турниры", match pages to "Матчи", player pages to
 *  "Игроки" (or "Команды" in a menu without that item). */
function navTarget(hash, hrefs) {
  const path = hash.split("?")[0];
  if (/^#?\/?$/.test(path)) return "#/";
  if (/^#\/tournaments?\b/.test(path)) return "#/tournaments";
  if (/^#\/players?\b/.test(path)) return hrefs.includes("#/players") ? "#/players" : "#/teams";
  if (/^#\/teams?\b/.test(path)) return "#/teams";
  if (/^#\/match(es)?\b/.test(path)) return "#/matches";
  if (/^#\/favorites\b/.test(path)) return "#/favorites";
  return null;
}
function markNav(hash) {
  for (const nav of document.querySelectorAll(".topnav, .menu-links")) {
    const links = [...nav.querySelectorAll("a")];
    const target = navTarget(hash, links.map((a) => a.getAttribute("href")));
    for (const a of links) {
      const active = a.getAttribute("href") === target;
      a.classList.toggle("active", active);
      if (active) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    }
  }
}
async function router() {
  for (const panel of headerPanels) panel.open = false;
  clearTimeout(liveTimer);
  const hash = location.hash || "#/";
  if (hash !== "#/login" && hash !== "#/register") favoriteReturnTo = null;
  markNav(hash);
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
