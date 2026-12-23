// BotArena UI — five screens over one deterministic engine.
// Arena (live playback), Replay (from seed, with hash), Leaderboard
// (round-robin), Version compare, Developer (interface + JSON).
// No network, no libraries: DOM + one canvas chart, system fonts.

import {
  playDuel, roundRobin, compareVersions, explainEntry, reasonText,
  exportDuel, importDuel, hashLog, START_CAPACITY,
} from './engine.js';
import { BUILT_IN_BOTS, botById, makeCustomBot } from './bots.js';

const $ = (id) => document.getElementById(id);
const esc = (text) => String(text).replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));

// ------------------------------------------------------------- registry
const customParams = { marginShare: 0.4, minPerUnit: 1.2, latePush: true };
function allBots() {
  return [...BUILT_IN_BOTS, makeCustomBot(customParams)];
}
function getBot(id) {
  return id === 'werkstatt' ? makeCustomBot(customParams) : botById(id) ?? BUILT_IN_BOTS[0];
}
function fillBotSelect(select, selectedId, { includeCustom = true } = {}) {
  const bots = includeCustom ? allBots() : BUILT_IN_BOTS;
  select.innerHTML = bots
    .map((bot) => `<option value="${bot.id}"${bot.id === selectedId ? ' selected' : ''}>${esc(bot.name)}</option>`)
    .join('');
}

// --------------------------------------------------------- duel viewing
// A viewer is a precomputed duel plus a cursor (0..60 revealed orders).
// Because duels are deterministic, "live" playback and replay are the
// same thing: stepping a cursor over a log that cannot change.
function flatEntries(duel) {
  return duel.legs.flatMap((leg, legIdx) =>
    leg.entries.map((entry) => ({ ...entry, leg: legIdx + 1 })));
}
/** Which of [botA, botB] (0/1) won a flat entry, or null. */
function winnerAB(entry) {
  if (entry.winnerSeat === null) return null;
  return entry.leg === 1 ? entry.winnerSeat : 1 - entry.winnerSeat;
}
function stateAt(duel, cursor) {
  const flat = flatEntries(duel);
  const revealed = flat.slice(0, cursor);
  const scores = [0, 0];
  const wins = [0, 0];
  for (const entry of revealed) {
    const w = winnerAB(entry);
    if (w !== null) { scores[w] += entry.profit; wins[w]++; }
  }
  const last = revealed[revealed.length - 1] ?? null;
  // Capacity belongs to the leg of the last revealed order (it resets
  // for leg 2); before order 1 both trucks are full.
  let capacity = [START_CAPACITY, START_CAPACITY];
  if (last) {
    capacity = last.leg === 1
      ? [...last.capacityAfter]
      : [last.capacityAfter[1], last.capacityAfter[0]];
  }
  return { flat, revealed, last, scores, wins, capacity };
}

function seatCardHTML(duel, side, cursor) {
  const bot = getBot(duel.bots[side]);
  const name = duel.botNames[side];
  const state = stateAt(duel, cursor);
  const leg = state.last ? state.last.leg : 1;
  // Leg scores count revealed orders only — no spoiling leg 2 early.
  const legScores = [0, 0];
  for (const entry of state.revealed) {
    if (winnerAB(entry) === side) legScores[entry.leg - 1] += entry.profit;
  }
  const seatNo = leg === 1 ? side + 1 : 2 - side;
  const isWinner = cursor === 60 && duel.winner === side;
  const last = state.last;
  let lastBid = '<span>Waiting for order 1…</span>';
  if (last) {
    const seatIdx = last.leg === 1 ? side : 1 - side;
    const bid = last.bids[seatIdx];
    const verdict = last.verdicts[seatIdx];
    const pill = winnerAB(last) === side
      ? '<span class="pill win">won +' + last.profit + '</span>'
      : verdict === 'valid'
        ? '<span class="pill lose">outbid</span>'
        : `<span class="pill pass">${esc(reasonText(verdict))}</span>`;
    lastBid = `Order ${last.index + 1}: <b>${bid === null ? 'pass' : 'bid ' + bid}</b>${pill}`;
  }
  return `<div class="seat-card${isWinner ? ' winner' : ''}" style="--bot:${bot.color ?? '#2f8fe8'}">
    <div class="seat-top"><span class="seat-name">${esc(name)}</span>
      <span class="seat-badge">Seat ${seatNo}${seatNo === 1 ? ' · tie priority' : ''}</span></div>
    <p class="seat-tagline">${esc(bot.tagline ?? '')}</p>
    <div class="big-score">${state.scores[side]} <small>points${cursor === 60 ? ' · final' : ' so far'}</small></div>
    <div class="meter-label"><span>Capacity · leg ${leg}</span>
      <span>${state.capacity[side]} / ${START_CAPACITY} units</span></div>
    <div class="capacity-bar" role="img" aria-label="${esc(name)} capacity ${state.capacity[side]} of ${START_CAPACITY}">
      <div class="capacity-fill" style="width:${(state.capacity[side] / START_CAPACITY) * 100}%"></div></div>
    <div class="seat-stats">
      <span>Orders won <b>${state.wins[side]}</b></span>
      <span>Leg 1 <b>${legScores[0]}</b></span>
      <span>Leg 2 <b>${legScores[1]}</b></span>
    </div>
    <div class="last-bid">${lastBid}</div>
  </div>`;
}

function stageHTML(duel, cursor) {
  const state = stateAt(duel, cursor);
  const [nameA, nameB] = duel.botNames;
  if (cursor === 0) {
    return `<div class="leg-label">Leg 1 · ${esc(nameA)} holds seat 1</div>
      <div class="order-title">${esc(nameA)} vs ${esc(nameB)}</div>
      <p class="order-sub">30 sealed-bid orders, then the same 30 again with seats swapped.<br>
      Press <b>Play</b> or step order by order. Seed <code>${esc(duel.seed)}</code> ·
      log hash <code>${duel.hash}</code></p>`;
  }
  const entry = state.last;
  const seatNames = entry.leg === 1 ? [nameA, nameB] : [nameB, nameA];
  const crates = Array.from({ length: entry.size }, (_, i) =>
    `<span class="crate" style="height:${26 + i * 6}px"></span>`).join('');
  const bidBox = (seatIdx) => {
    const bid = entry.bids[seatIdx];
    const took = entry.winnerSeat === seatIdx;
    const verdict = took
      ? `wins · profit +${entry.profit}`
      : reasonText(entry.verdicts[seatIdx]);
    return `<div class="bid-box${took ? ' took' : ''}">
      <div class="who">${esc(seatNames[seatIdx])} · seat ${seatIdx + 1}</div>
      <div class="amount">${bid === null ? 'pass' : bid}</div>
      <div class="verdict">${esc(verdict)}</div></div>`;
  };
  let banner = '';
  if (cursor === 60) {
    banner = duel.winner === null
      ? `<div class="final-banner"><span class="draw">Draw</span> ${duel.totals[0]} – ${duel.totals[1]}</div>`
      : `<div class="final-banner">${esc(duel.botNames[duel.winner])} wins ${duel.totals[duel.winner]} – ${duel.totals[1 - duel.winner]}</div>`;
  } else if (cursor === 30) {
    banner = `<div class="final-banner">Leg 1 done — seats swap for leg 2</div>`;
  }
  return `<div class="leg-label">Leg ${entry.leg} of 2 · order ${entry.index + 1} of 30</div>
    <div class="order-title">Size ${entry.size} · ceiling ${entry.ceiling}</div>
    <p class="order-sub">Delivery cost ${entry.cost} (3/unit) · a valid bid must beat ${entry.cost},
       stay ≤ ${entry.ceiling}, and fit the truck</p>
    <div class="order-visual" aria-hidden="true">${crates}</div>
    <div class="bid-row">${bidBox(0)}${bidBox(1)}</div>
    ${banner}
    <p class="why">${esc(explainEntry(entry, seatNames))}</p>`;
}

function stripHTML(duel, cursor) {
  const [botA, botB] = duel.bots.map(getBot);
  const flat = flatEntries(duel);
  return [1, 2].map((leg) => {
    const chips = flat.filter((e) => e.leg === leg).map((entry) => {
      const flatIdx = (leg - 1) * 30 + entry.index;
      const w = winnerAB(entry);
      const cls = flatIdx >= cursor ? ''
        : w === null ? 'unfilled' : w === 0 ? 'done-a' : 'done-b';
      const current = flatIdx === cursor - 1 ? ' current' : '';
      return `<span class="chip ${cls}${current}" title="Order ${entry.index + 1}: size ${entry.size}, ceiling ${entry.ceiling}">
        <b>${entry.size}</b>${entry.ceiling}</span>`;
    }).join('');
    return `<div class="strip-leg" style="--chip-a:${botA.color};--chip-b:${botB.color}">
      <span class="leg-tag">Leg ${leg}</span><div class="strip">${chips}</div></div>`;
  }).join('');
}

function hashChipHTML(duel) {
  return `seed <b>${esc(duel.seed)}</b> · log hash <b>${duel.hash}</b>`;
}

function progressText(duel, cursor) {
  if (cursor === 0) return 'order 0 / 60';
  const leg = cursor <= 30 ? 1 : 2;
  const order = cursor <= 30 ? cursor : cursor - 30;
  return `leg ${leg} · order ${order} / 30 · ${cursor} / 60`;
}

// ---------------------------------------------------------------- arena
const arena = { duel: null, cursor: 0, timer: null };

function renderArena() {
  const { duel, cursor } = arena;
  $('arena-seat-a').innerHTML = seatCardHTML(duel, 0, cursor);
  $('arena-seat-b').innerHTML = seatCardHTML(duel, 1, cursor);
  $('arena-stage').innerHTML = stageHTML(duel, cursor);
  $('arena-strip').innerHTML = stripHTML(duel, cursor);
  $('arena-hash').innerHTML = hashChipHTML(duel);
  $('arena-scrub').value = cursor;
  $('arena-progress').textContent = progressText(duel, cursor);
  $('arena-back').disabled = cursor === 0;
  $('arena-step').disabled = cursor === 60;
  $('arena-play').textContent = arena.timer ? 'Pause' : cursor === 60 ? 'Replay duel' : '▶ Play';
  renderLog();
  drawChart();
}

function renderLog() {
  const { duel, cursor } = arena;
  const flat = flatEntries(duel);
  const [nameA, nameB] = duel.botNames;
  const rows = flat.map((entry, i) => {
    const seatNames = entry.leg === 1 ? [nameA, nameB] : [nameB, nameA];
    const w = winnerAB(entry);
    const bidCell = (seatIdx) => {
      const bid = entry.bids[seatIdx];
      if (bid === null) return '<span class="pill pass">pass</span>';
      const ok = entry.verdicts[seatIdx] === 'valid';
      return ok ? String(bid) : `${bid} <span class="pill pass">${esc(reasonText(entry.verdicts[seatIdx]))}</span>`;
    };
    const cls = i === cursor - 1 ? 'current' : i >= cursor ? 'future' : '';
    const scoreAB = entry.leg === 1 ? entry.scoreAfter : [entry.scoreAfter[1], entry.scoreAfter[0]];
    return `<tr class="${cls}" data-row="${i}">
      <td>${entry.leg}.${entry.index + 1}</td>
      <td class="num">${entry.size}</td><td class="num">${entry.ceiling}</td>
      <td class="num">${entry.cost}</td>
      <td>${esc(seatNames[0])}: ${bidCell(0)}</td>
      <td>${esc(seatNames[1])}: ${bidCell(1)}</td>
      <td>${w === null ? '— unfilled' : `<b>${esc(duel.botNames[w])}</b> +${entry.profit}`}</td>
      <td class="num">${scoreAB[0]} – ${scoreAB[1]}</td></tr>`;
  }).join('');
  $('arena-log').innerHTML = `<thead><tr><th>Order</th><th class="num">Size</th>
    <th class="num">Ceiling</th><th class="num">Cost</th><th>Seat 1 bid</th><th>Seat 2 bid</th>
    <th>Winner</th><th class="num">Score A–B</th></tr></thead><tbody>${rows}</tbody>`;
  $('arena-log-note').textContent =
    `${nameA} vs ${nameB} · seed ${duel.seed} · hash ${duel.hash} · future orders dimmed`;
}

function drawChart() {
  const canvas = $('arena-chart');
  const ctx = canvas.getContext('2d');
  const { duel, cursor } = arena;
  const flat = flatEntries(duel);
  const [botA, botB] = duel.bots.map(getBot);
  const W = canvas.width, H = canvas.height;
  const padL = 44, padR = 16, padT = 14, padB = 26;
  ctx.clearRect(0, 0, W, H);

  const series = [[0], [0]];
  for (const entry of flat) {
    const w = winnerAB(entry);
    series[0].push(series[0].at(-1) + (w === 0 ? entry.profit : 0));
    series[1].push(series[1].at(-1) + (w === 1 ? entry.profit : 0));
  }
  const maxY = Math.max(40, ...series[0], ...series[1]) * 1.12;
  const x = (i) => padL + (i / 60) * (W - padL - padR);
  const y = (v) => H - padB - (v / maxY) * (H - padT - padB);

  ctx.strokeStyle = 'rgba(159,176,204,.18)';
  ctx.fillStyle = '#6d7f9e';
  ctx.font = '12px system-ui, sans-serif';
  for (let g = 0; g <= 4; g++) {
    const v = (maxY / 4) * g;
    ctx.beginPath(); ctx.moveTo(padL, y(v)); ctx.lineTo(W - padR, y(v)); ctx.stroke();
    ctx.fillText(String(Math.round(v)), 8, y(v) + 4);
  }
  // Leg boundary.
  ctx.strokeStyle = 'rgba(242,179,61,.45)';
  ctx.setLineDash([5, 5]);
  ctx.beginPath(); ctx.moveTo(x(30), padT); ctx.lineTo(x(30), H - padB); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#f2b33d';
  ctx.fillText('seats swap', x(30) + 6, padT + 12);
  ctx.fillStyle = '#6d7f9e';
  ctx.fillText('leg 1', x(0), H - 8);
  ctx.fillText('leg 2', x(30) + 6, H - 8);
  ctx.fillText('order 30', x(60) - 52, H - 8);

  const line = (points, color, upto, width, alpha) => {
    ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = width;
    ctx.lineJoin = 'round'; ctx.beginPath();
    for (let i = 0; i <= upto; i++) {
      if (i === 0) ctx.moveTo(x(i), y(points[i])); else ctx.lineTo(x(i), y(points[i]));
    }
    ctx.stroke(); ctx.globalAlpha = 1;
  };
  // Faint full-duel preview, bold revealed part, cursor dot.
  line(series[0], botA.color, 60, 2, 0.22);
  line(series[1], botB.color, 60, 2, 0.22);
  line(series[0], botA.color, cursor, 3, 1);
  line(series[1], botB.color, cursor, 3, 1);
  for (const [side, bot] of [[0, botA], [1, botB]]) {
    ctx.fillStyle = bot.color;
    ctx.beginPath(); ctx.arc(x(cursor), y(series[side][cursor]), 5, 0, Math.PI * 2); ctx.fill();
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.fillText(`${duel.botNames[side]} ${series[side][cursor]}`,
      Math.min(x(cursor) + 10, W - 150), y(series[side][cursor]) - 8);
  }
}

function stopArena() {
  if (arena.timer) { clearInterval(arena.timer); arena.timer = null; }
}
function newArenaDuel(cursor = 0) {
  stopArena();
  arena.duel = playDuel(getBot($('arena-a').value), getBot($('arena-b').value),
    $('arena-seed').value.trim() || 'arena-7');
  arena.cursor = cursor;
  renderArena();
}
function stepArena(delta) {
  arena.cursor = Math.max(0, Math.min(60, arena.cursor + delta));
  if (arena.cursor === 60) stopArena();
  renderArena();
  const row = document.querySelector(`#arena-log tr[data-row="${arena.cursor - 1}"]`);
  if (arena.timer && row) row.scrollIntoView({ block: 'nearest' });
}

// --------------------------------------------------------------- replay
const replay = { duel: null, cursor: 0 };
function renderReplay() {
  const { duel, cursor } = replay;
  $('replay-seat-a').innerHTML = seatCardHTML(duel, 0, cursor);
  $('replay-seat-b').innerHTML = seatCardHTML(duel, 1, cursor);
  $('replay-stage').innerHTML = stageHTML(duel, cursor);
  $('replay-strip').innerHTML = stripHTML(duel, cursor);
  $('replay-hash').innerHTML = hashChipHTML(duel);
  $('replay-scrub').value = cursor;
  $('replay-progress').textContent = progressText(duel, cursor);
  $('replay-back').disabled = cursor === 0;
  $('replay-step').disabled = cursor === 60;
  const state = stateAt(duel, cursor);
  $('replay-why').innerHTML = cursor === 0
    ? 'Step into the duel — every order explains itself: who bid what, which bids were valid, and why the winner won.'
    : esc(explainEntry(state.last,
        state.last.leg === 1 ? duel.botNames : [duel.botNames[1], duel.botNames[0]]));
}
function loadReplay(cursor = 0, duel = null) {
  replay.duel = duel ?? playDuel(getBot($('replay-a').value), getBot($('replay-b').value),
    $('replay-seed').value.trim() || 'replay-42');
  replay.cursor = cursor;
  $('replay-verify-result').textContent = '';
  renderReplay();
}

// ----------------------------------------------------------- leaderboard
function runLeague() {
  const count = Number($('board-seeds').value);
  const seeds = Array.from({ length: count }, (_, i) => `league-${i + 1}`);
  const { standings, results } = roundRobin(BUILT_IN_BOTS, seeds);
  $('board-note').textContent =
    `${results.length} duels · seeds league-1…league-${count} · deterministic`;
  $('board-table').innerHTML = `<thead><tr><th>#</th><th>Bot</th><th class="num">P</th>
    <th class="num">W</th><th class="num">D</th><th class="num">L</th><th class="num">Pts</th>
    <th class="num">Avg score</th><th class="num">Avg against</th><th class="num">Diff</th></tr></thead>
    <tbody>${standings.map((row, i) => {
      const bot = botById(row.id);
      return `<tr><td>${i + 1}</td>
        <td><span class="dot-inline" style="background:${bot.color}"></span><b>${esc(row.name)}</b></td>
        <td class="num">${row.played}</td><td class="num">${row.won}</td>
        <td class="num">${row.drawn}</td><td class="num">${row.lost}</td>
        <td class="num"><b>${row.points}</b></td>
        <td class="num">${row.avgScore.toFixed(1)}</td>
        <td class="num">${row.avgAgainst.toFixed(1)}</td>
        <td class="num ${row.avgScore >= row.avgAgainst ? 'pos' : 'neg'}">${(row.avgScore - row.avgAgainst >= 0 ? '+' : '') + (row.avgScore - row.avgAgainst).toFixed(1)}</td></tr>`;
    }).join('')}</tbody>`;

  // Head-to-head average scores.
  const avg = new Map();
  for (const bot of BUILT_IN_BOTS) avg.set(bot.id, new Map());
  for (const r of results) {
    const ab = avg.get(r.a).get(r.b) ?? { sum: 0, n: 0 };
    ab.sum += r.totals[0]; ab.n++; avg.get(r.a).set(r.b, ab);
    const ba = avg.get(r.b).get(r.a) ?? { sum: 0, n: 0 };
    ba.sum += r.totals[1]; ba.n++; avg.get(r.b).set(r.a, ba);
  }
  $('board-matrix').innerHTML = `<thead><tr><th></th>${BUILT_IN_BOTS.map((b) =>
    `<th><span class="dot-inline" style="background:${b.color}"></span>${esc(b.name)}</th>`).join('')}</tr></thead>
    <tbody>${BUILT_IN_BOTS.map((rowBot) => `<tr><th style="text-align:left">
      <span class="dot-inline" style="background:${rowBot.color}"></span>${esc(rowBot.name)}</th>
      ${BUILT_IN_BOTS.map((colBot) => {
        if (rowBot.id === colBot.id) return '<td class="self">—</td>';
        const cell = avg.get(rowBot.id).get(colBot.id);
        const mine = cell.sum / cell.n;
        const theirs = avg.get(colBot.id).get(rowBot.id);
        const opp = theirs.sum / theirs.n;
        return `<td class="${mine >= opp ? 'pos' : 'neg'}">${mine.toFixed(0)}</td>`;
      }).join('')}</tr>`).join('')}</tbody>`;

  $('board-bots').innerHTML = `<div class="card-head"><h2>The field</h2>
    <p>Five deterministic strategies. Add your own from the Developer screen.</p></div>
    <div class="bot-cards">${BUILT_IN_BOTS.map((bot) =>
      `<div class="bot-mini" style="--bot:${bot.color}"><h3>${esc(bot.name)}</h3>
       <p>${esc(bot.tagline)}</p></div>`).join('')}</div>`;
}

// -------------------------------------------------------------- compare
function renderCompareOpponents() {
  const x = $('compare-x').value;
  const y = $('compare-y').value;
  const previous = new Set([...document.querySelectorAll('#compare-opponents input:checked')]
    .map((input) => input.value));
  const candidates = BUILT_IN_BOTS.filter((bot) => bot.id !== x && bot.id !== y);
  // Default: first three candidates; keep the visitor's picks when valid.
  let checked = candidates.filter((bot) => previous.has(bot.id)).map((bot) => bot.id);
  if (checked.length !== 3) checked = candidates.slice(0, 3).map((bot) => bot.id);
  $('compare-opponents').innerHTML = candidates.map((bot) =>
    `<label class="opp-check"><input type="checkbox" value="${bot.id}"
      ${checked.includes(bot.id) ? 'checked' : ''}>
      <span class="dot-inline" style="background:${bot.color}"></span>${esc(bot.name)}</label>`).join('');
}
function runCompare() {
  const botX = getBot($('compare-x').value);
  const botY = getBot($('compare-y').value);
  const opponentIds = [...document.querySelectorAll('#compare-opponents input:checked')]
    .map((input) => input.value);
  if (opponentIds.length !== 3) {
    $('compare-summary').innerHTML = `<div class="card"><p class="why">
      Pick exactly <b>3 opponents</b> so both versions face the same field.</p></div>`;
    $('compare-changed').innerHTML = '';
    $('compare-changed-note').textContent = '';
    return;
  }
  const count = Number($('compare-seeds').value);
  const seeds = Array.from({ length: count }, (_, i) => `compare-${i + 1}`);
  const cmp = compareVersions(botX, botY, opponentIds.map(getBot), seeds);
  const maxScore = Math.max(...cmp.perOpponent.flatMap((o) => [o.xScore, o.yScore]), 1);
  const record = (r) => `${r.won}W · ${r.drawn}D · ${r.lost}L`;
  $('compare-summary').innerHTML = `
    <div class="card compare-card" style="margin-bottom:16px">
      <h3>${esc(cmp.xName)} → ${esc(cmp.yName)}</h3>
      <p class="record">${count} seeds × 3 opponents, identical order books for both versions.
        Total score ${cmp.totals.xScore} → ${cmp.totals.yScore} over ${count * 3} duels each.</p>
      <span class="diff-total ${cmp.totals.diff >= 0 ? 'pos' : 'neg'}">
        ${cmp.totals.diff >= 0 ? '+' : ''}${cmp.totals.diff} points</span>
      <span class="record"> · ${cmp.totals.changed} orders changed outcome or bid</span>
    </div>
    <div class="compare-cards">${cmp.perOpponent.map((o) => `
      <div class="card compare-card">
        <h3>vs ${esc(o.opponentName)}</h3>
        <p class="record">${esc(cmp.xName)} ${record(o.xRecord)} → ${esc(cmp.yName)} ${record(o.yRecord)}
          · opponent scored ${o.oppVsX} → ${o.oppVsY}</p>
        <div class="diff-bar"><span>${esc(cmp.xName)}</span>
          <span class="diff-track"><span class="diff-fill" style="display:block;width:${(o.xScore / maxScore) * 100}%;background:${botX.color ?? '#9fb0cc'}"></span></span>
          <b>${o.xScore}</b></div>
        <div class="diff-bar"><span>${esc(cmp.yName)}</span>
          <span class="diff-track"><span class="diff-fill" style="display:block;width:${(o.yScore / maxScore) * 100}%;background:${botY.color ?? '#2f8fe8'}"></span></span>
          <b>${o.yScore}</b></div>
        <p class="record">Difference <b class="${o.diff >= 0 ? 'pos' : 'neg'}">${o.diff >= 0 ? '+' : ''}${o.diff}</b>
          · ${o.changedOrders.length} changed orders</p>
      </div>`).join('')}</div>`;

  const changed = cmp.perOpponent.flatMap((o) =>
    o.changedOrders.map((c) => ({ ...c, opponentName: o.opponentName })));
  const shown = changed.slice(0, 40);
  $('compare-changed-note').textContent =
    `${changed.length} orders differ between ${cmp.xName} and ${cmp.yName}` +
    (changed.length > shown.length ? ` — showing the first ${shown.length}.` : '.');
  $('compare-changed').innerHTML = `<thead><tr><th>Opponent</th><th>Seed</th><th>Order</th>
    <th class="num">Size</th><th class="num">Ceiling</th>
    <th>${esc(cmp.xName)} bid → outcome</th><th>${esc(cmp.yName)} bid → outcome</th></tr></thead>
    <tbody>${shown.map((c) => `<tr><td>${esc(c.opponentName)}</td><td><code>${esc(c.seed)}</code></td>
      <td>${c.leg}.${c.index + 1}</td><td class="num">${c.size}</td><td class="num">${c.ceiling}</td>
      <td>${c.xBid === null ? 'pass' : c.xBid} → ${esc(c.xOutcome)}</td>
      <td>${c.yBid === null ? 'pass' : c.yBid} → ${esc(c.yOutcome)}</td></tr>`).join('')}</tbody>`;
}

// ------------------------------------------------------------ developer
const INTERFACE_CODE = `// game/src/my-bot.js
export const myBot = {
  id: 'my-bot',              // stable + unique
  name: 'My Bot',            // shown in the arena
  tagline: 'One line on how it plays.',
  color: '#38b6a5',          // seat colour in the UI

  // Return an integer bid, or null to pass.
  // Valid only if: bid > order.cost (3/unit),
  // bid <= order.ceiling, order.size <= own.capacity.
  // Lowest valid bid wins; ties go to seat 1.
  decide(state) {
    const { order, own, history, ordersLeft, seat, rng } = state;
    if (order.size > own.capacity) return null;
    const headroom = order.ceiling - order.cost;
    if (headroom / order.size < 1.5 && ordersLeft > 6) return null;
    return order.cost + Math.max(1, Math.floor(headroom * 0.4));
  },
};

// Then in game/src/bots.js:
//   import { myBot } from './my-bot.js';
//   export const BUILT_IN_BOTS = [..., myBot];`;

function renderDev() {
  $('dev-interface').textContent = INTERFACE_CODE;
  $('dev-state-table').innerHTML = `<thead><tr><th>state field</th><th>what it holds</th></tr></thead>
    <tbody>
    <tr><td><code>order</code></td><td><code>{ index, size, ceiling, cost }</code> — this order (size 1–5, ceiling 8–28)</td></tr>
    <tr><td><code>own</code></td><td><code>{ capacity, score }</code> — yours only; the opponent's truck is hidden</td></tr>
    <tr><td><code>history</code></td><td>revealed entries of this leg: both bids, winner, profit per order</td></tr>
    <tr><td><code>ordersLeft</code></td><td>orders remaining in the leg, including this one (30 → 1)</td></tr>
    <tr><td><code>seat</code></td><td>1 or 2 — seat 1 wins ties; seats swap for leg 2</td></tr>
    <tr><td><code>rng</code></td><td>your own seeded stream <code>() =&gt; [0, 1)</code> — randomness that replays</td></tr>
    </tbody>`;
  updateCustomLabels();
}
function updateCustomLabels() {
  customParams.marginShare = Number($('dev-margin').value) / 100;
  customParams.minPerUnit = Number($('dev-min').value) / 10;
  customParams.latePush = $('dev-late').checked;
  $('dev-margin-val').textContent = `${$('dev-margin').value}%`;
  $('dev-min-val').textContent = customParams.minPerUnit.toFixed(1);
  $('dev-custom-code').textContent =
    `makeCustomBot({ marginShare: ${customParams.marginShare.toFixed(2)}, ` +
    `minPerUnit: ${customParams.minPerUnit.toFixed(1)}, latePush: ${customParams.latePush} })`;
}

// ----------------------------------------------------------------- tabs
function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((button) =>
    button.setAttribute('aria-selected', String(button.dataset.tab === name)));
  document.querySelectorAll('.screen').forEach((screen) =>
    screen.classList.toggle('active', screen.id === `screen-${name}`));
  if (name !== 'arena') stopArena();
}

// ----------------------------------------------------------------- init
function init() {
  fillBotSelect($('arena-a'), 'taktik-v2');
  fillBotSelect($('arena-b'), 'marge');
  fillBotSelect($('replay-a'), 'sprint');
  fillBotSelect($('replay-b'), 'zufall-fix');
  fillBotSelect($('compare-x'), 'taktik-v1', { includeCustom: false });
  fillBotSelect($('compare-y'), 'taktik-v2', { includeCustom: false });
  fillBotSelect($('dev-opp'), 'taktik-v2', { includeCustom: false });

  document.querySelectorAll('.tabs button').forEach((button) =>
    button.addEventListener('click', () => showTab(button.dataset.tab)));

  // Arena wiring.
  $('arena-new').addEventListener('click', () => newArenaDuel(0));
  $('arena-a').addEventListener('change', () => newArenaDuel(0));
  $('arena-b').addEventListener('change', () => newArenaDuel(0));
  $('arena-seed').addEventListener('change', () => newArenaDuel(0));
  $('arena-dice').addEventListener('click', () => {
    $('arena-seed').value = `arena-${Math.floor(Math.random() * 100000)}`;
    newArenaDuel(0);
  });
  $('arena-step').addEventListener('click', () => { stopArena(); stepArena(1); });
  $('arena-back').addEventListener('click', () => { stopArena(); stepArena(-1); });
  $('arena-scrub').addEventListener('input', (event) => {
    stopArena(); arena.cursor = Number(event.target.value); renderArena();
  });
  $('arena-play').addEventListener('click', () => {
    if (arena.timer) { stopArena(); renderArena(); return; }
    if (arena.cursor === 60) arena.cursor = 0;
    arena.timer = setInterval(() => stepArena(1), Number($('arena-speed').value));
    renderArena();
  });
  $('arena-speed').addEventListener('change', () => {
    if (!arena.timer) return;
    stopArena();
    arena.timer = setInterval(() => stepArena(1), Number($('arena-speed').value));
    renderArena();
  });

  // Replay wiring.
  $('replay-load').addEventListener('click', () => loadReplay(0));
  $('replay-step').addEventListener('click', () => {
    replay.cursor = Math.min(60, replay.cursor + 1); renderReplay();
  });
  $('replay-back').addEventListener('click', () => {
    replay.cursor = Math.max(0, replay.cursor - 1); renderReplay();
  });
  $('replay-scrub').addEventListener('input', (event) => {
    replay.cursor = Number(event.target.value); renderReplay();
  });
  $('replay-verify').addEventListener('click', () => {
    const recomputed = hashLog(replay.duel);
    const result = $('replay-verify-result');
    const ok = recomputed === replay.duel.hash;
    result.textContent = ok
      ? `✓ hash ${recomputed} matches the log`
      : `✗ recomputed ${recomputed}, log says ${replay.duel.hash}`;
    result.className = `verify-result ${ok ? 'ok' : 'bad'}`;
  });

  // Leaderboard + compare wiring.
  $('board-run').addEventListener('click', runLeague);
  $('board-seeds').addEventListener('change', runLeague);
  $('compare-x').addEventListener('change', renderCompareOpponents);
  $('compare-y').addEventListener('change', renderCompareOpponents);
  $('compare-run').addEventListener('click', runCompare);

  // Developer wiring.
  for (const id of ['dev-margin', 'dev-min', 'dev-late']) {
    $(id).addEventListener('input', updateCustomLabels);
  }
  $('dev-test').addEventListener('click', () => {
    const custom = makeCustomBot(customParams);
    const opp = getBot($('dev-opp').value);
    let won = 0, drawn = 0, lost = 0, mine = 0, theirs = 0;
    for (let i = 1; i <= 12; i++) {
      const duel = playDuel(custom, opp, `werkstatt-${i}`);
      mine += duel.totals[0]; theirs += duel.totals[1];
      if (duel.winner === 0) won++; else if (duel.winner === 1) lost++; else drawn++;
    }
    $('dev-test-result').innerHTML =
      `Werkstatt vs ${esc(opp.name)} over 12 seeds: <b>${won}W · ${drawn}D · ${lost}L</b>, ` +
      `total score <b>${mine} – ${theirs}</b> (avg ${(mine / 12).toFixed(1)} per duel).`;
  });
  $('dev-arena').addEventListener('click', () => {
    $('arena-a').value = 'werkstatt';
    $('arena-b').value = $('dev-opp').value;
    showTab('arena');
    newArenaDuel(0);
  });
  $('dev-export').addEventListener('click', () => {
    $('dev-export-text').value = exportDuel(arena.duel);
  });
  $('dev-copy').addEventListener('click', async () => {
    if (!$('dev-export-text').value) $('dev-export-text').value = exportDuel(arena.duel);
    try { await navigator.clipboard.writeText($('dev-export-text').value); } catch { /* file:// */ }
    $('dev-export-text').select();
  });
  $('dev-download').addEventListener('click', () => {
    const blob = new Blob([exportDuel(arena.duel)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `botarena-${arena.duel.seed}-${arena.duel.hash}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  });
  const doImport = () => {
    const result = importDuel($('dev-import-text').value);
    const out = $('dev-import-result');
    if (!result.ok) {
      out.innerHTML = `<b>Rejected.</b> ${result.errors.map(esc).join(' ')}`;
      return;
    }
    const duel = result.duel;
    out.innerHTML = `<b>Verified ✓</b> ${esc(duel.botNames[0])} vs ${esc(duel.botNames[1])}, ` +
      `seed <code>${esc(duel.seed)}</code>, hash <code>${duel.hash}</code>, ` +
      `final ${duel.totals[0]} – ${duel.totals[1]}. Loaded into Replay.`;
    if (botById(duel.bots[0])) $('replay-a').value = duel.bots[0];
    if (botById(duel.bots[1])) $('replay-b').value = duel.bots[1];
    $('replay-seed').value = duel.seed;
    loadReplay(60, duel);
  };
  $('dev-import').addEventListener('click', doImport);
  $('dev-import-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    $('dev-import-text').value = await file.text();
    doImport();
  });

  // Keyboard: space play/pause, arrows step (not while typing).
  document.addEventListener('keydown', (event) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const active = document.querySelector('.screen.active')?.id;
    if (event.code === 'Space' && active === 'screen-arena') {
      event.preventDefault(); $('arena-play').click();
    } else if (event.key === 'ArrowRight' && active === 'screen-arena') {
      stopArena(); stepArena(1);
    } else if (event.key === 'ArrowLeft' && active === 'screen-arena') {
      stopArena(); stepArena(-1);
    } else if (event.key === 'ArrowRight' && active === 'screen-replay') {
      replay.cursor = Math.min(60, replay.cursor + 1); renderReplay();
    } else if (event.key === 'ArrowLeft' && active === 'screen-replay') {
      replay.cursor = Math.max(0, replay.cursor - 1); renderReplay();
    }
  });

  // First paint + screenshot presets (?shot=arena|replay|board|compare).
  renderCompareOpponents();
  renderDev();
  runLeague();
  runCompare();
  const shot = new URLSearchParams(location.search).get('shot');
  if (shot === 'replay') {
    $('replay-a').value = 'sprint';
    $('replay-b').value = 'zufall-fix';
    $('replay-seed').value = 'replay-2';
    loadReplay(48);
    showTab('replay');
  } else if (shot === 'board') {
    showTab('board');
  } else if (shot === 'compare') {
    showTab('compare');
  } else {
    loadReplay(0);
    showTab('arena');
  }
  if (shot === 'arena') $('arena-seed').value = 'arena-5';
  newArenaDuel(shot === 'arena' ? 22 : !shot ? 18 : 0);
  if (shot === 'replay') loadReplay(48);
}

init();
window.__shotReady = true; // screenshot tooling waits for first paint
