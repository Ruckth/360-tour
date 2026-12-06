// Screenshot + smoke harness for the local shop prototypes.
// Usage: node docs/plans/shop-services/tests/shoot.mjs <page.html> <states.json> <outdir>
// states.json: [{ "name": "shop-phone", "width": 390, "height": 844, "hash": "#shop", "js": "optional code run after load", "full": true, "tall": false }]
// Each state loads the page fresh (localStorage cleared), runs `js`, waits 150 ms, then saves <outdir>/<name>.png.
// Prints console errors, page errors and horizontal overflow per state. Exit code 1 if any state errored.
// Mutations are async (Web Locks): in `js`, use (async()=>{ await writes; click(); await writes; ... })() — await `writes` after every action.
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [page_, statesFile, outdir] = process.argv.slice(2);
if (!page_ || !statesFile || !outdir) {
  console.error('Usage: node shoot.mjs <page.html> <states.json> <outdir>');
  process.exit(2);
}
const states = JSON.parse(readFileSync(statesFile, 'utf8'));
mkdirSync(outdir, { recursive: true });
const url = pathToFileURL(path.resolve(page_)).href;
const browser = await chromium.launch();
let failed = false;
for (const s of states) {
  const ctx = await browser.newContext({ viewport: { width: s.width || 1280, height: s.height || 900 }, deviceScaleFactor: s.scale || 1 });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  page.on('pageerror', e => problems.push('pageerror: ' + e.message));
  await page.goto(url + (s.hash || ''));
  await page.evaluate(() => { try { localStorage.clear(); } catch {} });
  await page.goto(url + (s.hash || ''));
  await page.reload();
  if (s.js) {
    try { await page.evaluate(s.js); } catch (e) { problems.push('js: ' + e.message); }
  }
  await page.waitForTimeout(150);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (overflow > 0) problems.push('horizontal overflow: ' + overflow + 'px');
  const file = path.join(outdir, s.name + '.png');
  // "tall": grow the viewport to the page height first, so fixed bars (the phone bottom nav) sit at the real end
  if (s.tall) await page.setViewportSize({ width: s.width || 1280, height: await page.evaluate(() => document.documentElement.scrollHeight) });
  await page.screenshot({ path: file, fullPage: s.full !== false && !s.tall });
  console.log((problems.length ? 'FAIL ' : 'ok   ') + s.name + ' -> ' + file + (problems.length ? '\n     ' + problems.join('\n     ') : ''));
  if (problems.length) failed = true;
  await ctx.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
