#!/usr/bin/env node
// Type checks one project: node scripts/typecheck.mjs <app|tests|convex>
//
// Many agents share one Mac, so local runs use Bun's checker, which follows the same TypeScript 7
// rules with less than half of tsc's memory. CI and Vercel use TypeScript's own checker.
// Two checks run at a time on one machine, in a queue every project on it shares.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @type {Record<string, string>} */
const projects = { app: 'tsconfig.json', tests: 'tsconfig.tests.json', convex: 'convex/tsconfig.json' };

/** Bun's checker changes between versions, so only the pinned one may replace tsc.
 * @param {string} config
 * @param {{ ci: boolean, bun: string | null, pin: string }} options `bun` is the version on PATH.
 */
export function checkerCommand(config, { ci, bun, pin }) {
  return !ci && bun !== null && `bun@${bun}` === pin
    ? ['bun', 'check', '--no-script', '--no-pretty', '-p', config]
    : [process.execPath, 'node_modules/@typescript/native/bin/tsc', '--checkers', '1', '--noEmit', '-p', config];
}

const file = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === file) {
  const config = projects[process.argv[2] ?? ''];
  if (!config) {
    console.error(`Usage: node scripts/typecheck.mjs <${Object.keys(projects).join('|')}>`);
    process.exit(2);
  }
  process.chdir(path.join(path.dirname(file), '..'));
  const { status, stdout } = spawnSync('bun', ['--version'], { encoding: 'utf8' });
  const command = checkerCommand(config, {
    ci: Boolean(process.env.CI),
    bun: status === 0 ? stdout.trim() : null,
    pin: JSON.parse(readFileSync('package.json', 'utf8')).packageManager,
  });
  // Run the queue in this process, so Ctrl+C and a stopped agent also stop the checker.
  process.env.HEAVY_DIR = path.join(homedir(), '.cache/agent-typecheck');
  process.env.HEAVY_SLOTS ??= '2';
  process.argv = [process.execPath, path.resolve('scripts/heavy.mjs'), ...command];
  await import('./heavy.mjs');
}
