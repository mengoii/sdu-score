// SDU Score — player comparison: #/players/compare?a=ID&b=ID.
// Two slots: find a player in each, then GET /stats/players/compare shows their all-time numbers side by side.
// The numbers are the ones of the players directory and the player pages. Uses the helpers of app.js
// (api, cached, html, esc, card, badge, teamBadge, peopleTabs, toast, assistantPanel), loaded before a page opens.

/** [key, label, better]: `better` marks the larger value; cards and own goals are shown without a "winner". */
const COMPARE_ROWS = [
  ["goals", "Голы", true], ["assists", "Голевые передачи", true], ["goal_contributions", "Гол + пас", true],
  ["matches", "Матчи с событиями", true], ["goals_per_match", "Голов за матч", true],
  ["yellow_cards", "Жёлтые карточки", false], ["red_cards", "Красные карточки", false], ["own_goals", "Автоголы", false],
];

/** One line of the comparison: both values with bars that grow from the middle. */
function compareRow([key, label, better], a, b) {
  const x = a[key], y = b[key];
  const max = Math.max(x ?? 0, y ?? 0);
  const width = (v) => (max ? Math.round(((v ?? 0) / max) * 100) : 0);
  const lead = !better || x == null || y == null || x === y ? "" : x > y ? "lead-a" : "lead-b";
  const show = (v) => (v == null ? "—" : key === "goals_per_match" ? v.toFixed(2).replace(".", ",") : String(v));
  return html`<div class="cmp-row ${lead} ${better ? "" : "neutral"}">
    <div class="cmp-label">${label}</div>
    <div class="cmp-bars">
      <b class="cmp-val a">${show(x)}</b>
      <div class="cmp-bar a"><span style="width:${width(x)}%"></span></div>
      <div class="cmp-bar b"><span style="width:${width(y)}%"></span></div>
      <b class="cmp-val b">${show(y)}</b>
    </div></div>`;
}

async function pagePlayersCompare() {
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const slots = { a: null, b: null };  // {player_id, player_name, team_id, team_name}
  const editing = { a: false, b: false };  // «Заменить»: show the search while the old player is kept
  const teams = await cached("/teams");

  // Players from the address: their name and current team (the numbers come from the compare request).
  await Promise.all(["a", "b"].map(async (side) => {
    const id = Number(params.get(side));
    if (!Number.isInteger(id) || id <= 0) return;
    try {
      const p = await api(`/players/${id}`);
      slots[side] = { player_id: p.id, player_name: p.full_name, team_id: p.team_id,
        team_name: teams.find((t) => t.id === p.team_id)?.name || "" };
    } catch (err) {
      toast(err.status === 404 ? `Игрок с номером ${id} не найден` : err.message, "error");
    }
  }));
  if (slots.a && slots.b && slots.a.player_id === slots.b.player_id) slots.b = null;

  view.innerHTML = peopleTabs("#/players/compare") + card("Сравнение игроков", html`
    <div class="compare-slots"><div class="cmp-slot" data-side="a"></div><div class="cmp-vs" aria-hidden="true">vs</div>
      <div class="cmp-slot" data-side="b"></div></div>
    <div id="compare-result" aria-live="polite"></div>
    <div class="legend">Все турниры и все команды игрока. Матчи — те, где у игрока есть гол, пас или карточка: составов
      в протоколах нет. Голов за матч = голы / такие матчи. Выделено большее значение; карточки и автоголы не выделяются.</div>`,
    '<button type="button" class="btn small ghost" id="compare-clear">Очистить</button>');
  const result = view.querySelector("#compare-result");
  let searchRequest = 0, timer;

  // The AI assistant under the comparison; the example uses the chosen players, else the two best scorers.
  const pair = slots.a && slots.b ? [slots.a.player_name, slots.b.player_name]
    : (await api("/stats/top-scorers?limit=2").catch(() => [])).map((r) => r.player_name);
  view.append(assistantPanel({ title: "Спросить о сравнении игроков",
    examples: pair.length === 2 ? [`Сравни ${pair[0]} и ${pair[1]}`, `Кто забивает чаще: ${pair[0]} или ${pair[1]}?`] : [] }));

  function syncAddress() {
    const query = new URLSearchParams();
    for (const side of ["a", "b"]) if (slots[side]) query.set(side, slots[side].player_id);
    const text = query.toString();
    history.replaceState(null, "", `#/players/compare${text ? `?${text}` : ""}`);
  }

  function renderSlot(side) {
    const box = view.querySelector(`.cmp-slot[data-side="${side}"]`);
    const player = slots[side];
    if (player && !editing[side]) {
      box.innerHTML = html`<div class="cmp-player">${badge(player.player_name, "lg")}<div class="grow">
          <a href="#/player/${player.player_id}" class="cmp-name">${esc(player.player_name)}</a>
          <a class="sub-line" href="#/team/${player.team_id}">${teamBadge(player.team_name, "sm")}${esc(player.team_name)}</a></div>
        <button type="button" class="btn small" data-replace>Заменить</button></div>`;
      box.querySelector("[data-replace]").onclick = () => { editing[side] = true; renderSlot(side); };
      return;
    }
    box.innerHTML = html`<div class="cmp-search">
        <input class="input" type="search" placeholder="Найти игрока…" aria-label="Игрок ${side === "a" ? 1 : 2}"
          autocomplete="off" aria-controls="cmp-results-${side}">
        ${editing[side] ? '<button type="button" class="btn small ghost" data-cancel>Отмена</button>' : ""}</div>
      <div class="cmp-results" id="cmp-results-${side}"></div>`;
    const input = box.querySelector("input");
    const list = box.querySelector(".cmp-results");
    box.querySelector("[data-cancel]")?.addEventListener("click", () => { editing[side] = false; renderSlot(side); });
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { list.innerHTML = ""; return; }
      timer = setTimeout(async () => {
        const mine = ++searchRequest;
        const other = slots[side === "a" ? "b" : "a"]?.player_id;
        try {
          const page = await api(`/stats/players?${new URLSearchParams({ search: q, limit: "8" })}`);
          if (mine !== searchRequest || !list.isConnected) return;
          const rows = page.items.filter((r) => r.player_id !== other);
          list.innerHTML = rows.length ? rows.map((r) => html`<button type="button" class="list-row as-link" data-pick="${r.player_id}">
              ${badge(r.player_name)}<span class="grow"><b>${esc(r.player_name)}</b>
              <span class="sub-line">${teamBadge(r.team_name, "sm")}${esc(r.team_name)} · голов: ${r.goals}</span></span></button>`).join("")
            : empty("Игроки не найдены");
          list.querySelectorAll("[data-pick]").forEach((button) => button.onclick = () => {
            const row = rows.find((r) => r.player_id === Number(button.dataset.pick));
            slots[side] = { player_id: row.player_id, player_name: row.player_name, team_id: row.team_id, team_name: row.team_name };
            editing[side] = false;
            update();
          });
        } catch (err) {
          if (mine === searchRequest && list.isConnected) list.innerHTML = empty(err.message);
        }
      }, 250);
    });
    if (editing[side] || (side === "b" && slots.a) || (side === "a" && !slots.a)) input.focus();
  }

  async function renderResult() {
    if (!slots.a || !slots.b) {
      result.innerHTML = empty(slots.a || slots.b ? "Выберите второго игрока" : "Выберите двух игроков, чтобы сравнить их статистику");
      return;
    }
    result.innerHTML = skeletonRows(6);
    try {
      const [a, b] = await api(`/stats/players/compare?ids=${slots.a.player_id}&ids=${slots.b.player_id}`);
      Object.assign(slots.a, { team_id: a.team_id, team_name: a.team_name });
      Object.assign(slots.b, { team_id: b.team_id, team_name: b.team_name });
      const head = html`<div class="cmp-head"><span>${badge(a.player_name, "sm")}<span>${esc(a.player_name)}</span></span>
        <span><span>${esc(b.player_name)}</span>${badge(b.player_name, "sm")}</span></div>`;
      result.innerHTML = `<div class="compare-table">${head}${COMPARE_ROWS.map((row) => compareRow(row, a, b)).join("")}</div>`;
    } catch (err) {
      result.innerHTML = empty(err.message);
    }
  }

  function update() {
    syncAddress();
    renderSlot("a");
    renderSlot("b");
    renderResult();
  }
  view.querySelector("#compare-clear").onclick = () => {
    slots.a = slots.b = null;
    editing.a = editing.b = false;
    update();
  };
  update();
}
