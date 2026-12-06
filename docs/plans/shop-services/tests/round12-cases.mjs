import assert from 'node:assert/strict';
import {key, action, overlay, row, visible, idle, click, fill, read, state, clock, close,
  find, book, chooseSlot, settle, hold, release, runRound9Case} from './round9-cases.mjs';

export const round12Cases = [];
const test = (n, title, run) => round12Cases.push({n, name: 'R12-' + n + ' ' + title, run});
const dialog = '#overlay [role="dialog"]';
const missed = 'The resort marked this booking as missed.';
const matches = (ref, name) => row(ref) + ' ' + action(name, ref);
const ticket = phase => '#confirm-' + phase;
const collectConfirm = overlay('pos-collect') + ':not([data-value])';
const input = (p, sel) => p.locator(sel).inputValue();
const options = (p, sel) => p.locator(sel + ' option').evaluateAll(els => els.map(el => el.value));
const chaseCount = async p => Number((await read(p, '#chase-btn')).match(/\d+$/)[0]);
const fixture = (p, body) => p.evaluate(body => write(() => new Function(body)()), body);

async function ask(p, ref, kind, message) {
  const value = kind + ':' + ref;
  await click(p, action('ask-open', value));
  if (message) await fill(p, '#ask-msg', message);
  await click(p, overlay('ask-send', value));
}
async function collectSheet(p, ref) {
  await find(p, ref);
  if (!await p.locator(matches(ref, 'collect')).first().isVisible()) await click(p, row(ref) + ' summary');
  await click(p, matches(ref, 'collect'));
}
async function noShowSheet(p, ref) {
  await find(p, ref);
  await click(p, matches(ref, 'noshow'));
}
async function openPass(p) {
  await click(p, action('book', 'soundbath'));
  await click(p, action('type', 'open'));
  await click(p, action('to-details'));
  await click(p, action('method', 'Card'));
  await click(p, action('checkout'));
  await click(p, overlay('card-pay'));
  return read(p, '#confirm-ref');
}
async function lockQueue(p, count) {
  await p.waitForFunction(async ({key, count}) =>
    (await navigator.locks.query()).pending.filter(lock => lock.name === key).length >= count, {key, count});
}

test('M1', 'Settings rebases stale fields and saves on the second click', async ({page}) => {
  const a = await page('settings'), b = await page('settings');
  await fill(a, '#s-price', 1000);
  await a.locator('#s-late').selectOption('refund');
  await fill(b, '#s-price', 1100);
  await fill(b, '#s-description', 'Fresh description from the other tab.');
  await click(b, action('set-free', 48));
  await click(b, action('save-settings'));

  await click(a, action('save-settings'));
  assert.equal((await state(a)).services.movement.price, 1100);
  assert.equal(await input(a, '#s-price'), '1000');
  assert.equal(await input(a, '#s-description'), 'Fresh description from the other tab.');
  assert.equal(await input(a, '#s-late'), 'refund');
  assert.equal(await a.locator(action('set-free', 48)).getAttribute('aria-pressed'), 'true');
  assert.equal(await read(a, '.save-review'),
    'Another tab saved Morning movement. Your unsaved changes are kept on top. Check them and save again. Both tabs changed Price.');
  assert.equal(await a.locator('.toast').count(), 0);
  await click(a, action('save-settings'));
  const saved = (await state(a)).services.movement;
  assert.deepEqual([saved.price, saved.description, saved.policy.cancel],
    [1000, 'Fresh description from the other tab.', {freeHours:48, late:'refund'}]);
  assert.equal(await a.locator('.save-review').count(), 0);
});

test('M2', 'extended passes show request-only and past-tense policy', async ({page}) => {
  const shop = await page('shop'), desk = await page('pos');
  const ref = await openPass(shop);
  await fixture(desk, `for(const ref of ['AC-103','${ref}'])S.bookings[ref].validUntil=-1`);
  for (const id of ['AC-103', ref]) {
    await find(desk, id);
    await click(desk, matches(id, 'pass-extend'));
    await click(desk, overlay('extend-confirm'));
  }
  const live = /Extended by the resort until Mon 4 Jan 2027\. To cancel, ask the resort/;
  const past = /Extended by the resort until Mon 4 Jan 2027\. Cancellations went through the resort, which decided any refund or voucher case by case\./;
  const account = await page('account/booking/' + ref), completed = await page('account/booking/AC-103');
  assert.match(await read(shop, '.confirm .help'), live);
  assert.match(await read(account, '#policy-text'), live);
  assert.equal(await account.locator(action('cancel-open')).count(), 0);
  await settle(desk, ref, 'suggested');
  assert.match(await read(account, '#staff-notice'), /The resort kept/);
  assert.match(await read(account, '#policy-text'), past);
  await clock(desk, 990);
  await find(desk, 'AC-103');
  await click(desk, matches('AC-103', 'checkin'));
  await click(desk, action('clear-search'));
  await click(desk, action('pos-session', 'soundbath|0|17:30'));
  await click(desk, action('call-next', 'soundbath|0|17:30'));
  await clock(desk, 1110);
  assert.match(await read(completed, '.bd-head .apill'), /Completed/);
  assert.match(await read(completed, '#policy-text'), past);
  for (const p of [account, completed]) assert.doesNotMatch(await read(p, '#policy-text'), /full refund/i);
});

test('m1', 'POS search and guest matching normalize Thai phone numbers', async ({page}) => {
  const desk = await page('pos');
  for (const phone of ['081 234-5678', '0812345678', '+66 81 234 5678']) {
    await find(desk, phone);
    assert.deepEqual(await desk.locator('.results [data-row]').evaluateAll(els => els.map(el => el.dataset.row).sort()),
      ['AC-101', 'AC-102', 'AC-103']);
  }
  await click(desk, action('walkin'));
  for (const phone of ['081 234', '+66 81-234']) {
    await fill(desk, '#wi-phone', phone);
    assert.match(await read(desk, overlay('wi-customer', 'c1')), /Maya Chen/);
  }
  await fill(desk, '#wi-phone', '081-234-5678');
  assert.match(await read(desk, '.picked-match'), /Using Maya Chen’s record/);
});

test('m2', 'To chase counts a missed booking with an open request once', async ({page}) => {
  const shop = await page('shop');
  const ref = await book(shop, 'movement', 0, '10:00', {method:'Card'});
  const guest = await page('account/booking/' + ref), desk = await page('pos');
  await ask(guest, ref, 'cancel', 'I cannot make it.');
  await clock(desk, 720);
  assert.equal(await chaseCount(desk), 5);
  await click(desk, '#chase-btn');
  const item = '#overlay [data-chase="' + ref + '"]';
  assert.equal(await desk.locator(item).count(), 1);
  assert.match(await read(desk, item), /Missed · asked to cancel · Paid ฿300 · Due ฿510.*I cannot make it\./);
  assert.match(await read(desk, item + ' ' + action('staff-cancel', ref)), /Settle/);
  await click(desk, item + ' ' + action('staff-cancel', ref));
  await click(desk, overlay('settle-preset', 'keep'));
  await click(desk, overlay('settle-confirm'));
  await close(desk);
  assert.equal(await desk.locator(item).count(), 0);
  assert.equal((await state(desk)).bookings[ref].requests.cancel.state, 'done');
});

test('m3', 'cross-tab no-show closes both payment sheets with the real reason', async ({page}) => {
  const shop = await page('shop');
  const ref = await book(shop, 'movement', 0, '10:00', {method:'Card'});
  const guest = await page('account/booking/' + ref), till = await page('pos'), desk = await page('pos');
  await click(guest, action('paybal-open', ref));
  await collectSheet(till, ref);
  await click(till, overlay('tender'));
  await clock(desk, 630);
  await noShowSheet(desk, ref);
  await click(desk, overlay('settle-preset', 'keep'));
  const locker = await page('pos');
  const before = await state(till);
  await hold(locker);
  try {
    await visible(desk, overlay('settle-confirm')).click();
    await lockQueue(locker, 1);
    await visible(till, collectConfirm).click();
    await visible(guest, overlay('pp-confirm')).click();
    await lockQueue(locker, 3);
  } finally {
    await release(locker);
  }
  await Promise.all([idle(desk), idle(till), idle(guest)]);
  assert.equal(await read(till, '.toast p'), 'This booking was marked as a no-show. No balance was collected.');
  assert.equal(await read(guest, '.toast p'), missed);
  for (const p of [till, guest]) assert.equal(await p.locator(dialog).count(), 0);
  const after = await state(till);
  assert.equal(after.bookings[ref].status, 'no-show');
  assert.deepEqual(after.bookings[ref].payments, before.bookings[ref].payments);
});

test('m4', 'walk-in settlement locks to a full refund in the sheet and at commit', async ({page}) => {
  const desk = await page('pos');
  const sid = 'soundbath|0|17:30';
  await clock(desk, 990);
  await click(desk, action('pos-session', sid));
  await click(desk, action('walkin'));
  await fill(desk, '#wi-name', 'Walk-in Guest');
  await click(desk, overlay('pos-method', 'Card'));
  await click(desk, overlay('wi-collect'));
  await close(desk);
  const ref = 'AC-115';
  await click(desk, '[data-q="' + ref + '"] ' + action('q-remove', ref));
  assert.match(await read(desk, '#settle-why'), /Walk-in sales are refunded in full/);
  for (const selector of [overlay('settle-preset', 'keep'), overlay('settle-preset', 'voucher'), '#settle-refund', '#settle-voucher']) {
    assert.equal(await desk.locator(selector).isDisabled(), true, selector);
  }
  assert.equal(await desk.locator(overlay('settle-preset', 'refund')).getAttribute('aria-pressed'), 'true');
  const before = await state(desk);
  await desk.evaluate(() => {
    ui.overlay.refund = '0';
    ui.overlay.voucher = '1100';
    document.querySelector('[data-action="settle-confirm"]').click();
    return writes;
  });
  assert.deepEqual(await state(desk), before);
  await click(desk, overlay('settle-preset', 'refund'));
  await click(desk, overlay('settle-confirm'));
  const b = (await state(desk)).bookings[ref];
  assert.deepEqual([b.source, b.status, b.settle.refund, b.settle.voucher, b.settle.kept],
    ['walk-in', 'cancelled', 1100, 0, 0]);
});

test('m5', 'a move that answers a request replaces the earlier move notice', async ({page}) => {
  const desk = await page('pos'), guest = await page('account/booking/AC-102'), ref = 'AC-102';
  await find(desk, ref);
  await click(desk, row(ref) + ' summary');
  await click(desk, matches(ref, 'staff-move'));
  await click(desk, overlay('resched-day', 2));
  await click(desk, overlay('resched-slot', 'movement|2|08:00'));
  await click(desk, overlay('resched-confirm', ref));
  assert.match(await read(guest, '#staff-notice'), /On Sat 5 Dec 09:00 the resort moved this booking to Mon 7 Dec, 08:00–09:00\./);
  await clock(desk, 630);
  await ask(guest, ref, 'change', 'Can I come on Sunday?');
  await click(desk, '#chase-btn');
  await click(desk, overlay('staff-change', ref));
  await click(desk, overlay('resched-day', 1));
  await click(desk, overlay('resched-slot', 'movement|1|10:00'));
  await click(desk, overlay('resched-confirm', ref));
  assert.equal(await read(guest, '[data-request="change"]'),
    'On Sat 5 Dec 10:30 the resort moved this booking to Sun 6 Dec, 10:00–11:00.');
  assert.equal(await guest.locator('#staff-notice').count(), 0);
});

test('m6', 'Ask to change offers only days and times with future sessions', async ({page}) => {
  const guest = await page('account/booking/AC-102');
  await clock(guest, 630);
  await click(guest, action('ask-open', 'change:AC-102'));
  assert.deepEqual(await options(guest, '#ask-day'), ['', '1', '2']);
  await guest.locator('#ask-day').selectOption('1');
  assert.deepEqual(await options(guest, '#ask-time'), ['', '08:00', '10:00']);
  await close(guest);

  const shop = await page('shop');
  const ref = await book(shop, 'massage', 0, '13:00', {method:'Card'});
  const today = await page('account/booking/' + ref);
  await click(today, action('ask-open', 'change:' + ref));
  await today.locator('#ask-day').selectOption('0');
  assert.deepEqual(await options(today, '#ask-time'), ['', '13:00', '15:00']);
  await today.locator('#ask-time').selectOption('13:00');
  await click(today, overlay('ask-send'));
  assert.deepEqual((await state(today)).bookings[ref].requests.change.time, '13:00');
});

test('m7', 'Settings capacity errors leave Duration and Price aligned', async ({page}) => {
  const owner = await page('settings');
  await fill(owner, '#s-capacity', 1);
  assert.match(await read(owner, '#e-s-capacity'), /Capacity can’t go below/);
  for (const width of [820, 1280]) {
    await owner.setViewportSize({width, height:900});
    const tops = await owner.locator('.grid3 > .field').evaluateAll(els => els.map(el => el.getBoundingClientRect().top));
    assert.equal(new Set(tops).size, 1, 'field tops at ' + width);
  }
});

test('m8', 'Shop uses positive and queue marks and keeps active payment lines', async ({page}) => {
  const shop = await page('shop'), desk = await page('pos');
  const ref = await book(shop, 'movement', 0, '10:00', {method:'Card'});
  await find(desk, ref);
  await click(desk, matches(ref, 'checkin'));
  await click(desk, overlay('pos-checkin-unpaid'));
  await shop.locator(ticket('checked-in')).waitFor();
  assert.equal(await read(shop, '.ok-mark'), '✓');
  assert.match(await read(shop, '#confirm-online'), /฿300 · Card/);
  assert.match(await read(shop, '#confirm-balance'), /฿510/);
  await clock(desk, 720);
  await shop.locator(ticket('completed')).waitFor();
  assert.equal(await read(shop, '.ok-mark'), '✓');

  const queue = await page('shop');
  const pass = await openPass(queue);
  await clock(desk, 990);
  await find(desk, pass);
  await click(desk, matches(pass, 'checkin'));
  await queue.locator(ticket('queued')).waitFor();
  assert.equal(await queue.locator('.ok-mark.waiting svg').count(), 1);
  assert.match(await read(queue, '#confirm-online'), /฿990 · Card/);
  assert.match(await read(queue, '#confirm-balance'), /฿0/);
});

test('m9', 'guests see Missed while the desk retains No-show', async ({page}) => {
  const shop = await page('shop');
  const ref = await book(shop, 'movement', 0, '10:00', {method:'Card'});
  const guest = await page('account/booking/' + ref), desk = await page('pos');
  await click(guest, action('code-open', ref));
  await clock(desk, 630);
  await noShowSheet(desk, ref);
  assert.equal(await read(desk, '#ov-title'), 'Mark no-show');
  await click(desk, overlay('settle-preset', 'keep'));
  await click(desk, overlay('settle-confirm'));
  assert.equal(await read(desk, '#ov-title'), 'No-show recorded');
  assert.equal(await read(shop, '.confirm h1'), 'Missed');
  assert.equal(await shop.locator('.ok-mark.cancel svg').count(), 1);
  assert.ok((await read(shop, ticket('no-show'))).startsWith(missed));
  assert.equal(await read(guest, '#ov-title'), 'Missed');
  assert.ok((await read(guest, '[data-code-booking]')).startsWith(missed));
  await close(guest);
  assert.equal(await read(guest, '.bd-head .apill'), 'Missed');
  assert.ok((await read(guest, '#staff-notice')).startsWith(missed));
});

test('m10', 'self-cancel shows one cancellation sentence in the Shop and code sheet', async ({page}) => {
  const shop = await page('shop');
  const ref = await book(shop, 'movement', 2, '10:00', {method:'Card'});
  const code = await page('account/booking/' + ref), guest = await page('account/booking/' + ref);
  await click(code, action('code-open', ref));
  await click(guest, action('cancel-open', ref));
  await click(guest, overlay('cancel-confirm', ref));
  for (const [p, title, body] of [[shop, '.confirm h1', ticket('cancelled')], [code, '#ov-title', '[data-code-booking]']]) {
    assert.equal(await read(p, title), 'Your booking is cancelled.');
    const detail = await read(p, body);
    assert.doesNotMatch(detail, /booking (?:is )?cancelled\./i);
    assert.match(detail, /Card refund started/);
  }
  assert.match(await read(guest, '.status-line'), /^Your booking is cancelled\./);
});

test('m11', 'Pending refund pill stays content-width', async ({page}) => {
  const guest = await page('account/booking/AC-102');
  await click(guest, action('cancel-open', 'AC-102'));
  await click(guest, overlay('cancel-confirm'));
  for (const width of [390, 820, 1280]) {
    await guest.setViewportSize({width, height:900});
    const [pill, cell, aligned] = await guest.locator('[data-pending] .apill').evaluate(el =>
      [el.offsetWidth, el.parentElement.offsetWidth, getComputedStyle(el).justifySelf]);
    assert.ok(pill < cell, 'pill fills the receipt cell at ' + width);
    assert.equal(aligned, 'start');
  }
});

test('m12', 'guest counts, masked voucher splits, move copy and ended-session settlement', async ({page}) => {
  const shop = await page('shop'), desk = await page('pos');
  await fixture(desk, "S.services.movement.capacity=1;issueVoucher('c1',400,'fixture')");
  assert.match(await read(shop, '[data-card="movement"] .meta'), /Up to 1 guest ·/);
  await click(shop, action('book', 'movement'));
  assert.equal(await read(shop, '.hero .facts span'), 'Up to 1 guest');
  await chooseSlot(shop, 'massage', 2, '13:00');
  await click(shop, '#f-voucher');
  await click(shop, action('checkout'));
  const ref = await read(shop, '#confirm-ref'), guest = await page('account/booking/' + ref);
  await click(guest, action('cancel-open', ref));
  const split = await read(guest, '#refund-split');
  assert.match(split, /To Voucher V-••01 · Online/);
  assert.match(split, /To Voucher V-••02 · Online/);
  assert.doesNotMatch(split, /V-000[12]/);
  await click(guest, overlay('cancel-confirm'));
  assert.match(await read(guest, '.status-line'), /฿1,080 back on your vouchers\./);

  await clock(desk, 720);
  await noShowSheet(desk, 'AC-110');
  await click(desk, overlay('settle-confirm'));
  assert.match(await read(desk, dialog), /Takings and To chase are updated\./);
  for (const sel of [dialog, '.toast']) assert.doesNotMatch(await read(desk, sel), /seat.*(?:released|freed)|guest’s account/);
  await close(desk);
  await noShowSheet(desk, 'AC-109');
  assert.doesNotMatch(await read(desk, '.toast'), /seat.*(?:released|freed)/);

  // Use a fresh future slot for the date-first move copy.
  await fixture(desk, 'S.services.movement.capacity=8');
  await clock(desk, 540);
  const moved = await page('account/booking/AC-102');
  await find(desk, 'AC-102');
  await click(desk, row('AC-102') + ' summary');
  await click(desk, matches('AC-102', 'staff-move'));
  await click(desk, overlay('resched-day', 2));
  await click(desk, overlay('resched-slot', 'movement|2|08:00'));
  await click(desk, overlay('resched-confirm'));
  assert.match(await read(moved, '#staff-notice'), /^On Sat 5 Dec 09:00 the resort moved this booking to Mon 7 Dec, 08:00–09:00\./);
});

export function runRound12NoShowFuzz(browser, url, seed, width) {
  return runRound9Case(browser, url, round12Cases.find(c => c.n === 'm3'), seed, width);
}
