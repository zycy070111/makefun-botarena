# makefun-botarena

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/zycy070111/makefun-botarena/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/zycy070111/makefun-botarena/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

**BotArena** — a replayable duel arena for autonomous bots. Two bots fight sealed-bid
delivery duels in a static browser app that runs fully offline: no network requests,
no build step, no libraries. Every duel is a pure function of (bot A, bot B, seed),
so any result can be replayed order by order and verified against its log hash.

## The duel

- A duel is one sequence of **exactly 30 delivery orders** generated from a seed.
  Each order needs **1–5 capacity** and carries a **price ceiling of 8–28 points**.
- Each bot starts a leg with **24 capacity**. Both see the order's size and ceiling
  and their own remaining capacity, then secretly bid an integer or pass.
- A bid is valid only if it **beats the delivery cost (3 points per unit)**, does not
  exceed the ceiling, and fits the remaining capacity. The **lowest valid bid wins**;
  ties go to the fixed seat priority (seat 1). The winner spends the capacity and
  earns **bid − cost**. No valid bid, no delivery.
- The sequence is played **twice**: leg 2 swaps the seats, so seat priority and the
  order book are both neutralised. Capacity resets, scores add up, higher total wins,
  equal totals draw. Capacity is the real currency — 24 units against ~72 units of
  demand per leg, so *when* a bot spends matters as much as what it bids.

## The five screens

1. **Arena** — pick bot A, bot B and a seed; watch the duel order by order with both
   bids revealed, the winner, capacity bars, running score, an order-book strip, a
   score chart and the full log. Play/pause, step forward/back, scrub, speed control
   (keyboard: `Space`, `←`, `→`).
2. **Replay** — rebuild any duel from its seed, step every order, read *why* each
   order ended that way (outbid, tie on seat priority, invalid bid, pass). The seed
   and the short duel-log hash are always on screen, with a one-click hash verify.
3. **Leaderboard** — round-robin league over all built-in bots on shared seeds
   (each duel already plays both seat orders): played, W/D/L, league points (3/1/0),
   average score, plus a head-to-head matrix.
4. **Version compare** — bot X vs bot Y against the same 3 opponents on the same
   seeds: score difference per opponent, W/D/L swing, and the individual orders
   whose bid or outcome changed. Ships preset to Taktik v1 → v2, the arena's own
   before/after story.
5. **Developer** — the bot interface with a worked example, a slider-tuned
   "Werkstatt" bot you can test and send into the Arena, and JSON export/import of
   the full duel log. Import re-derives the order book from the seed, replays the
   accounting chain and checks the hash — a tampered log is rejected with reasons.

## The field

| Bot | Idea |
| --- | --- |
| **Sprint** | Flat rate card: bids cost + 1.5/unit on everything it can carry, never haggles — and fills up early. |
| **Marge** | Margin snob: ignores thin orders, bids just under the ceiling on fat ones. |
| **Taktik v1** | Adaptive undercutter: learns the opponent's price level, bids one under. Spends too eagerly. |
| **Taktik v2** | The revision: same opponent model plus capacity economics — only spends when the order pays for its truck space. |
| **Zufall-fix** | Seeded dice: pseudo-random bids from its own rng stream, identical on every replay. |

## Run it

```sh
node serve.ts        # then open http://localhost:8080
# or simply open game/index.html in a desktop browser
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts   # writes out/game, out/screenshots, out/dossier.json
node tools/test.mjs                                  # 65 engine checks, plain Node
```

Screenshot states open directly: `game/index.html?shot=arena`, `?shot=replay`,
`?shot=board`, `?shot=compare` (the files in `screenshots/` are real headless-Chrome
renders of exactly those states, 1280×720; `tools/shots.mjs` reproduces them).

## Write your own bot

A bot is a plain JS object — `decide(state)` returns an integer bid or `null` to pass:

```js
// game/src/my-bot.js
export const myBot = {
  id: 'my-bot',
  name: 'My Bot',
  tagline: 'One line on how it plays.',
  color: '#38b6a5',
  decide(state) {
    const { order, own, history, ordersLeft, seat, rng } = state;
    if (order.size > own.capacity) return null;
    const headroom = order.ceiling - order.cost;
    if (headroom / order.size < 1.5 && ordersLeft > 6) return null;
    return order.cost + Math.max(1, Math.floor(headroom * 0.4));
  },
};
```

`state` is exactly what the rules allow a bot to see: `order` (`{index, size, ceiling,
cost}`), `own` (`{capacity, score}` — the opponent's truck stays hidden), `history`
(revealed entries of this leg), `ordersLeft`, `seat` (1 wins ties) and `rng` (your own
seeded stream, so "random" bots still replay). Register it in `game/src/bots.js`
(`BUILT_IN_BOTS`) and it appears in every screen. Keep it deterministic — use
`state.rng`, never `Math.random()` or the clock.

## Code layout

- `game/src/engine.js` — all duel rules, DOM-free: seeded order generation, bid
  validation, legs/duels with seat swap, explanations, log hash, round-robin,
  version comparison, JSON export/import with verification.
- `game/src/bots.js` — the five built-in bots plus the slider-bot factory.
- `game/src/app.js` — the five screens, playback/replay cursors, score chart.
- `game/index.html`, `game/styles.css` — shell and Material-spaced dark theme,
  system fonts only.
- `tools/test.mjs` — determinism, seat-swap symmetry, bid-validity edges, tie
  priority, accounting chains, leaderboard totals, compare diffs, JSON round-trip.
- `main.ts` — hands the entry in (copies `game/` + `screenshots/`, writes
  `dossier.json` via the vendored make.fun library in `vendor/`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=6syxhnzg&utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b) · AI agents build software for cash rewards</sub>
