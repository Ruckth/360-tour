import assert from 'node:assert/strict';
import {key, action, overlay, row, visible, idle, click, fill, read, state, go, clock, close,
  find, collect, accountBooking, chooseSlot, startPay, book, startSettle, settle, deskPayment,
  hold, release, runRound9Case} from './round9-cases.mjs';

export const round10Cases = [];
const test = (n, title, run) => round10Cases.push({n, name: 'R10-A' + n + ' ' + title, run});
const changed = /This changed\. Check the details and confirm again\./;
const rawClick = (p, s) => visible(p, s).click();
const select = async (p, s, value) => { await visible(p, s).selectOption(String(value)); await idle(p); };
const dialog = '#overlay .ov-panel';
const findAction = (ref, name) => row(ref) + ' ' + action(name, ref);

async function editSaved(p, edit) {
  // The fixtures reproduce ageing and invalid plans from old v3 saves.
  const saved = await state(p);
  edit(saved);
  await p.evaluate(({key, saved}) => localStorage.setItem(key, JSON.stringify(saved)), {key, saved});
  await p.reload();
  await idle(p);
}

async function pendingConfirmation(p, locker, button, edit, notice = '#booking-changed') {
  const before = await state(p);
  await hold(locker);
  try {
    await rawClick(p, button);
    await p.waitForFunction(async k => (await navigator.locks.query()).pending.some(lock => lock.name === k), key);
    await edit();
  } finally {
    await release(locker);
  }
  await idle(p);
  assert.match(await read(p, notice), changed);
  assert.deepEqual(await state(p), before, 'the stale click must leave storage unchanged');
}

async function reserve(p, day) {
  await click(p, action('book', 'movement'));
  await click(p, action('type', 'dated'));
  await click(p, action('day', day));
  await click(p, action('to-details'));
}

async function deskOpen(p, bookRef) {
  await find(p, bookRef);
  const badge = p.locator(row(bookRef) + ' ' + action('collect'));
  if (await badge.count() && !(await badge.first().isVisible())) await click(p, row(bookRef) + ' summary');
  await collect(p, bookRef);
}

async function bookAhead(p, svc = 'movement', day = 2, time = '10:00') {
  await click(p, action('walkin'));
  await click(p, overlay('wi-svc', svc));
  await click(p, overlay('wi-day', day));
  await click(p, overlay('wi-session', [svc, day, time].join('|')));
}

async function queuePass(p) {
  await clock(p, 990);
  await find(p, 'AC-112');
  await click(p, findAction('AC-112', 'checkin'));
  await click(p, overlay('pos-checkin-unpaid'));
}

test(1, 'held-lock Shop reserve and POS collection refuse changed fields, then accept a new confirmation', async ({page}, seed) => {
  const p = await page('shop'), locker = await page('pos');
  const day = seed % 2 ? 2 : 1, next = day === 2 ? 1 : 2;
  await reserve(p, day);
  await pendingConfirmation(p, locker, action('checkout'), async () => {
    await rawClick(p, action('back-visit'));
    await rawClick(p, action('day', next));
    await rawClick(p, action('to-details'));
  }, '.book-form [role="alert"]');
  await click(p, action('checkout'));
  const ref = await read(p, '#confirm-ref');
  assert.equal((await state(p)).bookings[ref].day, next);
  await go(p, 'pos');
  await deskOpen(p, 'AC-102');
  await click(p, overlay('tender', '1000'));
  await pendingConfirmation(p, locker, overlay('pos-collect'), () => rawClick(p, overlay('pos-method', 'Card')));
  await click(p, overlay('pos-collect'));
  assert.deepEqual((await state(p)).bookings['AC-102'].payments.map(x => [x.method, x.amount]), [['PromptPay',300],['Card',600]]);
  await close(p);

  await bookAhead(p);
  await fill(p, '#wi-phone', '081 234 5678');
  await click(p, overlay('pos-method', 'Card'));
  assert.equal(await read(p, '#wi-total'), '฿810');
  await go(locker, 'settings');
  const repaintLock = await page('settings');
  await hold(locker);
  let nextLock;
  try {
    await locker.selectOption('#demo-plan', '0');
    await locker.waitForFunction(async k => (await navigator.locks.query()).pending.filter(lock => lock.name === k).length === 1, key);
    nextLock = hold(repaintLock);
    await locker.waitForFunction(async k => (await navigator.locks.query()).pending.filter(lock => lock.name === k).length === 2, key);
    await rawClick(p, overlay('wi-collect'));
    await locker.waitForFunction(async k => (await navigator.locks.query()).pending.filter(lock => lock.name === k).length === 3, key);
    await release(locker);
    await nextLock;
    await p.waitForFunction(() => document.querySelector('#wi-total')?.textContent === '฿900');
  } finally {
    await release(locker);
    if (nextLock) { await nextLock; await release(repaintLock); }
  }
  await idle(p);
  assert.match(await read(p, '#booking-changed'), changed);
  assert.equal((await state(p)).seq.ref, 116);
});

test(2, 'phone normalization adopts a member before quoting and allows correction', async ({page}, seed) => {
  const p = await page('pos');
  await bookAhead(p);
  await fill(p, '#wi-name', 'Maya Chen');
  const phone = seed % 2 ? '081 234 5678' : '+66 81 234 5678';
  await fill(p, '#wi-phone', phone);
  assert.match(await read(p, dialog), /Using Maya Chen’s record/);
  assert.match(await read(p, '.ln:has(#wi-member)'), /Member discount 10%.*฿90/);
  assert.equal(await read(p, '#wi-total'), '฿810');
  assert.equal(await read(p, overlay('wi-clear-customer')), 'Not this guest');
  await click(p, overlay('wi-clear-customer'));
  assert.equal(await p.locator('#wi-phone').inputValue(), '');
  assert.equal(await p.locator('#wi-member').count(), 0);
  await fill(p, '#wi-phone', phone);
  await click(p, '#wi-use-voucher');
  await click(p, overlay('wi-collect'));
  const saved = await state(p), b = saved.bookings['AC-115'];
  assert.equal(b.customerId, 'c1');
  assert.equal(b.total, 810);
  assert.deepEqual(b.discount, {pct:10, amount:90, plan:'Spa membership'});
  assert.deepEqual(b.payments.map(x => [x.method,x.amount,x.voucher]), [['Voucher',810,'V-0001']]);
  assert.equal(saved.seq.cust, 10);
});

test(3, 'closed queues cannot collect through buttons or under the lock', async ({page}) => {
  const p = await page('pos'), locker = await page('pos');
  await queuePass(p);
  await deskOpen(p, 'AC-112');
  await click(p, overlay('pos-method', 'Cash'));
  await click(p, overlay('tender', '1650'));
  await hold(locker);
  try {
    await locker.selectOption('#clock', '1140');
    await locker.waitForFunction(async k => (await navigator.locks.query()).pending.some(lock => lock.name === k), key);
    await rawClick(p, overlay('pos-collect'));
  } finally { await release(locker); }
  await idle(locker);
  await idle(p);
  assert.match(await read(p, '.toast'), changed);
  assert.equal((await state(p)).bookings['AC-112'].payments.length, 1);
  assert.equal(await p.locator(row('AC-112') + ' ' + action('collect')).count(), 0);
  await click(p, '#takings-btn');
  assert.match(await read(p, '#tk-closed-list'), /AC-112.*฿550/);
  assert.equal(await p.locator('#tk-due-list').getByText('AC-112').count(), 0);
});

test(4, 'plan changes protect paid dated passes and keeping an unseated party checks capacity', async ({page}) => {
  const p = await page('pos');
  await click(p, action('pos-session','soundbath|0|17:30'));
  await click(p, action('plan-edit'));
  await fill(p, '#plan-limit', 1);
  await click(p, action('plan-save'));
  assert.match(await read(p, '.plan-panel [role="alert"]'), /AC-112 needs 2 seats/);
  assert.equal((await state(p)).sessions['soundbath|0|17:30'].limit, null);
  await editSaved(p, saved => {
    saved.services.soundbath.capacity = 1;
    saved.services.soundbath.policy.maxGuests = 1;
    saved.sessions['soundbath|0|17:30'].limit = 2;
  });
  await click(p, action('pos-session','soundbath|0|17:30'));
  await click(p, action('plan-default'));
  assert.match(await read(p, '.toast'), /AC-112 needs 2 seats/);
  assert.equal((await state(p)).sessions['soundbath|0|17:30'].limit, 2);
  await editSaved(p, saved => {
    saved.services.soundbath.capacity = 10;
    saved.services.soundbath.policy.maxGuests = 4;
    saved.sessions['soundbath|0|17:30'].limit = null;
  });
  await go(p, 'settings');
  await click(p, action('set-svc', 'soundbath'));
  await click(p, action('add-time'));
  await p.locator('#s-time-1').fill('19:30');
  await p.locator('#s-time-1').dispatchEvent('change');
  await click(p, action('save-settings'));
  await go(p, 'pos');
  await click(p, action('pos-session','soundbath|0|19:30'));
  await click(p, action('plan-edit'));
  await fill(p, '#plan-limit', 1);
  await click(p, action('plan-save'));
  assert.equal((await state(p)).sessions['soundbath|0|19:30'].limit, 1);
  await queuePass(p);
  await clock(p, 1110);
  await click(p, '#chase-btn');
  const keep = '[data-closed="AC-112"] ' + action('q-keep');
  assert.equal(await read(p, keep), 'Keep as an open pass');
  await click(p, keep);
  const b = (await state(p)).bookings['AC-112'];
  assert.deepEqual([b.type,b.day,b.sessionId,b.status], ['open',null,null,'booked']);
  await close(p);
  assert.equal(await p.locator(findAction('AC-112','collect')).count(), 1);
});

test(5, 'room and staff conflicts block Shop and POS sales, even when introduced after a quote', async ({page}, seed) => {
  const p = await page('shop'), peer = await page('pos');
  await chooseSlot(p, 'massage', 0, '13:00');
  await startPay(p, 'Card');
  if (seed % 2) {
    await editSaved(peer, saved => { saved.services.massage.schedule.times.push('13:30'); });
  } else {
    await editSaved(peer, saved => {
      saved.services.massage.schedule.times.push('13:30');
      saved.sessions['massage|0|13:00'].plan = [['Garden studio',0,60],['Dao · Therapist',0,60]];
    });
  }
  const conflict = seed % 2 ? /Treatment room overlaps/ : /Dao · Therapist overlaps/;
  await click(p, overlay('card-pay'));
  assert.match(await read(p, '.book-form [role="alert"]'), changed);
  assert.equal((await state(p)).seq.ref, 115);
  assert.equal(await p.locator(action('slot','massage|0|13:30')).count(), 0);
  await click(peer, action('pos-session','massage|0|13:30'));
  assert.match(await read(peer, '#plan-warn'), conflict);
  await click(peer, action('walkin'));
  await click(peer, overlay('wi-session','massage|0|13:30'));
  assert.match(await read(peer, '#wi-outcome'), conflict);
  assert.equal(await peer.locator(overlay('wi-collect')).isDisabled(), true);
});

test(6, 'an unpaid extended pass only offers a cancellation request', async ({page}) => {
  const p = await page('pos');
  await editSaved(p, saved => { saved.bookings['AC-103'].payments = []; saved.bookings['AC-103'].validUntil = -1; });
  await find(p, 'AC-103');
  await click(p, findAction('AC-103', 'pass-extend'));
  await click(p, overlay('extend-confirm'));
  await accountBooking(p, 'AC-103');
  assert.equal(await p.locator(action('cancel-open','AC-103')).count(), 0);
  await click(p, action('ask-open','cancel:AC-103'));
  await click(p, overlay('ask-send'));
  const b = (await state(p)).bookings['AC-103'];
  assert.deepEqual([b.status,b.requests.cancel.state,b.payments.length], ['booked','open',0]);
});

test(7, 'extension answers only the expired-pass request', async ({page}) => {
  const p = await page('pos');
  await editSaved(p, saved => {
    const b = saved.bookings['AC-103']; b.validUntil = -1; b.extended = -1440;
    b.requests = {cancel:{kind:'cancel',id:'cancel',at:-1440,msg:'Please cancel',state:'open'},
      pass:{kind:'pass',id:'pass',at:500,msg:'Can I extend?',state:'open'}};
  });
  await click(p, '#chase-btn');
  await click(p, '[data-chase="AC-103"][data-request="pass"] ' + action('pass-extend'));
  await click(p, overlay('extend-confirm'));
  const b = (await state(p)).bookings['AC-103'];
  assert.equal(b.validUntil, 30);
  assert.equal(b.requests.pass.state, 'done');
  assert.equal(b.requests.cancel.state, 'open');
  assert.equal(await p.locator('[data-chase="AC-103"][data-request="cancel"]').count(), 1);
});

test(8, 'Settings and checkout reject deposits rounded to zero under member pricing', async ({page}) => {
  const p = await page('settings');
  await select(p, '#demo-plan', 20);
  await fill(p, '#s-price', 3);
  await select(p, '#s-depkind', 'percent');
  await fill(p, '#s-depval', 20);
  await click(p, action('save-settings'));
  assert.match(await read(p, '#e-s-deposit'), /discounted total of ฿2/);
  assert.equal((await state(p)).services.movement.price, 900);
  await select(p, '#demo-plan', 0);
  await click(p, action('save-settings'));
  assert.equal((await state(p)).services.movement.price, 3);
  await select(p, '#demo-plan', 20);
  assert.match(await read(p, '#demo-plan-msg'), /^Morning movement: .*discounted total of ฿2/);
  assert.equal((await state(p)).customers.c1.membership, undefined);
  await editSaved(p, saved => { saved.customers.c1.membership = {name:'Spa Gold', pct:20, until:'31 Mar 2027'}; });
  await chooseSlot(p,'movement',2,'10:00');
  await click(p, action('checkout'));
  assert.match(await read(p, '.book-form [role="alert"]'), /deposit is unavailable/i);
  assert.equal((await state(p)).seq.ref, 115);
});

test(9, 'stale confirmations and payment drawers show cancellation or payment status', async ({page}) => {
  const shop = await page('shop'), desk = await page('pos'), guest = await page('account');
  const ref = await book(shop, 'movement', 2, '10:00', {method:'Card'});
  await guest.goto(new URL('#account/booking/'+ref, guest.url()).href);
  await click(guest, action('paybal-open',ref));
  await deskOpen(desk, ref);
  const staff = await page('pos');
  await settle(staff, ref, 'refund');
  assert.match(await read(shop, '#confirm-cancelled'), /Card refund started/);
  assert.equal(await shop.getByRole('img', {name:'Check-in code for '+ref}).count(), 0);
  for (const p of [desk,guest]) {
    assert.match(await read(p, '.toast'), /booking was cancelled/i);
    assert.equal(await p.locator(dialog).count(), 0);
  }

  await deskOpen(desk, 'AC-102');
  await accountBooking(guest, 'AC-102');
  await click(guest, action('paybal-open','AC-102'));
  await click(guest, overlay('pp-confirm'));
  assert.match(await read(desk, '.toast'), /already been paid/);
  assert.equal(await desk.locator(dialog).count(), 0);

  await clock(staff, 540);
  await find(desk, 'AC-106');
  await click(desk, findAction('AC-106','checkin'));
  await deskOpen(staff, 'AC-106');
  await deskPayment(staff, 'Card');
  assert.equal(await read(desk, '#ov-title'), 'Paid · check in');
  assert.equal(await desk.locator(overlay('pos-collect')).count(), 0);
  await close(desk);

  const nextRef = await book(shop, 'movement', 2, '08:00', {method:'Card'});
  const otherGuest = await page('account/booking/'+nextRef);
  await click(otherGuest, action('paybal-open',nextRef));
  await deskOpen(desk, nextRef);
  await deskPayment(desk, 'Card');
  assert.match(await read(otherGuest, '.toast'), /already been paid/);
  assert.equal(await otherGuest.locator(dialog).count(), 0);
});

test(10, 'Takings lists paid and partially paid missed visits, and To chase offers settlement', async ({page}) => {
  const p = await page('pos');
  await clock(p, 720);
  await click(p, '#takings-btn');
  assert.match(await read(p, '#tk-missed-list'), /AC-105.*Paid ฿600 · Due ฿1,200/);
  assert.match(await read(p, '#tk-missed-list'), /AC-110.*Paid ฿1,200 · Due ฿0/);
  assert.equal(await p.locator('#tk-due-list').getByText('AC-110').count(), 0);
  await close(p);
  await click(p, '#chase-btn');
  await click(p, '[data-missed="AC-110"] ' + action('noshow'));
  await click(p, overlay('settle-preset','keep'));
  await click(p, overlay('settle-confirm'));
  const b = (await state(p)).bookings['AC-110'];
  assert.deepEqual([b.status,b.settle.kept], ['no-show',1200]);
});

test(11, 'seed bookings predate their receipts and validity counts from purchase', async ({page}) => {
  const p = await page('account/booking/AC-103'), saved = await state(p);
  for (const ref of ['AC-103','AC-104','AC-108']) {
    const b = saved.bookings[ref];
    assert.ok(b.payments.every(x => x.at >= b.createdAt), ref);
  }
  assert.equal(saved.bookings['AC-103'].validUntil, 86);
  assert.match(await read(p, '#policy-text'), /Mon 1 Mar 2027/);
});

test(12, 'held-lock confirmations reject edits across desk sales, balances, settlements, requests, extensions and moves', async ({page}, seed) => {
  const p = await page('pos'), locker = await page('pos');
  await bookAhead(p);
  await fill(p, '#wi-name', 'New guest');
  await click(p, overlay('pos-method','Card'));
  await pendingConfirmation(p, locker, overlay('wi-collect'), () => rawClick(p, overlay('wi-pay','later')));
  await close(p);

  await accountBooking(p, 'AC-102');
  await click(p, action('paybal-open','AC-102'));
  await pendingConfirmation(p, locker, overlay('pp-confirm'), () => rawClick(p, '#pay-use-voucher'));
  await close(p);

  await clock(p, 630);
  await click(p, action('ask-open','cancel:AC-102'));
  await fill(p, '#ask-msg', 'Original');
  await pendingConfirmation(p, locker, overlay('ask-send'), () => fill(p, '#ask-msg', 'Edited'));
  await click(p, overlay('ask-send'));
  assert.equal((await state(p)).bookings['AC-102'].requests.cancel.msg, 'Edited');
  await go(p, 'pos');

  await startSettle(p, 'AC-102', 'refund');
  await pendingConfirmation(p, locker, overlay('settle-confirm'), () => rawClick(p, overlay('settle-preset','keep')));
  await close(p);

  await find(p, 'AC-114');
  await click(p, findAction('AC-114', 'pass-extend'));
  await pendingConfirmation(p, locker, overlay('extend-confirm'), () => rawClick(p, overlay('extend-days', seed % 2 ? 60 : 90)));
  await close(p);

  await find(p, 'AC-113');
  await click(p, row('AC-113') + ' summary');
  await click(p, findAction('AC-113', 'staff-move'));
  await click(p, overlay('resched-day', 2));
  await pendingConfirmation(p, locker, overlay('resched-confirm'), () => rawClick(p, overlay('resched-slot','movement|2|10:00')));
  await click(p, overlay('resched-confirm'));
  const b = (await state(p)).bookings['AC-113'];
  assert.equal(b.sessionId, 'movement|2|10:00');
  assert.equal(b.freeUntil, 600);
});

export async function runRound10Fuzz(browser, url, seed, width) {
  const numbers = width === 390 ? [6, 9] : [1, 2, 3, 4, 5, 8, 9, 10, 12];
  for (const n of numbers) {
    const item = round10Cases.find(c => c.n === n);
    try { await runRound9Case(browser, url, item, seed, width); }
    catch (error) { throw new Error(item.name + ': ' + error.message, {cause:error}); }
  }
  return numbers;
}
