// BotArena — a replayable duel arena for autonomous bots (Node 22,
// stdlib only).
//
// The app is this directory's game/ folder: plain static files a
// desktop browser loads offline (game/index.html plus its ES modules
// and stylesheet, no library and no network request). Two deterministic
// bots fight sealed-bid delivery duels: 30 orders, 24 capacity each,
// lowest valid bid wins, seats swap for leg 2. Five screens — live
// Arena playback, seed Replay with a duel-log hash, round-robin
// Leaderboard, Version compare, and a Developer page with the bot
// interface and JSON export/import of the full duel log.
//
// This program hands the entry in: it copies game/ and screenshots/
// to /output and writes /output/dossier.json with the vendored
// make.fun library. Screenshots are real browser renders of the app
// at its pinned states (game/index.html?shot=arena|replay|board|compare;
// tools/shots.mjs reproduces them with headless Chrome).
//
// Serve it locally with `node serve.ts`, then open http://localhost:8080.
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

// The scorer's caps: 160 KiB of dossier text, at most 4 screenshots
// of 256 KiB, game/ within 993 entries / 48 MiB / 1000-byte paths.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.log(`dossier written to ${join(out, 'dossier.json')}`);
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`main.ts: no dossier.json written: ${err.message}`);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
