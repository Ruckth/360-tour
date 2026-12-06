import assert from 'node:assert/strict';
import {key, action, overlay, row, visible, idle, click, fill, read, state, go, clock, close,
  find, startPay, book, settle, hold, release, runRound9Case} from './round9-cases.mjs';
import {canFitParties, arrivalPlacement, guestTicketPhase} from './round11-oracles.mjs';

export const round11Cases = [];
const test = (n, title, run) => round11Cases.push({n, name: 'R11-A' + n + ' ' + title, run});
const soundbath = time => 'soundbath|0|' + time;
const checkin = ref => row(ref) + ' ' + action('checkin', ref);
const code = (p, ref) => p.getByRole('img', {name:'Check-in code for ' + ref});

async function setQueue(p, rule) {
  await go(p, 'settings');
  await click(p, action('set-svc', 'soundbath'));
  await click(p, '#s-queue-' + rule);
  await click(p, action('save-settings'));
  assert.equal((await state(p)).services.soundbath.policy.queue, rule);
}

async function addLaterSoundbath(p) {
  await go(p, 'settings');
  await click(p, action('set-svc', 'soundbath'));
  await click(p, action('add-time'));
  await p.locator('#s-time-1').fill('19:30');
  await p.locator('#s-time-1').dispatchEvent('change');
  await click(p, action('save-settings'));
}

async function soundbathPass(p, guests) {
  await go(p, 'shop');
  await click(p, action('book', 'soundbath'));
  await click(p, action('type', 'dated'));
  await click(p, action('day', 0));
  for (let n = 1; n < guests; n++) await click(p, action('guests', 1));
  await click(p, action('to-details'));
  await startPay(p, 'Card');
  await click(p, overlay('card-pay'));
  return read(p, '#confirm-ref');
}

async function planLimit(p, time, limit) {
  await click(p, action('pos-session', soundbath(time)));
  await click(p, action('plan-edit'));
  await fill(p, '#plan-limit', limit);
  await click(p, action('plan-save'));
}

async function queueSeedPass(p) {
  await clock(p, 990);
  await find(p, 'AC-112');
  await click(p, checkin('AC-112'));
  await click(p, overlay('pos-checkin-unpaid'));
  assert.equal((await state(p)).bookings['AC-112'].status, 'queued');
}

async function pendingSave(p) {
  await visible(p, action('save-settings')).click();
  await p.waitForFunction(async k => (await navigator.locks.query()).pending.some(lock => lock.name === k), key);
}

test(1, 'POS and Settings pack whole paid parties and Keep checks the remaining seats', async ({page}) => {
  const p = await page('shop');
  await addLaterSoundbath(p);
  await setQueue(p, 'off');
  await soundbathPass(p, 2);
  const third = await soundbathPass(p, 2);
  await go(p, 'pos');
  await planLimit(p, '17:30', 3);

  // Six seats in all, but three parties of two cannot fit into two sessions of three.
  await planLimit(p, '19:30', 3);
  assert.match(await read(p, '.plan-panel [role="alert"]'), new RegExp(third + ' needs 2 seats'));
  assert.equal((await state(p)).sessions[soundbath('19:30')].limit, null);

  await go(p, 'settings');
  await click(p, action('set-svc', 'soundbath'));
  await fill(p, '#s-max', 3);
  await fill(p, '#s-capacity', 3);
  await click(p, action('save-settings'));
  assert.match(await read(p, '#e-s-capacity'), new RegExp(third + ' needs 2 seats'));
  assert.equal((await state(p)).services.soundbath.capacity, 10);
  await click(p, action('discard-settings'));

  await setQueue(p, 'arrival');
  await go(p, 'pos');
  await planLimit(p, '19:30', 4);
  await queueSeedPass(p);
  await setQueue(p, 'off');
  await go(p, 'pos');
  await clock(p, 1110);
  await click(p, '#chase-btn');
  const keep = '[data-closed="AC-112"] ' + action('q-keep');
  assert.equal(await read(p, keep), 'Keep as an open pass');
  await click(p, keep);
  const b = (await state(p)).bookings['AC-112'];
  assert.deepEqual([b.type,b.day,b.sessionId,b.status], ['open',null,null,'booked']);
});

test(2, 'No queue preserves Q1 priority for both passes and walk-ins', async ({page}) => {
  const p = await page('pos');
  await planLimit(p, '17:30', 2);
  await queueSeedPass(p);
  await setQueue(p, 'off');
  await go(p, 'pos');
  await find(p, 'AC-103');
  assert.match(await read(p, row('AC-103') + ' .block'), /Call the waiting queue first/);
  assert.equal(await p.locator(checkin('AC-103')).count(), 0);

  await click(p, action('walkin'));
  await click(p, overlay('wi-svc', 'soundbath'));
  await click(p, overlay('wi-session', soundbath('17:30')));
  assert.match(await read(p, '#wi-outcome'), /Call the waiting queue first/);
  assert.equal(await visible(p, overlay('wi-collect')).isDisabled(), true);
  await close(p);

  await click(p, action('pos-session', soundbath('17:30')));
  await click(p, action('call-next', soundbath('17:30')));
  await click(p, overlay('pos-checkin-unpaid'));
  const {bookings} = await state(p);
  assert.equal(bookings['AC-112'].status, 'checked-in');
  assert.equal(bookings['AC-103'].sessionId, null);
});

test(3, 'guest code and confirmation follow cross-tab cancellation and no-show', async ({page}, seed) => {
  const account = await page('account/booking/AC-102'), desk = await page('pos');
  await click(account, action('code-open', 'AC-102'));
  assert.equal(await code(account, 'AC-102').count(), 1);
  await settle(desk, 'AC-102', 'refund');
  assert.match(await read(account, '#ov-title'), /Booking cancelled/);
  assert.match(await read(account, '[data-code-booking]'), /PromptPay/);
  assert.equal(await code(account, 'AC-102').count(), 0);
  await close(account);
  assert.equal(await account.locator(action('code-open')).count(), 0);

  const shop = await page('shop');
  const ref = await book(shop, 'movement', 0, '10:00', {method:'Card'});
  await account.goto(new URL('#account/booking/'+ref, account.url()).href);
  await click(account, action('code-open', ref));
  await clock(desk, 630);
  await find(desk, ref);
  await click(desk, row(ref) + ' ' + action('noshow', ref));
  const preset = ['refund', 'voucher', 'keep'][seed % 3];
  await click(desk, overlay('settle-preset', preset));
  await click(desk, overlay('settle-confirm'));
  const outcome = {refund:/Card refund started/,voucher:/voucher .* is in your Wallet/,keep:/The resort kept/}[preset];
  assert.match(await read(shop, '.confirm h1'), /Missed/);
  assert.match(await read(shop, '#confirm-no-show'), outcome);
  await account.locator('#ov-title').filter({hasText:'Missed'}).waitFor();
  assert.match(await read(account, '[data-code-booking]'), outcome);
  for (const p of [account, shop]) assert.equal(await code(p, ref).count(), 0);
});

test(4, 'Settings saves the captured service and retains edits made while waiting', async ({page}) => {
  const owner = await page('settings'), locker = await page('settings');
  await fill(owner, '#s-price', 1000);
  await hold(locker);
  try {
    await pendingSave(owner);
    await fill(owner, '#s-price', 1500);
    await visible(owner, action('set-svc', 'soundbath')).click();
  } finally {
    await release(locker);
  }
  await idle(owner);
  assert.equal((await state(owner)).services.movement.price, 1000);
  assert.equal((await state(owner)).services.soundbath.price, 1100);
  await click(owner, action('set-svc', 'movement'));
  assert.equal(await owner.locator('#s-price').inputValue(), '1500');
  await click(owner, action('save-settings'));
  assert.equal((await state(owner)).services.movement.price, 1500);

  // Order the other tab's write ahead of the save under test.
  await hold(locker);
  try {
    await fill(locker, '#s-price', 1600);
    await pendingSave(locker);
    await fill(owner, '#s-price', 1700);
    await pendingSave(owner);
  } finally {
    await release(locker);
  }
  await Promise.all([idle(locker), idle(owner)]);
  assert.equal((await state(owner)).services.movement.price, 1600);
  assert.equal(await owner.locator('#s-price').inputValue(), '1700');
  assert.match(await read(owner, '.save-review'), /Another tab saved Morning movement.*Both tabs changed Price\./);
});

test(5, 'keyboard and pointer row menus clear the tab notice in place', async ({page}) => {
  const desk = await page('pos'), peer = await page('pos');
  await find(desk, 'AC-102');
  const summary = visible(desk, row('AC-102') + ' summary');
  for (const [time, activate] of [[585, () => summary.press('Enter')], [630, () => summary.click()]]) {
    await clock(peer, time);
    await visible(desk, '.db-update').waitFor();
    assert.equal(await desk.locator('#live').textContent(), 'Updated in another tab.');
    const element = await summary.elementHandle();
    await activate();
    assert.equal(await desk.locator('.db-update').count(), 0);
    assert.equal(await desk.locator('#live').textContent(), '');
    assert.equal(await element.evaluate(el => el.isConnected && el.parentElement.open && el === document.activeElement), true);
  }
});

test(6, 'fuzz oracles distinguish split parties, old queues and terminal tickets', async () => {
  assert.equal(canFitParties([2,2,2], [3,3], 'off'), false);
  assert.equal(canFitParties([2,2,2], [3,3], 'full'), true);
  assert.equal(canFitParties([2,2,2], [2,4], 'off'), true);
  assert.equal(canFitParties([6,5,3,2,2,2], [10,10], 'off'), true);
  assert.equal(canFitParties([1], [0], 'off'), false);
  assert.equal(arrivalPlacement('off', 2, 2, 1, 1), 'priority');
  assert.equal(arrivalPlacement('off', 2, 2, 0, 1), 'seat');
  assert.equal(arrivalPlacement('full', 2, 2, 1, 1), 'queue');
  assert.equal(guestTicketPhase('booked', 600, 660, Infinity), 'booked');
  assert.equal(guestTicketPhase('booked', 660, 660, Infinity), 'missed');
  assert.equal(guestTicketPhase('booked', 660, Infinity, 660), 'expired');
  assert.equal(guestTicketPhase('no-show', 610, 660, Infinity), 'no-show');
  assert.equal(guestTicketPhase('cancelled', 610, 660, Infinity), 'cancelled');
});

export async function runRound11Fuzz(browser, url, seed, width) {
  const cases = width === 390 ? round11Cases.filter(c => [3,6].includes(c.n)) : round11Cases;
  for (const item of cases) {
    try { await runRound9Case(browser, url, item, seed, width); }
    catch (error) { throw new Error(item.name + ': ' + error.message, {cause:error}); }
  }
  return cases.map(c => c.n);
}
