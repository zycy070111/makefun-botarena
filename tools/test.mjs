// BotArena test suite — plain Node, no framework.
//   node tools/test.mjs
// Covers the rules exactly as the arena states them: order generation,
// bid validity edges, seat-priority ties, capacity/score accounting,
// seat-swap symmetry, determinism (same seed -> identical log + hash),
// leaderboard totals, version-comparison diffs and JSON round-trip.

import {
  ORDERS_PER_DUEL, START_CAPACITY, generateOrders, validateBid,
  playLeg, playDuel, roundRobin, compareVersions,
  exportDuel, importDuel, hashLog, explainEntry,
} from '../game/src/engine.js';
import { BUILT_IN_BOTS, botById, makeCustomBot } from '../game/src/bots.js';

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name} ${detail}`);
  }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------- order book
console.log('orders');
{
  const orders = generateOrders('arena-7');
  check('exactly 30 orders', orders.length === ORDERS_PER_DUEL);
  check('sizes within 1..5', orders.every((o) => o.size >= 1 && o.size <= 5));
  check('ceilings within 8..28', orders.every((o) => o.ceiling >= 8 && o.ceiling <= 28));
  check('cost is 3/unit', orders.every((o) => o.cost === o.size * 3));
  check('ceiling always beats cost', orders.every((o) => o.ceiling > o.cost));
  check('same seed, same orders', eq(generateOrders('arena-7'), orders));
  check('different seed, different orders', !eq(generateOrders('arena-8'), orders));
  let allInRange = true;
  for (let i = 0; i < 200; i++) {
    for (const o of generateOrders(`seed-${i}`)) {
      if (o.size < 1 || o.size > 5 || o.ceiling < 8 || o.ceiling > 28 || o.ceiling <= o.cost) {
        allInRange = false;
      }
    }
  }
  check('200 seeds all in range', allInRange);
}

// -------------------------------------------------------- bid validity
console.log('bid validity');
{
  const order = { index: 0, size: 3, ceiling: 20, cost: 9 };
  check('pass is not a bid', validateBid(null, order, 24).reason === 'pass');
  check('bid at cost is invalid', validateBid(9, order, 24).reason === 'at-or-below-cost');
  check('bid below cost is invalid', validateBid(5, order, 24).reason === 'at-or-below-cost');
  check('bid cost+1 is valid', validateBid(10, order, 24).ok);
  check('bid at ceiling is valid', validateBid(20, order, 24).ok);
  check('bid above ceiling is invalid', validateBid(21, order, 24).reason === 'above-ceiling');
  check('non-integer bid is invalid', validateBid(12.5, order, 24).reason === 'not-integer');
  check('insufficient capacity is invalid',
    validateBid(12, order, 2).reason === 'insufficient-capacity');
  check('exactly enough capacity is valid', validateBid(12, order, 3).ok);
}

// ------------------------------------------------- ties and accounting
console.log('leg rules');
{
  const orders = generateOrders('tie-test');
  const always = (bid) => ({ id: `b${bid}`, name: `B${bid}`, decide: () => bid });
  const passer = { id: 'pass', name: 'Pass', decide: () => null };

  // Both bid the same valid price (the ceiling): seat 1 must win
  // every order where both bids are valid.
  const atCeiling = { id: 'ceil', name: 'Ceil', decide: (s) => s.order.ceiling };
  const tieLeg = playLeg(orders, atCeiling, atCeiling, 'tie-test', 1);
  const contested = tieLeg.entries.filter((e) => e.verdicts[0] === 'valid' && e.verdicts[1] === 'valid');
  check('tie goes to seat 1', contested.length > 0 && contested.every((e) => e.winnerSeat === 0));

  // Lower valid bid wins even from seat 2.
  const lowLeg = playLeg(orders, always(28), always(10), 'tie-test', 1);
  const lowWins = lowLeg.entries.filter((e) => e.verdicts[1] === 'valid');
  check('lowest valid bid wins', lowWins.every((e) => e.winnerSeat === 1));

  // Nobody valid -> unfilled, no capacity or score moves.
  const emptyLeg = playLeg(orders, passer, passer, 'tie-test', 1);
  check('all-pass leg is unfilled', emptyLeg.entries.every((e) => e.winnerSeat === null));
  check('all-pass leg scores 0-0', eq(emptyLeg.score, [0, 0]));
  check('all-pass leg keeps capacity', eq(emptyLeg.capacityLeft, [START_CAPACITY, START_CAPACITY]));

  // A crashing bot passes instead of crashing the arena.
  const crasher = { id: 'boom', name: 'Boom', decide: () => { throw new Error('boom'); } };
  const crashLeg = playLeg(orders, crasher, passer, 'tie-test', 1);
  check('crashing bot passes safely', crashLeg.entries.every((e) => e.bids[0] === null));
}

// ------------------------------------------------------ full duel math
console.log('duel accounting');
{
  const duel = playDuel(botById('taktik-v2'), botById('marge'), 'arena-7');
  check('two legs', duel.legs.length === 2);
  check('leg 2 seats are swapped',
    duel.legs[0].seats[0] === 'taktik-v2' && duel.legs[1].seats[0] === 'marge');
  check('30 entries per leg', duel.legs.every((l) => l.entries.length === 30));
  check('same orders both legs',
    eq(duel.legs[0].entries.map((e) => [e.size, e.ceiling]),
       duel.legs[1].entries.map((e) => [e.size, e.ceiling])));

  let accountingOk = true;
  for (const leg of duel.legs) {
    const capacity = [START_CAPACITY, START_CAPACITY];
    const score = [0, 0];
    for (const e of leg.entries) {
      if (e.winnerSeat !== null) {
        if (e.profit !== e.bids[e.winnerSeat] - e.cost) accountingOk = false;
        capacity[e.winnerSeat] -= e.size;
        score[e.winnerSeat] += e.profit;
      } else if (e.profit !== 0) accountingOk = false;
      if (!eq(e.capacityAfter, capacity) || !eq(e.scoreAfter, score)) accountingOk = false;
      if (capacity[0] < 0 || capacity[1] < 0) accountingOk = false;
    }
    if (!eq(leg.score, score) || !eq(leg.capacityLeft, capacity)) accountingOk = false;
  }
  check('capacity/score chains add up', accountingOk);
  check('totals are leg sums in [A,B] order',
    duel.totals[0] === duel.legs[0].score[0] + duel.legs[1].score[1] &&
    duel.totals[1] === duel.legs[0].score[1] + duel.legs[1].score[0]);
  check('winner follows totals',
    duel.winner === (duel.totals[0] === duel.totals[1] ? null : duel.totals[0] > duel.totals[1] ? 0 : 1));

  // Seat-swap symmetry: A-vs-B and B-vs-A on one seed are mirror images.
  const mirror = playDuel(botById('marge'), botById('taktik-v2'), 'arena-7');
  check('seat-swap symmetry of totals',
    duel.totals[0] === mirror.totals[1] && duel.totals[1] === mirror.totals[0],
    `${duel.totals} vs ${mirror.totals}`);

  // Identical twins draw only if seat priority cancels out; at minimum
  // the duel must complete and both totals must be finite.
  const twins = playDuel(botById('sprint'), botById('sprint'), 'arena-7');
  check('mirror match completes', twins.totals.every(Number.isFinite));
}

// ---------------------------------------------------------- determinism
console.log('determinism');
{
  const a = playDuel(botById('zufall-fix'), botById('taktik-v2'), 'replay-me');
  const b = playDuel(botById('zufall-fix'), botById('taktik-v2'), 'replay-me');
  check('same seed+bots -> identical log', eq(a, b));
  check('same seed+bots -> identical hash', a.hash === b.hash && a.hash === hashLog(a));
  check('hash is 8 hex chars', /^[0-9a-f]{8}$/.test(a.hash));
  const c = playDuel(botById('zufall-fix'), botById('taktik-v2'), 'replay-me-2');
  check('different seed -> different hash', c.hash !== a.hash);
  // Every built-in pairing replays identically.
  let allDeterministic = true;
  for (const x of BUILT_IN_BOTS) {
    for (const y of BUILT_IN_BOTS) {
      if (x === y) continue;
      const d1 = playDuel(x, y, 'field-check');
      const d2 = playDuel(x, y, 'field-check');
      if (d1.hash !== d2.hash) allDeterministic = false;
    }
  }
  check('all 20 built-in pairings deterministic', allDeterministic);
}

// ---------------------------------------------------------- leaderboard
console.log('leaderboard');
{
  const seeds = Array.from({ length: 8 }, (_, i) => `league-${i + 1}`);
  const { standings, results } = roundRobin(BUILT_IN_BOTS, seeds);
  const pairings = (BUILT_IN_BOTS.length * (BUILT_IN_BOTS.length - 1)) / 2;
  check('every pairing plays every seed', results.length === pairings * seeds.length);
  check('each bot plays (n-1)*seeds duels',
    standings.every((r) => r.played === (BUILT_IN_BOTS.length - 1) * seeds.length));
  check('W+D+L equals played', standings.every((r) => r.won + r.drawn + r.lost === r.played));
  check('points are 3/1/0', standings.every((r) => r.points === r.won * 3 + r.drawn));
  const totalWon = standings.reduce((s, r) => s + r.won, 0);
  const totalLost = standings.reduce((s, r) => s + r.lost, 0);
  const totalDrawn = standings.reduce((s, r) => s + r.drawn, 0);
  check('wins balance losses', totalWon === totalLost);
  check('draws come in pairs', totalDrawn % 2 === 0);
  check('score for/against balance',
    standings.reduce((s, r) => s + r.scoreFor, 0) ===
    standings.reduce((s, r) => s + r.scoreAgainst, 0));
  check('standings sorted by points',
    standings.every((r, i) => i === 0 || standings[i - 1].points >= r.points));
  check('average score is scoreFor/played',
    standings.every((r) => Math.abs(r.avgScore - r.scoreFor / r.played) < 1e-9));
}

// ---------------------------------------------------- version comparison
console.log('version comparison');
{
  const seeds = ['cmp-1', 'cmp-2', 'cmp-3'];
  const opponents = [botById('sprint'), botById('marge'), botById('zufall-fix')];
  const cmp = compareVersions(botById('taktik-v1'), botById('taktik-v2'), opponents, seeds);
  check('three opponents compared', cmp.perOpponent.length === 3);
  check('diff equals yScore - xScore',
    cmp.perOpponent.every((o) => o.diff === o.yScore - o.xScore));
  check('totals sum the opponents',
    cmp.totals.diff === cmp.perOpponent.reduce((s, o) => s + o.diff, 0));
  // Cross-check one opponent by hand.
  const manual = seeds.reduce((sum, seed) =>
    sum + playDuel(botById('taktik-v2'), botById('marge'), seed).totals[0], 0);
  check('yScore matches direct duels',
    cmp.perOpponent.find((o) => o.opponent === 'marge').yScore === manual);
  check('changed orders are real changes',
    cmp.perOpponent.every((o) => o.changedOrders.every((c) =>
      c.xBid !== c.yBid || c.xOutcome !== c.yOutcome)));
  check('records cover all duels',
    cmp.perOpponent.every((o) =>
      o.xRecord.won + o.xRecord.drawn + o.xRecord.lost === seeds.length &&
      o.yRecord.won + o.yRecord.drawn + o.yRecord.lost === seeds.length));
  // A bot compared with itself changes nothing.
  const self = compareVersions(botById('marge'), botById('marge'), opponents, seeds);
  check('self-comparison diff is zero', self.totals.diff === 0 && self.totals.changed === 0);
}

// ------------------------------------------------------- export / import
console.log('export/import');
{
  const duel = playDuel(botById('sprint'), botById('zufall-fix'), 'export-1');
  const text = exportDuel(duel);
  const back = importDuel(text);
  check('round-trip verifies', back.ok, back.errors.join('; '));
  check('round-trip preserves hash', back.ok && back.duel.hash === duel.hash);
  check('round-trip preserves totals', back.ok && eq(back.duel.totals, duel.totals));

  const tampered = JSON.parse(text);
  tampered.legs[0].entries[3].profit += 5;
  check('tampered profit is rejected', !importDuel(JSON.stringify(tampered)).ok);
  const forged = JSON.parse(text);
  forged.totals[0] += 100;
  check('forged totals are rejected', !importDuel(JSON.stringify(forged)).ok);
  const reseeded = JSON.parse(text);
  reseeded.seed = 'another-seed';
  check('seed/order mismatch is rejected', !importDuel(JSON.stringify(reseeded)).ok);
  check('garbage is rejected, not thrown', !importDuel('not json {{').ok);
  check('wrong format is rejected', !importDuel('{"format":"other"}').ok);
}

// ------------------------------------------------------------- custom bot
console.log('custom bot + explanations');
{
  const custom = makeCustomBot({ marginShare: 0.4, minPerUnit: 1.2, latePush: true });
  const duel = playDuel(custom, botById('sprint'), 'werkstatt-1');
  check('slider bot completes a duel', duel.totals.every(Number.isFinite));
  const entry = duel.legs[0].entries.find((e) => e.winnerSeat !== null);
  const text = explainEntry(entry, ['Werkstatt', 'Sprint']);
  check('explanation names winner and profit',
    text.includes('wins order') && text.includes(`+${entry.profit}`), text);
  const unfilled = {
    index: 0, size: 2, ceiling: 10, cost: 6, bids: [null, 6],
    verdicts: ['pass', 'at-or-below-cost'], winnerSeat: null, profit: 0,
  };
  check('unfilled explanation gives both reasons',
    explainEntry(unfilled, ['A', 'B']).includes('Unfilled'));
  const tied = {
    index: 4, size: 2, ceiling: 20, cost: 6, bids: [12, 12],
    verdicts: ['valid', 'valid'], winnerSeat: 0, profit: 6,
  };
  check('tie explanation cites seat priority',
    explainEntry(tied, ['A', 'B']).includes('seat 1'));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
