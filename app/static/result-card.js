"use strict";

async function drawResultCard(match, tournament) {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 640;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 1080, 640);
  gradient.addColorStop(0, "#28234e");
  gradient.addColorStop(1, "#101223");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1080, 640);
  ctx.fillStyle = "#ffb35a";
  ctx.fillRect(48, 48, 6, 38);

  function label(text, x, y, size, color, maxWidth, align = "center", weight = 700) {
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.font = `${weight} ${size}px system-ui, sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, maxWidth);
  }

  async function drawTeam(name, x) {
    const crest = teamCrest(name);
    const image = new Image();
    if (crest) image.src = crest.src;
    let loaded = false;
    if (crest) {
      try { await image.decode(); loaded = true; } catch (_) { /* Use team initials. */ }
    }
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x - 80, 207, 160, 160, loaded ? 22 : 80);
    ctx.clip();
    if (loaded && crest.x != null) {
      const side = image.naturalWidth / 5.0565;
      ctx.drawImage(image, (image.naturalWidth - side) * crest.x / 100,
        (image.naturalHeight - side) * crest.y / 100, side, side, x - 80, 207, 160, 160);
    } else if (loaded) {
      ctx.drawImage(image, x - 80, 207, 160, 160);
    } else {
      ctx.fillStyle = `hsl(${hue(name)} 55% 38%)`;
      ctx.fillRect(x - 80, 207, 160, 160);
      label(teamInitials(name), x, 287, 60, "#fff", 130);
    }
    ctx.restore();
    label(name, x, 421, 42, "#fff", 350);
  }

  label("SDU Score", 72, 67, 34, "#ffbd6c", 420, "left");
  label("ФИНАЛЬНЫЙ СЧЁТ", 1032, 67, 22, "#e2deef", 400, "right");
  await Promise.all([drawTeam(match.home_team_name, 228), drawTeam(match.away_team_name, 852)]);
  label(`${match.home_score} : ${match.away_score}`, 540, 286, 88, "#fff", 292);
  if (match.home_penalties != null && match.away_penalties != null) {
    label(`пен. ${match.home_penalties} : ${match.away_penalties}`, 540, 365, 26, "#ffbd6c", 270);
  }
  ctx.fillStyle = "#504c66";
  ctx.fillRect(48, 506, 984, 2);
  label(tournament ? `${tournament.name} · ${tournament.season}` : "SDU Score", 48, 565, 30, "#fff", 635, "left");
  label(fmtDay(match.kickoff), 1032, 565, 26, "#dedcec", 306, "right", 500);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error()), "image/png"));
}

async function openResultCard(match, tournament) {
  const dialog = document.createElement("dialog");
  dialog.className = "result-dialog";
  dialog.setAttribute("aria-labelledby", "result-dialog-title");
  dialog.innerHTML = `<div class="card-head"><strong id="result-dialog-title">Поделиться результатом</strong>
    <button type="button" class="btn small" data-close aria-label="Закрыть">✕</button></div>
    <div class="pad" role="status">Готовлю карточку…</div>
    <div class="actions-bar"><a class="btn primary" data-save hidden>Скачать PNG</a>
    <button class="btn" data-send hidden>Поделиться…</button></div>`;
  document.body.append(dialog);
  dialog.showModal();
  const close = () => dialog.close();
  dialog.querySelector("[data-close]").onclick = close;
  window.addEventListener("hashchange", close);
  let url;
  dialog.onclose = () => {
    window.removeEventListener("hashchange", close);
    if (url) URL.revokeObjectURL(url);
    dialog.remove();
  };
  const status = dialog.querySelector("[role=status]");
  try {
    const blob = await drawResultCard(match, tournament);
    if (!dialog.open) return;
    url = URL.createObjectURL(blob);
    const preview = new Image();
    preview.alt = `${match.home_team_name} ${match.home_score} : ${match.away_score} ${match.away_team_name}`;
    preview.src = url;
    status.before(preview);
    status.hidden = true;
    const save = dialog.querySelector("[data-save]");
    save.download = `sdu-score-match-${match.id}.png`;
    save.href = url;
    save.hidden = false;
    const file = new File([blob], save.download, { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) {
      const send = dialog.querySelector("[data-send]");
      send.hidden = false;
      send.onclick = async () => {
        try { await navigator.share({ files: [file], title: preview.alt }); }
        catch (err) {
          if (err.name !== "AbortError") {
            status.textContent = "Не удалось поделиться. Скачайте PNG.";
            status.hidden = false;
          }
        }
      };
    }
  } catch (_) {
    status.textContent = "Не удалось создать карточку. Закройте окно и попробуйте снова.";
    status.hidden = false;
  }
}
