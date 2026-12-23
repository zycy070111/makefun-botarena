// BotArena engine — the sealed-bid delivery duel, pure and DOM-free.
//
// The same module runs in the browser (Arena / Replay / Leaderboard /
// Compare screens), in the headless test suite (tools/test.mjs) and in
// the screenshot presets, so what you see is exactly what is tested.
//
// Rules (fixed by the arena):
//   * A duel is one sequence of exactly 30 delivery orders, generated
//     deterministically from a seed. Each order needs 1–5 capacity and
//     carries a price ceiling of 8–28 points.
//   * Each bot starts every leg with 24 capacity. Both bots see the
//     order's size and ceiling and their own remaining capacity, then
//     secretly bid an integer or pass.
//   * A bid is valid only if it beats the delivery cost (3 points per
//     capacity unit), does not exceed the ceiling, and the bot still
//     has enough capacity for the order.
//   * The lowest valid bid wins the order; a tie goes to the fixed seat
//     priority (seat 1). The winner spends the capacity and earns
//     bid − cost points. If neither bid is valid the order is unfilled.
//   * Every sequence is played twice ("legs"): once with bot A in
//     seat 1, once with the seats swapped, so seat priority and the
//     order sequence itself are both neutralised. Capacity resets for
//     leg 2; scores add up. The higher total wins, equal totals draw.
//
// Determinism: the order sequence, every bot decision (bots only ever
// see the visible state plus a seeded rng stream) and therefore the
// whole duel log are a pure function of (bot A, bot B, seed). The log
// carries a short hash so a replay can be verified at a glance.

export const ORDERS_PER_DUEL = 30;
export const START_CAPACITY = 24;
export const COST_PER_UNIT = 3;
export const MIN_SIZE = 1;
export const MAX_SIZE = 5;
export const MIN_CEILING = 8;
export const MAX_CEILING = 28;

// ---------------------------------------------------------------- rng

/** Hash any seed value (string or number) to a uint32. */
export function hashSeed(seed) {
  const text = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // Final avalanche so nearby seeds ("arena-1", "arena-2") diverge.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}

/** mulberry32: a tiny deterministic PRNG stream from a uint32. */
export function rngFrom(uint32) {
  let a = uint32 >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A named, independent rng stream for one part of a duel. */
export function streamFor(seed, label) {
  return rngFrom(hashSeed(`${seed}::${label}`));
}

// ------------------------------------------------------------- orders

/**
 * The 30 orders of a duel, from the seed alone.
 * Sizes skew small (a 5-unit order is a commitment), ceilings are
 * uniform in 8–28 but never below cost+1, so every order *can* pay.
 */
export function generateOrders(seed) {
  const rng = streamFor(seed, 'orders');
  const orders = [];
  for (let i = 0; i < ORDERS_PER_DUEL; i++) {
    const roll = rng();
    const size = roll < 0.3 ? 1 : roll < 0.58 ? 2 : roll < 0.8 ? 3 : roll < 0.93 ? 4 : 5;
    const cost = size * COST_PER_UNIT;
    const floor = Math.max(MIN_CEILING, cost + 1);
    const ceiling = floor + Math.floor(rng() * (MAX_CEILING - floor + 1));
    orders.push({ index: i, size, ceiling, cost });
  }
  return orders;
}

// --------------------------------------------------------------- bids

/**
 * Judge one bid. Returns { ok, reason } — reason is a stable code the
 * UI turns into a sentence: 'pass' | 'not-integer' | 'at-or-below-cost'
 * | 'above-ceiling' | 'insufficient-capacity' | 'valid'.
 */
export function validateBid(bid, order, capacity) {
  if (bid === null || bid === undefined) return { ok: false, reason: 'pass' };
  if (!Number.isInteger(bid)) return { ok: false, reason: 'not-integer' };
  if (bid <= order.cost) return { ok: false, reason: 'at-or-below-cost' };
  if (bid > order.ceiling) return { ok: false, reason: 'above-ceiling' };
  if (order.size > capacity) return { ok: false, reason: 'insufficient-capacity' };
  return { ok: true, reason: 'valid' };
}

const REASON_TEXT = {
  pass: 'passed',
  'not-integer': 'bid was not a whole number',
  'at-or-below-cost': 'bid did not beat the delivery cost',
  'above-ceiling': 'bid broke the price ceiling',
  'insufficient-capacity': 'not enough capacity left',
  valid: 'valid bid',
};

export function reasonText(reason) {
  return REASON_TEXT[reason] ?? reason;
}

// ---------------------------------------------------------------- leg

/**
 * Play one leg: `seat1` and `seat2` are bot objects ({ id, name,
 * decide(state) }). Seat 1 holds tie priority. Returns the leg log:
 * one entry per order with both bids, verdicts, winner, capacity and
 * score after the order, plus leg totals.
 *
 * A bot's visible state is exactly what the rules allow: the current
 * order (size, ceiling, cost), its own remaining capacity and score,
 * the public history of revealed orders in this leg, how many orders
 * remain (including this one), and a seeded rng stream (its own, so a
 * "random" bot is still deterministic). It never sees the opponent's
 * hidden bid or remaining capacity.
 */
export function playLeg(orders, seat1, seat2, seed, legIndex) {
  const bots = [seat1, seat2];
  const capacity = [START_CAPACITY, START_CAPACITY];
  const score = [0, 0];
  const rngs = bots.map((bot, seat) => streamFor(seed, `bot:${bot.id}:leg${legIndex}:seat${seat + 1}`));
  const entries = [];

  for (const order of orders) {
    const bids = bots.map((bot, seat) => {
      const state = {
        order: { index: order.index, size: order.size, ceiling: order.ceiling, cost: order.cost },
        own: { capacity: capacity[seat], score: score[seat] },
        history: entries.map((e) => ({
          index: e.index, size: e.size, ceiling: e.ceiling, cost: e.cost,
          bids: [...e.bids], winnerSeat: e.winnerSeat, profit: e.profit,
        })),
        ordersLeft: ORDERS_PER_DUEL - order.index,
        seat: seat + 1,
        rng: rngs[seat],
      };
      let bid;
      try {
        bid = bot.decide(state);
      } catch {
        bid = null; // a crashing bot passes; the arena never crashes
      }
      return bid === undefined ? null : bid;
    });

    const verdicts = bids.map((bid, seat) => validateBid(bid, order, capacity[seat]));

    let winnerSeat = null;
    if (verdicts[0].ok && verdicts[1].ok) {
      winnerSeat = bids[0] <= bids[1] ? 0 : 1; // tie -> seat 1 priority
    } else if (verdicts[0].ok) {
      winnerSeat = 0;
    } else if (verdicts[1].ok) {
      winnerSeat = 1;
    }

    let profit = 0;
    if (winnerSeat !== null) {
      profit = bids[winnerSeat] - order.cost;
      capacity[winnerSeat] -= order.size;
      score[winnerSeat] += profit;
    }

    entries.push({
      index: order.index,
      size: order.size,
      ceiling: order.ceiling,
      cost: order.cost,
      bids,
      verdicts: verdicts.map((v) => v.reason),
      winnerSeat,
      profit,
      capacityAfter: [...capacity],
      scoreAfter: [...score],
    });
  }

  return {
    leg: legIndex,
    seats: bots.map((b) => b.id),
    entries,
    score: [...score],
    capacityLeft: [...capacity],
  };
}

/** Why an entry ended the way it did, in one plain sentence. */
export function explainEntry(entry, seatNames) {
  const [a, b] = seatNames;
  const bidText = (seat) =>
    entry.bids[seat] === null ? 'passed' : `bid ${entry.bids[seat]}`;
  if (entry.winnerSeat === null) {
    const why = [0, 1]
      .map((seat) => `${seatNames[seat]} ${bidText(seat)} (${reasonText(entry.verdicts[seat])})`)
      .join('; ');
    return `Unfilled — no valid bid. ${why}.`;
  }
  const w = entry.winnerSeat;
  const l = 1 - w;
  const head = `${seatNames[w]} wins order ${entry.index + 1} at ${entry.bids[w]} ` +
    `(cost ${entry.cost}, profit +${entry.profit}, capacity −${entry.size}).`;
  if (entry.verdicts[l] !== 'valid') {
    return `${head} ${seatNames[l]} ${bidText(l)} — ${reasonText(entry.verdicts[l])}, ` +
      `so the only valid bid took it.`;
  }
  if (entry.bids[0] === entry.bids[1]) {
    return `${head} Both bid ${entry.bids[0]}; the tie goes to seat 1 (${a}), ` +
      `so ${b} loses on seat priority despite matching the price.`;
  }
  return `${head} ${seatNames[l]} bid ${entry.bids[l]} — in a lowest-bid auction ` +
    `the cheaper valid bid wins, so ${entry.bids[w]} beats ${entry.bids[l]}.`;
}

// --------------------------------------------------------------- duel

/** Short stable hash of a duel log (8 hex chars, cyrb53-based). */
export function hashLog(log) {
  const text = typeof log === 'string' ? log : canonicalLogText(log);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0');
}

/** The canonical text a duel hash is taken over (order-stable). */
export function canonicalLogText(duel) {
  const parts = [`botarena/1`, `seed=${duel.seed}`, `a=${duel.bots[0]}`, `b=${duel.bots[1]}`];
  for (const leg of duel.legs) {
    parts.push(`leg${leg.leg}:${leg.seats.join('>')}`);
    for (const e of leg.entries) {
      parts.push(
        `${e.index}:${e.size}/${e.ceiling}` +
        `:${e.bids[0] ?? 'x'},${e.bids[1] ?? 'x'}` +
        `:${e.winnerSeat ?? 'x'}:${e.profit}` +
        `:${e.capacityAfter.join(',')}:${e.scoreAfter.join(',')}`,
      );
    }
  }
  parts.push(`total=${duel.totals.join(',')}`);
  return parts.join('|');
}

/**
 * A full duel: the seeded 30-order sequence played twice, seats
 * swapped for leg 2. `botA` holds seat 1 in leg 1, `botB` in leg 2.
 */
export function playDuel(botA, botB, seed) {
  const orders = generateOrders(seed);
  const leg1 = playLeg(orders, botA, botB, seed, 1);
  const leg2 = playLeg(orders, botB, botA, seed, 2);
  // Totals are reported in [botA, botB] order regardless of seats.
  const totals = [leg1.score[0] + leg2.score[1], leg1.score[1] + leg2.score[0]];
  const duel = {
    format: 'botarena-duel/1',
    seed: String(seed),
    bots: [botA.id, botB.id],
    botNames: [botA.name, botB.name],
    orders,
    legs: [leg1, leg2],
    totals,
    winner: totals[0] === totals[1] ? null : totals[0] > totals[1] ? 0 : 1,
  };
  duel.hash = hashLog(duel);
  return duel;
}

// --------------------------------------------------------- leaderboard

/**
 * Round-robin league: every pairing plays one full duel (both seat
 * orders inside it) per seed. League points: win 3, draw 1, loss 0.
 * Returns standings sorted by points, then average score, then name.
 */
export function roundRobin(bots, seeds) {
  const table = new Map(bots.map((bot) => [bot.id, {
    id: bot.id, name: bot.name, played: 0, won: 0, drawn: 0, lost: 0,
    points: 0, scoreFor: 0, scoreAgainst: 0,
  }]));
  const results = [];
  for (let i = 0; i < bots.length; i++) {
    for (let j = i + 1; j < bots.length; j++) {
      for (const seed of seeds) {
        const duel = playDuel(bots[i], bots[j], seed);
        results.push({
          a: bots[i].id, b: bots[j].id, seed: String(seed),
          totals: duel.totals, winner: duel.winner, hash: duel.hash,
        });
        const rowA = table.get(bots[i].id);
        const rowB = table.get(bots[j].id);
        rowA.played++; rowB.played++;
        rowA.scoreFor += duel.totals[0]; rowA.scoreAgainst += duel.totals[1];
        rowB.scoreFor += duel.totals[1]; rowB.scoreAgainst += duel.totals[0];
        if (duel.winner === null) {
          rowA.drawn++; rowB.drawn++; rowA.points += 1; rowB.points += 1;
        } else if (duel.winner === 0) {
          rowA.won++; rowB.lost++; rowA.points += 3;
        } else {
          rowB.won++; rowA.lost++; rowB.points += 3;
        }
      }
    }
  }
  const standings = [...table.values()].map((row) => ({
    ...row,
    avgScore: row.played ? row.scoreFor / row.played : 0,
    avgAgainst: row.played ? row.scoreAgainst / row.played : 0,
  })).sort((x, y) =>
    y.points - x.points || y.avgScore - x.avgScore || x.name.localeCompare(y.name));
  return { standings, results };
}

// ---------------------------------------------------- version compare

/**
 * Bot X vs bot Y, each against the same opponents on the same seeds.
 * For every opponent: both totals, the score difference, W/D/L from
 * each version's side, and the individual orders whose outcome
 * changed between the two versions (winner or profit differs) — the
 * exact places the new version behaves differently.
 */
export function compareVersions(botX, botY, opponents, seeds) {
  const perOpponent = opponents.map((opp) => {
    let xScore = 0, yScore = 0, oppVsX = 0, oppVsY = 0;
    const xRecord = { won: 0, drawn: 0, lost: 0 };
    const yRecord = { won: 0, drawn: 0, lost: 0 };
    const changedOrders = [];
    for (const seed of seeds) {
      const duelX = playDuel(botX, opp, seed);
      const duelY = playDuel(botY, opp, seed);
      xScore += duelX.totals[0]; oppVsX += duelX.totals[1];
      yScore += duelY.totals[0]; oppVsY += duelY.totals[1];
      for (const [duel, record] of [[duelX, xRecord], [duelY, yRecord]]) {
        if (duel.winner === null) record.drawn++;
        else if (duel.winner === 0) record.won++;
        else record.lost++;
      }
      // Same seed => same orders, same seats; entries line up 1:1.
      for (let leg = 0; leg < 2; leg++) {
        for (let k = 0; k < ORDERS_PER_DUEL; k++) {
          const ex = duelX.legs[leg].entries[k];
          const ey = duelY.legs[leg].entries[k];
          // Normalise winner to "the version bot / the opponent / none"
          // (seat of the version bot flips between legs).
          const norm = (e) => e.winnerSeat === null ? null : (leg === 0 ? e.winnerSeat : 1 - e.winnerSeat);
          if (norm(ex) !== norm(ey) || ex.profit !== ey.profit || ex.bids[leg === 0 ? 0 : 1] !== ey.bids[leg === 0 ? 0 : 1]) {
            changedOrders.push({
              seed: String(seed), leg: leg + 1, index: k,
              size: ex.size, ceiling: ex.ceiling,
              xBid: ex.bids[leg === 0 ? 0 : 1], yBid: ey.bids[leg === 0 ? 0 : 1],
              xOutcome: outcomeLabel(norm(ex), botX.name, opp.name, ex.profit),
              yOutcome: outcomeLabel(norm(ey), botY.name, opp.name, ey.profit),
            });
          }
        }
      }
    }
    return {
      opponent: opp.id, opponentName: opp.name, duels: seeds.length,
      xScore, yScore, oppVsX, oppVsY,
      diff: yScore - xScore,
      xRecord, yRecord, changedOrders,
    };
  });
  const totals = perOpponent.reduce((acc, row) => ({
    xScore: acc.xScore + row.xScore,
    yScore: acc.yScore + row.yScore,
    diff: acc.diff + row.diff,
    changed: acc.changed + row.changedOrders.length,
  }), { xScore: 0, yScore: 0, diff: 0, changed: 0 });
  return { x: botX.id, y: botY.id, xName: botX.name, yName: botY.name, seeds: seeds.map(String), perOpponent, totals };
}

function outcomeLabel(winner, versionName, oppName, profit) {
  if (winner === null) return 'unfilled';
  return winner === 0 ? `${versionName} +${profit}` : `${oppName} +${profit}`;
}

// -------------------------------------------------------- export/import

/** Serialise a duel log for export (JSON, hash included). */
export function exportDuel(duel) {
  return JSON.stringify(duel, null, 2);
}

/**
 * Parse and verify an exported duel log. Recomputes the hash from the
 * log body and checks the accounting (capacity/score chains, totals).
 * Returns { ok, duel?, errors[] } — never throws on bad input.
 */
export function importDuel(text) {
  const errors = [];
  let duel;
  try {
    duel = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['Not valid JSON.'] };
  }
  if (!duel || duel.format !== 'botarena-duel/1') {
    return { ok: false, errors: ['Missing "format": "botarena-duel/1".'] };
  }
  if (!Array.isArray(duel.orders) || duel.orders.length !== ORDERS_PER_DUEL) {
    errors.push(`Expected exactly ${ORDERS_PER_DUEL} orders.`);
  }
  if (!Array.isArray(duel.legs) || duel.legs.length !== 2) {
    errors.push('Expected exactly 2 legs (seats swapped).');
    return { ok: false, errors };
  }
  // Orders must be the ones the seed generates.
  const expected = generateOrders(duel.seed);
  if (Array.isArray(duel.orders)) {
    duel.orders.forEach((order, i) => {
      if (order.size !== expected[i].size || order.ceiling !== expected[i].ceiling) {
        errors.push(`Order ${i + 1} does not match seed "${duel.seed}".`);
      }
    });
  }
  // Replay the accounting chain of each leg.
  duel.legs.forEach((leg, legIdx) => {
    const capacity = [START_CAPACITY, START_CAPACITY];
    const score = [0, 0];
    if (!Array.isArray(leg.entries) || leg.entries.length !== ORDERS_PER_DUEL) {
      errors.push(`Leg ${legIdx + 1} does not hold ${ORDERS_PER_DUEL} entries.`);
      return;
    }
    leg.entries.forEach((entry, i) => {
      const order = expected[i];
      const verdicts = entry.bids.map((bid, seat) => validateBid(bid, order, capacity[seat]));
      let winner = null;
      if (verdicts[0].ok && verdicts[1].ok) winner = entry.bids[0] <= entry.bids[1] ? 0 : 1;
      else if (verdicts[0].ok) winner = 0;
      else if (verdicts[1].ok) winner = 1;
      if (winner !== entry.winnerSeat) {
        errors.push(`Leg ${legIdx + 1} order ${i + 1}: winner does not follow from the bids.`);
      }
      const profit = winner === null ? 0 : entry.bids[winner] - order.cost;
      if (profit !== entry.profit) {
        errors.push(`Leg ${legIdx + 1} order ${i + 1}: profit should be ${profit}.`);
      }
      if (winner !== null) {
        capacity[winner] -= order.size;
        score[winner] += profit;
      }
      if (entry.capacityAfter[0] !== capacity[0] || entry.capacityAfter[1] !== capacity[1]) {
        errors.push(`Leg ${legIdx + 1} order ${i + 1}: capacity chain broken.`);
      }
      if (entry.scoreAfter[0] !== score[0] || entry.scoreAfter[1] !== score[1]) {
        errors.push(`Leg ${legIdx + 1} order ${i + 1}: score chain broken.`);
      }
    });
    if (leg.score[0] !== score[0] || leg.score[1] !== score[1]) {
      errors.push(`Leg ${legIdx + 1}: leg score does not match its entries.`);
    }
  });
  const totals = [
    duel.legs[0].score[0] + duel.legs[1].score[1],
    duel.legs[0].score[1] + duel.legs[1].score[0],
  ];
  if (!Array.isArray(duel.totals) || duel.totals[0] !== totals[0] || duel.totals[1] !== totals[1]) {
    errors.push('Totals do not match the two legs.');
  }
  if (duel.hash !== hashLog(duel)) {
    errors.push('Log hash mismatch — the log was edited after the duel.');
  }
  return errors.length ? { ok: false, errors } : { ok: true, duel, errors: [] };
}
