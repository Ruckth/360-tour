#!/usr/bin/env node
import { spawn } from 'node:child_process';

const parallel = process.argv[2] === '--parallel';
// Each entry is a package script, optionally followed by its arguments in the same quoted entry:
// `"lint:layout-limit $BASE_SHA"` runs `bun run lint:layout-limit <sha>`; an empty argument is dropped.
const scripts = process.argv.slice(parallel ? 3 : 2);
async function run(script) {
  return await new Promise(resolve => {
    const child = spawn('bun', ['run', ...script.split(/\s+/).filter(Boolean)], { stdio: 'inherit' });
    child.once('error', error => { console.error(error); resolve(1); });
    child.once('exit', code => resolve(code ?? 1));
  });
}
if (parallel) {
  const results = await Promise.all(scripts.map(async script => ({ script, code: await run(script) })));
  const failed = results.filter(({ code }) => code !== 0);
  if (failed.length) {
    console.error(`Failed checks: ${failed.map(({ script, code }) => `${script} (exit ${code})`).join(', ')}`);
    process.exitCode = failed[0].code;
  }
} else {
  for (const script of scripts) {
    const code = await run(script);
    if (code !== 0) { process.exitCode = code; break; }
  }
}
