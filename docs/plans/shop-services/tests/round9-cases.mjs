import assert from 'node:assert/strict';
import path from 'node:path';

async function shot(page, name) {
  if (process.env.R9_SHOTS) await page.screenshot({path:path.join(process.env.R9_SHOTS, name+'.png')});
}

const key = 'auralis-shop-demo-v3';
const action = (name, value) => '[data-action=' + JSON.stringify(name) + ']' +
  (value == null ? '' : '[data-value=' + JSON.stringify(String(value)) + ']');
const overlay = (name, value) => '#overlay ' + action(name, value);
const row = ref => '.results [data-row=' + JSON.stringify(ref) + ']';
const visible = (p, s) => p.locator(s + ' >> visible=true').first();
const idle = p => p.evaluate(() => writes);
const click = async (p, s) => { await visible(p, s).click(); await idle(p); };
const fill = (p, s, value) => visible(p, s).fill(String(value));
const read = async (p, s) => (await visible(p, s).innerText()).replace(/\s+/g, ' ').trim();
const state = p => p.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
const go = (p, route) => click(p, '.db ' + action('go', route));
const clock = async (p, time) => { await p.selectOption('#clock', String(time)); await idle(p); };
const close = p => click(p, '#overlay .ov-head ' + action('close'));
const find = (p, q) => fill(p, '#pos-search', q);
const price = n => '฿' + n.toLocaleString('en-US');
const collect = (p, ref) => click(p, row(ref) + ' ' + action('collect'));
const accountBooking = async (p, ref) => {
  await go(p, 'account');
  await click(p, '.acct ' + action('acct-tab', 'bookings'));
  await click(p, '[data-booking=' + JSON.stringify(ref) + ']');
};
async function chooseSlot(p, service, day, time, guests = 1) {
  await go(p, 'shop');
  await go(p, 'shop');
  await click(p, action('book', service));
  await click(p, action('day', day));
  await click(p, action('slot', [service, day, time].join('|')));
  for (let i = 1; i < guests; i++) await click(p, action('guests', 1));
  await click(p, action('to-details'));
}
async function startPay(p, method) {
  if (await p.locator(action('method', method)).count()) await click(p, action('method', method));
  await click(p, action('checkout'));
}
async function book(p, service, day, time, {method = 'PromptPay', guests = 1, voucher = false} = {}) {
  await chooseSlot(p, service, day, time, guests);
  if (voucher) await click(p, '#f-voucher');
  await startPay(p, method);
  await click(p, overlay(method === 'Card' ? 'card-pay' : 'pp-confirm'));
  return read(p, '#confirm-ref');
}
async function startSettle(p, ref, preset) {
  await find(p, ref);
  await click(p, row(ref) + ' summary');
  await click(p, row(ref) + ' ' + action('staff-cancel'));
  if (preset) await click(p, overlay('settle-preset', preset));
}
async function settle(p, ref, preset) {
  await startSettle(p, ref, preset);
  await click(p, overlay('settle-confirm'));
  await close(p);
}
async function deskPayment(p, method = 'Cash') {
  await click(p, overlay('pos-method', method));
  if (method === 'Cash') await click(p, overlay('tender'));
  await click(p, overlay('pos-collect'));
}
async function phone(p, service, day, time, {later = false, guests = 1} = {}) {
  await click(p, action('walkin'));
  await click(p, overlay('wi-svc', service));
  await click(p, overlay('wi-day', day));
  for (let i = 1; i < guests; i++) await click(p, overlay('wi-guests', 1));
  await click(p, overlay('wi-session', [service, day, time].join('|')));
  await fill(p, '#wi-name', 'Maya Chen');
  await click(p, overlay('wi-customer', 'c1'));
  if (later) await click(p, overlay('wi-pay', 'later'));
}
async function storedFixture(p, variant) {
  await p.evaluate(({ key, variant }) => {
    const data = JSON.parse(localStorage.getItem(key));
    if (variant === 'legacy' || variant === 'empty') {
      if (variant === 'legacy') delete data.vouchers;
      else data.vouchers = {};
      delete data.seq.voucher;
      delete data.shop;
    } else if (variant === 'invalid-plan') {
      data.services.movement.capacity = 12;
      for (const row of data.services.movement.schedule.plan) {
        if (row[0] === 'Garden studio') [row[1], row[2]] = [0, 60];
      }
    } else if (variant === 'dated-override') {
      data.sessions['soundbath|0|17:30'].limit = 2;
    }
    localStorage.setItem(key, JSON.stringify(data));
  }, { key, variant });
  await p.reload();
  await idle(p);
}

const cases = [];
function test(n, title, run) { cases.push({ n, name: 'R9-A' + n + ' ' + title, run }); }

const hold = tab => tab.evaluate(k => new Promise(resolve => {
  void navigator.locks.request(k, () => new Promise(release => { window.releaseTestLock = release; resolve(); }));
}), key);
const release = tab => tab.evaluate(() => window.releaseTestLock());

test(1, 'online confirmation requires another click after the tender, card or quote changes', async ({page}, seed) => {
  const a = await page('shop');
  const b = await page('pos');
  const card = seed % 2 === 0, guests = card ? 2 : 1;
  await chooseSlot(a, 'movement', 2, '10:00', guests);
  await startPay(a, card ? 'Card' : 'PromptPay');
  if (!card) {
    await click(a, overlay('pay-tab', 'Card'));
    await fill(a, '#card-number', '123');
    await click(a, overlay('pay-tab', 'PromptPay'));
  }
  await hold(b);
  try {
    await visible(a, overlay(card ? 'card-pay' : 'pp-confirm')).click();
    if (card) await fill(a, '#card-number', '123');
    await visible(a, overlay('pay-tab', card ? 'PromptPay' : 'Card')).click();
  } finally {
    await release(b);
  }
  await idle(a);
  assert.match(await read(a, '#booking-changed'), /This changed\. Check the details and confirm again\./);
  assert.equal((await state(a)).seq.ref, 115);
  await click(a, overlay('pay-tab', card ? 'Card' : 'PromptPay'));
  if (card) await fill(a, '#card-number', '4242 4242 4242 4242');
  await click(a, overlay(card ? 'card-pay' : 'pp-confirm'));
  const ref = await read(a, '#confirm-ref');
  assert.deepEqual((await state(a)).bookings[ref].payments.map(p => [p.method, p.amount]),
    [[card ? 'Card' : 'PromptPay', 300 * guests]]);

  // An earlier queued Settings write changes the amount after the payment button was clicked.
  await chooseSlot(a, 'movement', 2, '08:00');
  await startPay(a, 'PromptPay');
  await go(b, 'settings');
  await fill(b, '#s-depval', 400);
  await hold(b);
  try {
    await visible(b, action('save-settings')).click();
    await b.waitForFunction(async k => (await navigator.locks.query()).pending.some(x => x.name === k), key);
    await visible(a, overlay('pp-confirm')).click();
  } finally {
    await release(b);
  }
  await idle(b);
  await idle(a);
  assert.match(await read(a, '.book-form [role="alert"]'), /This changed\. Check the details and confirm again\./);
  const current = await state(a);
  assert.equal(current.services.movement.policy.deposit.value, 400);
  assert.equal(Object.keys(current.bookings).at(-1), ref);
});

test(2, 'stale queue, settlement and request sheets reconcile across tabs', async ({page}, seed) => {
  const a = await page('pos');
  const b = await page('pos');
  await clock(a, 990);
  await find(a, 'AC-103');
  await click(a, row('AC-103') + ' ' + action('checkin'));
  await click(a, action('clear-search'));
  await clock(a, 1140);
  for (const tab of [a, b]) {
    await click(tab, action('pos-session', 'soundbath|0|17:30'));
    await click(tab, '[data-q="AC-103"] ' + action('q-refund'));
  }
  await click(b, overlay('q-keep'));
  assert.match(await read(a, '.toast'), /no longer in that queue/);
  assert.equal(await a.locator('#overlay .ov-panel').count(), 0);
  assert.equal((await state(a)).bookings['AC-103'].status, 'booked');

  await clock(a, 540);
  await startSettle(a, 'AC-106', 'refund');
  await find(b, 'AC-106');
  // At 09:00 the balance-only action is in the row menu; check in remains a separate action.
  await click(b, row('AC-106') + ' summary');
  await collect(b, 'AC-106');
  await deskPayment(b, seed % 2 === 0 ? 'Card' : 'Cash');
  await close(b);
  assert.match(await read(a, '#booking-changed'), /This changed\. Check the details and confirm again\./);
  await click(a, overlay('settle-confirm'));
  assert.equal((await state(a)).bookings['AC-106'].status, 'booked', 'first confirmation must be refused');
  assert.equal(await a.locator('#settle-refund').inputValue(), '600');
  await shot(a, 'stale-settle');
  await click(a, overlay('settle-preset', 'refund'));
  await click(a, overlay('settle-confirm'));
  assert.equal((await state(a)).bookings['AC-106'].settle.refund, 900);
  await close(a);

  await accountBooking(a, 'AC-102');
  await click(a, action('cancel-open', 'AC-102'));
  await clock(b, 630);
  assert.match(await read(a, '.toast'), /free-cancellation window ended/);
  assert.equal(await a.locator('#overlay .ov-panel').count(), 0);
  await accountBooking(b, 'AC-102');
  for (const tab of [a, b]) await click(tab, action('ask-open', 'cancel:AC-102'));
  await click(b, overlay('ask-send'));
  assert.match(await read(a, '.toast'), /looking at your request/);
  assert.equal(await a.locator('#overlay .ov-panel').count(), 0);
  const chase = '[data-chase="AC-102"][data-request="cancel"] ';
  for (const tab of [a, b]) {
    await go(tab, 'pos');
    await click(tab, '#chase-btn');
  }
  await click(a, chase + action('chase-decline'));
  await click(b, chase + action('staff-cancel'));
  await click(b, overlay('settle-preset', 'refund'));
  await click(b, overlay('settle-confirm'));
  assert.match(await read(a, '#chase-status'), /request has already been updated/);
  assert.equal(await a.locator('#decline-reply').count(), 0);
  assert.equal((await state(a)).bookings['AC-102'].status, 'cancelled');
});

test(3, 'confirmation reconciles online, desk and voucher payments by tender', async ({page}) => {
  const a = await page('shop');
  const ref = await book(a, 'movement', 2, '10:00', {guests: 2});
  const b = await page('pos');
  await find(b, ref);
  await collect(b, ref);
  await click(b, '#pos-voucher');
  await deskPayment(b, 'Card');
  await a.locator('#confirm-desk').waitFor();
  assert.equal(await read(a, '#confirm-online'), '฿600 · PromptPay');
  // Maya is a member (r9 B8): 2 × ฿900 less 10% = ฿1,620; ฿600 deposit, ฿1,000 voucher, ฿20 card
  assert.equal(await read(a, '#confirm-desk'), '฿20 · Card');
  assert.equal(await read(a, '#confirm-voucher'), '฿1,000');
  assert.equal(await read(a, '#confirm-balance'), '฿0');
  assert.deepEqual((await state(a)).bookings[ref].payments.map(p => [p.method, p.amount, p.channel]),
    [['PromptPay', 600, 'online'], ['Voucher', 1000, 'shop'], ['Card', 20, 'shop']]);
});

async function expectReceipts(p, payments) {
  const receipt = await read(p, '#overlay .receipt');
  const toast = await read(p, '.toast');
  const total = payments.reduce((n, p) => n + p.amount, 0);
  assert.match(receipt, /Total paid/);
  assert.equal(await read(p, '#receipt-total'), price(total));
  assert.match(await p.locator('#receipt-total').evaluate(e => e.parentElement.className), /total/);
  for (const payment of payments) {
    const line = p.locator('#overlay .receipt .ln', {hasText: payment.receipt});
    assert.equal(await line.count(), 1, 'each receipt ID gets exactly one line');
    assert.ok((await line.innerText()).includes(price(payment.amount)));
    assert.ok(toast.includes(payment.receipt + ' · ' + price(payment.amount) + ' ' + payment.method));
    if (payment.method === 'Voucher') {
      assert.ok(receipt.indexOf(payment.receipt) < receipt.indexOf('Total paid'));
    }
  }
}
test(4, 'sale and collection map each voucher receipt and show the full total', async ({page}, seed) => {
  const p = await page('pos');
  await settle(p, 'AC-102', 'voucher');
  // The sale uses both vouchers. Alternate exact and split tender across fuzzer fixtures.
  const mixed = seed % 2 === 0;
  await phone(p, mixed ? 'movement' : 'massage', 2, mixed ? '10:00' : '13:00', {guests:mixed ? 2 : 1});
  await click(p, '#wi-use-voucher');
  if (mixed) await click(p, overlay('pos-method', 'Card'));
  await click(p, overlay('wi-collect'));
  let b = Object.values((await state(p)).bookings).at(-1);
  assert.deepEqual(b.payments.map(p => [p.method, p.amount]),
    // member prices (r9 B8): movement 2 guests ฿1,620, massage ฿1,080
    mixed ? [['Voucher', 1000], ['Voucher', 300], ['Card', 320]] : [['Voucher', 1000], ['Voucher', 80]]);
  await expectReceipts(p, b.payments);
  await shot(p, mixed ? 'multi-voucher-sale-with-card' : 'multi-voucher-sale');
  await close(p);
  // Restore the redemptions via the normal staff action, leaving both original IDs available.
  await settle(p, b.ref, 'refund');
  await click(p, action('clear-search'));
  await phone(p, mixed ? 'massage' : 'movement', 1, mixed ? '13:00' : '10:00', {later:true, guests:mixed ? 1 : 2});
  await click(p, overlay('wi-collect'));
  b = Object.values((await state(p)).bookings).at(-1);
  await close(p);
  await find(p, b.ref);
  await collect(p, b.ref);
  await click(p, '#pos-voucher');
  if (mixed) await click(p, overlay('pos-collect'));
  else await deskPayment(p);
  const payments = (await state(p)).bookings[b.ref].payments;
  assert.deepEqual(payments.map(p => [p.method, p.amount]),
    mixed ? [['Voucher', 1000], ['Voucher', 80]] : [['Voucher', 1000], ['Voucher', 300], ['Cash', 320]]);
  await expectReceipts(p, payments);
  await shot(p, mixed ? 'multi-voucher-collection' : 'multi-voucher-collection-with-cash');
});

test(5, 'saved overrides block incompatible capacity and invalid legacy plans block sales', async ({page}) => {
  const p = await page('pos');
  const sid = 'movement|0|10:00';
  await click(p, action('pos-session', sid));
  await click(p, action('plan-edit'));
  await click(p, action('plan-save'));
  assert.ok((await state(p)).sessions[sid].plan);
  await go(p, 'settings');
  await fill(p, '#s-capacity', 12);
  await p.selectOption('#pl-set-1-1', '0');
  await p.selectOption('#pl-set-1-2', '60');
  await click(p, action('save-settings'));
  assert.match(await read(p, '#e-s-plan'), /Sat 5 Dec at 10:00: Room space is below 12 seats at 10:00/);
  assert.equal((await state(p)).services.movement.capacity, 8);
  // A client already at payment must still refuse the stale sale after a legacy save is loaded.
  const shop = await page('shop');
  await chooseSlot(shop, 'movement', 0, '10:00');
  await startPay(shop, 'PromptPay');
  await storedFixture(p, 'invalid-plan');
  const count = Object.keys((await state(p)).bookings).length;
  await click(shop, overlay('pp-confirm'));
  assert.match(await read(shop, '.book-form [role="alert"]'), /This changed\. Check the details and confirm again\./);
  assert.equal(Object.keys((await state(shop)).bookings).length, count);
  await go(p, 'pos');
  await click(p, action('pos-session', sid));
  assert.match(await read(p, '#plan-warn'), /below 12 seats/);
  await click(p, action('walkin'));
  assert.equal(await p.locator(overlay('wi-collect')).isDisabled(), true);
});

test(6, 'a paid unattached party must fit one proposed session on its own day', async ({page}) => {
  const p = await page('settings');
  await click(p, action('set-svc', 'soundbath'));
  await fill(p, '#s-capacity', 1);
  await fill(p, '#s-max', 1);
  await click(p, action('save-settings'));
  assert.match(await read(p, '#e-s-capacity'), /AC-112 needs 2 seats on Sat 5 Dec/);
  let saved = await state(p);
  assert.equal(saved.services.soundbath.capacity, 10);
  assert.equal(saved.bookings['AC-112'].sessionId, null);
  assert.equal(saved.bookings['AC-112'].payments[0].amount, 550);
  // The proposed service can seat one by default if this day's override still seats the paid party.
  await storedFixture(p, 'dated-override');
  await click(p, action('set-svc', 'soundbath'));
  await fill(p, '#s-capacity', 1);
  await fill(p, '#s-max', 1);
  await click(p, action('save-settings'));
  saved = await state(p);
  assert.equal(saved.services.soundbath.capacity, 1);
  assert.equal(saved.sessions['soundbath|0|17:30'].limit, 2);
  await clock(p, 990);
  await go(p, 'pos');
  await find(p, 'AC-112');
  assert.equal(await p.locator(row('AC-112')+' '+action('checkin')).isEnabled(), true);
});

test(7, 'pre-voucher migration restores the points credit once and preserves existing collections', async ({page}) => {
  const p = await page('account/wallet');
  await storedFixture(p, 'legacy');
  assert.match(await read(p, '[data-voucher-row="V-0001"]'), /฿1,000 left/);
  const migrated = await state(p);
  assert.deepEqual(Object.keys(migrated.vouchers), ['V-0001']);
  assert.equal(migrated.seq.voucher, 2);
  assert.equal(migrated.vouchers['V-0001'].from, 'points');
  await book(p, 'massage', 2, '13:00', {method:'Card', voucher:true});
  await p.reload();
  await idle(p);
  assert.deepEqual((await state(p)).vouchers, migrated.vouchers);
  await go(p, 'account');
  await click(p, '.acct ' + action('acct-tab', 'wallet'));
  assert.match(await read(p, '[data-voucher-row="V-0001"]'), /Used up/);

  const q = await page('pos');
  // Reset within the same context before testing a deliberately empty collection.
  await click(q, '.db ' + action('reset'));
  await storedFixture(q, 'empty');
  await go(q, 'account');
  await click(q, '.acct ' + action('acct-tab', 'wallet'));
  assert.equal(await q.locator('[data-voucher-row]').count(), 0);
  assert.deepEqual((await state(q)).vouchers, {});
});

test(8, 'Voucher all restores original credit and issues only cash-equivalent value', async ({page}) => {
  const p = await page('shop');
  const ref = await book(p, 'massage', 1, '15:00', {method:'Card', voucher:true});
  await go(p, 'pos');
  await startSettle(p, ref, 'voucher');
  const split = await read(p, '#refund-split');
  assert.match(split, /Back on the voucher now ฿1,000/);
  // member price ฿1,080 (r9 B8): ฿1,000 voucher + ฿80 card
  assert.match(split, /New voucher.*฿80/);
  await click(p, overlay('settle-confirm'));
  const saved = await state(p);
  const b = saved.bookings[ref];
  assert.equal(saved.vouchers['V-0001'].until, 57);
  assert.equal(saved.vouchers['V-0002'].amount, 80);
  assert.deepEqual(b.payments.map(p => [p.method, p.amount, p.voucher]),
    [['Voucher', 1000, 'V-0001'], ['Card', 80, undefined], ['Voucher', -1000, 'V-0001']]);
  assert.equal(b.settle.voucher, 80);
  assert.equal(b.settle.refund, 1000);
  await close(p);
  await click(p, '#takings-btn');
  assert.equal(await read(p, '#tk-voucher'), '฿0');
  assert.equal(await read(p, '#tk-issued'), '฿80');
});

test(9, 'guest refund notices follow each pending and paid receipt across tabs', async ({page}, seed) => {
  const p = await page('pos');
  await find(p, 'AC-102');
  await collect(p, 'AC-102');
  await deskPayment(p);
  await close(p);
  const a = await page('account');
  await accountBooking(a, 'AC-102');
  const self = seed % 2 === 0;
  if (self) {
    await click(a, action('cancel-open', 'AC-102'));
    await click(a, overlay('cancel-confirm'));
  } else await settle(p, 'AC-102', 'refund');
  const notice = self ? '.status-line' : '#staff-notice';
  assert.match(await read(a, notice), /Collect ฿600 cash at the front desk/);
  await click(p, '#chase-btn');
  await click(p, '[data-chase="P1"] ' + action('refund-sent'));
  await a.locator(notice, {hasText:'฿600 refunded in cash.'}).waitFor();
  assert.doesNotMatch(await read(a, notice), /Collect ฿600 cash/);
  assert.match(await read(a, notice), /Stripe emails you to ask for the bank account you paid from, then sends ฿300 back by PromptPay\./);
  assert.match(await read(a, '.rc-list'), /Refund · Cash · At the resort −฿600/);
  assert.equal(await a.locator('.rc-list [data-pending]').count(), 1);
  await click(p, '[data-chase="P2"] ' + action('refund-replied'));
  await a.locator(notice, {hasText:'฿300 refunded by PromptPay.'}).waitFor();
  assert.equal(await a.locator('.rc-list [data-pending]').count(), 0);
  await shot(a, self ? 'self-cancel-refunds-settled' : 'staff-cancel-refunds-settled');
});

test(10, 'POS search and records show booking contact alongside the account', async ({page}) => {
  const p = await page('shop');
  await chooseSlot(p, 'movement', 2, '10:00');
  await fill(p, '#f-name', 'Ananda Somchai');
  await fill(p, '#f-phone', '0811111111');
  await startPay(p, 'PromptPay');
  await click(p, overlay('pp-confirm'));
  const ref = await read(p, '#confirm-ref');
  await go(p, 'pos');
  for (const query of ['Ananda Somchai', '081-111-1111', 'Maya Chen', '+66 81 234 5678', ref]) {
    await find(p, query);
    assert.match(await read(p, row(ref)), /Maya Chen.*Booking contact · Ananda Somchai · 0811111111/);
  }
  await click(p, row(ref) + ' ' + action('record', 'c1'));
  assert.match(await read(p, '#overlay [data-row="' + ref + '"]'), /Booking contact · Ananda Somchai · 0811111111/);
  assert.equal((await state(p)).customers.c1.name, 'Maya Chen');
});

test(11, 'AC-101 is created at its receipt date and before the free deadline', async ({page}) => {
  const p = await page('account');
  await accountBooking(p, 'AC-101');
  const {createdAt, payments, freeUntil} = (await state(p)).bookings['AC-101'];
  assert.equal(createdAt, -9 * 1440 + 10 * 60 + 12);
  assert.equal(createdAt, payments[0].at);
  assert.ok(createdAt < freeUntil);
  assert.match(await read(p, '.rc-list'), /Thu 26 Nov 10:12/);
  assert.doesNotMatch(await read(p, '#policy-text'), /Booked after/);
});

test(12, 'fuzzer fixtures replay locked actions, ledgers, capacity and migration', async ({browser, url}) => {
  const records = await runRound9Fuzz(browser, url, 2, 1280);
  assert.deepEqual(records, [1, 2, 4, 5, 6, 7]);
});

export const round9Cases = cases;

export async function runRound9Case(browser, url, item, seed = 1, width = 1280) {
  const context = await browser.newContext({ viewport: {width, height:900} });
  const errors = [];
  try {
    const page = async route => {
      const p = await context.newPage();
      p.setDefaultTimeout(4000);
      p.on('pageerror', e => errors.push(e.message));
      p.on('console', e => { if (e.type() === 'error') errors.push(e.text()); });
      await p.goto(url + '#' + route);
      await idle(p);
      return p;
    };
    await item.run({browser, url, page}, seed);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

export async function runRound9Fuzz(browser, url, seed, width) {
  const numbers = width === 390 ? [1, 7] : [1, 2, 4, 5, 6, 7];
  for (const n of numbers) {
    const item = cases.find(c => c.n === n);
    try {
      await runRound9Case(browser, url, item, seed, width);
    } catch (error) {
      throw new Error(item.name + ': ' + error.message, {cause:error});
    }
  }
  return numbers;
}

export {key, action, overlay, row, visible, idle, click, fill, read, state, go, clock, close, find, collect, accountBooking, chooseSlot, startPay, book, startSettle, settle, deskPayment, hold, release};
