import assert from 'node:assert/strict';
import {key, action, overlay, row, visible, idle, click, read, state, go, find, collect, chooseSlot, startPay,
  book, settle, deskPayment, accountBooking, hold, release} from './round9-cases.mjs';

// Round 13: owner decisions of 2026-12-06 (review/round13-plan.md).
export const round13Cases = [];
const test = (n, title, run) => round13Cases.push({n, name: 'R13-' + n + ' ' + title, run});
const select = async (p, s, value) => { await p.locator(s).selectOption(String(value)); await idle(p); };
const STRIPE_ROW = 'PromptPay · Stripe emails you to ask for the bank account you paid from, then sends the refund.';
const FAILED_ROW = 'PromptPay · Stripe didn’t get your bank account in time, so the resort sends it within 3 days.';
const changed = /This changed\. Check the details and confirm again\./;
const TIMING = {
  card: 'Card refunds start right away and reach your card in a few days.',
  stripe: 'For PromptPay paid online, Stripe emails you to ask for the bank account you paid from, then sends the refund.',
  desk: 'PromptPay paid at the resort is sent within 3 days.',
  cash: 'Cash is handed back at the front desk.',
  voucher: 'Voucher payments go back on the voucher.',
};

async function editSaved(p, edit) {
  const saved = await state(p);
  edit(saved);
  await p.evaluate(({key, saved}) => localStorage.setItem(key, JSON.stringify(saved)), {key, saved});
  await p.reload();
  await idle(p);
}
// textContent, not innerText: eyebrows render uppercase via CSS
const txt = async (p, s) => (await p.locator(s).first().textContent()).replace(/\s+/g, ' ').trim();
const live = p => p.evaluate(() => JSON.parse(JSON.stringify(S)));
async function takings(p, id) {
  await go(p, 'pos');
  await click(p, action('takings-open'));
  const value = await read(p, id);
  await click(p, '#overlay .ov-head ' + action('close'));
  return value;
}
// the round 10 lock pattern: hold the storage lock in one tab while other tabs queue their clicks behind it
async function lockQueue(p, count) {
  await p.waitForFunction(async ({key, count}) =>
    (await navigator.locks.query()).pending.filter(lock => lock.name === key).length >= count, {key, count});
}
async function guestCancel(p, ref) {
  await accountBooking(p, ref);
  await click(p, action('cancel-open', ref));
  const split = await read(p, '#refund-split');
  await click(p, overlay('cancel-confirm', ref));
  return split;
}

test(1, 'a settle-sheet voucher is a 365-day Gift voucher; Settings › Vouchers is read-only', async ({page}) => {
  const p = await page('settings');
  assert.equal(await p.locator('#s-vmonths').count(), 0);
  assert.equal(await read(p, '#sec-vouchers .help'),
    'Vouchers from the settle sheet are gift vouchers. They’re valid for the resort’s voucher period (365 days by default) from the day they’re issued.');
  assert.equal(await p.locator('#sec-vouchers select, #sec-vouchers input').count(), 0);

  await go(p, 'pos');
  await find(p, 'AC-102');
  await click(p, row('AC-102') + ' summary');
  await click(p, row('AC-102') + ' ' + action('staff-cancel'));
  await click(p, overlay('settle-preset', 'voucher'));
  assert.match(await read(p, '#refund-split'), /New voucher for Maya Chen\s*Valid until Sun 5 Dec 2027; in the guest’s Wallet ฿300/);
  await click(p, overlay('settle-confirm'));
  assert.match(await read(p, '#settle-result'), /^Voucher V-0002 issued for ฿300\. V-0002 · Voucher · valid until Sun 5 Dec 2027/, 'staff see the full code');
  await click(p, '#overlay .ov-head ' + action('close'));
  const v = (await state(p)).vouchers['V-0002'];
  assert.deepEqual([v.amount, v.from, v.until, v.until - Math.floor(v.issuedAt / 1440)], [300, 'AC-102', 365, 365]);

  await go(p, 'account');
  await click(p, '.acct ' + action('acct-tab', 'wallet'));
  assert.equal(await txt(p, '[data-voucher="V-0002"] .pc-eyebrow'), 'Gift voucher · V-••02');
  assert.equal(await read(p, '[data-voucher="V-0002"] .pc-name'), 'Gift voucher');
  assert.match(await read(p, '[data-voucher="V-0002"]'), /฿300 left · valid until Sun 5 Dec 2027/);
  assert.equal(await read(p, '[data-voucher="V-0001"] .pc-name'), 'Spa voucher');
  assert.match(await read(p, '[data-voucher-row="V-0002"]'), /^Gift voucher · V-••02/);
  assert.doesNotMatch(await read(p, '#app'), /V-000\d/, 'guests see masked codes');
  await click(p, action('wallet-show', 'V-0002'));
  assert.match(await txt(p, '#overlay .pc-eyebrow'), /^Gift voucher · V-••02$/);
});

test('2a', 'old saves migrate voucherMonths, shop.memberPct and member:true to memberships', async ({page}) => {
  const p = await page('shop');
  await editSaved(p, x => {
    x.shop = {voucherMonths:6, memberPct:15};
    delete x.customers.c1.membership;
    x.customers.c1.member = true;
    x.customers.c2.member = true;
  });
  let x = await live(p);
  assert.equal('shop' in x, false);
  assert.deepEqual(x.customers.c1.membership, {name:'Spa membership', pct:15, until:'31 Mar 2027'});
  assert.deepEqual(x.customers.c2.membership, {name:'Spa membership', pct:15, until:'31 Mar 2027'});
  assert.equal(Object.values(x.customers).some(c => 'member' in c), false);
  await chooseSlot(p, 'massage', 1, '13:00');
  assert.equal(await read(p, '.summary .ln:has(#sum-member)'), 'Member discount 15% −฿180');
  // the demo select shows a plan it doesn't list (matched on name and %) instead of mislabelling it
  await go(p, 'settings');
  assert.deepEqual(await p.locator('#demo-plan option').allTextContents(),
    ['Spa membership · 15%', 'No membership', 'Spa Essentials · 5%', 'Spa membership · 10%', 'Spa Plus · 15%', 'Spa Gold · 20%']);
  assert.equal(await p.locator('#demo-plan').inputValue(), 'current');
  // a later voucher ignores the old 6-month setting
  await go(p, 'pos');
  await settle(p, 'AC-102', 'voucher');
  x = await state(p);
  assert.equal('shop' in x, false, 'the migrated save keeps no shop block');
  assert.equal(x.vouchers['V-0002'].until, 365);

  // a 0% save drops the membership; an r8 save (no memberPct, no flag) gives Maya the 10% default
  await editSaved(p, x => { x.shop = {voucherMonths:12, memberPct:0}; delete x.customers.c1.membership; x.customers.c1.member = true; });
  assert.equal((await live(p)).customers.c1.membership, undefined);
  await go(p, 'account');
  assert.equal(await read(p, '.acct-hello p'), 'Guest since March 2024');
  assert.equal(await txt(p, '.passcard .pc-eyebrow'), 'Guest card');
  await editSaved(p, x => { x.shop = {voucherMonths:12}; delete x.customers.c1.membership; delete x.customers.c2.membership; });
  x = await live(p);
  assert.deepEqual([x.customers.c1.membership?.pct, x.customers.c2.membership], [10, undefined]);
});

test('2b', 'the member % comes from the guest’s plan; bookings keep their snapshotted price', async ({page}) => {
  const shop = await page('shop'), settings = await page('settings');
  assert.equal(await read(settings, '#sec-members .help'),
    'Member prices come from each guest’s membership (Checkout rules › Membership plans): the plan’s discount on Services applies automatically in the Shop and at the front desk, as its own line. Bookings keep the price they were made at.');
  assert.equal(await txt(settings, '#demo-plan-box .demo-tag'), 'Demo only');
  assert.equal(await read(settings, 'label[for="demo-plan"]'), 'Maya’s membership');
  assert.deepEqual(await settings.locator('#demo-plan option').allTextContents(),
    ['No membership', 'Spa Essentials · 5%', 'Spa membership · 10%', 'Spa Plus · 15%', 'Spa Gold · 20%']);
  assert.equal(await settings.locator('#demo-plan').inputValue(), '10');
  assert.equal(await settings.locator('#s-member-pct').count(), 0);

  await chooseSlot(shop, 'massage', 1, '13:00');
  assert.equal(await read(shop, '.summary .ln:has(#sum-member)'), 'Member discount 10% −฿120');
  await startPay(shop, 'Card');
  await click(shop, overlay('card-pay'));
  const ref = await read(shop, '#confirm-ref');
  assert.deepEqual((await state(shop)).bookings[ref].discount, {pct:10, amount:120, plan:'Spa membership'});

  await select(settings, '#demo-plan', 15);
  assert.equal(await read(settings, '#demo-plan-msg'),
    'Demo: Maya now has Spa Plus (15% off services). New bookings use it; bookings already made keep their price.');
  const saved = await state(settings);
  assert.deepEqual(saved.customers.c1.membership, {name:'Spa Plus', pct:15, until:'31 Mar 2027'});
  assert.deepEqual([saved.bookings[ref].total, saved.bookings[ref].discount.pct], [1080, 10], 'the booking was repriced');
  await accountBooking(shop, ref);
  assert.equal(await read(shop, '.ln:has(#acct-member)'), 'Member discount 10% −฿120');

  // guest surfaces follow the plan
  await click(shop, '.acct ' + action('acct-tab', 'wallet'));
  assert.deepEqual(await Promise.all(['.pc-eyebrow', '.pc-name', '.pc-pts'].map(c => txt(shop, '[data-membership] ' + c))),
    ['Membership', 'Spa Plus', '15% off services']);
  assert.match(await read(shop, '[aria-labelledby="h-how"]'), /Your membership discount on services is applied automatically, as its own line on the bill\./);
  await click(shop, action('wallet-show', 'member'));
  assert.match(await read(shop, '#overlay [role="dialog"]'), /Maya Chen Spa Plus · 15% off services/);
  await click(shop, '#overlay .ov-head ' + action('close'));
  await click(shop, '.acct ' + action('acct-tab', 'overview'));
  assert.equal(await read(shop, '.acct-hello p'), 'Guest since March 2024 · member until 31 Mar 2027');
  assert.equal(await txt(shop, '.passcard .pc-eyebrow'), 'Spa Plus');
  await click(shop, action('acct-flip'));
  assert.match(await txt(shop, '.pc-back'), /Member discount\s*15% off services/);
  await click(shop, action('acct-flip'));

  // POS phone match names the plan; new bookings use 15%
  await go(shop, 'pos');
  await click(shop, action('walkin'));
  await click(shop, overlay('wi-svc', 'movement'));
  await shop.locator('#wi-name').fill('Maya Chen');
  await shop.locator('#wi-phone').fill('081 234 5678');
  assert.equal(await read(shop, '.picked-match'), 'Using Maya Chen’s record · Spa Plus · 15% off services');
  assert.equal(await read(shop, '.ln:has(#wi-member)'), 'Member discount 15% −฿135');

  // no membership: no line, Guest card, no member part
  await select(settings, '#demo-plan', 0);
  assert.equal(await read(settings, '#demo-plan-msg'),
    'Demo: Maya now has no membership. New bookings use the full price; bookings already made keep their price.');
  // the open drawer re-prices from the peer tab's write
  await shop.waitForFunction(() => !document.querySelector('#wi-member'));
  assert.equal(await read(shop, '.picked-match'), 'Using Maya Chen’s record');
  await click(shop, '#overlay .ov-head ' + action('close'));
  await go(shop, 'account');
  assert.equal(await read(shop, '.acct-hello p'), 'Guest since March 2024');
  assert.equal(await txt(shop, '.passcard .pc-eyebrow'), 'Guest card');
  assert.match(await read(shop, '#ov-wallet'), /^1 item you can use · ฿1,000 in vouchers/);
  await click(shop, action('acct-flip'));
  assert.doesNotMatch(await txt(shop, '.pc-back'), /Member discount|Valid until/, 'main omits the rows without a membership');
  await click(shop, action('acct-flip'));
  await click(shop, '.acct ' + action('acct-tab', 'wallet'));
  assert.equal(await shop.locator('[data-membership], [data-action="wallet-show"][data-value="member"]').count(), 0);
  assert.doesNotMatch(await read(shop, '[aria-labelledby="h-how"]'), /membership discount/);
  assert.equal((await state(shop)).bookings[ref].total, 1080);
  // an open membership sheet stays open through a peer write and says the plan is gone
  await select(settings, '#demo-plan', 10);
  await click(shop, action('wallet-show', 'member'));
  await select(settings, '#demo-plan', 0);
  await shop.locator('#overlay [role="dialog"]', {hasText:'You don’t have a membership right now.'}).waitFor();
});

test('3a', 'an online PromptPay refund waits on Stripe; Simulate: guest replied records the receipt', async ({page}) => {
  const guest = await page('account/booking/AC-102'), desk = await page('pos');
  assert.equal(await read(guest, '#cc-why'),
    'You’re inside the free-cancellation window (until Sat 5 Dec 10:00), so you can change or cancel this booking yourself. ' + TIMING.stripe);
  const split = await guestCancel(guest, 'AC-102');
  assert.match(split, /To PromptPay · Online Stripe emails you to ask for the bank account you paid from, then sends the refund ฿300/);
  assert.match(await read(guest, '.status-line'), /Stripe emails you to ask for the bank account you paid from, then sends ฿300 back by PromptPay\./);
  assert.equal(await read(guest, '[data-pending] small'), STRIPE_ROW);
  assert.equal(await read(guest, '[data-pending] .apill'), 'Pending');
  const [pend] = (await state(guest)).bookings['AC-102'].pending;
  assert.deepEqual([pend.method, pend.channel, pend.via, pend.amount], ['PromptPay', 'online', 'stripe', 300]);

  await desk.reload(); await idle(desk);
  assert.equal(await takings(desk, '#tk-pending'), '฿300');
  await click(desk, '#chase-btn');
  const item = '#overlay [data-chase="' + pend.id + '"]';
  assert.equal(await read(desk, item + ' .title'), 'Stripe refund ฿300 PromptPay to Maya Chen · AC-102');
  assert.match(await read(desk, item), /Waiting for the guest’s bank details\. Stripe emailed them Sat 5 Dec 09:00; it sends the refund when they reply\./);
  assert.equal(await desk.locator(item + ' ' + action('refund-sent')).count(), 0, 'staff cannot send a Stripe refund');
  assert.match(await desk.locator(item + ' ' + action('refund-replied')).getAttribute('class'), /\bdemo\b/);
  assert.equal(await desk.locator(item + ' ' + action('refund-replied')).innerText(), 'Simulate: guest replied');
  await click(desk, item + ' ' + action('refund-replied'));
  assert.match(await read(desk, '#chase-status'), /^Demo: the guest replied and Stripe sent ฿300 PromptPay to Maya Chen · AC-102\. Receipt R-\d+\.$/);
  assert.equal(await desk.locator(item).count(), 0);
  await click(desk, '#overlay .ov-head ' + action('close'));
  const b = (await state(desk)).bookings['AC-102'];
  const receipt = b.payments.at(-1);
  assert.deepEqual([b.pending.length, receipt.amount, receipt.method, receipt.channel, receipt.note, receipt.of],
    [0, -300, 'PromptPay', 'online', 'Refund', pend.of]);
  assert.equal(await takings(desk, '#tk-pending'), '฿0');
  await guest.reload(); await idle(guest);
  assert.equal(await guest.locator('[data-pending]').count(), 0);
  assert.match(await read(guest, '[data-receipt="' + receipt.receipt + '"]'), /Refund · PromptPay · Online/);
});

test('3b', 'a desk PromptPay refund still uses Mark refund sent; the settle sheet names Stripe for the online part', async ({page}) => {
  const desk = await page('pos');
  await find(desk, 'AC-102');
  await collect(desk, 'AC-102');
  await deskPayment(desk, 'PromptPay');
  await click(desk, '#overlay .ov-head ' + action('close'));
  await find(desk, 'AC-102');
  await click(desk, row('AC-102') + ' summary');
  await click(desk, row('AC-102') + ' ' + action('staff-cancel'));
  await click(desk, overlay('settle-preset', 'refund'));
  const plan = await read(desk, '#refund-split');
  assert.match(plan, /To PromptPay · At the shop Pending: send it, then Mark refund sent \(To chase\) ฿600/);
  assert.match(plan, /To PromptPay · Online Pending: Stripe emails the guest for their bank account, then sends it\. ฿300/);
  await click(desk, overlay('settle-confirm'));
  assert.match(await read(desk, '#settle-result'), /฿600 PromptPay refund to pay out in To chase · ฿300 PromptPay refund waiting on Stripe in To chase/);
  await click(desk, '#overlay .ov-head ' + action('close'));
  const pending = (await state(desk)).bookings['AC-102'].pending;
  const s = pending.find(x => x.channel === 'online'), d = pending.find(x => x.channel === 'shop');
  assert.deepEqual([s.via, d.via], ['stripe', undefined]);
  await click(desk, '#chase-btn');
  const deskItem = '#overlay [data-chase="' + d.id + '"]';
  assert.equal(await read(desk, deskItem + ' .title'), 'Send ฿600 PromptPay refund to Maya Chen · AC-102');
  assert.match(await read(desk, deskItem), /PromptPay \(phone\): \+66 81 234 5678/);
  assert.equal(await desk.locator(deskItem + ' ' + action('refund-replied')).count(), 0);
  await click(desk, deskItem + ' ' + action('refund-sent'));
  assert.match(await read(desk, '#chase-status'), /^Refund sent: ฿600 PromptPay to Maya Chen · AC-102\. Receipt R-\d+\.$/);
  assert.equal(await desk.locator('#overlay [data-chase="' + s.id + '"] ' + action('refund-replied')).count(), 1);
  const guest = await page('account/booking/AC-102');
  assert.equal(await read(guest, '[data-pending] small'), STRIPE_ROW);
});

test('3c', 'refundTiming names only the methods the booking was paid with; the pay sheet names the bank account', async ({page}) => {
  const p = await page('shop');
  await chooseSlot(p, 'movement', 2, '10:00');
  await startPay(p, 'PromptPay');
  assert.match(await read(p, '#overlay .pp'),
    /Scan with any Thai banking app\. Refunds go back to the bank account you paid from\. The code is valid for 10 minutes\./);
  await click(p, overlay('pp-confirm'));
  const promptpay = await read(p, '#confirm-ref');
  const card = await book(p, 'massage', 2, '13:00', {method:'Card'});
  const why = async ref => { await accountBooking(p, ref); return read(p, '#cc-why'); };
  const tail = text => text.slice(text.indexOf('yourself. ') + 'yourself. '.length);
  assert.equal(tail(await why(promptpay)), TIMING.stripe);
  assert.equal(tail(await why(card)), TIMING.card);
  // a desk PromptPay or cash balance and a voucher add only their own sentences
  for (const [ref, method] of [[promptpay, 'PromptPay'], ['AC-102', 'Cash']]) {
    await go(p, 'pos');
    await find(p, ref);
    await collect(p, ref);
    await deskPayment(p, method);
    await click(p, '#overlay .ov-head ' + action('close'));
  }
  assert.equal(tail(await why(promptpay)), TIMING.stripe + ' ' + TIMING.desk);
  assert.equal(tail(await why('AC-102')), TIMING.stripe + ' ' + TIMING.cash);
  const both = await book(p, 'massage', 2, '15:00', {method:'Card', voucher:true});
  const paid = (await state(p)).bookings[both].payments.map(x => x.method);
  assert.deepEqual(paid, ['Voucher', 'Card']);
  assert.equal(tail(await why(both)), TIMING.card + ' ' + TIMING.voucher);
  for (const ref of [card, both, 'AC-102']) assert.doesNotMatch(await why(ref), /PromptPay paid at the resort|within 3 days/);
});

test('3d', 'a stale Simulate: guest replied is refused after another tab recorded no reply', async ({page}) => {
  const guest = await page('account/booking/AC-102');
  await click(guest, action('cancel-open', 'AC-102'));
  await click(guest, overlay('cancel-confirm', 'AC-102'));
  const a = await page('pos'), b = await page('pos'), locker = await page('pos');
  for (const p of [a, b]) await click(p, '#chase-btn');
  const item = '#overlay [data-stripe]';
  await hold(locker);
  try {
    await visible(b, item + ' ' + action('refund-noreply')).click();
    await lockQueue(locker, 1);
    await visible(a, item + ' ' + action('refund-replied')).click();
    await lockQueue(locker, 2);
  } finally {
    await release(locker);
  }
  await idle(b); await idle(a);
  assert.match(await read(a, '#booking-changed'), changed);
  const bk = (await state(a)).bookings['AC-102'];
  assert.deepEqual([bk.pending.length, bk.pending[0].via, bk.payments.filter(x => x.amount < 0).length], [1, 'stripe-failed', 0]);
  // the refreshed drawer now offers only the staff payout
  assert.equal(await a.locator(item).count(), 0);
  assert.equal(await a.locator('#overlay [data-chase="' + bk.pending[0].id + '"] ' + action('refund-sent')).count(), 1);
});

test('3e', 'no reply before Stripe’s deadline: the Stripe refund fails and staff send it with Mark refund sent', async ({page}) => {
  const guest = await page('account/booking/AC-102'), desk = await page('pos');
  await click(guest, action('cancel-open', 'AC-102'));
  await click(guest, overlay('cancel-confirm', 'AC-102'));
  const notice = () => read(guest, '.status-line');
  assert.equal(await read(guest, '[data-pending] small'), STRIPE_ROW);
  assert.match(await notice(), /Stripe emails you to ask for the bank account you paid from, then sends ฿300 back by PromptPay\./);
  const [pend] = (await state(guest)).bookings['AC-102'].pending;

  await click(desk, '#chase-btn');
  const item = '#overlay [data-chase="' + pend.id + '"]';
  const noReply = desk.locator(item + ' ' + action('refund-noreply'));
  assert.deepEqual([await noReply.innerText(), /\bdemo\b/.test(await noReply.getAttribute('class'))], ['Simulate: no reply', true]);
  await click(desk, item + ' ' + action('refund-noreply'));
  assert.equal(await read(desk, '#chase-status'),
    'Demo: no reply. Stripe couldn’t refund ฿300 PromptPay to Maya Chen · AC-102. Send it by PromptPay, then Mark refund sent.');
  assert.equal(await read(desk, item + ' .title'), 'Stripe couldn’t refund ฿300 PromptPay to Maya Chen · AC-102');
  const meta = await read(desk, item);
  assert.match(meta, /The guest didn’t give Stripe their bank account before the request expired\. Send it by PromptPay, then Mark refund sent\./);
  assert.match(meta, /PromptPay \(phone\): \+66 81 234 5678/);
  assert.deepEqual(await Promise.all(['refund-replied', 'refund-noreply', 'refund-sent'].map(n => desk.locator(item + ' ' + action(n)).count())), [0, 0, 1]);
  assert.equal((await state(desk)).bookings['AC-102'].pending[0].via, 'stripe-failed');
  await guest.locator('[data-pending] small', {hasText:FAILED_ROW}).waitFor();
  assert.match(await notice(), /Stripe didn’t get your bank account in time, so the resort sends ฿300 back by PromptPay within 3 days\./);
  assert.doesNotMatch(await notice(), /Stripe emails you/);
  await click(desk, '#overlay .ov-head ' + action('close'));
  assert.equal(await takings(desk, '#tk-pending'), '฿300', 'still pending in Takings');

  await click(desk, '#chase-btn');
  await click(desk, item + ' ' + action('refund-sent'));
  assert.match(await read(desk, '#chase-status'), /^Refund sent: ฿300 PromptPay to Maya Chen · AC-102\. Receipt R-\d+\.$/);
  const b = (await state(desk)).bookings['AC-102'], receipt = b.payments.at(-1);
  assert.deepEqual([b.pending.length, receipt.amount, receipt.method, receipt.channel, receipt.note, receipt.of],
    [0, -300, 'PromptPay', 'online', 'Refund', pend.of]);
  await guest.locator('.status-line', {hasText:'฿300 refunded by PromptPay.'}).waitFor();
  assert.equal(await guest.locator('[data-pending]').count(), 0);
  assert.match(await read(guest, '[data-receipt="' + receipt.receipt + '"]'), /Refund · PromptPay · Online −฿300/);
});

test('3f', 'old online PromptPay legs migrate to Stripe; via on any other leg is rejected', async ({page}) => {
  const desk = await page('pos');
  await find(desk, 'AC-102');
  await collect(desk, 'AC-102');
  await deskPayment(desk, 'Cash');
  await click(desk, '#overlay .ov-head ' + action('close'));
  const guest = await page('account/booking/AC-102');
  await click(guest, action('cancel-open', 'AC-102'));
  await click(guest, overlay('cancel-confirm', 'AC-102'));
  // an r12 save has no via on the online leg
  await editSaved(guest, x => { for (const r of x.bookings['AC-102'].pending) delete r.via; });
  const legs = (await live(guest)).bookings['AC-102'].pending.map(r => [r.method, r.via ?? null]).sort();
  assert.deepEqual(legs, [['Cash', null], ['PromptPay', 'stripe']]);
  assert.equal(await guest.locator('[data-pending] small', {hasText:STRIPE_ROW}).count(), 1);
  await editSaved(guest, x => { x.bookings['AC-102'].pending.find(r => r.method === 'Cash').via = 'stripe'; });
  assert.equal(await read(guest, 'h1'), 'Demo data could not be loaded');
});
