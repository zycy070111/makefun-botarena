// The built-in BotArena field: five deterministic bots, five ideas
// about how to win a lowest-bid delivery auction.
//
// Bot interface (the whole contract — see the Developer screen):
//
//   export const myBot = {
//     id: 'my-bot',            // stable, unique
//     name: 'My Bot',          // shown in the arena
//     tagline: 'One line on how it plays.',
//     decide(state) {          // -> integer bid, or null to pass
//       // state.order    { index, size, ceiling, cost }
//       // state.own      { capacity, score }   (yours only)
//       // state.history  revealed entries of this leg so far
//       // state.ordersLeft  orders remaining, including this one
//       // state.seat     1 or 2 (seat 1 wins ties)
//       // state.rng      your own seeded stream, () -> [0, 1)
//       return state.order.cost + 2;
//     },
//   };
//
// A bid only counts if it beats cost (3/unit), stays at or under the
// ceiling, and you still have the capacity. Lowest valid bid wins;
// ties go to seat 1. Every bot below is a pure function of the visible
// state (plus its seeded rng), so a duel replays bit-for-bit.

const clampBid = (bid, order, capacity) => {
  if (order.size > capacity) return null;
  const value = Math.round(bid);
  if (value <= order.cost || value > order.ceiling) return null;
  return value;
};

/** Profit on offer per capacity unit if won at the ceiling. */
const headroomPerUnit = (order) => (order.ceiling - order.cost) / order.size;

// ---------------------------------------------------------------- Sprint
// Volume first: bid a whisker over cost on everything it can carry and
// trust that 24 capacity spent early beats capacity left unspent. It
// wins most orders it contests — for almost no profit each.
export const sprint = {
  id: 'sprint',
  name: 'Sprint',
  tagline: 'Flat rate card — bids cost + 1.5/unit on everything it can carry, never haggles.',
  color: '#ff7a59',
  decide(state) {
    const { order, own } = state;
    if (order.size > own.capacity) return null;
    // One published rate, take it or leave it: cheap enough to undercut
    // the margin hunters, dear enough that a full truck still pays.
    // Its weakness is pacing — it fills up early and watches the late
    // fat orders go to whoever saved capacity.
    return clampBid(order.cost + Math.ceil(order.size * 1.5), order, own.capacity);
  },
};

// ----------------------------------------------------------------- Marge
// Margin snob: only touches orders whose ceiling leaves real profit,
// then bids just under the ceiling to keep most of it. It passes a
// lot — and when Sprint is across the table it often passes into a
// loss, because Sprint undercuts everything. Against patient bots it
// quietly banks the fattest orders.
export const marge = {
  id: 'marge',
  name: 'Marge',
  tagline: 'Margin snob — ignores thin orders, bids just under the ceiling on fat ones.',
  color: '#f2b33d',
  decide(state) {
    const { order, own, ordersLeft } = state;
    if (order.size > own.capacity) return null;
    const perUnit = headroomPerUnit(order);
    // Late in the leg, unspent capacity is worthless: lower the bar.
    const bar = ordersLeft <= 6 ? 1.4 : ordersLeft <= 12 ? 2.6 : 3.8;
    if (perUnit < bar) return null;
    // Keep ~80% of the headroom, concede the rest to win.
    const bid = order.cost + Math.max(1, Math.floor((order.ceiling - order.cost) * 0.8));
    return clampBid(bid, order, own.capacity);
  },
};

// -------------------------------------------------------------- Taktik v1
// Adaptive undercutter, first version: watches the opponent's revealed
// winning bids, estimates what they will bid on an order like this
// (their average profit per unit), and bids one point under that. With
// no read yet it opens at a moderate margin. Its flaw: it spends
// capacity whenever it can win, even on thin orders early.
export const taktikV1 = {
  id: 'taktik-v1',
  name: 'Taktik v1',
  tagline: 'Adaptive undercutter — learns the opponent’s price level and bids one under.',
  color: '#38b6a5',
  decide(state) {
    const { order, own, history, seat } = state;
    if (order.size > own.capacity) return null;
    const oppSeat = seat === 1 ? 1 : 0; // history seats are 0-based
    const oppWins = history.filter((e) => e.winnerSeat === oppSeat);
    // v1 at least refuses orders that cannot pay 2 points of profit
    // while the leg is young — its flaw is subtler than that.
    if (order.ceiling - order.cost < 2 && state.ordersLeft > 8) return null;
    let bid;
    if (oppWins.length >= 2) {
      const avgProfitPerUnit =
        oppWins.reduce((sum, e) => sum + e.profit / e.size, 0) / oppWins.length;
      bid = order.cost + Math.max(2, Math.round(avgProfitPerUnit * order.size) - 1);
    } else {
      bid = order.cost + Math.max(1, Math.floor((order.ceiling - order.cost) * 0.45));
    }
    // Never bid above the ceiling just to undercut a generous rival.
    bid = Math.min(bid, order.ceiling);
    return clampBid(bid, order, own.capacity);
  },
};

// -------------------------------------------------------------- Taktik v2
// The revision: same opponent model, plus capacity economics. It
// prices its remaining capacity against the orders still to come —
// early on it only spends on orders paying above its running average,
// and it stops undercutting when the win would pay almost nothing.
// The Compare screen exists to measure exactly this change.
export const taktikV2 = {
  id: 'taktik-v2',
  name: 'Taktik v2',
  tagline: 'Adaptive + capacity-aware — undercuts only when the order pays for its capacity.',
  color: '#2f8fe8',
  decide(state) {
    const { order, own, history, ordersLeft, seat } = state;
    if (order.size > own.capacity) return null;
    const oppSeat = seat === 1 ? 1 : 0;
    const oppWins = history.filter((e) => e.winnerSeat === oppSeat);
    const oppBids = history
      .map((e) => e.bids[oppSeat])
      .filter((bid) => bid !== null);
    const oppPassRate = history.length
      ? 1 - oppBids.length / history.length
      : 0;

    // What would the opponent bid here? Model from their wins; if they
    // pass a lot, we can name a higher price and still take the order.
    let target;
    if (oppWins.length >= 2) {
      const avgProfitPerUnit =
        oppWins.reduce((sum, e) => sum + e.profit / e.size, 0) / oppWins.length;
      target = order.cost + Math.max(1, Math.round(avgProfitPerUnit * order.size) - 1);
      if (oppPassRate > 0.45) {
        target = Math.max(target, order.cost + Math.floor((order.ceiling - order.cost) * 0.55));
      }
    } else {
      target = order.cost + Math.max(1, Math.floor((order.ceiling - order.cost) * 0.5));
    }
    target = Math.min(target, order.ceiling);

    // Capacity economics: expected future orders we could still take.
    // If capacity is plentiful relative to orders left, spend freely;
    // if scarce, demand a profit-per-unit premium that relaxes as the
    // leg runs out.
    const profitPerUnit = (target - order.cost) / order.size;
    const scarcity = own.capacity / Math.max(1, ordersLeft); // units per order left
    const premium = scarcity >= 1.6 ? 0.4 : scarcity >= 1.0 ? 1.1 : scarcity >= 0.6 ? 1.9 : 2.8;
    const lateRelief = ordersLeft <= 5 ? 1.6 : ordersLeft <= 10 ? 0.7 : 0;
    if (profitPerUnit < premium - lateRelief) return null;

    return clampBid(target, order, own.capacity);
  },
};

// ------------------------------------------------------------ Zufall-fix
// Seeded dice: bids a pseudo-random point between cost and ceiling,
// sometimes passes for no reason at all. "Fix" because the dice are
// seeded — the same duel always rolls the same way, which makes it
// the perfect sparring partner for testing a replay.
export const zufallFix = {
  id: 'zufall-fix',
  name: 'Zufall-fix',
  tagline: 'Seeded dice — random bids from its own rng stream, identical on every replay.',
  color: '#9b7ede',
  decide(state) {
    const { order, own, rng } = state;
    if (order.size > own.capacity) return null;
    if (rng() < 0.18) return null; // passes ~1 order in 5
    const span = order.ceiling - order.cost;
    const bid = order.cost + 1 + Math.floor(rng() * span);
    return clampBid(bid, order, own.capacity);
  },
};

export const BUILT_IN_BOTS = [sprint, marge, taktikV1, taktikV2, zufallFix];

export function botById(id) {
  return BUILT_IN_BOTS.find((bot) => bot.id === id) ?? null;
}

/**
 * The Developer screen's slider bot: a parameterised strategy a visitor
 * can tune without writing code, then throw into the arena. It is the
 * same shape as every built-in bot.
 */
export function makeCustomBot({ marginShare = 0.45, minPerUnit = 1.0, latePush = true } = {}) {
  return {
    id: 'werkstatt',
    name: 'Werkstatt',
    tagline: 'Your slider-tuned bot from the Developer screen.',
    color: '#e85d9e',
    decide(state) {
      const { order, own, ordersLeft } = state;
      if (order.size > own.capacity) return null;
      const bar = latePush && ordersLeft <= 6 ? minPerUnit * 0.4 : minPerUnit;
      if (headroomPerUnit(order) < bar) return null;
      const bid = order.cost + Math.max(1, Math.floor((order.ceiling - order.cost) * marginShare));
      return clampBid(bid, order, own.capacity);
    },
  };
}
