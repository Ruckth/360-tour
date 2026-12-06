import {round13Cases} from './round13-cases.mjs';
import {round12Cases} from './round12-cases.mjs';
import {round11Cases} from './round11-cases.mjs';
import {round10Cases} from './round10-cases.mjs';
import {round9Cases, runRound9Case} from './round9-cases.mjs';
// End-to-end flow test for the Auralis Cove shop prototype (Shop, My account, POS, Settings on one shared state).
// Usage: node docs/plans/shop-services/tests/flow-test.mjs [page.html]
// Default page: docs/plans/shop-services/prototype.html.
// Drives the real UI with clicks and form input. The only time control is the demo clock select (#clock) in the
// demo bar, which is how scenarios 7 and 9 move "now" past a free-cancellation window or a session start.
// Scenarios 12-22 are regressions for the r1 audit (M1-M9, item A); 23-28 for the r2 audit (M1-M6); 29-33 for the r3
// evidence (items 1-5); H1-H8 for the round-5 Hybrid change/cancel policy and My account; R6-* for the round-6 audit;
// S1–S2 cover the invariant fuzzer findings; R8-A1..A6 the round-8 owner decisions (settle sheet, case-by-case late rule,
// vouchers, open-pass validity, staff move, phone bookings); R9-B1..B8c the round-9 flows and owner decisions (record To chase,
// New booking ahead, open-pass validity, Settings copy, no-method reason, unseated guests, balance voucher, member discount,
// staff-move deadline, extended pass). Scenario 34 checks console errors across these regressions.
// Prints PASS/FAIL per scenario and exits 1 if any scenario fails.
import { chromium } from 'playwright';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = process.argv[2] || 'docs/plans/shop-services/prototype.html';
const url = pathToFileURL(path.resolve(file)).href;
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
page.setDefaultTimeout(4000);
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));

/* ---------- helpers ---------- */
const vis = sel => page.locator(`${sel} >> visible=true`).first();
const idle = (tab = page) => tab.evaluate(() => writes);
const click = async sel => { await vis(sel).click(); await idle(); };
const text = async sel => (await vis(sel).innerText()).replace(/\s+/g, ' ').trim();
const fill = (sel, v) => vis(sel).fill(v);
const count = sel => page.locator(sel).count();
const go = route => click(`.db [data-action="go"][data-value="${route}"]`);
// The Shop link resumes an unfinished booking; a second click (while on the shop) goes to the shop home.
const shopHome = async () => { await go('shop'); await go('shop'); };
const closeOverlay = () => click('#overlay .ov-head [data-action="close"]');
// My account: the demo bar opens Overview; the tabs (desktop) or bottom nav (phone) switch sections.
async function acctTab(tab) { await go('account'); if (tab !== 'overview') await click(`.acct [data-action="acct-tab"][data-value="${tab}"]`); }
async function booking(ref) { await acctTab('bookings'); await click(`[data-booking="${ref}"]`); }
const row = ref => text(`[data-booking="${ref}"]`);
// POS To chase drawer
async function chase() { await go('pos'); await click('#chase-btn'); }
function expect(cond, msg) { if (!cond) throw new Error(msg); }
const val = async sel => vis(sel).inputValue();
const has = (s, part, what) => expect(s.includes(part), `${what}: expected "${part}" in "${s.slice(0, 160)}"`);

async function fresh(hash = '#shop') {
  await page.goto(url + hash);
  await page.evaluate(() => { try { localStorage.clear(); } catch {} });
  await page.reload();
  await idle();
}
async function setClock(minutes) { await page.selectOption('#clock', String(minutes)); await idle(); }
async function shopSlot(svc, day, time) {
  await shopHome();
  await click(`[data-action="book"][data-value="${svc}"]`);
  await click(`[data-action="day"][data-value="${day}"]`);
  return text(`[data-action="slot"][data-value="${svc}|${day}|${time}"]`);
}
async function shopBook({ svc, day, time, guests = 1, method = 'PromptPay' }) {
  await shopHome();
  await click(`[data-action="book"][data-value="${svc}"]`);
  if (day != null) await click(`[data-action="day"][data-value="${day}"]`);
  if (time) await click(`[data-action="slot"][data-value="${svc}|${day}|${time}"]`);
  for (let i = 1; i < guests; i++) await click('[data-action="guests"][data-value="1"]');
  await click('[data-action="to-details"]');
  if (await count(`[data-action="method"][data-value="${method}"]`)) await click(`[data-action="method"][data-value="${method}"]`);
  await click('[data-action="checkout"]');
  await click(method === 'PromptPay' ? '[data-action="pp-confirm"]' : '[data-action="card-pay"]');
  return text('#confirm-ref');
}
async function posPill(day, sid) {
  await go('pos');
  await click(`[data-action="pos-day"][data-value="${day}"]`);
  return text(`[data-action="pos-session"][data-value="${sid}"] [data-count]`);
}
async function walkin({ sid, guests = 1, name, method = 'Cash' }) {
  await click('[data-action="walkin"]');
  await click(`[data-action="wi-svc"][data-value="${sid.split('|')[0]}"]`);
  await click(`[data-action="wi-session"][data-value="${sid}"]`);
  for (let i = 1; i < guests; i++) await click('[data-action="wi-guests"][data-value="1"]');
  await fill('#wi-name', name);
  if (method === 'Cash') await click('[data-action="tender"]'); else await click(`[data-action="pos-method"][data-value="${method}"]`);
  await click('[data-action="wi-collect"]');
  const out = await text('#overlay .note.ok');
  await closeOverlay();
  return out;
}
const pill = sid => text(`[data-action="pos-session"][data-value="${sid}"] [data-count]`);
const collectMain = '[data-action="pos-collect"]:not([data-value])';
async function takings(id) {
  await go('pos');
  await click('[data-action="takings-open"]');
  const t = await text(id);
  await closeOverlay();
  return t;
}

/* ---------- scenarios ---------- */
const results = [];
// ONLY=<regex> runs just the matching scenarios (local iteration); the gate runs them all.
async function scenario(name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  try { await fn(); results.push(true); console.log('PASS ' + name); }
  catch (e) { results.push(false); console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0,3).join(' | ')); }
}

let ref2 = null;

await scenario('1 Settings -> Shop: hide service, 50% deposit, old booking keeps its terms', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="soundbath"]');
  await click('#s-listed');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'settings saved');
  await go('shop');
  expect(await count('[data-card="soundbath"]') === 0, 'Sunset sound bath is still in the shop');
  expect(await count('[data-card="movement"]') === 1, 'Morning movement missing from the shop');
  await go('settings');
  await click('[data-action="set-svc"][data-value="movement"]');
  await page.selectOption('#s-depkind', 'percent');
  await fill('#s-depval', '50');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'deposit saved');
  await go('shop');
  await click('[data-action="book"][data-value="movement"]');
  // Maya is a member (r9): 10% off ฿900 = ฿810, so a 50% deposit is ฿405
  has(await text('#sum-member'), '−฿90', 'member line');
  has(await text('#sum-due'), '฿405', 'due now for one guest');
  await booking('AC-102');
  has(await text('#still-to-pay'), '฿600', 'existing booking balance');
  has(await text('#policy-text'), '฿300 per guest', 'existing booking keeps its deposit terms');
});

await scenario('2 Shop booking with deposit by PromptPay (2 guests, Sat 10:00)', async () => {
  await fresh('#shop');
  has(await shopSlot('movement', 0, '10:00'), '4 seats left', 'seats before');
  has(await posPill(0, 'movement|0|10:00'), '4/8', 'POS count before');
  await shopHome();
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="day"][data-value="0"]');
  await click('[data-action="slot"][data-value="movement|0|10:00"]');
  await click('[data-action="guests"][data-value="1"]');
  has(await text('#sum-due'), '฿600', 'due now = 2 x ฿300 deposit');
  await click('[data-action="to-details"]');
  await click('[data-action="method"][data-value="PromptPay"]');
  await click('[data-action="checkout"]');
  expect(await count('#overlay .qr') === 1, 'PromptPay QR not shown');
  has(await text('#pp-amount'), '฿600', 'QR amount');
  await click('[data-action="pp-confirm"]');
  ref2 = await text('#confirm-ref');
  expect(/^AC-\d+$/.test(ref2), 'no booking reference: ' + ref2);
  has(await text('#confirm-member'), '−฿180', 'member discount on the confirmation');
  has(await text('#confirm-balance'), '฿1,020', 'balance at the shop (฿1,800 − ฿180 member − ฿600 deposit)');
  has(await shopSlot('movement', 0, '10:00'), '2 seats left', 'shop seats after');
  has(await posPill(0, 'movement|0|10:00'), '6/8', 'POS count after');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  expect(await count(`.roster [data-row="${ref2}"]`) === 1, 'new booking missing from POS roster');
});

await scenario('3 Declined card, then card success on the massage; receipt in My account', async () => {
  // Continues on scenario 2's state so scenario 4 can collect that booking's balance.
  await shopHome();
  await click('[data-action="book"][data-value="massage"]');
  await click('[data-action="day"][data-value="0"]');
  await click('[data-action="slot"][data-value="massage|0|13:00"]');
  has(await text('#sum-due'), '฿1,080', 'full payment due now (member 10% off)');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  await click('[data-action="card-decline"]');
  has(await text('#card-error'), 'declined', 'decline message');
  expect(await count('#confirm-ref') === 0, 'booking was created after a decline');
  await click('[data-action="card-pay"]');
  const ref = await text('#confirm-ref');
  await booking(ref);
  const rc = await text('.rcpt[data-receipt]');
  has(rc, 'Card · Online', 'receipt method');
  has(rc, '฿1,080', 'receipt amount');
  has(await text('#acct-member'), '−฿120', 'member line in booking detail');
});

await scenario('4 POS collects the balance in cash and checks in', async () => {
  expect(ref2, 'scenario 2 did not create a booking');
  has(await takings('#tk-cash'), '฿600', 'cash before');
  await click('[data-action="pos-day"][data-value="0"]');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  const b = `[data-row="${ref2}"] [data-action="checkin"]`;
  has(await text(b), 'Check in · collect ฿1,020', 'row action');
  await click(b);
  has(await text('#pay-member'), '−฿180', 'member line in the POS bill');
  await click('[data-action="pos-method"][data-value="Cash"]');
  await fill('#tendered', '2000');
  has(await text('#change'), 'Change ฿980', 'change');
  await click('[data-action="pos-collect"]');
  const receipt = await text('#receipt-no');
  expect(/^R-\d{4}$/.test(receipt), 'no receipt number: ' + receipt);
  await closeOverlay();
  has(await text(`.roster [data-row="${ref2}"]`), 'Checked in', 'roster status');
  await acctTab('bookings');
  has(await row(ref2), 'Checked in', 'account status (checked in before the 10:00 start)');
  await click(`[data-booking="${ref2}"]`);
  has(await text('#still-to-pay'), '฿0', 'account balance');
  has(await text(`.rcpt[data-receipt="${receipt}"]`), 'Cash · At the resort', 'shop receipt in My account');
  has(await takings('#tk-cash'), '฿1,620', 'cash after');
});

await scenario('5 Queue: open pass checked in -> Q1 in My account -> Call next', async () => {
  await fresh('#pos');
  await setClock(990); // the 17:30 queue opens at 16:30
  await fill('#pos-search', 'Maya');
  await click('[data-action="checkin"][data-value="AC-103"]');
  has(await text('.toast'), 'Q1', 'queue toast');
  await go('account');
  has(await text('[data-queue="AC-103"]'), 'Q1 for Sunset sound bath · 17:30 · no one ahead', 'queue notice');
  expect(await count('.notices[role="status"] a[data-queue="AC-103"]:not([role])') === 1, 'queue notice is not a link inside a status region');
  await acctTab('bookings');
  expect(await count('[data-booking="AC-103"]') === 1, 'open pass listed twice in My account');
  has(await row('AC-103'), 'In queue · Q1', 'queue status');
  expect(!(await page.locator('#app').innerText()).includes('No open passes'), '"No open passes" shown next to an open pass');
  await go('pos');
  await click('[data-action="pos-session"][data-value="soundbath|0|17:30"]');
  has(await text('.qrow[data-q="AC-103"]'), 'Q1', 'queue row');
  await click('[data-action="call-next"][data-value="soundbath|0|17:30"]');
  has(await text('.roster [data-row="AC-103"]'), 'Checked in', 'checked in after call');
  expect(await count('.qrow') === 0, 'queue not empty after call');
  await acctTab('bookings');
  has(await row('AC-103'), 'Checked in', 'account status (checked in before the 17:30 start)');
});

await scenario('6 Walk-in: full session queues (rule: only when full); no-queue service is blocked', async () => {
  await fresh('#pos');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="movement"]');
  await click('[data-action="wi-session"][data-value="movement|0|10:00"]');
  for (let i = 0; i < 3; i++) await click('[data-action="wi-guests"][data-value="1"]');
  await fill('#wi-name', 'Walk One');
  await click('[data-action="tender"]');
  await click('[data-action="wi-collect"]');
  has(await text('#overlay .note.ok'), 'checked in', 'first walk-in seated');
  await closeOverlay();
  has(await text('[data-action="pos-session"][data-value="movement|0|10:00"] [data-count]'), '8/8', 'session full');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="movement"]');
  await click('[data-action="wi-session"][data-value="movement|0|10:00"]');
  has(await text('#wi-outcome'), 'joins the queue as Q1', 'queue preview');
  await fill('#wi-name', 'Walk Two');
  await click('[data-action="pos-method"][data-value="Card"]');
  await click('[data-action="wi-collect"]');
  has(await text('#overlay .note.ok'), 'Q1', 'queued outcome');
  await closeOverlay();
  has(await text('.qrow'), 'Walk Two', 'queue panel');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="massage"]');
  await click('[data-action="wi-session"][data-value="massage|0|10:00"]');
  has(await text('#wi-outcome'), 'Offer another time', 'blocked message');
  expect(await vis('[data-action="wi-collect"]').isDisabled(), 'sale not blocked on a full no-queue session');
  await closeOverlay();
});

await scenario('7 Cancel inside the window (guest, full refund) and outside it (a request; the resort decides)', async () => {
  await fresh('#shop');
  has(await posPill(2, 'movement|2|10:00'), '0/8', 'Mon 10:00 before');
  const ref = await shopBook({ svc: 'movement', day: 2, time: '10:00', method: 'Card' });
  has(await posPill(2, 'movement|2|10:00'), '1/8', 'Mon 10:00 booked');
  await booking(ref);
  await click(`[data-action="cancel-open"][data-value="${ref}"]`);
  has(await text('#cancel-why'), 'Full refund', 'refund preview');
  has(await text('#refund-amount'), '฿300', 'refund amount');
  await click(`[data-action="cancel-confirm"][data-value="${ref}"]`);
  has(await text('.status-line'), 'Card refund started; it reaches your card in a few days.', 'refund result');
  has(await text('.rcpt:has-text("Card refund started")'), '−฿300', 'refund receipt');
  has(await posPill(2, 'movement|2|10:00'), '0/8', 'seat freed');
  await setClock(630); // Sat 10:30: AC-102 (Sun 10:00) is now inside 24 h
  await booking('AC-102');
  expect(await count('[data-action="cancel-open"]') === 0, 'guest can still self-cancel outside the window');
  has(await text('#cc-why'), 'free-cancellation window ended', 'why it is a request');
  has(await text('#policy-text'), 'the resort decides any refund or voucher case by case', 'late rule shown');
  expect(await count('[data-action="ask-open"][data-value="cancel:AC-102"]') === 1, 'no Ask to cancel');
  await acctTab('bookings');
  has(await text(`section[aria-labelledby="h-past"] [data-booking="${ref}"]`), 'Cancelled', 'history status');
});

await scenario('8 Reschedule a timed booking; both rosters update', async () => {
  await fresh('#account');
  has(await posPill(1, 'movement|1|08:00'), '0/8', 'Sun 08:00 before');
  has(await posPill(1, 'movement|1|10:00'), '3/8', 'Sun 10:00 before');
  await booking('AC-102');
  await click('[data-action="resched-open"][data-value="AC-102"]');
  await click('[data-action="resched-day"][data-value="1"]');
  await click('[data-action="resched-slot"][data-value="movement|1|08:00"]');
  await click('[data-action="resched-confirm"][data-value="AC-102"]');
  has(await text('.bd-head'), 'Sun 6 Dec · 08:00', 'account time');
  has(await text('.status-line'), 'Moved to Sun 6 Dec · 08:00', 'moved message');
  has(await posPill(1, 'movement|1|08:00'), '1/8', 'Sun 08:00 after');
  has(await posPill(1, 'movement|1|10:00'), '2/8', 'Sun 10:00 after');
  await click('[data-action="pos-session"][data-value="movement|1|08:00"]');
  expect(await count('.roster [data-row="AC-102"]') === 1, 'AC-102 not on the 08:00 roster');
});

await scenario('9 No-show after the start; history shows it, takings unchanged', async () => {
  await fresh('#shop');
  const ref = await shopBook({ svc: 'movement', day: 0, time: '10:00' });
  await setClock(630);
  await go('pos');
  await click('[data-action="pos-day"][data-value="0"]');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  const before = await text('#takings-btn');
  await click(`[data-action="noshow"][data-value="${ref}"]`);
  await click(`[data-action="settle-confirm"][data-value="${ref}"]`); // suggested: keep the deposit
  await closeOverlay();
  has(await text(`.roster [data-row="${ref}"]`), 'No-show', 'roster status');
  expect(await text('#takings-btn') === before, 'takings changed after a no-show');
  await acctTab('bookings');
  has(await text(`section[aria-labelledby="h-past"] [data-booking="${ref}"]`), 'Missed', 'history status');
});

await scenario('10 Persistence: reload keeps state; Reset demo restores the seed', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="soundbath"]');
  await click('#s-listed');
  await click('[data-action="save-settings"]');
  const ref = await shopBook({ svc: 'movement', day: 2, time: '10:00' });
  await page.reload();
  await go('shop');
  expect(await count('[data-card="soundbath"]') === 0, 'hidden service came back after reload');
  await acctTab('bookings');
  expect(await count(`[data-booking="${ref}"]`) === 1, 'booking lost after reload');
  await click('[data-action="reset"]');
  expect(await count(`[data-booking="${ref}"]`) === 0, 'booking still there after reset');
  await page.reload();
  await go('shop');
  expect(await count('[data-card="soundbath"]') === 1, 'sound bath not restored by reset');
  await acctTab('bookings');
  expect(await count('[data-booking="AC-102"]') === 1, 'seed booking missing after reset');
});

await scenario('11 No console errors and no horizontal overflow at 390, 820, 1280', async () => {
  const problems = [];
  const views = [
    ['#shop'], ['#shop/movement'], ['#account'], ['#account/bookings'], ['#account/booking/AC-102'], ['#account/points'],
    ['#account/wallet'], ['#account/settings'], ['#pos'], ['#settings'],
    ['#pos', '[data-action="walkin"]'], ['#pos', '[data-action="takings-open"]'], ['#pos', '#chase-btn'],
    ['#account/booking/AC-102', '[data-action="code-open"][data-value="AC-102"]'],
    ['#settings', '[data-action="set-new"]'],
    ['#pos', ['.roster [data-row="AC-106"] summary', '.roster [data-row="AC-106"] [data-action="staff-cancel"]']],
    ['#account/booking/AC-102', '[data-action="cancel-open"][data-value="AC-102"]'],
    ['#account/booking/AC-102', '[data-action="ask-open"][data-value="cancel:AC-102"]'],
  ];
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [hash, open] of views) {
      await fresh(hash);
      if (open && [].concat(open)[0].includes('ask-open')) await setClock(630);
      for (const o of [].concat(open || [])) await click(o);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 0) problems.push(`${width}px ${hash}${open ? ' + ' + [].concat(open).join(' > ') : ''}: ${over}px overflow`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  problems.push(...errors);
  expect(!problems.length, problems.join('; '));
});

const errorsBefore = errors.length;

await scenario('12 M1 staff cancel from the POS row menu and the customer record; paid walk-in leaving the queue', async () => {
  await fresh('#pos');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  has(await pill('movement|0|10:00'), '4/8', 'count before');
  await click('.roster [data-row="AC-106"] summary');
  await click('.roster [data-row="AC-106"] [data-action="staff-cancel"]');
  expect(await val('#settle-refund') === '0' && await text('#settle-keep') === '฿300', 'suggested: keep the deposit (after the window)');
  await click('[data-action="settle-preset"][data-value="refund"]');
  expect(await val('#settle-refund') === '300', 'Refund all');
  has(await text('#refund-split'), 'PromptPay · Online', 'refund destination');
  await click('[data-action="settle-confirm"][data-value="AC-106"]');
  const res = await text('#settle-result');
  has(res, '฿300 PromptPay refund waiting on Stripe in To chase', 'staff PromptPay refund is pending (opus-r7 M2; r13: online PromptPay refunds go through Stripe)');
  await closeOverlay();
  has(await pill('movement|0|10:00'), '3/8', 'seat released');
  await fill('#pos-search', 'Leo');
  await click('.results [data-action="record"][data-value="c5"]');
  await click('#overlay [data-row="AC-111"] summary');
  await click('#overlay [data-row="AC-111"] [data-action="staff-cancel"]');
  expect(await val('#settle-refund') === '0', 'massage suggestion (keep everything)');
  await click('[data-action="settle-confirm"][data-value="AC-111"]');
  has(await text('#settle-result'), '฿1,200 kept', 'record cancel result');
  await closeOverlay();
  has(await text('#overlay [data-row="AC-111"]'), 'Cancelled', 'customer record after cancel');
  await closeOverlay();
  await click('[data-action="clear-search"]');
  await walkin({ sid: 'movement|0|10:00', guests: 4, name: 'Walk Four' });
  await walkin({ sid: 'movement|0|10:00', name: 'Walk Five' });
  has(await walkin({ sid: 'movement|0|10:00', name: 'Walk Keep', method: 'Card' }), 'Q1', 'first queued walk-in');
  has(await walkin({ sid: 'movement|0|10:00', name: 'Walk Refund', method: 'Card' }), 'Q2', 'second queued walk-in');
  const keepRef = await page.locator('.qrow:has-text("Walk Keep")').getAttribute('data-q');
  const refundRef = await page.locator('.qrow:has-text("Walk Refund")').getAttribute('data-q');
  await click(`[data-action="q-remove"][data-value="${keepRef}"]`);
  has(await text('[data-action="settle-confirm"]'), 'Cancel & refund ฿900', 'refund choice');
  has(await text('#overlay [data-action="q-keep"]'), 'Keep as a day pass', 'keep choice');
  await click('#overlay [data-action="q-keep"]');
  has(await text(`section:has(#arr-title) [data-row="${keepRef}"]`), 'Walk Keep', 'kept as a day pass for today');
  await click(`[data-action="q-remove"][data-value="${refundRef}"]`);
  await click(`[data-action="settle-confirm"][data-value="${refundRef}"]`);
  has(await text('#settle-result'), '฿900 card refund started', 'walk-in refund');
  await closeOverlay();
  expect(await count('.qrow') === 0, 'queue not empty');
  has(await takings('#tk-card'), '฿900', 'card takings after one refund');
});

await scenario('13 M5 split refund: online deposit and cash balance each go back to their own method', async () => {
  await fresh('#pos');
  await fill('#pos-search', 'AC-102');
  await click('.results [data-row="AC-102"] [data-action="collect"]');
  await click('[data-action="pos-method"][data-value="Cash"]');
  await click('[data-action="tender"]');
  await click(collectMain);
  await closeOverlay();
  has(await takings('#tk-cash'), '฿1,200', 'cash after collecting');
  await booking('AC-102');
  await click('[data-action="cancel-open"][data-value="AC-102"]');
  has(await text('#refund-amount'), '฿900', 'full refund inside the window');
  has(await text('#refund-split .ln:has-text("To Cash · At the shop")'), '฿600', 'cash part');
  has(await text('#refund-split .ln:has-text("To PromptPay · Online")'), '฿300', 'online part');
  await click('[data-action="cancel-confirm"][data-value="AC-102"]');
  const res = await text('.status-line');
  has(res, 'Collect ฿600 cash at the front desk', 'cash refund pending');
  has(res, 'Stripe emails you to ask for the bank account you paid from, then sends ฿300 back by PromptPay.', 'PromptPay refund pending (r13: via Stripe)');
  has(await takings('#tk-cash'), '฿1,200', 'cash unchanged until paid out');
  await chase();
  // r13: the online PromptPay part goes back through Stripe (demo: Simulate: guest replied); the cash part is handed over
  await click('#overlay [data-action="refund-replied"]:has-text("Simulate: guest replied")');
  await click('#overlay [data-action="refund-sent"]:has-text("Mark refunded")');
  expect(!await count('#overlay [data-action="refund-sent"]') && !await count('#overlay [data-action="refund-replied"]'), 'both refunds paid out');
  await closeOverlay();
  has(await takings('#tk-cash'), '฿600', 'cash after refund');
  has(await takings('#tk-pp'), '฿300', 'PromptPay after refund');
  has(await takings('#tk-online'), '฿300', 'online after refund');
});

await scenario('14 M2 a day pass checks in to the later session that has space', async () => {
  await fresh('#pos');
  await go('settings');
  await click('[data-action="add-time"]');
  await fill('#s-time-2', '09:00');
  await click('[data-action="save-settings"]');
  await go('pos');
  await setClock(510);
  await walkin({ sid: 'movement|0|08:00', guests: 4, name: 'Early Four' });
  await walkin({ sid: 'movement|0|08:00', name: 'Early One' });
  has(await pill('movement|0|08:00'), '8/8', '08:00 full');
  await fill('#pos-search', 'Priya');
  await click('.results [data-action="checkin"][data-value="AC-109"]');
  has(await text('#pay-target'), '09:00', 'drawer names 09:00');
  has(await text(collectMain), 'Collect ฿900 & check in', 'seat CTA');
  await click('[data-action="tender"]');
  await click(collectMain);
  has(await text('#overlay .note.ok'), '09:00', 'checked in for 09:00');
  await closeOverlay();
  has(await pill('movement|0|09:00'), '1/8', '09:00 count');
});

await scenario('15 M4 no day pass is sold for a full day when the service has no queue', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await click('#s-on-dated');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'day pass turned on');
  await shopHome();
  await click('[data-action="book"][data-value="massage"]');
  await click('[data-action="type"][data-value="dated"]');
  expect(await count('[data-action="day"][data-value="0"]') === 1, 'today not on sale while 13:00 is free');
  await shopBook({ svc: 'massage', day: 0, time: '13:00', method: 'Card' });
  await shopHome();
  await click('[data-action="book"][data-value="massage"]');
  await click('[data-action="type"][data-value="dated"]');
  expect(await count('[data-action="day"][data-value="0"]') === 0, 'today still sold with every session full and no queue');
  expect(await count('[data-action="day"][data-value="1"]') === 1, 'Sunday missing');
});

await scenario('16 M4 a day pass is re-checked when it is confirmed', async () => {
  await fresh('#shop');
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="type"][data-value="dated"]');
  await click('[data-action="day"][data-value="0"]');
  await click('[data-action="to-details"]');
  await setClock(630);
  await click('[data-action="checkout"]');
  expect(await count('#confirm-ref') === 0, 'booked a day that is no longer on sale');
  has(await text('.book-form [role="alert"]'), 'no longer on sale', 'alert back on step 1');
  expect(await count('[data-action="day"][data-value="0"]') === 0, 'today still offered');
});

await scenario('17 M7 ended session: queue closed, missed booking leaves Upcoming, staff-only actions', async () => {
  await fresh('#shop');
  const ref = await shopBook({ svc: 'movement', day: 0, time: '10:00' });
  await go('pos');
  await setClock(990);
  await fill('#pos-search', 'Maya');
  await click('[data-action="checkin"][data-value="AC-103"]');
  await click('[data-action="clear-search"]');
  await setClock(1110);
  await go('account');
  expect(await count('[data-queue]') === 0, 'queue notice shown after the session ended');
  await acctTab('bookings');
  expect(await count(`section[aria-labelledby="h-up"] [data-booking="${ref}"]`) === 0, 'missed booking still in Upcoming');
  has(await text(`section[aria-labelledby="h-past"] [data-booking="${ref}"]`), 'Missed', 'missed pill');
  await click(`[data-booking="${ref}"]`);
  expect(await count('.acct-body :is([data-action="paybal-open"],[data-action="cancel-open"],[data-action="ask-open"],[data-action="resched-open"])') === 0, 'guest can still pay or cancel a missed booking');
  await go('pos');
  await click('[data-action="pos-day"][data-value="0"]');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  has(await text(`.roster [data-row="${ref}"]`), 'Missed', 'POS pill');
  expect(await count(`.roster [data-row="${ref}"] [data-action="collect"]`) === 1, 'staff cannot collect the missed balance');
  expect(await count(`.roster [data-row="${ref}"] [data-action="staff-cancel"]`) === 1, 'staff cannot cancel the missed booking');
  await click('[data-action="pos-session"][data-value="soundbath|0|17:30"]');
  has(await text('#q-closed'), 'queue is closed', 'closed queue');
  expect(await count('[data-action="call-next"]') === 0, 'Call next offered on an ended session');
  expect(await count('[data-action="q-refund"][data-value="AC-103"]') === 1, 'no Refund choice');
  await click('[data-action="q-keep"][data-value="AC-103"]');
  expect(await count('.qrow') === 0, 'guest still queued');
  await acctTab('bookings');
  has(await text('section[aria-labelledby="h-up"] [data-booking="AC-103"]'), 'Upcoming', 'open pass kept');
});

await scenario('18 M6 walk-in drawer keeps its scroll position while typing', async () => {
  await page.setViewportSize({ width: 820, height: 760 });
  await fresh('#pos');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-guests"][data-value="1"]');
  await page.evaluate(() => { const p = document.querySelector('#overlay .ov-panel'); p.scrollTop = p.scrollHeight; });
  await vis('#tendered').focus();
  const before = await page.evaluate(() => document.querySelector('#overlay .ov-panel').scrollTop);
  expect(before > 50, 'drawer did not scroll: ' + before);
  await vis('#tendered').pressSequentially('20');
  const after = await page.evaluate(() => [document.querySelector('#overlay .ov-panel').scrollTop, document.activeElement.id]);
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(Math.abs(after[0] - before) <= 2, `scroll jumped from ${before} to ${after[0]}`);
  expect(after[1] === 'tendered', 'focus left the cash field');
});

await scenario('19 M9 name links, small buttons, row menus and segmented controls are at least 44 px', async () => {
  const small = [];
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [hash, open] of [['#shop/movement'], ['#account'], ['#account/settings'], ['#pos'], ['#settings'], ['#pos', '[data-action="record"][data-value="c6"]']]) {
      await fresh(hash);
      if (open) await click(open);
      const hs = await page.evaluate(() => [...document.querySelectorAll('.name-link, .btn.sm, .seg button, .menu > summary')].filter(e => e.getClientRects().length).map(e => [e.textContent.trim().slice(0, 24), Math.round(e.getBoundingClientRect().height)]));
      for (const [t, h] of hs) if (h < 44) small.push(`${width}px ${hash} "${t}" ${h}px`);
      if (!hs.length) small.push(`${width}px ${hash}: no targets found`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(!small.length, small.slice(0, 6).join('; '));
});

await scenario('20 A + New service: hidden draft, kept out of the shop until valid, Delete draft', async () => {
  await fresh('#settings');
  await click('[data-action="set-new"]');
  has(await text('.save-state'), 'Draft', 'draft state');
  expect(await count('#e-s-title') === 0, 'name error shown before any input or save attempt');
  expect(await page.evaluate(() => document.activeElement.id) === 's-title', 'name field not focused');
  await go('pos');
  expect(await count('[data-action="pos-filter"][data-value="service-1"]') === 0, 'draft offered in POS');
  await go('settings');
  await click('#s-listed');
  await click('[data-action="save-settings"]');
  has(await text('#e-s-title'), 'Enter a name', 'name required');
  has(await text('.save-state'), 'issue', 'save blocked while invalid');
  await go('shop');
  expect(await count('[data-card="service-1"]') === 0, 'invalid draft reached the shop');
  await go('settings');
  await fill('#s-title', 'Breathwork');
  await page.selectOption('#pl-set-0-0', 'Garden studio');
  await page.selectOption('#pl-set-1-0', 'Pim · Assistant');
  await fill('#s-capacity', '4');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'saved');
  await shopHome();
  const card = await text('[data-card="service-1"]');
  has(card, 'Breathwork', 'new service in the shop');
  has(card, '฿1,000', 'default price');
  has(card, 'Fixed time', 'default booking type');
  await go('settings');
  await click('[data-action="set-new"]');
  await click('[data-action="delete-draft"][data-value="service-2"]');
  await click('[data-action="delete-draft-confirm"][data-value="service-2"]');
  expect(await count('[data-action="set-svc"][data-value="service-2"]') === 0, 'draft not deleted');
  expect(await count('[data-action="set-svc"][data-value="service-1"]') === 1, 'published service lost');
});

await scenario('21 M3 the shop filter resets when its kind disappears', async () => {
  await fresh('#shop');
  await click('[data-action="shop-filter"][data-value="private"]');
  expect(await count('[data-card]') === 1, 'private filter');
  await go('settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await click('#s-listed');
  await click('[data-action="save-settings"]');
  await go('shop');
  expect(await count('[data-card]') === 2, 'blank storefront after hiding the only private service');
});

await scenario('22 M8 pay drawer names the target, offers Collect only, and labels the queue', async () => {
  await fresh('#pos');
  await setClock(990);
  await fill('#pos-search', 'Leo');
  await click('.results [data-action="checkin"][data-value="AC-112"]');
  has(await text('#pay-target'), '17:30', 'target session');
  has(await text(collectMain), 'Collect ฿1,650 & add to queue (Q1)', 'queue CTA');
  const only = '[data-action="pos-collect"][data-value="only"]';
  has(await text(only), 'Collect ฿1,650 only', 'Collect only');
  await click('[data-action="pos-method"][data-value="Card"]');
  await click(only);
  has(await text('#overlay .note.ok'), 'Not checked in yet', 'collect-only outcome');
  await closeOverlay();
  const row = await text('.results [data-row="AC-112"]');
  has(row, 'Paid', 'paid');
  has(row, 'Booked', 'still booked');
});

await scenario('23 r2-M1 Call next with a balance opens the payment drawer; queue rows show the payment chip', async () => {
  await fresh('#pos');
  await setClock(990);
  await fill('#pos-search', 'Leo');
  await click('.results [data-action="checkin"][data-value="AC-112"]');
  await click('[data-action="pos-checkin-unpaid"]');
  await click('[data-action="clear-search"]');
  await click('[data-action="pos-session"][data-value="soundbath|0|17:30"]');
  has(await text('.qrow[data-q="AC-112"]'), '฿1,650 due', 'queue row payment chip');
  await click('[data-action="call-next"][data-value="soundbath|0|17:30"]');
  expect(await count('#overlay .ov-panel') === 1, 'Call next seated a guest who owes money');
  has(await text('#pay-target'), 'Q1 called', 'drawer names the called guest');
  has(await text(collectMain), 'Collect ฿1,650 & check in', 'drawer CTA');
  expect(await count('#overlay [data-action="pos-checkin-unpaid"]') === 1, 'no "Check in without paying" link');
  await click('[data-action="pos-method"][data-value="Card"]');
  await click(collectMain);
  has(await text('#overlay .note.ok'), 'checked in', 'outcome');
  await closeOverlay();
  const row = await text('.roster [data-row="AC-112"]');
  has(row, 'Checked in', 'roster status');
  has(row, 'Paid', 'roster payment');
  expect(await count('.qrow') === 0, 'guest still queued');
});

await scenario('24 r2-M2 Pay at the shop: the staff suggestion refunds in full; paying early after the window makes it a request', async () => {
  await fresh('#shop');
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="type"][data-value="dated"]');
  await click('[data-action="day"][data-value="0"]');
  has(await text('.summary p.help'), 'change or cancel for free', 'shop cancellation line');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  const ref = await text('#confirm-ref');
  await click(`[data-action="acct-booking"][data-value="${ref}"]`);
  const cc = await text('#cc-why');
  expect(await count(`[data-action="resched-open"][data-value="${ref}"]`) === 1, 'same-day Pay at the shop day pass cannot be rescheduled');
  expect(!cc.includes('only possible'), 'contradictory reschedule copy: ' + cc);
  await click(`[data-action="paybal-open"][data-value="${ref}"]`);
  await click('[data-action="pp-confirm"]');
  await closeOverlay();
  // r8: after the window the resort decides case by case, so a paid booking becomes a request
  expect(await count(`[data-action="cancel-open"][data-value="${ref}"]`) === 0, 'paid after the window, still self-service');
  expect(await count(`[data-action="ask-open"][data-value="cancel:${ref}"]`) === 1, 'no Ask to cancel');
  await go('pos');
  await fill('#pos-search', 'Priya');
  await click('.results [data-row="AC-109"] summary');
  await click('.results [data-row="AC-109"] [data-action="collect"]');
  await click('[data-action="tender"]');
  await click(collectMain);
  await closeOverlay();
  await click('.results [data-row="AC-109"] summary');
  await click('.results [data-row="AC-109"] [data-action="staff-cancel"]');
  expect(await val('#settle-refund') === '900', 'staff suggestion refunds Pay at the shop in full');
  expect(await count('#overlay [data-action="settle-preset"][data-value="refund"][aria-pressed="true"]') === 1, 'Refund all not marked');
  await closeOverlay();
  await go('settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  expect(await page.locator('#s-late option[value="keep-deposit"]').isDisabled(), '"Keep the deposit" offered without a deposit term');
  await click('[data-action="set-svc"][data-value="movement"]');
  const pv = await text('.pv-terms');
  has(pv, 'staff decide case by case (suggested: keep the ฿300 per guest deposit)', 'Fixed time (deposit) rule');
  has(pv, 'Nothing paid in advance; free to change or cancel', 'Day pass (Pay at the shop) rule');
});

await scenario('25 r2-M3 no-queue day pass allows the party size a later session fits; guest limit re-checked at confirm', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="movement"]');
  await click('#s-queue-off');
  await click('[data-action="save-settings"]');
  await go('pos');
  await setClock(450);
  await walkin({ sid: 'movement|0|08:00', guests: 4, name: 'Early Four' });
  await walkin({ sid: 'movement|0|08:00', name: 'Early One' });
  await shopHome();
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="type"][data-value="dated"]');
  await click('[data-action="day"][data-value="0"]');
  for (let i = 0; i < 3; i++) await click('[data-action="guests"][data-value="1"]');
  has(await text('#guest-count'), '4', 'four guests fit the 10:00 session');
  await click('[data-action="to-details"]');
  await go('settings');
  await fill('#s-max', '2');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'max guests lowered');
  await go('shop');
  await click('[data-action="checkout"]');
  expect(await count('#confirm-ref') === 0, 'confirmed more guests than the service now allows');
  has(await text('.book-form [role="alert"]'), 'up to 2 guests', 'alert on step 1');
  has(await text('#guest-count'), '2', 'guests clamped');
});

await scenario('26 r2-M4 Settings blocks removing a day or a time that has bookings', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="soundbath"]');
  await click('#s-day-0');
  has(await text('#e-s-days'), '1 booking on Sat 5 Dec — move or cancel it first', 'day error');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'issue', 'save blocked');
  await click('#s-day-0');
  await click('#s-day-2');
  expect(await count('#e-s-days') === 0, 'error for a day without bookings');
  await click('[data-action="discard-settings"]');
  await click('[data-action="set-svc"][data-value="movement"]');
  await click('[data-action="remove-time"][data-value="1"]');
  has(await text('#e-s-times'), '5 bookings at 10:00 on Sat 5 Dec and Sun 6 Dec', 'time error');
  await go('pos');
  has(await text('section:has(#arr-title)'), 'AC-112', 'day pass still on the desk');
});

await scenario('27 r2-M5 walk-in drawer explains a partial-seat queue', async () => {
  await fresh('#pos');
  await walkin({ sid: 'movement|0|10:00', guests: 2, name: 'Pair' });
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="movement"]');
  await click('[data-action="wi-session"][data-value="movement|0|10:00"]');
  for (let i = 0; i < 2; i++) await click('[data-action="wi-guests"][data-value="1"]');
  const out = await text('#wi-outcome');
  has(out, 'Only 2 seats left for 3 guests', 'partial seats');
  has(out, 'The guests join the queue as Q1', 'plural');
  expect(!out.includes('already waiting'), 'claims guests are waiting: ' + out);
  await closeOverlay();
});

await scenario('28 r2-M6 closed queue: unpaid guest gets Cancel; missed passes get No-show; late check-in completes', async () => {
  await fresh('#pos');
  await walkin({ sid: 'movement|0|10:00', guests: 4, name: 'Walk Four' });
  await fill('#pos-search', 'Priya');
  await click('.results [data-action="checkin"][data-value="AC-109"]');
  has(await text(collectMain), 'add to queue (Q1)', 'Priya queues for the full 10:00');
  await click('[data-action="pos-checkin-unpaid"]');
  await click('[data-action="clear-search"]');
  await setClock(1110);
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  has(await text('[data-action="q-refund"][data-value="AC-109"]'), 'Cancel', 'unpaid closed-queue action');
  has(await text('.roster [data-row="AC-106"] [data-action="checkin"]'), 'Late check-in · collect ฿600', 'late check-in with balance');
  await click('[data-action="q-refund"][data-value="AC-109"]');
  has(await text('#ov-title'), 'Cancel queued booking', 'sheet title');
  has(await text('[data-action="settle-confirm"]'), 'Cancel booking', 'no refund CTA');
  await closeOverlay();
  expect(await count('section:has(#arr-title) [data-row="AC-112"] [data-action="noshow"]') === 1, 'missed day pass lacks No-show');
  await click('[data-action="pos-session"][data-value="movement|0|08:00"]');
  await click('.roster [data-row="AC-105"] summary');
  await click('.roster [data-row="AC-105"] [data-action="collect"]');
  await click('[data-action="tender"]');
  await click(collectMain);
  await closeOverlay();
  const row = await text('.roster [data-row="AC-105"]');
  has(row, 'Missed', 'collected but not checked in');
  has(row, 'Paid', 'paid in full');
  expect(await count('.roster [data-row="AC-105"] [data-action="noshow"]') === 1, 'No-show gone after collecting');
  await click('.roster [data-row="AC-105"] [data-action="checkin"]');
  has(await text('.roster [data-row="AC-105"]'), 'Completed (late check-in)', 'late check-in');
});

const KEY = 'auralis-shop-demo-v3';
// Rewrites the saved demo state as an earlier build could have left it, then reloads.
async function legacy(fn) {
  await page.evaluate(([k, f]) => { const x = JSON.parse(localStorage.getItem(k)); new Function('x', f)(x); localStorage.setItem(k, JSON.stringify(x)); }, [KEY, fn]);
  await page.reload();
  await idle();
}

await scenario('29 r3-1 a longer duration extends plans that ran to the end; a plan that falls short is flagged and can be fixed', async () => {
  await fresh('#pos');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  await click('[data-action="plan-edit"]');
  await click('[data-action="plan-save"]');
  await go('settings');
  await page.selectOption('#s-duration', '90');
  has(await text('#dur-warn'), 'Sat 5 Dec 10:00 has its own room and staff plan', 'warning before saving');
  expect(await vis('#pl-set-0-2').inputValue() === '90', 'default plan row did not extend to the new end');
  await click('[data-action="save-settings"]');
  await go('pos');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  has(await text('.plan-panel'), '10:00–11:30', 'custom plan extended');
  expect(await count('.spill-warn') === 0, 'warning shown for a plan that covers the session');
  await legacy("x.sessions['movement|0|10:00'].plan.forEach(r => { if (r[2] === 90) r[2] = 60; })");
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  has(await text('[data-action="pos-session"][data-value="movement|0|10:00"]'), 'Plan needs attention', 'pill warning');
  has(await text('#plan-warn'), 'Assign a staff member at 11:00', 'plan card warning');
  await click('[data-action="plan-edit"]');
  await page.selectOption('#pl-pos-0-2', '90');
  await page.selectOption('#pl-pos-2-2', '90');
  await click('[data-action="plan-save"]');
  has(await text('.toast'), 'Session plan saved', 'saved');
  expect(await count('.spill-warn, #plan-warn') === 0, 'warning stayed after the fix');
});

await scenario('30 r3-2 a private switch counts sessions with their own seat limit; the plan editor always saves', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await click('[data-action="set-kind"][data-value="group"]');
  await fill('#s-capacity', '8');
  await fill('#s-max', '4');
  await page.selectOption('#pl-set-0-0', 'Sea sala');
  await click('[data-action="save-settings"]');
  await go('pos');
  await walkin({ sid: 'massage|0|10:00', guests: 3, name: 'Trio' });
  await click('[data-action="pos-session"][data-value="massage|0|10:00"]');
  await click('[data-action="plan-edit"]');
  await fill('#plan-limit', '12');
  await page.selectOption('#pl-pos-0-0', 'Sea sala');
  await click('[data-action="plan-save"]');
  has(await pill('massage|0|10:00'), '4/12', 'own seat limit');
  await go('settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await click('[data-action="set-kind"][data-value="private"]');
  await click('[data-action="save-settings"]');
  has(await text('#e-s-kind'), '4 seats are already booked on Sat 5 Dec at 10:00', 'private switch blocked');
  await click('[data-action="discard-settings"]');
  await legacy("const v = x.services.massage; v.kind = 'private'; v.capacity = 1; v.policy.maxGuests = 1;");
  await go('pos');
  await click('[data-action="pos-session"][data-value="massage|0|10:00"]');
  has(await pill('massage|0|10:00'), '4/1', 'private seats one');
  has(await text('#plan-over'), 'Move or cancel bookings to free 3 seats', 'over-booking explained');
  await click('[data-action="plan-edit"]');
  expect(await vis('#plan-limit').isDisabled() && await vis('#plan-limit').inputValue() === '1', 'private seat limit not fixed at 1');
  await click('[data-action="plan-save"]');
  has(await text('.toast'), 'Session plan saved', 'editor saved');
  expect(await count('.plan-panel .err') === 0, 'editor error left');
});

await scenario('31 r3-3 a day pass is seated in the later free session, or queued for the earlier one by choice', async () => {
  await fresh('#pos');
  await go('settings');
  await click('[data-action="add-time"]');
  await fill('#s-time-2', '09:00');
  await click('[data-action="save-settings"]');
  await go('pos');
  await setClock(510);
  await walkin({ sid: 'movement|0|08:00', guests: 3, name: 'Three' });
  await walkin({ sid: 'movement|0|08:00', guests: 3, name: 'QueueThree' });
  await fill('#pos-search', 'Priya');
  await click('.results [data-action="checkin"][data-value="AC-109"]');
  has(await text('#pay-when'), '09:00 session', 'subtitle names 09:00');
  has(await text('#pay-target'), 'Checks in to 09:00', 'banner names 09:00');
  expect(await vis('#pick-seat').isChecked(), 'seat is not the default');
  has(await text('label:has(#pick-queue)'), 'Queue for 08:00 (Q2)', 'queue option');
  await click('#pick-queue');
  has(await text('#pay-when'), 'queue for 08:00', 'subtitle follows the pick');
  has(await text('#pay-target'), 'Joins the queue for 08:00', 'banner follows the pick');
  has(await text(collectMain), 'add to queue (Q2)', 'queue CTA');
  await click('#pick-seat');
  await click('[data-action="tender"]');
  await click(collectMain);
  has(await text('#overlay .note.ok'), 'checked in for 09:00', 'seated in 09:00');
  await closeOverlay();
  has(await pill('movement|0|09:00'), '1/8', '09:00 count');
  expect((await pill('movement|0|08:00')).startsWith('6/8'), '08:00 changed');
});

await scenario('32 r3-4 check-in and the queue open an hour before the session; walk-ins follow the same window', async () => {
  await fresh('#pos');
  const row = await text('section:has(#arr-title) [data-row="AC-112"]');
  has(row, 'Check-in opens at 16:30', 'staff see when check-in opens');
  expect(await count('[data-row="AC-112"] [data-action="checkin"]') === 0, 'check-in offered 8.5 hours early');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="soundbath"]');
  has(await text('#wi-outcome'), 'Check-in opens at 16:30', 'walk-in waits for the window');
  // r9 B2: before the window the desk books ahead (seat held, check-in later) instead of selling a walk-in
  has(await text('#wi-mode'), 'Book ahead', 'later session today is booked ahead');
  expect(!/check in|queue/i.test(await text('[data-action="wi-collect"]')), 'walk-in check-in or queue offered before the window');
  await closeOverlay();
  await booking('AC-103');
  has(await text('.acct-body'), 'Check-in today opens at 16:30', 'guest told when to come');
  await go('pos');
  await setClock(450);
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="movement"]');
  await click('[data-action="wi-session"][data-value="movement|0|10:00"]');
  has(await text('#wi-outcome'), 'Check-in opens at 09:00', 'a free seat waits for the window');
  expect(!/check in/i.test(await text('[data-action="wi-collect"]')), 'walk-in check-in allowed before the window');
  await closeOverlay();
  await setClock(990);
  await fill('#pos-search', 'Leo');
  await click('.results [data-action="checkin"][data-value="AC-112"]');
  has(await text('#pay-target'), 'Joins the queue for 17:30', 'queue open at 16:30');
  await closeOverlay();
});

await scenario('33 r3-5 a private deposit is "per session" in Settings, the shop, My account and the staff cancel sheet', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await page.selectOption('#s-term-timed', 'deposit');
  await page.selectOption('#s-late', 'keep-deposit');
  const pv = await text('.pv-terms');
  has(pv, 'keep the ฿300 per session deposit', 'Settings preview');
  expect(!pv.includes('per guest'), 'Settings preview says per guest');
  await click('[data-action="save-settings"]');
  await shopHome();
  await click('[data-action="book"][data-value="massage"]');
  await click('[data-action="day"][data-value="0"]');
  await click('[data-action="slot"][data-value="massage|0|13:00"]');
  has(await text('.summary .help'), 'the resort decides any refund or voucher case by case', 'shop summary');
  expect(!(await text('.summary')).includes('per guest'), 'shop summary says per guest');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  await click('[data-action="card-pay"]');
  const ref = await text('#confirm-ref');
  await booking(ref);
  const pol = await text('#policy-text');
  has(pol, 'Deposit online: ฿270 per session when booking', 'My account policy (25% of the member price ฿1,080)');
  expect(!pol.includes('per guest'), 'My account policy says per guest');
  await go('pos');
  await fill('#pos-search', ref);
  await click(`.results [data-row="${ref}"] summary`);
  await click(`.results [data-row="${ref}"] [data-action="staff-cancel"]`);
  const staff = await text('#overlay .ov-panel');
  has(staff, 'Suggested in Settings: Keep the deposit', 'staff settle sheet');
  has(await text('#settle-keep'), '฿270', 'deposit kept for one session (member price)');
  expect(!staff.includes('per guest'), 'staff sheet says per guest');
  await closeOverlay();
});

/* ---------- round 5: Hybrid change/cancel policy and My account ---------- */
await scenario('H1 inside the window a card booking self-cancels with an immediate refund receipt', async () => {
  await fresh('#shop');
  const ref = await shopBook({ svc: 'movement', day: 2, time: '10:00', method: 'Card' });
  await click(`[data-action="acct-booking"][data-value="${ref}"]`); // "See your bookings in My account"
  expect(await page.evaluate(() => location.hash) === '#account/booking/' + ref, 'confirmation link did not open the booking');
  has(await text('#cc-why'), 'inside the free-cancellation window', 'self-service reason');
  await click(`[data-action="cancel-open"][data-value="${ref}"]`);
  has(await text('#ov-title'), 'Cancel this booking?', 'dialog title');
  has(await text('#refund-split'), 'Card refund will start right away; it reaches your card in a few days.', 'card timing');
  has(await text('#overlay .ov-foot'), 'Keep booking', 'keep button');
  await click(`[data-action="cancel-confirm"][data-value="${ref}"]`);
  has(await text('.bd-head'), 'Cancelled', 'status');
  has(await text('.status-line'), 'Card refund started; it reaches your card in a few days.', 'refund message');
  has(await text('.rcpt:has-text("Card refund started")'), '−฿300', 'refund receipt');
  expect(await count('[data-pending]') === 0, 'card refund left pending');
  has(await takings('#tk-refunds'), '−฿300', 'takings count the refund at once');
});

await scenario('H2 an online PromptPay deposit self-cancel is pending until Stripe sends it; takings change only then', async () => {
  await fresh('#account/booking/AC-102');
  await click('[data-action="cancel-open"][data-value="AC-102"]');
  has(await text('#refund-split'), 'Stripe emails you to ask for the bank account you paid from, then sends the refund', 'PromptPay timing (r13: Stripe)');
  await click('[data-action="cancel-confirm"][data-value="AC-102"]');
  has(await text('.status-line'), 'Stripe emails you to ask for the bank account you paid from, then sends ฿300 back by PromptPay.', 'pending message');
  has(await text('#refund-pending'), '฿300', 'refund pending line');
  has(await text('[data-pending]'), 'Pending', 'pending receipt row');
  has(await takings('#tk-refunds'), '฿0', 'no refund paid yet');
  has(await takings('#tk-pending'), '฿300', 'refund pending in takings');
  has(await text('#chase-btn'), 'To chase · 2', 'refund and seeded missed visit');
  await click('#chase-btn');
  has(await text('#overlay [data-chase]'), 'Stripe refund ฿300 PromptPay to Maya Chen · AC-102', 'chase item');
  expect(!await count('#overlay [data-action="refund-sent"]'), 'staff offered Mark refund sent for a Stripe refund');
  await click('#overlay [data-action="refund-replied"]');
  has(await text('#chase-status'), 'Receipt R-', 'refund receipt made');
  await closeOverlay();
  has(await text('#chase-btn'), 'To chase · 1', 'only the seeded missed visit remains');
  has(await takings('#tk-refunds'), '−฿300', 'refund paid out');
  has(await takings('#tk-pending'), '฿0', 'nothing pending');
  await booking('AC-102');
  expect(await count('[data-pending]') + await count('#refund-pending') === 0, 'still pending for the guest');
  has(await text('.rcpt:has-text("Refund")'), '−฿300', 'guest sees the refund receipt');
});

await scenario('H3 outside the window: ask to cancel -> staff cancel per policy -> guest sees Cancelled and the refund', async () => {
  await fresh('#account/booking/AC-102');
  await click('[data-action="paybal-open"][data-value="AC-102"]');
  await click('[data-action="pay-tab"][data-value="Card"]');
  await click('[data-action="card-pay"]');
  await closeOverlay();
  await setClock(630);
  await booking('AC-102');
  expect(await count('[data-action="cancel-open"]') === 0, 'self-cancel offered outside the window');
  await click('[data-action="ask-open"][data-value="cancel:AC-102"]');
  has(await text('#ov-title'), 'Ask the resort to cancel', 'request dialog');
  await fill('#ask-msg', 'Our flight moved.');
  await click('[data-action="ask-send"]');
  has(await text('#req-notice'), 'You asked to cancel on Sat 5 Dec 10:30. The resort will contact you.', 'request notice');
  has(await text('.bd-head'), 'Cancellation requested', 'request status');
  const page1 = await text('.acct-body');
  expect(!/Refund pending|Refunded/.test(page1), 'guest sees a refund before staff resolve it');
  await posPill(1, 'movement|1|10:00');
  await click('[data-action="pos-session"][data-value="movement|1|10:00"]');
  has(await text('.roster [data-row="AC-102"]'), 'Cancellation requested', 'roster pill');
  await click('#chase-btn');
  const item = await text('#overlay [data-chase="AC-102"]');
  has(item, 'Asked to cancel', 'chase item kind');
  has(item, 'Our flight moved.', 'guest message');
  await click('#overlay [data-chase="AC-102"] [data-action="staff-cancel"]');
  expect(await val('#settle-refund') === '600', 'suggestion: keep the deposit, refund the rest');
  await click('[data-action="settle-confirm"][data-value="AC-102"]');
  await closeOverlay();
  expect(!await count('#overlay [data-chase="AC-102"]'), 'request resolved');
  await closeOverlay();
  await booking('AC-102');
  has(await text('.bd-head'), 'Cancelled', 'guest status');
  const n = await text('#req-notice');
  has(n, '฿600 to your card. Card refund started; it reaches your card in a few days.', 'refund in the outcome');
  has(n, 'The resort kept ฿300.', 'kept part');
  has(await text('.acct-lines'), 'Refunded ฿600', 'payment lines');
});

await scenario('H4 ask to change: staff decline with a reply, then a second request is moved to the preferred time', async () => {
  await fresh('#account');
  await setClock(630);
  await booking('AC-102');
  await click('[data-action="ask-open"][data-value="cancel:AC-102"]');
  await click('[data-action="ask-send"]');
  await chase();
  await click('#overlay [data-chase="AC-102"] [data-action="chase-decline"]');
  await click('[data-action="chase-decline-send"]');
  has(await text('#e-decline'), 'Write a short reply', 'reply required');
  await fill('#decline-reply', 'We can move it instead.');
  await click('[data-action="chase-decline-send"]');
  has(await text('#chase-status'), 'Declined', 'declined');
  await closeOverlay();
  await booking('AC-102');
  has(await text('#req-notice'), 'We can move it instead.', 'guest sees the reply');
  await click('[data-action="ask-open"][data-value="change:AC-102"]');
  has(await text('#ov-title'), 'Ask to change the date or time', 'change dialog');
  await page.selectOption('#ask-day', '1');
  await page.selectOption('#ask-time', '08:00');
  await click('[data-action="ask-send"]');
  has(await text('.bd-head'), 'Change requested', 'request status');
  await chase();
  has(await text('#overlay [data-chase="AC-102"]'), 'prefers Sun 6 Dec 08:00', 'preference shown');
  await click('#overlay [data-chase="AC-102"] [data-action="staff-change"]');
  has(await text('#resched-pref'), 'Sun 6 Dec 08:00', 'staff picker shows the preference');
  expect(await page.locator('#overlay [data-action="resched-slot"][data-value="movement|1|08:00"]').getAttribute('aria-pressed') === 'true', 'preferred time not preselected');
  await click('[data-action="resched-confirm"][data-value="AC-102"]');
  has(await text('#chase-status'), 'AC-102 moved to Sun 6 Dec · 08:00', 'moved');
  await closeOverlay();
  await booking('AC-102');
  has(await text('.bd-head'), 'Sun 6 Dec · 08:00–09:00', 'guest sees the new time');
  has(await text('[data-request="change"]'), 'On Sat 5 Dec 10:30 the resort moved this booking to Sun 6 Dec, 08:00', 'outcome notice');
  has(await text('.bd-head'), 'Upcoming', 'status back to Upcoming');
});

await scenario('H5 an unpaid booking self-cancels after the free window, with nothing to refund', async () => {
  await fresh('#shop');
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="type"][data-value="dated"]');
  await click('[data-action="day"][data-value="0"]');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  const ref = await text('#confirm-ref');
  await click(`[data-action="acct-booking"][data-value="${ref}"]`);
  has(await text('#cc-why'), 'Nothing has been paid', 'reason');
  await click(`[data-action="cancel-open"][data-value="${ref}"]`);
  has(await text('#cancel-why'), 'Nothing has been paid on this booking, so there is nothing to refund.', 'dialog copy');
  await click(`[data-action="cancel-confirm"][data-value="${ref}"]`);
  has(await text('.bd-head'), 'Cancelled', 'cancelled');
  has(await text('.status-line'), 'nothing to refund', 'no refund');
  has(await takings('#tk-pending'), '฿0', 'no pending refund');
});

await scenario('H6 inside the window the guest changes the date and time; the POS follows', async () => {
  await fresh('#account/booking/AC-102');
  await click('[data-action="resched-open"][data-value="AC-102"]');
  has(await text('#ov-title'), 'Change date or time', 'picker title');
  await click('[data-action="resched-day"][data-value="2"]');
  await click('[data-action="resched-slot"][data-value="movement|2|10:00"]');
  await click('[data-action="resched-confirm"][data-value="AC-102"]');
  has(await text('.status-line'), 'Moved to Mon 7 Dec · 10:00', 'moved message');
  has(await text('.bd-head'), 'Mon 7 Dec · 10:00–11:00', 'new time');
  has(await posPill(2, 'movement|2|10:00'), '1/8', 'POS Mon 10:00');
  has(await posPill(1, 'movement|1|10:00'), '2/8', 'POS Sun 10:00 freed');
});

await scenario('H7 phone bottom nav at 390: all 5 tabs reachable, nothing hidden behind it', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  const problems = [];
  try {
    await fresh('#account');
    for (const [tab, label, h1] of [['bookings', 'Bookings', 'My bookings'], ['points', 'Points', 'My points'], ['wallet', 'Wallet', 'Wallet'], ['settings', 'Settings', 'Settings'], ['overview', 'Home', 'Maya Chen'], ['booking', '', 'Morning movement']]) {
      if (tab === 'booking') await click('[data-booking="AC-102"]');
      else {
        const link = vis(`.acct-bnav [data-value="${tab}"]`);
        if ((await link.innerText()).trim() !== label) problems.push(`${tab}: label`);
        await link.click();
      }
      if ((await page.locator('#app h1').innerText()).trim() !== h1) problems.push(`${tab}: h1`);
      const r = await page.evaluate(() => {
        scrollTo(0, document.documentElement.scrollHeight);
        const nav = document.querySelector('.acct-bnav'), nr = nav.getBoundingClientRect();
        const els = [...document.querySelectorAll('.acct-body *')].filter(e => e.getClientRects().length && e.getBoundingClientRect().height > 1);
        const cur = nav.querySelector('[aria-current="page"]');
        return { fixed: getComputedStyle(nav).position === 'fixed', top: nr.top, bottom: Math.max(...els.map(e => e.getBoundingClientRect().bottom)),
          minH: Math.min(...[...nav.querySelectorAll('a')].map(a => a.getBoundingClientRect().height)), cur: cur && cur.dataset.value,
          tabs: getComputedStyle(document.querySelector('.acct-tabs')).display, over: document.documentElement.scrollWidth - innerWidth };
      });
      const want = tab === 'booking' ? 'bookings' : tab;
      if (!r.fixed || r.tabs !== 'none') problems.push(`${tab}: nav not fixed or desktop tabs shown`);
      if (r.bottom > r.top) problems.push(`${tab}: content ends at ${Math.round(r.bottom)} under the nav at ${Math.round(r.top)}`);
      if (r.minH < 56) problems.push(`${tab}: nav item ${r.minH}px`);
      if (r.cur !== want) problems.push(`${tab}: active item ${r.cur}`);
      if (r.over > 0) problems.push(`${tab}: ${r.over}px overflow`);
    }
  } finally { await page.setViewportSize({ width: 1280, height: 900 }); }
  expect(!problems.length, problems.join('; '));
});

await scenario('H8 a name changed in Settings reaches the POS and the customer record', async () => {
  await fresh('#account/settings');
  await click('[data-action="name-change"]');
  await fill('#acct-name', 'M');
  await click('[data-action="name-save"]');
  has(await text('#e-acct-name'), 'Enter your full name', 'name validated');
  await fill('#acct-name', 'Maya Chen-Lopez');
  await click('[data-action="name-save"]');
  has(await text('.status-line'), 'Name saved.', 'saved message');
  await go('pos');
  await fill('#pos-search', 'Chen-Lopez');
  await click('.results [data-action="record"][data-value="c1"]');
  has(await text('#ov-title'), 'Maya Chen-Lopez', 'record name');
  has(await text('#overlay .rec-foot'), 'Guest account connected · 12 Mar 2024', 'account link');
});

/* ---------- round 6: independent audit (Majors 1-4, Minors 1, 3, 6, 7) ---------- */
await scenario('R6-M1 sheets and drawers take focus, keep Tab and Shift+Tab inside, and give focus back on close', async () => {
  const inside = () => page.evaluate(() => !!document.activeElement.closest('#overlay .ov-panel'));
  const problems = [];
  for (const [hash, opener, how] of [
    ['#pos', '.roster [data-row="AC-106"] [data-action="checkin"]', 'click'], // POS pay drawer
    ['#pos', '#chase-btn', 'click'], ['#pos', '#takings-btn', 'key'],
    ['#pos', '.roster [data-row="AC-106"] .name-link', 'click'], // customer record
    ['#account/booking/AC-102', '[data-action="paybal-open"]', 'click'], // Pay online
    ['#account/booking/AC-102', '[data-action="cancel-open"]', 'key']]) {
    await fresh(hash);
    if (how === 'key') { await vis(opener).focus(); await page.keyboard.press('Enter'); } else await click(opener);
    if (!await inside()) problems.push(`${opener}: focus outside the overlay after opening`);
    for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
    if (!await inside()) problems.push(`${opener}: Tab x5 left the overlay`);
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+Tab');
    if (!await inside()) problems.push(`${opener}: Shift+Tab x5 left the overlay`);
    await page.keyboard.press('Escape');
    if (!await page.evaluate(sel => document.activeElement.matches(sel), opener)) problems.push(`${opener}: focus not returned on close`);
  }
  expect(!problems.length, problems.join('; '));
});

await scenario('R6-M2 staff status changes answer open requests; No-show waits for a cancel request to be resolved', async () => {
  // A: a cancel request blocks No-show; "Resolve request first" opens that To chase item
  await fresh('#shop');
  let ref = await shopBook({ svc: 'movement', day: 0, time: '10:00' });
  await booking(ref);
  await click(`[data-action="ask-open"][data-value="cancel:${ref}"]`);
  await fill('#ask-msg', 'Sick today');
  await click('[data-action="ask-send"]');
  await setClock(630);
  await go('pos');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  expect(await count(`.roster [data-row="${ref}"] [data-action="noshow"]`) === 0, 'No-show offered while a cancel request is open');
  await click(`.roster [data-row="${ref}"] [data-action="chase-focus"]`);
  expect(await page.evaluate(r => { const a = document.activeElement; return a.dataset.action === 'staff-cancel' && a.dataset.value === r; }, ref), 'focus not on the request in To chase');
  await closeOverlay();
  // B: a change request, then a check-in, closes the request with an outcome
  await fresh('#shop');
  ref = await shopBook({ svc: 'massage', day: 0, time: '13:00', method: 'Card' });
  await booking(ref);
  await click(`[data-action="ask-open"][data-value="change:${ref}"]`);
  await click('[data-action="ask-send"]');
  await setClock(720);
  await go('pos');
  await click('[data-action="pos-session"][data-value="massage|0|13:00"]');
  await click(`.roster [data-row="${ref}"] [data-action="checkin"]`);
  has(await text('#chase-btn'), 'To chase · 4', 'only the seeded missed visits remain');
  await booking(ref);
  has(await text('#req-notice'), 'You checked in on Sat 5 Dec 12:00, so your change request was closed.', 'check-in outcome');
  // C: a change request, then a no-show, closes it and says what was kept
  await fresh('#shop');
  ref = await shopBook({ svc: 'movement', day: 0, time: '10:00' });
  await booking(ref);
  await click(`[data-action="ask-open"][data-value="change:${ref}"]`);
  await click('[data-action="ask-send"]');
  await setClock(630);
  await go('pos');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  await click(`.roster [data-row="${ref}"] [data-action="noshow"]`);
  await click(`[data-action="settle-confirm"][data-value="${ref}"]`);
  await closeOverlay();
  has(await text('#chase-btn'), 'To chase · 1', 'only the seeded missed visit remains');
  await booking(ref);
  has(await text('#req-notice'), 'The resort marked this booking as missed. The resort kept ฿300. Your change request was closed.', 'no-show outcome');
});

await scenario('R6-M3 Pay at the shop paid early: honest policy text; a warning first, then a request after the window', async () => {
  await fresh('#shop');
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="type"][data-value="dated"]');
  await click('[data-action="day"][data-value="0"]');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  const ref = await text('#confirm-ref');
  await click(`[data-action="acct-booking"][data-value="${ref}"]`);
  has(await text('#pay-warning'), 'Once you pay, the resort handles any change or cancellation', 'warning under Pay online');
  await click(`[data-action="paybal-open"][data-value="${ref}"]`);
  await click('[data-action="pp-confirm"]');
  await closeOverlay();
  const pol = await text('#policy-text');
  expect(!pol.includes('Nothing is paid'), 'policy says nothing is paid: ' + pol);
  has(pol, '฿810 paid so far', 'policy states what was paid (member price)');
  has(pol, 'the resort decides any refund or voucher case by case', 'case-by-case after the window');
  has(await text('#cc-why'), 'decides any refund or voucher case by case', 'request reason');
  expect(await count(`[data-action="cancel-open"][data-value="${ref}"]`) === 0, 'paid after the window, still self-service');
  // a late rule that keeps payments: warn before paying
  await go('settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await page.selectOption('#s-term-timed', 'shop');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'massage set to Pay at the shop');
  await shopHome();
  await click('[data-action="book"][data-value="massage"]');
  await click('[data-action="day"][data-value="0"]');
  await click('[data-action="slot"][data-value="massage|0|13:00"]');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  const ref2 = await text('#confirm-ref');
  await click(`[data-action="acct-booking"][data-value="${ref2}"]`);
  has(await text('#pay-warning'), 'Once you pay, the resort handles any change or cancellation', 'warning under Pay online');
  expect(await count(`[data-action="cancel-open"][data-value="${ref2}"]`) === 1, 'unpaid booking lost self-service');
});

await scenario('R6-M4 a move never reopens free cancellation; both pickers show the deadline', async () => {
  await fresh('#account/booking/AC-102');
  await click('[data-action="resched-open"][data-value="AC-102"]');
  await click('[data-action="resched-day"][data-value="2"]');
  await click('[data-action="resched-slot"][data-value="movement|2|10:00"]');
  has(await text('#resched-deadline'), 'Free cancellation still ends Sat 5 Dec 10:00', 'guest picker deadline');
  await click('[data-action="resched-confirm"][data-value="AC-102"]');
  has(await text('#cc-why'), 'until Sat 5 Dec 10:00', 'self change kept the deadline');
  await setClock(630);
  await booking('AC-102');
  expect(await count('[data-action="cancel-open"]') === 0, 'free cancellation reopened by the guest move');
  await click('[data-action="ask-open"][data-value="change:AC-102"]');
  await click('[data-action="ask-send"]');
  await chase();
  await click('#overlay [data-chase="AC-102"] [data-action="staff-change"]');
  has(await text('#resched-deadline'), 'Free cancellation ended Sat 5 Dec 10:00', 'staff picker deadline');
  await click('[data-action="resched-day"][data-value="1"]');
  await click('[data-action="resched-slot"][data-value="movement|1|10:00"]');
  await click('[data-action="resched-confirm"][data-value="AC-102"]');
  await closeOverlay();
  await booking('AC-102');
  expect(await count('[data-action="cancel-open"]') === 0, 'free cancellation reopened by the staff move');
  has(await text('#policy-text'), 'Free cancellation ended Sat 5 Dec 10:00', 'policy keeps the original deadline');
});

await scenario('R6-m1 a missed booking explains its balance; Takings lists missed balances apart', async () => {
  await fresh('#shop');
  const ref = await shopBook({ svc: 'movement', day: 0, time: '10:00' });
  await setClock(720);
  await booking(ref);
  has(await text('#settle-note'), 'Missed · the front desk will settle this booking.', 'guest note');
  expect(await count('[data-action="paybal-open"]') === 0, 'online payment offered on a missed booking');
  await go('pos');
  await click('#takings-btn');
  has(await text('#tk-missed-list'), ref, 'missed list');
  expect(await count(`#tk-due-list :text("${ref}")`) === 0, 'missed balance still in Still due today');
  expect((await text('#tk-missed')) !== '฿0', 'missed total missing');
  await closeOverlay();
});

await scenario('R6-m3 the customer record nets pending refunds out of Spent and shows a Refund pending pill', async () => {
  await fresh('#account/booking/AC-102');
  await click('[data-action="cancel-open"][data-value="AC-102"]');
  await click('[data-action="cancel-confirm"][data-value="AC-102"]');
  await go('pos');
  await fill('#pos-search', 'Maya');
  await click('.results [data-action="record"][data-value="c1"]');
  has(await text('#rec-spent'), '฿2,300', 'Spent net of the pending ฿300');
  has(await text('#rec-pending'), '฿300', 'refunds pending');
  has(await text('#overlay [data-row="AC-102"]'), 'Refund pending ฿300', 'row pill');
});

await scenario('R6-m6 removing a queued open pass gives the open-pass reason', async () => {
  await fresh('#pos');
  await setClock(990);
  await fill('#pos-search', 'Maya');
  await click('[data-action="checkin"][data-value="AC-103"]');
  await click('[data-action="clear-search"]');
  await click('[data-action="pos-session"][data-value="soundbath|0|17:30"]');
  await click('[data-action="q-remove"][data-value="AC-103"]');
  has(await text('#settle-why'), 'Open passes can be cancelled any time before use, with a full refund.', 'reason');
  expect(await val('#settle-refund') === '1100', 'full refund');
});

await scenario('R6-m7 the queue rule is the service’s current rule for passes and walk-ins alike', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="soundbath"]');
  await click('#s-queue-off');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'queue turned off');
  await setClock(990);
  await go('pos');
  await fill('#pos-search', 'Leo');
  await click('.results [data-action="checkin"][data-value="AC-112"]');
  const target = await text('#pay-target');
  expect(!/queue/i.test(target), 'pass still sent to the queue: ' + target);
  await closeOverlay();
  await click('[data-action="clear-search"]');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="soundbath"]');
  expect(!/queue/i.test(await text('#wi-outcome')), 'walk-in follows a different rule');
  await closeOverlay();
});

await scenario('S1 Checked-in, in-progress and completed bookings hide guest request actions', async () => {
  await fresh('#pos');
  await click('[data-action="walkin"]');
  await fill('#wi-name', 'Maya Chen');
  await click('[data-action="wi-customer"][data-value="c1"]');
  await click('[data-action="pos-method"][data-value="Card"]');
  await click('[data-action="wi-collect"]');
  const ref = (await text('#overlay .receipt')).match(/AC-\d+/)?.[0];
  expect(ref, 'walk-in receipt has no booking reference');
  await closeOverlay();
  await booking(ref);
  for (const [clock, status, reason] of [[540, 'Checked in', 'checked in'], [630, 'In progress', 'checked in'], [720, 'Completed', 'This booking has finished. Message the concierge if you need help with it.']]) {
    await setClock(clock);
    has(await text('.bd-head .apill'), status, 'booking status');
    expect(await count('[data-action="ask-open"]') === 0, 'guest can request a change or cancellation while ' + status);
    has(await text('#cc-why'), reason, 'reason changes are unavailable');
  }
});

await scenario('S2 No-shows and cancellations leave the seated roster and free seats', async () => {
  await fresh('#pos');
  await setClock(630);
  const sid = 'movement|0|10:00';
  await click(`[data-action="pos-session"][data-value="${sid}"]`);
  expect(await pill(sid) === '4/8', 'expected four seats before the no-show');
  await click('.roster [data-row="AC-107"] [data-action="noshow"]');
  await click('[data-action="settle-confirm"][data-value="AC-107"]');
  await closeOverlay();
  expect(await count('.roster-seated [data-row="AC-107"], [data-q="AC-107"]') === 0, 'no-show still occupies the roster or queue');
  has(await text('.roster-history [data-row="AC-107"]'), 'No-show', 'no-show history pill');
  expect(await pill(sid) === '2/8' && await text('#stat-booked') === '2/8', 'no-show did not release two seats');
  await click('[data-action="walkin"]');
  has(await text('#wi-outcome'), '6 seats free', 'walk-in capacity after no-show');
  await closeOverlay();

  await click('[data-action="pos-session"][data-value="massage|0|15:00"]');
  await click('.roster [data-row="AC-111"] summary');
  await click('.roster [data-row="AC-111"] [data-action="staff-cancel"]');
  await click('[data-action="settle-confirm"]');
  await closeOverlay();
  expect(await count('.roster-seated [data-row="AC-111"], [data-q="AC-111"]') === 0, 'cancelled booking still occupies the roster or queue');
  const cancelled = '.roster-history [data-row="AC-111"]';
  has(await text(cancelled), 'Cancelled', 'cancellation history pill');
  const amounts = JSON.parse(await vis(cancelled).getAttribute('data-money'));
  expect(amounts.total === 1200 && amounts.paid === 1200 && amounts.stillToPay === 0, 'terminal booking money is incorrect');
  has(await shopSlot('massage', 0, '15:00'), 'Available', 'Shop capacity after cancellation');
});

/* ---------- round 8 (owner decisions): settle sheet, case-by-case late rule, vouchers, open-pass validity, staff move, phone bookings ---------- */
// Expired open passes need a purchase date more than 90 days ago, which the same-day demo clock can't reach. AC-114 is seeded
// that way; for Maya's own pass the scenario back-dates AC-103's end date in the page state (the only state fixture here).
async function expireMayasPass() {
  await page.evaluate(() => { S.bookings['AC-103'].validUntil = -3; save(); paint(); });
}

await scenario('R8-A1 settle sheet: refund + voucher + keep add up to what was paid; staff PromptPay refunds stay pending; a no-show stays No-show', async () => {
  await fresh('#pos');
  const before = await takings('#tk-total');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  await click('.roster [data-row="AC-106"] summary');
  await click('.roster [data-row="AC-106"] [data-action="staff-cancel"]');
  has(await text('#settle-why'), 'so you decide case by case. Suggested in Settings: Keep the deposit.', 'suggestion reason');
  expect(await val('#settle-refund') === '0' && await val('#settle-voucher') === '0' && await text('#settle-keep') === '฿300', 'suggested split (keep the deposit)');
  await fill('#settle-refund', '200');
  await fill('#settle-voucher', '200');
  has(await text('#settle-err'), 'Refund and voucher add up to ฿400, more than the ฿300 paid.', 'over-settle error');
  expect(await vis('[data-action="settle-confirm"]').isDisabled(), 'confirm enabled while the amounts are wrong');
  await fill('#settle-voucher', '50');
  expect(await text('#settle-keep') === '฿50', 'keep = paid − refund − voucher');
  const plan = await text('#refund-split');
  has(plan, 'Pending: Stripe emails the guest for their bank account, then sends it.', 'PromptPay refund pending for a staff cancel (opus-r7 M2; r13: via Stripe)');
  has(plan, 'New voucher for Mali S.', 'voucher line');
  has(plan, 'Kept by the resort', 'kept line');
  await click('[data-action="settle-confirm"][data-value="AC-106"]');
  const res = await text('#settle-result');
  has(res, '฿200 PromptPay refund waiting on Stripe in To chase', 'pending refund');
  has(res, 'voucher V-0002 issued for ฿50', 'voucher issued');
  has(res, '฿50 kept', 'kept');
  await closeOverlay();
  has(await text('#chase-btn'), 'To chase · 2', 'staff refund and seeded missed visit');
  expect(await takings('#tk-total') === before, 'Collected changed before the refund was sent');
  has(await takings('#tk-pending'), '฿200', 'refund pending in Takings');
  has(await takings('#tk-issued'), '฿50', 'voucher issued in Takings');
  await click('#chase-btn');
  has(await text('[data-chase="P1"]'), 'settled at the desk', 'chase item says staff settled it');
  await click('[data-chase="P1"] [data-action="refund-replied"]');
  await closeOverlay();
  has(await takings('#tk-refunds'), '฿200', 'refund paid once sent');

  // a paid no-show opens the same sheet; turning it all into a voucher keeps the No-show status
  await setClock(630);
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  await click('.roster [data-row="AC-107"] [data-action="noshow"]');
  has(await text('#settle-why'), 'No-show, so you decide case by case', 'no-show reason');
  expect(await val('#settle-refund') === '0' && await text('#settle-keep') === '฿600', 'no-show suggestion keeps the deposit');
  await click('[data-action="settle-preset"][data-value="voucher"]');
  expect(await val('#settle-voucher') === '600' && await text('#settle-keep') === '฿0', 'Voucher all');
  has(await text('[data-action="settle-confirm"]'), 'Mark no-show', 'no-show CTA');
  await click('[data-action="settle-confirm"][data-value="AC-107"]');
  has(await text('#settle-result'), 'Voucher V-0003 issued for ฿600', 'no-show voucher');
  await closeOverlay();
  has(await text('.roster-history [data-row="AC-107"]'), 'No-show', 'status stays No-show');
  await fill('#pos-search', 'Sam');
  await click('.results [data-action="record"][data-value="c6"]');
  has(await text('#rec-credit'), '฿600', 'voucher credit on the customer record');
  has(await text('#rec-spent'), '฿600', 'Spent unchanged by the voucher');
});

await scenario('R8-A2 Settings: late cancellations and no-shows are decided by staff case by case; the suggestion only pre-fills', async () => {
  await fresh('#settings');
  const sec = await text('#sec-cancel');
  has(sec, 'Late cancellations and no-shows', 'fieldset');
  has(sec, 'Decided by staff, case by case', 'case-by-case copy');
  expect(!sec.includes('After the window'), 'old "After the window" rule still shown');
  expect(await val('#s-late') === 'keep-deposit', 'movement suggestion');
  await page.selectOption('#s-late', 'voucher');
  has(await text('#s-late-help'), 'Turn everything that was paid into a voucher. It only pre-fills the settle sheet', 'suggestion help');
  has(await text('.pv-terms'), 'after that, staff decide case by case (suggested: voucher for the full amount)', 'Settings preview');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'saved');

  // the guest reads that the resort decides after the deadline
  await shopSlot('movement', 1, '10:00');
  await click('[data-action="slot"][data-value="movement|1|10:00"]');
  has(await text('.summary .help'), 'After Sat 5 Dec 10:00, the resort decides any refund or voucher case by case.', 'shop summary');
  await click('[data-action="to-details"]');
  await click('[data-action="method"][data-value="PromptPay"]');
  await click('[data-action="checkout"]');
  await click('[data-action="pp-confirm"]');
  const ref = await text('#confirm-ref');
  await booking(ref);
  has(await text('#policy-text'), 'After Sat 5 Dec 10:00, the resort decides any refund or voucher case by case.', 'booking policy');
  await setClock(630);
  has(await text('#policy-text'), 'Free cancellation ended Sat 5 Dec 10:00: if you cancel now, the resort decides', 'after the deadline');
  expect(await count(`[data-action="cancel-open"][data-value="${ref}"]`) === 0, 'self-cancel after the window');
  await click(`[data-action="ask-open"][data-value="cancel:${ref}"]`);
  has(await text('#overlay .ov-panel'), 'they decide any refund or voucher', 'request sheet');
  await click(`[data-action="ask-send"][data-value="cancel:${ref}"]`);

  // staff: the live suggestion pre-fills a voucher; staff change it case by case
  await chase();
  await click(`[data-chase="${ref}"] [data-action="staff-cancel"]`);
  has(await text('#settle-why'), 'Suggested in Settings: Voucher for the full amount.', 'suggestion follows Settings');
  expect(await val('#settle-voucher') === '300' && await val('#settle-refund') === '0', 'voucher pre-filled');
  await fill('#settle-refund', '100');
  await fill('#settle-voucher', '100');
  expect(await text('#settle-keep') === '฿100', 'keep');
  await click(`[data-action="settle-confirm"][data-value="${ref}"]`);
  await closeOverlay();
  await closeOverlay();
  await booking(ref);
  has(await text('.bd-head .apill'), 'Cancelled', 'guest status');
  const n = await text('#req-notice');
  has(n, 'Stripe emails you to ask for the bank account you paid from, then sends ฿100 back by PromptPay.', 'pending refund in the outcome');
  has(n, 'A ฿100 gift voucher (V-••02) is in your Wallet', 'voucher in the outcome');
  has(n, 'The resort kept ฿100.', 'kept part');
  has(await text('#voucher-issued'), '฿100', 'payment section shows the voucher');
  has(await text('#refund-pending'), '฿100', 'refund pending');
});

await scenario('R8-A3 vouchers: Wallet and Overview, Shop checkout, POS tender and split tender, receipts, Takings, refund back to the voucher', async () => {
  await fresh('#account');
  has(await text('#ov-wallet'), '2 items you can use · ฿1,000 in vouchers', 'Overview counts the voucher');
  await acctTab('wallet');
  has(await text('[data-voucher="V-0001"]'), '฿1,000 left · valid until Sun 31 Jan 2027', 'voucher pass');
  has(await text('[data-voucher-row="V-0001"]'), 'Bought with points', 'voucher row');
  await go('pos');
  const before = await takings('#tk-total');

  // Shop: the voucher covers the deposit, so there is nothing to pay online
  await shopSlot('movement', 1, '10:00');
  await click('[data-action="slot"][data-value="movement|1|10:00"]');
  await click('[data-action="to-details"]');
  has(await text('.book-form .vtoggle'), 'Use voucher · ฿1,000 available', 'voucher toggle at checkout');
  await click('#f-voucher');
  has(await text('#sum-voucher'), '฿300', 'summary voucher line');
  has(await text('#voucher-split'), 'Your voucher covers the full ฿300, so there is nothing to pay online.', 'split note');
  has(await page.locator('.mbar').first().textContent(), 'Pay online now฿0Voucher ฿300 · at the shop ฿510', 'phone bar (member price ฿810)');
  has(await text('[data-action="checkout"]'), 'Confirm · ฿300 from your voucher', 'CTA');
  await click('[data-action="checkout"]');
  expect(await count('#overlay .ov-panel') === 0, 'a payment sheet opened for a fully covered booking');
  const ref = await text('#confirm-ref');
  has(await text('#confirm-voucher'), '฿300', 'paid by voucher on the confirmation');
  has(await text('#confirm-balance'), '฿510', 'balance');

  // POS: the voucher pays the ฿510 balance
  await go('pos');
  await fill('#pos-search', ref);
  await click(`.results [data-row="${ref}"] [data-action="collect"]`);
  has(await text('#overlay .vtoggle'), 'Use voucher · ฿700 available', 'POS voucher tender');
  await click('#pos-voucher');
  has(await text('#pay-voucher'), '฿510', 'voucher line');
  has(await text('#pay-rest'), '฿0', 'nothing to collect');
  await click(collectMain);
  has(await text('#overlay .receipt'), 'Voucher', 'receipt method');
  await closeOverlay();
  await click('[data-action="clear-search"]');

  // walk-in: ฿190 left on the voucher, the rest of the ฿810 member price by card
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="movement"]');
  await fill('#wi-name', 'Maya Chen');
  await click('[data-action="wi-customer"][data-value="c1"]');
  await click('#wi-use-voucher');
  has(await text('#wi-member'), '−฿90', 'walk-in member line');
  has(await text('#wi-voucher'), '฿190', 'walk-in voucher');
  has(await text('#wi-rest'), '฿620', 'walk-in rest');
  await click('[data-action="pos-method"][data-value="Card"]');
  has(await text('[data-action="wi-collect"]'), 'Collect ฿620', 'split CTA');
  await click('[data-action="wi-collect"]');
  has(await text('#overlay .receipt'), 'Paid by voucher ฿190', 'receipt records the voucher part');
  has(await text('#overlay .receipt'), '฿620 · Card', 'card part');
  has(await text('#receipt-member'), '−฿90', 'receipt member line');
  await closeOverlay();

  await click('[data-action="takings-open"]');
  has(await text('#tk-voucher'), '฿1,000', 'Paid by voucher');
  has(await text('#tk-issued'), '฿0', 'no vouchers issued');
  has(await text('#tk-voucher-help'), 'leave Collected unchanged', 'Takings explains vouchers');
  await closeOverlay();
  const after = Number((await takings('#tk-total')).replace(/\D/g, '')), was = Number(before.replace(/\D/g, ''));
  expect(after - was === 620, `Collected moved by ${after - was}, expected only the ฿620 card part`);

  // Wallet: used up; My account receipts say Voucher
  await acctTab('overview');
  has(await text('#ov-wallet'), '1 item you can use', 'used voucher leaves the count');
  await acctTab('wallet');
  has(await text('[data-voucher-row="V-0001"]'), 'Used up', 'used voucher row');
  await booking(ref);
  const rc = await text('.rc-list');
  has(rc, 'Voucher · Online', 'online voucher receipt');
  has(rc, 'Voucher · At the resort', 'desk voucher receipt');

  // inside the window the guest cancels: the ฿810 goes back on the voucher at once
  await click(`[data-action="cancel-open"][data-value="${ref}"]`);
  has(await text('#refund-split'), 'Back on your voucher now', 'refund destination');
  await click(`[data-action="cancel-confirm"][data-value="${ref}"]`);
  has(await text('.rc-list'), 'Back on voucher', 'voucher refund receipt');
  await acctTab('wallet');
  has(await text('[data-voucher="V-0001"]'), '฿810 left', 'balance restored');
});

await scenario('R8-A4 open passes: validity per service, Expired status, Extend and settle at the desk, Ask the resort', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="soundbath"]');
  expect(await val('#s-passdays') === '90', 'default open-pass validity');
  await page.selectOption('#s-passdays', '30');
  has(await text('.pv-terms'), 'Valid 30 days; cancel any time before use for a full refund. After expiry, staff decide case by case', 'preview');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'saved');
  await shopHome();
  await click('[data-action="book"][data-value="soundbath"]');
  await click('[data-action="type"][data-value="open"]');
  await click('[data-action="to-details"]');
  await click('[data-action="method"][data-value="Card"]');
  await click('[data-action="checkout"]');
  await click('[data-action="card-pay"]');
  const ref = await text('#confirm-ref');
  has(await text('.ticket'), 'Open date · valid until Mon 4 Jan 2027', 'confirmation shows the end date');
  await booking(ref);
  has(await text('.bd-head'), 'Open pass · valid until Mon 4 Jan 2027', 'booking detail');
  has(await text('#policy-text'), 'Cancel any time until Mon 4 Jan 2027 for a full refund.', 'policy');
  await booking('AC-103');
  has(await text('.bd-head'), 'valid until Mon 1 Mar 2027', 'an older pass keeps its 90 days');

  // POS: the seeded expired pass (bought 95 days ago) can't be checked in; staff extend it
  await go('pos');
  await fill('#pos-search', 'AC-114');
  const row = '.results [data-row="AC-114"]';
  has(await text(row), 'Expired', 'Expired pill');
  has(await text(row), 'expired on Mon 30 Nov', 'end date on the row');
  expect(await count(`${row} [data-action="checkin"]`) === 0, 'check-in offered on an expired pass');
  await click(`${row} [data-action="pass-extend"]`);
  has(await text('#extend-was'), 'Expired on Mon 30 Nov.', 'extend sheet');
  await click('[data-action="extend-days"][data-value="60"]');
  await click('[data-action="extend-confirm"][data-value="AC-114"]');
  has(await text(row), 'valid until Wed 3 Feb 2027', 'new end date');
  expect(await count(`${row} [data-action="pass-extend"], ${row} [data-action="pass-settle"]`) === 0 && !(await text(row)).includes('Expired'), 'pass still expired');

  // the guest's own expired pass: Ask the resort, then staff settle it from To chase
  await expireMayasPass();
  await booking('AC-103');
  has(await text('.bd-head .apill'), 'Expired', 'guest status');
  has(await text('#expired-notice'), 'Expired on Wed 2 Dec · Ask the resort', 'guest notice');
  has(await text('#policy-text'), 'Expired on Wed 2 Dec: the resort decides any refund or voucher case by case.', 'policy');
  await click('[data-action="ask-open"][data-value="pass:AC-103"]');
  has(await text('#ov-title'), 'Ask about your expired pass', 'request sheet');
  await click('[data-action="ask-send"][data-value="pass:AC-103"]');
  await chase();
  has(await text('[data-chase="AC-103"]'), 'Asked about an expired pass', 'To chase item');
  await click('[data-chase="AC-103"] [data-action="pass-settle"]');
  has(await text('#ov-title'), 'Settle expired pass', 'settle sheet');
  has(await text('#settle-why'), 'Expired on Wed 2 Dec, so you decide case by case.', 'reason');
  await click('[data-action="settle-preset"][data-value="voucher"]');
  await click('[data-action="settle-confirm"][data-value="AC-103"]');
  has(await text('#settle-result'), 'Voucher V-0002 issued for ฿1,100', 'settled as a voucher');
  await closeOverlay();
  await closeOverlay();
  await booking('AC-103');
  has(await text('.bd-head .apill'), 'Expired · settled', 'guest status after settling');
  has(await text('#req-notice'), 'A ฿1,100 gift voucher (V-••02) is in your Wallet', 'guest outcome');
});

await scenario('R8-A5 staff "Change date or time…" from the POS row menu and the customer record; the deadline never extends', async () => {
  await fresh('#pos');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  await click('.roster [data-row="AC-106"] summary');
  await click('.roster [data-row="AC-106"] [data-action="staff-move"]');
  has(await text('#ov-title'), 'Change date or time', 'staff move sheet');
  await click('[data-action="resched-day"][data-value="1"]');
  has(await text('#resched-deadline'), 'Free cancellation ended Fri 4 Dec 10:00', 'deadline stays');
  await click('[data-action="resched-confirm"][data-value="AC-106"]');
  has(await text('.toast'), 'AC-106 moved to Sun 6 Dec', 'toast');
  expect(await pill('movement|0|10:00') === '3/8', 'seat not released from Saturday');

  // customer record: Maya's Sunday class moves to Monday; her free cancellation still ends Saturday 10:00
  await fill('#pos-search', 'Maya');
  await click('.results [data-action="record"][data-value="c1"]');
  await click('#overlay [data-row="AC-102"] summary');
  await click('#overlay [data-row="AC-102"] [data-action="staff-move"]');
  await click('[data-action="resched-day"][data-value="2"]');
  has(await text('#resched-deadline'), 'Free cancellation still ends Sat 5 Dec 10:00', 'deadline in the picker');
  await click('[data-action="resched-confirm"][data-value="AC-102"]');
  has(await text('#rec-status'), 'AC-102 moved to Mon 7 Dec', 'record status');
  has(await text('#overlay [data-row="AC-102"]'), 'Mon 7 Dec', 'record row');
  await closeOverlay();
  await booking('AC-102');
  has(await text('#staff-notice'), 'On Sat 5 Dec 09:00 the resort moved this booking to Mon 7 Dec', 'guest notice');
  has(await text('#staff-notice'), 'Your free-cancellation deadline stays Sat 5 Dec 10:00.', 'deadline in the notice');
  has(await text('#policy-text'), 'Free changes and cancellation until Sat 5 Dec 10:00', 'policy keeps the deadline');
});

await scenario('R8-A6 walk-in drawer Day selector: phone bookings for another day, pay now or at the shop', async () => {
  await fresh('#pos');
  has(await shopSlot('movement', 1, '08:00'), '8 seats left', 'Sunday seats before');
  await go('pos');
  await click('[data-action="walkin"]');
  has(await text('#overlay [role="group"][aria-label="Day"]'), 'Today', 'day chips');
  await click('[data-action="wi-day"][data-value="1"]');
  has(await text('#ov-title'), 'New booking', 'drawer title');
  has(await text('#wi-mode'), 'Book ahead', 'book-ahead mode for another day');
  await click('[data-action="wi-session"][data-value="movement|1|08:00"]');
  has(await text('#wi-outcome'), '8 seats free on Sun 6 Dec at 08:00', 'outcome');
  await fill('#wi-name', 'Ploy Phone');
  await fill('#wi-phone', '+66 91 555 0199');
  await click('[data-action="wi-pay"][data-value="later"]');
  has(await text('#wi-total'), '฿900', 'due at the shop');
  has(await text('[data-action="wi-collect"]'), 'Book · pay ฿900 at the shop', 'pay-later CTA');
  await click('[data-action="wi-collect"]');
  has(await text('#ov-title'), 'Booking made', 'done title');
  const r1 = await text('#overlay .receipt');
  has(r1, 'To pay at the shop ฿900', 'nothing collected');
  const ref = r1.match(/AC-\d+/)?.[0];
  expect(ref, 'no booking reference');
  await closeOverlay();
  has(await text(`.roster [data-row="${ref}"]`), 'Phone · Fixed time', 'phone source on the roster');
  expect(await pill('movement|1|08:00') === '1/8', 'seat not held');

  // take payment now for another phone booking
  await click('[data-action="walkin"]');
  await click('[data-action="wi-day"][data-value="2"]');
  await fill('#wi-name', 'Tom Call');
  await click('[data-action="pos-method"][data-value="Card"]');
  has(await text('[data-action="wi-collect"]'), 'Collect ฿900 & book', 'pay-now CTA');
  await click('[data-action="wi-collect"]');
  has(await text('#overlay .receipt'), '฿900 · Card', 'paid now');
  await closeOverlay();
  has(await shopSlot('movement', 1, '08:00'), '7 seats left', 'Shop sees the held seat');
  // today stays a walk-in sale
  await go('pos');
  await click('[data-action="walkin"]');
  has(await text('#wi-mode'), 'Walk-in', 'today with check-in open is a walk-in');
  await closeOverlay();
});

/* ---------- round 8 B: state integrity and booking rules ---------- */
const saved = (tab = page) => tab.evaluate(key => JSON.parse(localStorage.getItem(key)), KEY);
const runAt = async (tab, selector) => { await tab.locator(selector).first().click(); await idle(tab); };
const ask = async (kind, ref, time = '') => {
  await click(`[data-action="ask-open"][data-value="${kind}:${ref}"]`);
  if (time) await page.selectOption('#ask-time', time);
  await click('[data-action="ask-send"]');
};
const phoneOffer = async () => {
  await click('[data-action="walkin"]');
  await click('[data-action="wi-day"][data-value="1"]');
};
const firstNewRef = 'AC-115';

await scenario('R8-B-M1 concurrent sales, last-seat and stale-price checks use shared storage', async () => {
  await fresh();
  const peer = await page.context().newPage();
  const tabErrors = [];
  peer.on('pageerror', error => tabErrors.push(error.message));
  try {
    await peer.goto(url + '#shop');
    await idle(peer);
    const prepare = async (tab, svc, day, time, method = 'Card') => {
      await runAt(tab, `.db [data-action="go"][data-value="shop"]`);
      await runAt(tab, `.db [data-action="go"][data-value="shop"]`);
      await runAt(tab, `[data-action="book"][data-value="${svc}"]`);
      await runAt(tab, `[data-action="day"][data-value="${day}"]`);
      await runAt(tab, `[data-action="slot"][data-value="${svc}|${day}|${time}"]`);
      await runAt(tab, '[data-action="to-details"]');
      const tile = `[data-action="method"][data-value="${method}"]`;
      if (await tab.locator(tile).count()) await runAt(tab, tile);
      await runAt(tab, '[data-action="checkout"]');
    };
    await prepare(page, 'massage', 0, '13:00');
    await prepare(peer, 'movement', 0, '10:00', 'PromptPay');
    await Promise.all([runAt(page, '[data-action="card-pay"]'), runAt(peer, '[data-action="pp-confirm"]')]);
    const first = await saved();
    const two = [first.bookings[firstNewRef], first.bookings['AC-116']];
    expect(two.every(Boolean) && new Set(two.map(b => b.payments[0].receipt)).size === 2, 'concurrent sales lost or shared a receipt');
    await Promise.any([page.locator('.db-update').waitFor({timeout: 3000}), peer.locator('.db-update').waitFor({timeout: 3000})]);

    await prepare(page, 'massage', 1, '13:00');
    await prepare(peer, 'massage', 1, '13:00');
    await Promise.all([runAt(page, '[data-action="card-pay"]'), runAt(peer, '[data-action="card-pay"]')]);
    expect(Object.values((await saved()).bookings).filter(b => b.sessionId === 'massage|1|13:00').length === 1, 'last private seat sold twice');

    await prepare(page, 'movement', 2, '10:00', 'PromptPay');
    await runAt(peer, '.db [data-action="go"][data-value="settings"]');
    await peer.locator('#s-price').fill('901');
    await runAt(peer, '[data-action="save-settings"]');
    const before = await saved();
    await click('[data-action="pp-confirm"]');
    expect((await saved()).seq.receipt === before.seq.receipt, 'stale deposit quote allocated a receipt even though the balance changed');
    has(await text('.book-form [role="alert"]'), 'This changed. Check the details and confirm again.', 'stale price');
    expect(!tabErrors.length, tabErrors.join('; '));
  } finally { await peer.close(); }
});

await scenario('R8-B-M2 paid no-show requires the settle sheet', async () => {
  await fresh('#pos');
  await setClock(630);
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  await click('.roster [data-row="AC-106"] [data-action="noshow"]');
  has(await text('#ov-title'), 'Mark no-show', 'paid no-show sheet');
  expect((await saved()).bookings['AC-106'].status === 'booked', 'no-show committed before staff chose');
  await click('[data-action="settle-preset"][data-value="voucher"]');
  await click('[data-action="settle-confirm"]');
  const x = await saved(), b = x.bookings['AC-106'];
  expect(b.status === 'no-show' && b.settle.kept === 0 && x.vouchers[b.settle.voucherId].amount === 300, 'voucher settlement lost the no-show status or paid amount');
});

await scenario('R8-B-M3 legacy deadline is backfilled from the original visit', async () => {
  await fresh('#account/booking/AC-102');
  await legacy("delete x.bookings['AC-102'].freeUntil; x.now=630;");
  expect((await saved()).bookings['AC-102'].freeUntil === 600, 'legacy deadline missing or calculated from the wrong visit');
  await ask('change', 'AC-102');
  await chase();
  await click('[data-chase="AC-102"] [data-action="staff-change"]');
  await click('[data-action="resched-day"][data-value="2"]');
  await click('[data-action="resched-confirm"]');
  expect((await saved()).bookings['AC-102'].freeUntil === 600, 'staff move extended the original deadline');
});

await scenario('R8-B-M4 Settings and per-session plans reject room and staff overlaps', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await click('[data-action="add-time"]');
  await fill('#s-time-3', '10:30');
  await click('[data-action="save-settings"]');
  has(await text('#e-s-plan'), 'Treatment room overlaps', 'default overlaps');
  await click('[data-action="discard-settings"]');
  await go('pos');
  await click('[data-action="pos-session"][data-value="massage|0|10:00"]');
  await click('[data-action="plan-edit"]');
  await page.selectOption('#pl-pos-0-0', 'Main pavilion');
  await click('[data-action="plan-save"]');
  has(await text('.plan-panel .err'), 'Main pavilion overlaps Morning movement', 'override room overlaps');
  await page.selectOption('#pl-pos-0-0', 'Treatment room');
  await page.selectOption('#pl-pos-1-0', 'Nara · Lead coach');
  await click('[data-action="plan-save"]');
  has(await text('.plan-panel .err'), 'Nara · Lead coach overlaps Morning movement', 'override staff overlaps');
});

await scenario('R8-B-M5 a paid queued party blocks a smaller session limit', async () => {
  await fresh('#pos');
  await setClock(990);
  await walkin({sid:'soundbath|0|17:30', guests:2, name:'Queue pair', method:'Card'});
  await click('[data-action="plan-edit"]');
  await fill('#plan-limit', '1');
  await click('[data-action="plan-save"]');
  has(await text('.plan-panel .err'), 'Q1 needs 2 seats', 'override limit');
  await go('settings');
  await click('[data-action="set-svc"][data-value="soundbath"]');
  await fill('#s-capacity', '1');
  await fill('#s-max', '1');
  await click('[data-action="save-settings"]');
  has(await text('#e-s-capacity'), 'Q1 needs 2 seats', 'default limit');
  expect((await saved()).services.soundbath.capacity === 10, 'paid queued party stranded');
});

await scenario('R8-B-M6 started and ended sessions keep their effective duration and plan', async () => {
  await fresh('#pos');
  await setClock(630);
  await go('settings');
  await page.selectOption('#s-duration', '120');
  await page.selectOption('#pl-set-0-0', 'Sea sala');
  await click('[data-action="save-settings"]');
  has(await text('.save-state'), 'All changes saved', 'duration saved for future dates');
  await go('pos');
  await click('[data-action="pos-session"][data-value="movement|0|08:00"]');
  has(await text('.roster'), '08:00–09:00', 'ended session time');
  has(await text('.roster'), 'Completed', 'Alex remains completed');
  has(await text('.roster'), 'Missed', 'Nina remains missed');
  has(await text('.plan-panel'), 'Main pavilion', 'ended room plan');
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  has(await text('.roster'), '10:00–11:00', 'in-progress session end');
  expect(await count('[data-action="plan-edit"]') === 0, 'started plan remains editable');
  has(await posPill(1,'movement|1|10:00'), '3/8', 'future roster');
  await click('[data-action="pos-session"][data-value="movement|1|10:00"]');
  has(await text('.roster'), '10:00–12:00', 'future session length');
  has(await text('.plan-panel'), 'Sea sala', 'future room plan');
});

await scenario('R8-B-M7 the opening guard covers fixed bookings, passes, walk-ins and Call next', async () => {
  await fresh('#pos');
  await setClock(450);
  await click('[data-action="pos-session"][data-value="movement|0|10:00"]');
  const mali = '.roster [data-row="AC-106"]';
  expect(!await count(mali+' [data-action="checkin"]'), 'fixed check-in offered too early');
  has(await text(mali), 'Check-in opens at 09:00', 'fixed opening');
  await fill('#pos-search', 'Leo');
  expect(!await count('.results [data-row="AC-112"] [data-action="checkin"]'), 'unscheduled pass can check in early');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-session"][data-value="movement|0|10:00"]');
  has(await text('#wi-mode'), 'Book ahead', 'early walk-in becomes a booking ahead');
  expect(!/check in/i.test(await text('[data-action="wi-collect"]')), 'early walk-in can collect and seat');
  await closeOverlay();
  await setClock(990);
  await walkin({sid:'soundbath|0|17:30', name:'Clock rewind', method:'Card'});
  await setClock(960);
  expect(await vis('[data-action="call-next"]').isDisabled(), 'Call next enabled after rewind before opening');
  await setClock(990);
  expect(await vis('[data-action="call-next"]').isEnabled(), 'Call next still blocked at opening');
});

await scenario('R8-B-M8 saving the account name preserves checkout details', async () => {
  await fresh();
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="to-details"]');
  await fill('#f-phone', '+66 99 000 1111');
  await acctTab('settings');
  await click('[data-action="name-change"]');
  await fill('#acct-name', 'Maya Chan');
  await click('[data-action="name-save"]');
  await go('shop');
  expect(await val('#f-name') === 'Maya Chan' && await val('#f-phone') === '+66 99 000 1111', 'name save reset or broke the open checkout');
});

await scenario('R8-B-M9 a missed visit keeps its open change approval', async () => {
  await fresh();
  const ref = await shopBook({svc:'massage',day:0,time:'13:00',method:'Card'});
  await booking(ref);
  await ask('change',ref);
  await setClock(960);
  await chase();
  await click(`[data-chase="${ref}"] [data-action="staff-change"]`);
  await click('[data-action="resched-day"][data-value="1"]');
  await click('[data-action="resched-confirm"]');
  const b = (await saved()).bookings[ref];
  expect(b.day === 1 && b.requests.change.state === 'done' && b.payments.length === 1, 'missed visit failed to move with existing payment');
});

await scenario('R8-B-Opus-M3 checkout contact is stored only on the booking', async () => {
  await fresh();
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="to-details"]');
  await fill('#f-name','Friend Guest');
  await fill('#f-email','friend@example.com');
  await fill('#f-phone','+66 99 000 1111');
  await click('[data-action="checkout"]');
  await click('[data-action="pp-confirm"]');
  const x = await saved(), c=x.customers.c1, b=x.bookings[firstNewRef];
  expect(c.email==='maya.chen@example.com' && c.name==='Maya Chen' && c.phone==='+66 81 234 5678','checkout overwrote the account');
  expect(b.contact?.email==='friend@example.com' && b.contact.phone==='+66 99 000 1111' && b.contact.name==='Friend Guest','booking contact missing');
});

await scenario('R8-B-Opus-M4 separate change and cancel requests keep independent outcomes', async () => {
  await fresh();
  const ref = await shopBook({svc:'massage',day:0,time:'13:00',method:'Card'});
  await booking(ref);
  await ask('change',ref);
  await ask('cancel',ref);
  await chase();
  const change = `[data-chase="${ref}"][data-request="change"]`;
  const cancel = `[data-chase="${ref}"][data-request="cancel"]`;
  await click(change+' [data-action="chase-decline"]');
  await fill('#decline-reply','No other times today.');
  await click(change+' [data-action="chase-decline-send"]');
  expect(!await count(change) && await count(cancel) === 1,'declining change also dismissed cancellation');
  await closeOverlay();
  await booking(ref);
  has(await text('[data-request="change"]'), 'No other times today.', 'change reply');
  has(await text('[data-request="cancel"]'), 'You asked to cancel', 'cancel notice');
});

await scenario('R8-B-Gemini-M1 a free move shows no deadline in the sheet or outcome', async () => {
  await fresh();
  await click('[data-action="book"][data-value="movement"]');
  await click('[data-action="type"][data-value="dated"]');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  await booking(firstNewRef);
  await click('[data-action="resched-open"]');
  expect(!await count('#resched-deadline'),'unpaid Day pass warns of a deadline');
  await closeOverlay();
  await go('pos');
  await fill('#pos-search', firstNewRef);
  await click(`.results [data-row="${firstNewRef}"] summary`);
  await click(`.results [data-row="${firstNewRef}"] [data-action="staff-move"]`);
  expect(!await count('#resched-deadline'),'staff picker warns on unpaid booking');
  await click('[data-action="resched-confirm"]');
  await booking(firstNewRef);
  expect(!(await text('#staff-notice')).includes('Free cancellation'),'unpaid move outcome warns of a deadline');
});

await scenario('R8-B-Gemini-M4 a time-only preference appears in To chase and the picker', async () => {
  await fresh();
  const ref = await shopBook({svc:'massage',day:0,time:'13:00',method:'Card'});
  await booking(ref);
  await ask('change',ref,'15:00');
  await chase();
  has(await text(`[data-chase="${ref}"]`), 'prefers 15:00', 'chase preference');
  await click(`[data-chase="${ref}"] [data-action="staff-change"]`);
  has(await text('#resched-pref'), 'for 15:00', 'picker preference');
});

await scenario('R8-B-started guests are sent to the front desk once the visit starts', async () => {
  await fresh();
  const ref = await shopBook({svc:'massage',day:0,time:'13:00',method:'Card'});
  await booking(ref);
  expect(await count('[data-action="ask-open"]')===2,'eligible before start');
  await setClock(840);
  expect(!await count('[data-action="ask-open"]'),'started visit accepts a new request');
  has(await text('#cc-why'),'This booking has finished. Message the concierge if you need help with it.','finished visit guidance');
});

await scenario('R8-B-m1 walk-ins respect an empty shop payment-method list', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await click('#s-shopm-Cash');
  await click('#s-shopm-Card');
  await click('[data-action="save-settings"]');
  await setClock(720);
  await go('pos');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="massage"]');
  await click('[data-action="wi-session"][data-value="massage|0|13:00"]');
  has(await text('#wi-methods'),'No payment methods','methods disabled');
  expect(await vis('[data-action="wi-collect"]').isDisabled() && !await count('[data-action="pos-method"]'),'walk-in defaults to a disabled method');
  await closeOverlay();
  await click('[data-action="pos-session"][data-value="massage|0|13:00"]');
  await phoneOffer();
  await click('[data-action="wi-pay"][data-value="later"]');
  expect(await vis('[data-action="wi-collect"]').isDisabled(),'unpayable phone reservation allowed');
});

await scenario('R8-B-m2 both cash collect paths reject invalid tender', async () => {
  await fresh('#pos');
  await click('.roster [data-row="AC-106"] [data-action="checkin"]');
  for(const n of ['Infinity','600.5','599','9007199254740992']){
    await fill('#tendered',n);
    expect(await vis(collectMain).isDisabled(),'POS accepted '+n);
  }
  await fill('#tendered','601');
  await click(collectMain);
  expect(await text('#receipt-change')==='฿1','POS cash change');
  await closeOverlay();
  await click('[data-action="walkin"]');
  await fill('#wi-name','Cash guest');
  await fill('#tendered','900.5');
  expect(await vis('[data-action="wi-collect"]').isDisabled(),'walk-in accepts fractional tender');
  await fill('#tendered','Infinity');
  expect(await vis('[data-action="wi-collect"]').isDisabled(),'walk-in accepts infinite tender');
  await fill('#tendered','901');
  await click('[data-action="wi-collect"]');
  expect(await text('#receipt-change')==='฿1','walk-in cash change');
});

await scenario('R8-B-m4 migrated v3 shape and corrupt storage recovery', async () => {
  await fresh('#shop');
  await legacy("delete x.vouchers; delete x.shop; delete x.seq.voucher; delete x.bookings['AC-103'].validUntil; x.bookings['AC-102'].req={kind:'change',state:'open',at:540};");
  const x=await saved();
  expect(!('shop' in x) && x.customers.c1.membership?.pct===10 && x.vouchers?.['V-0001']?.amount===1000 && x.seq.voucher===2 && x.bookings['AC-102'].requests.change.state==='open' && Number.isInteger(x.bookings['AC-103'].validUntil),'v3 did not migrate');
  await legacy("delete x.bookings;");
  has(await text('h1'),'Demo data could not be loaded','corrupt-state recovery');
  expect(!(await saved()).bookings,'corrupt storage overwritten before Reset');
  await click('[data-action="reset"]');
  expect((await saved()).bookings['AC-102'],'Reset failed to restore sample bookings');
  await legacy(`x.sessions['movement|0|10:00'].time=['10:00'];`);
  has(await text('h1'),'Demo data could not be loaded','non-string session time recovery');
  await click('[data-action="reset"]');
  expect((await saved()).sessions['movement|0|10:00'].time==='10:00','Reset failed to restore the session time');
});

await scenario('R8-B-deposit rounds 25 percent of the party total once', async () => {
  await fresh('#settings');
  // list-price rounding: take Maya's membership away first (r13 demo control in Settings · Members)
  await page.selectOption('#demo-plan','0'); await idle();
  await fill('#s-price','901');
  await page.selectOption('#s-depkind','percent');
  await fill('#s-depval','25');
  await click('[data-action="save-settings"]');
  await go('shop');
  await click('[data-action="book"][data-value="movement"]');
  for(let i=0;i<3;i++)await click('[data-action="guests"][data-value="1"]');
  expect(await text('#sum-due')==='฿901' && await text('#sum-later')==='฿2,703','deposit rounded per guest or balance differs');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  await click('[data-action="pp-confirm"]');
  await booking(firstNewRef);
  has(await text('.rcpt'),'฿901','deposit receipt');
  has(await text('#policy-text'),'฿901 for 4 guests','booking terms');
  await go('pos');
  await click(`.roster [data-row="${firstNewRef}"] [data-action="checkin"]`);
  expect(await text('#pay-due')==='฿2,703','POS balance');
  await click('[data-action="tender"]');
  await click(collectMain);
  has(await text('.receipt'),'฿2,703','POS receipt');
});

await scenario('R8-B-pass leaving the queue preserves an extended open pass', async () => {
  await fresh('#pos');
  await setClock(990);
  await fill('#pos-search','AC-114');
  const pass = '.results [data-row="AC-114"]';
  await click(`${pass} [data-action="pass-extend"]`);
  await click('[data-action="extend-days"][data-value="60"]');
  await click('[data-action="extend-confirm"]');
  const until = (await saved()).bookings['AC-114'].validUntil;
  await click(`${pass} [data-action="checkin"]`);
  await click('[data-action="clear-search"]');
  await setClock(1110);
  await click('[data-action="pos-session"][data-value="soundbath|0|17:30"]');
  await click('[data-q="AC-114"] [data-action="q-keep"]');
  const b = (await saved()).bookings['AC-114'];
  expect(b.status==='booked' && b.type==='open' && b.validUntil===until,'leaving the queue discarded the extension');
});

/* ---------- round 9 B: flows and owner decisions ---------- */
await scenario('R9-B1 the customer record works To chase: the refund action (r13: Simulate: guest replied for Stripe) and Decline show a status and clear the item', async () => {
  await fresh('#pos');
  await setClock(720);
  // a pending PromptPay refund: Maya books Monday and cancels inside the window (r13: online PromptPay goes back via Stripe)
  const ref = await shopBook({ svc: 'movement', day: 2, time: '10:00' });
  await booking(ref);
  await click(`[data-action="cancel-open"][data-value="${ref}"]`);
  await click(`[data-action="cancel-confirm"][data-value="${ref}"]`);
  // a request: AC-102's free window ended at 10:00
  await booking('AC-102');
  await click('[data-action="ask-open"][data-value="change:AC-102"]');
  await click('[data-action="ask-send"][data-value="change:AC-102"]');
  await go('pos');
  has(await text('#chase-btn'), 'To chase · 6', 'two Maya items and four missed visits');
  await fill('#pos-search', 'Maya');
  await click('.results [data-action="record"][data-value="c1"]');
  has(await text('#rec-pending'), '฿300', 'record shows the pending refund');
  expect(!await count(`#overlay [data-action="refund-sent"][data-value^="${ref}|"]`), 'Mark refund sent offered for a Stripe refund');
  await click(`#overlay [data-action="refund-replied"][data-value^="${ref}|"]`);
  has(await text('#rec-status'), 'Stripe sent ฿300 PromptPay to Maya Chen', 'status after the simulated reply');
  expect(!await count('#overlay [data-action="refund-replied"]'), 'refund still pending in the record');
  has(await text('#rec-pending'), '฿0', 'Money block after the refund');
  await click('#overlay [data-chase="AC-102"] [data-action="chase-decline"]');
  await fill('#decline-reply', 'Monday is full, sorry.');
  await click('#overlay [data-action="chase-decline-send"][data-value="AC-102"]');
  has(await text('#rec-status'), 'Declined Maya Chen’s request for AC-102', 'status after Decline');
  expect(!await count('#overlay [data-chase="AC-102"]'), 'request still listed in the record');
  await click('#overlay [data-action="rec-profile"]');
  has(await text('#rec-profile-status'), 'Demo only', 'profile note has its own status line');
  has(await text('#rec-status'), 'Declined', 'profile note does not replace the To chase status');
  await closeOverlay();
  has(await text('#chase-btn'), 'To chase · 4', 'only the seeded missed visits remain');
  await booking('AC-102');
  has(await text('#req-notice'), 'Monday is full, sorry.', 'guest sees the reply');
  const st = await saved();
  expect(!(st.bookings[ref].pending || []).length && st.bookings[ref].payments.some(p => p.amount === -300 && p.method === 'PromptPay'), 'refund not recorded');
});

await scenario('R9-B2 "+ New booking" books a later session today ahead; an open session stays a walk-in sale', async () => {
  await fresh('#pos');
  has(await text('[data-action="walkin"]'), '+ New booking', 'renamed entry');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="movement"]');
  await click('[data-action="wi-session"][data-value="movement|0|10:00"]');
  has(await text('#wi-mode'), 'Walk-in', 'check-in is open: walk-in sale');
  await click('[data-action="wi-svc"][data-value="massage"]');
  await click('[data-action="wi-session"][data-value="massage|0|13:00"]');
  has(await text('#ov-title'), 'New booking', 'title');
  has(await text('#wi-mode'), 'Book ahead', 'check-in not open yet: book ahead');
  has(await text('#wi-outcome'), '1 seat free today at 13:00. Check-in opens at 12:00.', 'outcome');
  await fill('#wi-name', 'Ploy Later');
  await fill('#wi-phone', '+66 91 555 0177');
  await click('[data-action="wi-pay"][data-value="later"]');
  has(await text('[data-action="wi-collect"]'), 'Book · pay ฿1,200 at the shop', 'pay-later CTA');
  await click('[data-action="wi-collect"]');
  has(await text('#ov-title'), 'Booking made', 'done title');
  has(await text('#overlay .receipt'), 'To pay at the shop ฿1,200', 'nothing collected');
  const ref = (await text('#overlay .receipt')).match(/AC-\d+/)[0];
  await closeOverlay();
  const b = (await saved()).bookings[ref];
  expect(b.status === 'booked' && !b.checkedInAt && b.source === 'phone' && b.sessionId === 'massage|0|13:00', 'later-today booking not held for check-in');
  has(await text(`.roster [data-row="${ref}"]`), 'Check-in opens at 12:00', 'roster waits for the window');
  expect(await pill('massage|0|13:00') === '1/1', 'seat not held');
  await setClock(720);
  await click('[data-action="pos-session"][data-value="massage|0|13:00"]');
  expect(await count(`.roster [data-row="${ref}"] [data-action="checkin"]`) === 1, 'no check-in when the window opens');
});

await scenario('R9-B3 open-pass validity shows before purchase: type help, visit line, cancel line, and No expiry', async () => {
  await fresh('#shop');
  await click('[data-action="book"][data-value="soundbath"]');
  await click('[data-action="type"][data-value="open"]');
  has(await text('#type-help'), 'Valid for 90 days, until Fri 5 Mar 2027.', 'type help');
  has(await text('.summary .muted'), 'Open pass · valid 90 days, until Fri 5 Mar 2027', 'visit line');
  has(await text('#sum-cancel'), 'Cancel any time until Fri 5 Mar 2027 for a full refund. After that, the resort decides any refund or voucher case by case.', 'cancel line');
  await click('[data-action="to-details"]');
  has(await text('#sum-cancel'), 'Cancel any time until Fri 5 Mar 2027', 'details step');
  await click('[data-action="method"][data-value="Card"]');
  await click('[data-action="checkout"]');
  has(await text('#overlay .muted'), 'Open pass · valid 90 days, until Fri 5 Mar 2027', 'payment sheet');
  await click('[data-action="card-pay"]');
  has(await text('.confirm'), 'Cancel any time until Fri 5 Mar 2027 for a full refund.', 'confirmation');
  const ref = await text('#confirm-ref');
  await booking(ref);
  has(await text('#policy-text'), 'Paid in full online when booking. Cancel any time until Fri 5 Mar 2027 for a full refund. After that,', 'policy');
  await go('settings');
  await click('[data-action="set-svc"][data-value="soundbath"]');
  await page.selectOption('#s-passdays', '0');
  await click('[data-action="save-settings"]');
  await shopHome();
  await click('[data-action="book"][data-value="soundbath"]');
  await click('[data-action="type"][data-value="open"]');
  has(await text('#type-help'), 'No expiry.', 'type help without expiry');
  has(await text('.summary .muted'), 'Open pass · No expiry', 'visit line without expiry');
  has(await text('#sum-cancel'), 'No expiry. Cancel any time before you use it for a full refund.', 'cancel line without expiry');
});

await scenario('R9-B4 the Settings late-rule error names the current options', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="movement"]');
  await page.selectOption('#s-term-timed', 'full');
  await click('[data-action="save-settings"]');
  has(await text('#e-s-late'), 'Choose Refund in full, Voucher for the full amount, or Keep everything.', 'error copy');
  expect(!(await text('#e-s-late')).includes('No refund'), 'error names a removed option');
});

await scenario('R9-B5 a pay-at-the-shop booking with no shop methods keeps the reason next to the disabled button', async () => {
  await fresh('#settings');
  await click('[data-action="set-svc"][data-value="massage"]');
  await click('#s-shopm-Cash');
  await click('#s-shopm-Card');
  await click('[data-action="save-settings"]');
  await go('pos');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="massage"]');
  await click('[data-action="wi-day"][data-value="1"]');
  await click('[data-action="wi-session"][data-value="massage|1|13:00"]');
  await fill('#wi-name', 'No Method');
  has(await text('#wi-methods'), 'No payment methods are enabled at the shop for this service. Turn one on in Settings to book it here.', 'take payment now');
  await click('[data-action="wi-pay"][data-value="later"]');
  has(await text('#wi-methods'), 'No payment methods are enabled at the shop', 'pay at the shop keeps the reason');
  expect(await vis('[data-action="wi-collect"]').isDisabled(), 'unpayable reservation allowed');
});

await scenario('R9-B6 a guest the queue never seated is in To chase and Takings; the guest sees Not seated and can ask', async () => {
  await fresh('#pos');
  await setClock(990);
  await fill('#pos-search', 'Maya');
  await click('[data-action="checkin"][data-value="AC-103"]');
  await setClock(1110);
  await booking('AC-103');
  has(await text('.bd-head .apill'), 'Not seated', 'guest status');
  has(await text('#closed-notice'), 'Not seated · the resort will refund or keep your pass', 'guest notice');
  expect(!(await text('.acct-body')).includes('Ended'), 'still says Ended');
  await click('[data-action="ask-open"][data-value="cancel:AC-103"]');
  await fill('#ask-msg', 'Please refund me.');
  await click('[data-action="ask-send"][data-value="cancel:AC-103"]');
  await go('pos');
  has(await text('#chase-btn'), 'To chase · 7', 'one closed-queue item and six missed visits');
  await click('[data-action="takings-open"]');
  has(await text('#tk-closed-list'), 'AC-103', 'Takings lists the unseated guest');
  has(await text('#tk-closed-list'), '฿1,100', 'with what they paid');
  await closeOverlay();
  await click('#chase-btn');
  const item = await text('[data-closed="AC-103"]');
  has(item, 'Not seated · the 17:30 queue closed', 'To chase item');
  has(item, '฿1,100 paid · asked to cancel', 'paid and the request');
  has(item, 'Please refund me.', 'guest message');
  await click('[data-closed="AC-103"] [data-action="q-refund"]');
  has(await text('#settle-why'), 'never seated', 'settle reason');
  await click('[data-action="settle-confirm"][data-value="AC-103"]');
  await closeOverlay();
  expect(!await count('#overlay [data-closed="AC-103"]'), 'item stays after the refund');
  await closeOverlay();
  has(await text('#chase-btn'), 'To chase · 6', 'only the seeded missed visits remain');
  await booking('AC-103');
  has(await text('.bd-head .apill'), 'Cancelled', 'guest status after the refund');
});

await scenario('R9-B7 the Pay online balance sheet takes the voucher first: part with card, or all of it', async () => {
  await fresh('#shop');
  const ref = await shopBook({ svc: 'movement', day: 2, time: '10:00', guests: 2 });
  await booking(ref);
  await click(`[data-action="paybal-open"][data-value="${ref}"]`);
  has(await text('#overlay .vtoggle'), 'Use voucher · ฿1,000 available', 'voucher toggle on the balance sheet');
  await click('#pay-use-voucher');
  has(await text('#pay-voucher'), '−฿1,000', 'voucher line');
  has(await text('#pay-rest'), '฿20', 'rest online');
  await click('[data-action="pay-tab"][data-value="Card"]');
  has(await text('[data-action="card-pay"]'), 'Pay ฿20', 'card amount');
  await click('[data-action="card-pay"]');
  const done = await text('#overlay .pp');
  has(done, 'Voucher V-••01', 'voucher receipt');
  has(done, '· Card · Online · ฿20', 'card receipt');
  await closeOverlay();
  has(await text('#still-to-pay'), '฿0', 'balance paid');
  const pays = (await saved()).bookings[ref].payments.map(p => [p.method, p.amount, p.channel]);
  expect(JSON.stringify(pays) === JSON.stringify([['PromptPay', 600, 'online'], ['Voucher', 1000, 'online'], ['Card', 20, 'online']]), 'payments ' + JSON.stringify(pays));
  // all of it: AC-102's ฿600 on a fresh voucher
  await fresh('#account/booking/AC-102');
  await click('[data-action="paybal-open"][data-value="AC-102"]');
  await click('#pay-use-voucher');
  has(await text('#pay-covered'), 'Your voucher covers the ฿600 balance', 'covered note');
  expect(!await count('#overlay .qr') && !await count('#card-number'), 'online payment still asked for');
  await click('[data-action="pay-voucher-only"]');
  has(await text('#ov-title'), 'Payment received', 'done');
  await closeOverlay();
  has(await text('#still-to-pay'), '฿0', 'balance paid by voucher');
  await acctTab('wallet');
  has(await text('[data-voucher="V-0001"]'), '฿400 left', 'voucher balance');
});

await scenario('R9-B8a member discount: Shop, confirmation, booking detail, POS drawers and receipts, from the guest’s membership', async () => {
  await fresh('#settings');
  expect(await val('#demo-plan') === '10', 'default membership (Spa membership, 10%)');
  await shopHome();
  await click('[data-action="book"][data-value="massage"]');
  await click('[data-action="day"][data-value="1"]');
  await click('[data-action="slot"][data-value="massage|1|13:00"]');
  has(await text('#sum-member'), '−฿120', 'Shop summary line');
  has(await text('.summary'), 'Member discount 10%', 'label');
  has(await text('#sum-total'), '฿1,080', 'total');
  has(await text('#sum-due'), '฿1,080', 'due now');
  await click('[data-action="to-details"]');
  await click('[data-action="checkout"]');
  has(await text('[data-action="card-pay"]'), 'Pay ฿1,080', 'card amount');
  await click('[data-action="card-pay"]');
  has(await text('#confirm-member'), '−฿120', 'confirmation line');
  has(await text('#confirm-total'), '฿1,080', 'confirmation total');
  const ref = await text('#confirm-ref');
  const b = (await saved()).bookings[ref];
  expect(b.unitPrice === 1200 && b.total === 1080 && b.discount.pct === 10 && b.discount.amount === 120, 'snapshot ' + JSON.stringify(b.discount));
  await booking(ref);
  has(await text('#acct-member'), '−฿120', 'booking detail line');
  await acctTab('wallet');
  has(await text('.wcards'), '10% off services', 'membership card');
  // POS: walk-in for Maya gets the line; a new guest does not
  await go('pos');
  await click('[data-action="walkin"]');
  await click('[data-action="wi-svc"][data-value="movement"]');
  await fill('#wi-name', 'Walk Guest');
  expect(!await count('#wi-member'), 'a non-member got the discount');
  await fill('#wi-name', 'Maya');
  await click('[data-action="wi-customer"][data-value="c1"]');
  has(await text('#wi-member'), '−฿90', 'walk-in drawer line');
  has(await text('#wi-total'), '฿810', 'walk-in total');
  await click('[data-action="tender"]');
  await click('[data-action="wi-collect"]');
  has(await text('#receipt-member'), '−฿90', 'walk-in receipt line');
  has(await text('#receipt-total'), '฿810', 'walk-in receipt total');
  await closeOverlay();
  // POS pay: collect the balance of a member booking
  const dep = await shopBook({ svc: 'movement', day: 1, time: '10:00' });
  await go('pos');
  await fill('#pos-search', dep);
  await click(`.results [data-row="${dep}"] [data-action="collect"]`);
  has(await text('#pay-member'), '−฿90', 'POS pay line');
  has(await text('#pay-due'), '฿510', 'POS balance');
  await click('[data-action="tender"]');
  await click(collectMain);
  const rc = await text('#overlay .receipt');
  has(rc, 'Member discount 10% −฿90', 'collection receipt line');
  has(rc, 'Paid before −฿300', 'collection receipt shows the deposit');
  await closeOverlay();
  // Maya moves to a 15% plan (demo control): new bookings use it; earlier bookings keep their price
  await go('settings');
  await page.selectOption('#demo-plan', '15'); await idle();
  has(await text('#demo-plan-msg'), 'Maya now has Spa Plus (15% off services)', 'saved note');
  await shopHome();
  await click('[data-action="book"][data-value="movement"]');
  has(await text('#sum-member'), '−฿135', '15% in the Shop');
  expect((await saved()).bookings[ref].total === 1080, 'old booking repriced');
  await go('settings');
  await page.selectOption('#demo-plan', '0'); await idle();
  await shopHome();
  await click('[data-action="book"][data-value="movement"]');
  expect(!await count('#sum-member'), 'member line with no discount');
});

await scenario('R9-B8b a staff move never changes freeUntil, later or earlier; a guest move may still shorten it', async () => {
  await fresh('#shop');
  const staffRef = await shopBook({ svc: 'movement', day: 2, time: '10:00' });
  const guestRef = await shopBook({ svc: 'movement', day: 2, time: '10:00' });
  const before = (await saved()).bookings[staffRef].freeUntil;
  await go('pos');
  await fill('#pos-search', staffRef);
  await click(`.results [data-row="${staffRef}"] summary`);
  await click(`.results [data-row="${staffRef}"] [data-action="staff-move"]`);
  await click('[data-action="resched-day"][data-value="1"]');
  await click('[data-action="resched-slot"][data-value="movement|1|08:00"]');
  has(await text('#resched-deadline'), 'Free cancellation still ends Sun 6 Dec 10:00', 'picker keeps the deadline');
  has(await text('#resched-deadline'), 'keeps the guest’s original deadline', 'staff note');
  await click(`[data-action="resched-confirm"][data-value="${staffRef}"]`);
  let st = await saved();
  expect(st.bookings[staffRef].sessionId === 'movement|1|08:00' && st.bookings[staffRef].freeUntil === before, 'staff move changed freeUntil: ' + st.bookings[staffRef].freeUntil);
  await booking(guestRef);
  await click(`[data-action="resched-open"][data-value="${guestRef}"]`);
  await click('[data-action="resched-day"][data-value="1"]');
  await click('[data-action="resched-slot"][data-value="movement|1|08:00"]');
  has(await text('#resched-deadline'), 'earlier, to match the new time', 'guest picker shortens');
  await click(`[data-action="resched-confirm"][data-value="${guestRef}"]`);
  st = await saved();
  expect(st.bookings[guestRef].freeUntil === before - 1560, 'guest move did not shorten freeUntil: ' + st.bookings[guestRef].freeUntil);
});

await scenario('R9-B8c an extended open pass can only be cancelled by request; staff settle it case by case', async () => {
  await fresh('#pos');
  await expireMayasPass();
  await fill('#pos-search', 'AC-103');
  await click('.results [data-row="AC-103"] [data-action="pass-extend"]');
  await click('[data-action="extend-confirm"][data-value="AC-103"]');
  await booking('AC-103');
  expect(!await count('[data-action="cancel-open"][data-value="AC-103"]'), 'self-cancel offered on an extended pass');
  has(await text('#cc-why'), 'The resort extended this pass until', 'reason');
  has(await text('#policy-text'), 'Extended by the resort until', 'policy');
  await click('[data-action="ask-open"][data-value="cancel:AC-103"]');
  await click('[data-action="ask-send"][data-value="cancel:AC-103"]');
  await chase();
  await click('[data-chase="AC-103"] [data-action="staff-cancel"]');
  has(await text('#settle-why'), 'Pass extended by the resort', 'case-by-case reason');
  has(await text('#settle-why'), 'so you decide case by case', 'not an automatic full refund');
});

await scenario('R9-C1 Updated in another tab announces once via #live, drops role=status, and clears on local action', async () => {
  await fresh('#pos');
  const peer = await page.context().newPage();
  try {
    await peer.goto(url + '#settings');
    await idle(peer);
    await peer.selectOption('#demo-plan', '15');
    await idle(peer);
    await page.locator('.db-update').waitFor();
    expect(await page.locator('.db-update').getAttribute('role') === null, 'db-update still carries role=status');
    has(await page.locator('#live').textContent(), 'Updated in another tab.', 'announced via #live');
    await click('[data-action="pos-day"][data-value="1"]');
    expect(await count('.db-update') === 0, 'db-update did not clear on local action');
  } finally { await peer.close(); }
});

await scenario('R9-C2 Settings separates Shop-wide Vouchers and Members from the per-service form and rail', async () => {
  await fresh('#settings');
  expect(await count('.set-form #sec-vouchers') === 0 && await count('.set-form #sec-members') === 0, 'shop-wide sections still inside per-service form');
  has(await text('#sec-shop-wide #h-shop-wide'), 'SHOP-WIDE', 'Shop-wide eyebrow');
  expect(await count('#sec-shop-wide #sec-vouchers') === 1 && await count('#sec-shop-wide #sec-members') === 1, 'shop-wide sections missing');
  has(await text('.set-rail .rail-shop'), 'SHOP-WIDE', 'rail Shop-wide group');
  has(await text('.set-rail .rail-shop'), 'Vouchers', 'rail Vouchers link');
  has(await text('.set-rail .rail-shop'), 'Members', 'rail Members link');
  expect(await count('#sec-shop-wide select') === 1 && await count('#sec-shop-wide #demo-plan-box #demo-plan') === 1, 'r13: only the demo membership control remains');
  await page.selectOption('#demo-plan', '15'); await idle();
  expect(await vis('[data-action="save-settings"]').isDisabled(), 'shop-wide changes dirtied per-service save bar');
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(over === 0, `${width}px settings overflow: ${over}px`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
});

await scenario('R9-C3 refund timing separates cash from PromptPay and card refunds use started wording', async () => {
  await fresh('#account/booking/AC-102');
  const why = await text('#cc-why');
  // r13: refundTiming(b) names only this booking's methods (AC-102: an online PromptPay deposit)
  has(why, 'For PromptPay paid online, Stripe emails you to ask for the bank account you paid from, then sends the refund.', 'refund timing');
  expect(!/PromptPay and cash|Cash is handed back|Card refunds/.test(why), 'timing names methods this booking was not paid with');
  await fresh('#shop');
  const ref = await shopBook({ svc: 'massage', day: 2, time: '13:00', method: 'Card' });
  await go('pos');
  await fill('#pos-search', ref);
  await click(`.results [data-row="${ref}"] summary`);
  await click(`.results [data-row="${ref}"] [data-action="staff-cancel"]`);
  const split = await text('#refund-split');
  has(split, 'Card refund will start right away; it reaches the card in a few days.', 'staff settle card wording');
  expect(!/refunded to (?:your|the) card now/i.test(split), 'old card wording in settle sheet');
  await click(`[data-action="settle-confirm"][data-value="${ref}"]`);
  const done = await text('#settle-result');
  has(done, 'Card refund started; it reaches the card in a few days.', 'staff settle done card wording');
  await closeOverlay();
});

await scenario('R9-C4 main label parity: started, finished, points, not found, member until, masked voucher, cancel label', async () => {
  await fresh('#account');
  has(await text('.acct-hello'), 'Guest since March 2024 · member until 31 Mar 2027', 'overview member until');
  await acctTab('wallet');
  await click('[data-action="wallet-show"][data-value="V-0001"]');
  const ws = await text('#overlay .ov-panel');
  has(ws, 'V-••01', 'masked voucher code');
  expect(!ws.includes('V-0001'), 'full voucher code leaked in Show at checkout');
  await closeOverlay();
  await page.goto(url + '#account/booking/AC-999');
  await idle();
  has(await text('.acct-body h1'), 'We can’t find this booking', 'not found heading');
  await booking('AC-101');
  has(await text('#cc-why'), 'This booking has finished. Message the concierge if you need help with it.', 'finished label');
  const ref = await shopBook({ svc: 'movement', day: 0, time: '10:00', method: 'Card' });
  await booking(ref);
  await setClock(630);
  has(await text('#cc-why'), 'Your booking has started. Ask the resort for any change.', 'started label');
  await booking('AC-102');
  await click('[data-action="ask-open"][data-value="cancel:AC-102"]');
  has(await text('label[for="ask-msg"]'), 'Reason or message (optional)', 'cancel request field label');
  await closeOverlay();
  await click('[data-action="ask-open"][data-value="change:AC-102"]');
  has(await text('label[for="ask-msg"]'), 'Message (optional)', 'change request field label');
  await closeOverlay();
  await setClock(540);
  await click('[data-action="cancel-open"][data-value="AC-102"]');
  await click('[data-action="cancel-confirm"][data-value="AC-102"]');
  has(await text('#booking-points'), 'No points were recorded for this booking.', 'no points label');
});

await scenario('R9-C5 queued pass policy text matches Change or cancel instead of promising self-cancel', async () => {
  await fresh('#pos');
  await setClock(990);
  await fill('#pos-search', 'Maya');
  await click('[data-action="checkin"][data-value="AC-103"]');
  await booking('AC-103');
  const pol = await text('#policy-text');
  expect(!pol.includes('Cancel any time until'), 'policy still promises self-cancel while queued: ' + pol);
  has(pol, 'While you’re in the queue, the resort handles cancelling this booking or keeping your pass for another visit.', 'consistent queued policy');
  has(await text('#cc-why'), 'You’re in the queue for this session, so the resort handles any cancellation.', 'consistent Change or cancel');
});

/* ---------- round 10 B: UI and copy pass ---------- */
await scenario('R10-B1 settle completion sheet and receipts never clip or overflow at 390 px', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    const checkNoClip = async label => {
      const m = await page.evaluate(() => {
        const panel = document.querySelector('#overlay .ov-panel');
        const pr = panel.getBoundingClientRect();
        const amts = [...panel.querySelectorAll('.receipt .ln > b, .receipt .ln .num')].map(e => {
          const r = e.getBoundingClientRect();
          return { text: e.textContent.trim(), right: r.right, panelRight: pr.right, lines: e.getClientRects().length };
        });
        return { docOver: document.documentElement.scrollWidth - innerWidth, panelOver: panel.scrollWidth - panel.clientWidth, amts };
      });
      expect(m.docOver <= 0 && m.panelOver <= 0, `${label}: overflow doc=${m.docOver} panel=${m.panelOver}`);
      for (const a of m.amts) expect(a.right <= a.panelRight + 1, `${label}: clipped "${a.text}" (${a.right} > ${a.panelRight})`);
    };
    await fresh('#pos');
    await fill('#pos-search', 'AC-103');
    await click('.results [data-row="AC-103"] summary');
    await click('.results [data-row="AC-103"] [data-action="staff-cancel"]');
    await click('[data-action="settle-confirm"][data-value="AC-103"]');
    await checkNoClip('settle card refund 390');
    await closeOverlay();
    await fill('#pos-search', 'AC-114');
    await click('.results [data-row="AC-114"] [data-action="pass-settle"]');
    await click('[data-action="settle-preset"][data-value="voucher"]');
    await click('[data-action="settle-confirm"][data-value="AC-114"]');
    await checkNoClip('settle voucher issue 390');
    await closeOverlay();
    await fill('#pos-search', 'AC-102');
    await click('.results [data-row="AC-102"] [data-action="collect"]');
    await click('#pos-voucher');
    await click('[data-action="pos-collect"]');
    await checkNoClip('pos voucher receipt 390');
    await closeOverlay();
  } finally { await page.setViewportSize({ width: 1280, height: 900 }); }
});

await scenario('R10-B2 extend sheet copy reflects request-only cancellation and case-by-case settlement', async () => {
  await fresh('#pos');
  await fill('#pos-search', 'AC-114');
  await click('.results [data-row="AC-114"] [data-action="pass-extend"]');
  const help = await text('#extend-help');
  expect(!/terms stay the same/i.test(help), 'extend sheet still says terms stay the same: ' + help);
  has(help, 'cancel only by request', 'request-only cancel rule');
  has(help, 'case by case', 'case-by-case settle rule');
  await closeOverlay();
});

await scenario('R10-B3 card refund wording uses future tense before confirmation and started only after', async () => {
  await fresh('#account/booking/AC-103');
  await click('[data-action="cancel-open"][data-value="AC-103"]');
  const gSplit = await text('#refund-split');
  has(gSplit, 'Card refund will start', 'guest pre-confirm wording');
  expect(!/Card refund started/i.test(gSplit), 'guest pre-confirm says started: ' + gSplit);
  await click('[data-action="cancel-confirm"][data-value="AC-103"]');
  has(await text('.status-line'), 'Card refund started; it reaches your card in a few days.', 'guest post-confirm wording');

  await fresh('#pos');
  await fill('#pos-search', 'AC-103');
  await click('.results [data-row="AC-103"] summary');
  await click('.results [data-row="AC-103"] [data-action="staff-cancel"]');
  const sSplit = await text('#refund-split');
  has(sSplit, 'Card refund will start', 'staff pre-confirm wording');
  expect(!/Card refund started/i.test(sSplit), 'staff pre-confirm says started: ' + sSplit);
  await click('[data-action="settle-confirm"][data-value="AC-103"]');
  has(await text('#settle-result'), 'Card refund started; it reaches the card in a few days.', 'staff post-confirm wording');
  await closeOverlay();
});

await scenario('R10-B4 voucher codes are masked across all guest views and full on staff surfaces', async () => {
  await fresh('#account/wallet');
  const card = await text('[data-voucher="V-0001"]');
  const wrow = await text('[data-voucher-row="V-0001"]');
  has(card, 'V-••01', 'PassCard masked');
  expect(!card.includes('V-0001'), 'PassCard leaked full code: ' + card);
  has(wrow, 'V-••01', 'Wallet row masked');
  expect(!wrow.includes('V-0001'), 'Wallet row leaked full code: ' + wrow);
  await click('[data-action="wallet-show"][data-value="V-0001"]');
  const ws = await text('#overlay .ov-panel');
  has(ws, 'V-••01', 'Show at checkout masked');
  expect(!ws.includes('V-0001'), 'Show at checkout leaked full code');
  await closeOverlay();
  // Staff surfaces keep full voucher codes
  await go('pos');
  await fill('#pos-search', 'AC-102');
  await click('.results [data-row="AC-102"] summary');
  await click('.results [data-row="AC-102"] [data-action="staff-cancel"]');
  await click('[data-action="settle-preset"][data-value="voucher"]');
  await click('[data-action="settle-confirm"][data-value="AC-102"]');
  has(await text('#settle-result'), 'V-0002', 'staff settle done keeps full code');
  await closeOverlay();
  await click('#takings-btn');
  has(await text('#tk-issued-list'), 'V-0002', 'Takings keeps full code');
  await closeOverlay();
  await booking('AC-102');
  const notice = await text('#staff-notice');
  has(notice, 'V-••02', 'guest booking detail notice masked');
  expect(!notice.includes('V-0002'), 'guest notice leaked full code: ' + notice);
});

await scenario('R10-B5 Keep as an open pass writes a guest notice even without a prior request', async () => {
  await fresh('#pos');
  await setClock(990);
  await fill('#pos-search', 'Maya');
  await click('[data-action="checkin"][data-value="AC-103"]');
  await setClock(1110);
  await click('#chase-btn');
  await click('[data-closed="AC-103"] [data-action="q-keep"]');
  await closeOverlay();
  await booking('AC-103');
  has(await text('#staff-notice'), 'The resort kept this as an open pass on Sat 5 Dec 18:30.', 'guest sees open-pass notice');
});

await scenario('R10-B6 Updated in another tab clears on local overlay actions including closing', async () => {
  await fresh('#pos');
  const peer = await page.context().newPage();
  try {
    await peer.goto(url + '#settings');
    await idle(peer);
    await click('#chase-btn');
    await peer.selectOption('#demo-plan', '15');
    await idle(peer);
    await page.locator('.db-update').waitFor();
    await closeOverlay();
    expect(await count('.db-update') === 0, 'db-update stayed after closing overlay');
    expect((await page.locator('#live').textContent()) !== 'Updated in another tab.', 'live region stayed stale');
    // Also clears on Escape with an open overlay
    await click('#chase-btn');
    await peer.selectOption('#demo-plan', '10');
    await idle(peer);
    await page.locator('.db-update').waitFor();
    await page.keyboard.press('Escape');
    await idle();
    expect(await count('.db-update') === 0, 'db-update stayed after Escape close');
  } finally { await peer.close(); }
});

await scenario('R10-B7 staff-move notice is tense-neutral at render time, drops date once passed, and hides when cancelled', async () => {
  await fresh('#pos');
  await fill('#pos-search', 'AC-102');
  await click('.results [data-row="AC-102"] summary');
  await click('.results [data-row="AC-102"] [data-action="staff-move"]');
  await click('[data-action="resched-day"][data-value="2"]');
  await click('[data-action="resched-confirm"][data-value="AC-102"]');
  await booking('AC-102');
  has(await text('#staff-notice'), 'Your free-cancellation deadline stays Sat 5 Dec 10:00.', 'tense-neutral before deadline');
  await setClock(630);
  const after = await text('#staff-notice');
  has(after, 'On Sat 5 Dec 09:00 the resort moved this booking to Mon 7 Dec', 'move fact stays after deadline');
  expect(!/deadline|Free cancellation/i.test(after), 'stale deadline stayed after 10:00: ' + after);
  // Cancel via self-cancel (rewind clock inside window) -> notice hides on cancelled booking
  await setClock(540);
  await click('[data-action="cancel-open"][data-value="AC-102"]');
  await click('[data-action="cancel-confirm"][data-value="AC-102"]');
  expect(await count('#staff-notice') === 0, 'staff-move notice stayed on cancelled booking');
});

await scenario('R10-B8 round-10 UI polish at 390, 820 and 1280: layout, tap targets and focus', async () => {
  const problems = [];
  const check = async label => {
    const r = await page.evaluate(() => {
      const ov = document.querySelector('#overlay .ov-panel');
      const small = [...document.querySelectorAll('#overlay button:not([disabled]), #overlay a[href], .confirm button, .confirm a')].filter(e => e.getClientRects().length).map(e => [e.textContent.trim().slice(0, 28), Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 44);
      return { docOver: document.documentElement.scrollWidth - innerWidth, ovOver: ov ? ov.scrollWidth - ov.clientWidth : 0, small };
    });
    if (r.docOver > 0 || r.ovOver > 0) problems.push(`${label}: overflow doc=${r.docOver} ov=${r.ovOver}`);
    for (const [t, h] of r.small) problems.push(`${label}: small target "${t}" ${h}px`);
  };
  try {
    for (const width of [390, 820, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      // 1. Phone match in + New booking
      await fresh('#pos');
      await click('[data-action="walkin"]');
      await fill('#wi-phone', '081 234 5678');
      has(await text('#overlay .picked'), 'Using Maya Chen’s record', `${width} phone match`);
      expect(await page.evaluate(() => document.activeElement?.dataset?.action === 'wi-clear-customer'), `${width} focus did not move to Not this guest`);
      await check(`${width} phone-match`);
      await closeOverlay();
      // 2. Takings "Missed, to settle" and To chase paid-missed at 12:00
      await setClock(720);
      await click('#takings-btn');
      has(await text('#tk-missed-list'), 'Paid ฿600 · Due ฿1,200', `${width} takings missed`);
      await check(`${width} takings-missed`);
      await closeOverlay();
      await click('#chase-btn');
      has(await text('[data-missed="AC-110"]'), 'Paid ฿1,200 · Due ฿0', `${width} chase missed`);
      await check(`${width} chase-missed`);
      await closeOverlay();
      // 3. Paid · check in drawer state
      await fresh('#pos');
      await click('.roster [data-row="AC-106"] [data-action="checkin"]');
      await page.evaluate(() => { addPayment(S.bookings['AC-106'], 600, 'Card', 'shop'); save(); paint(); });
      has(await text('#ov-title'), 'Paid · check in', `${width} paid check-in title`);
      await check(`${width} paid-checkin`);
      await closeOverlay();
      // 4. "This changed…" refusal banner & focus
      await click('.roster [data-row="AC-107"] summary');
      await click('.roster [data-row="AC-107"] [data-action="staff-cancel"]');
      await page.evaluate(() => { addPayment(S.bookings['AC-107'], 1200, 'Cash', 'shop'); save(); paint(); });
      await click('[data-action="settle-confirm"][data-value="AC-107"]');
      has(await text('#booking-changed'), 'This changed. Check the details and confirm again.', `${width} refusal copy`);
      expect(await page.evaluate(() => document.activeElement?.id === 'booking-changed'), `${width} focus did not move to #booking-changed`);
      await check(`${width} refusal-banner`);
      await closeOverlay();
      // 5. Cancelled Shop confirmation
      const ref = await shopBook({ svc: 'movement', day: 2, time: '10:00', method: 'Card' });
      await page.evaluate(r => { settleBooking(S.bookings[r], { refund: 300, voucher: 0 }, 'cancel'); save(); paint(); }, ref);
      has(await text('#confirm-cancelled'), 'Card refund started', `${width} cancelled confirm`);
      await check(`${width} cancelled-confirm`);
    }
  } finally { await page.setViewportSize({ width: 1280, height: 900 }); }
  expect(!problems.length, problems.join('; '));
});

await scenario('34 No console errors in scenarios 12-33, H1-H8, R6, S1-S2, R8, R9-B/C and R10-B', async () => {
  const fresh = errors.slice(errorsBefore);
  expect(!fresh.length, fresh.join('; '));
});

for (const item of [...round9Cases, ...round10Cases, ...round11Cases, ...round12Cases, ...round13Cases]) await scenario(item.name, () => runRound9Case(browser, url, item));
await browser.close();
const failed = results.filter(r => !r).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);
