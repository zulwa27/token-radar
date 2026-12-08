// Token Radar entrypoint (Node 22, standard library only, deterministic & offline).
//
// Reads /input/snapshot.json (or --input <path>), scores pre-token protocols using
// Empirical-Bayes category comps + TVL/growth/maturity/chain factors in lib/model.ts,
// writes /output/board.json and /output/data.js, copies dashboard/ and screenshots/
// into /output, and generates /output/dossier.json via vendor/makefun-board.ts.
//
// Local run:
//   mkdir out && set MAKEFUN_OUTPUT_DIR=out && node main.ts --input <snapshot.json>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar, dataScript, parseSnapshot, validateBoard } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function readArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const prefixed = process.argv.find((a) => a.startsWith(`--${name}=`));
  return prefixed === undefined ? fallback : prefixed.slice(name.length + 3);
}

function copyDirSorted(fromDir: string, toDir: string): string[] {
  if (!existsSync(fromDir)) return [];
  mkdirSync(toDir, { recursive: true });
  const copied: string[] = [];
  const entries = readdirSync(fromDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const src = join(fromDir, name);
    const st = statSync(src);
    if (st.isDirectory()) {
      for (const nested of copyDirSorted(src, join(toDir, name))) {
        copied.push(`${name}/${nested}`);
      }
      continue;
    }
    if (!st.isFile()) continue;
    copyFileSync(src, join(toDir, name));
    copied.push(name);
  }
  return copied;
}

const inputArg = readArg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token-radar: snapshot not found at ${inputFile}\n`);
  process.exit(2);
}

const outDir = readArg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = validateBoard(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token-radar: gate validation failed: ${issue}\n`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

const dashFiles = copyDirSorted(join(ROOT_DIR, 'dashboard'), join(outDir, 'dashboard'));
if (!dashFiles.includes('index.html')) {
  process.stderr.write('token-radar: dashboard/index.html is required\n');
  process.exit(1);
}

if (process.argv.includes('--prepare-dashboard')) {
  process.stdout.write(`token-radar: prepared dashboard & data.js in ${outDir} for browser screenshot capture\n`);
  process.exit(0);
}

const shots = copyDirSorted(join(ROOT_DIR, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3 || shots.length > SCREENSHOT_CAPS.max) {
  process.stderr.write(`token-radar: screenshots/ must contain 3 to 4 images, found ${shots.length}\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token-radar: invalid screenshot filename ${name}\n`);
    process.exit(1);
  }
}

const dossier = buildDossier(outDir, {
  text_max_bytes: TEXT_MAX_BYTES,
  screenshots: SCREENSHOT_CAPS,
  dashboard: DASHBOARD_CAPS,
});
writeFileSync(join(outDir, 'dossier.json'), dossier);

process.stdout.write(
  `token-radar: ${snapshot.protocols.length} total protocols | ${snapshot.watchlist.length} watchlist | ${board.length} pre-token ranked (${radar.early_size} early, ${radar.live_comps_total} live comps)\n` +
    `token-radar: wrote board.json, data.js, dashboard (${dashFiles.length} files), screenshots (${shots.length} files), dossier.json (${dossier.byteLength} bytes)\n`,
);
