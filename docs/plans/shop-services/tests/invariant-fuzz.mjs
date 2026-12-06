import {runRound12NoShowFuzz} from './round12-cases.mjs';
import {runRound11Fuzz} from './round11-cases.mjs';
import {canFitParties, arrivalPlacement, guestTicketPhase} from './round11-oracles.mjs';
import {runRound10Fuzz} from './round10-cases.mjs';
import {runRound9Fuzz} from './round9-cases.mjs';
// Auralis Cove seeded UI fuzzer. Build with tools/build.py before running.
// Usage: node tools/invariant-fuzz.mjs <built.html> [--seeds 1-30] [--steps 100] [--seed N] [--trace]
// Add --phone for the five-seed, 390px guest pass. Each step is a complete UI operation.
import { chromium } from 'playwright';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [file, ...flags] = process.argv.slice(2);
const width = flags.includes('--phone') ? 390 : 1280;
const verbose = flags.includes('--trace');
function flag(name, fallback) {
  const index = flags.indexOf(name);
  return index < 0 ? fallback : flags[index + 1];
}
const singleSeed = flag('--seed', null);
const range = flag('--seeds', width === 390 ? '1-5' : '1-30')?.match(/^(\d+)(?:-(\d+))?$/);
const steps = Number(flag('--steps', '100'));
if (!file || !range || !Number.isSafeInteger(steps) || steps < 1 ||
    (flags.includes('--seed') && !/^\d+$/.test(singleSeed ?? '')) ||
    flags.some((arg, index) => !['--phone', '--trace', '--seeds', '--steps', '--seed'].includes(arg) &&
      !['--seeds', '--steps', '--seed'].includes(flags[index - 1]))) {
  throw new Error('Usage: invariant-fuzz.mjs <built.html> [--seeds 1-30] [--steps 100] [--seed N] [--trace] [--phone]');
}
const firstSeed = Number(singleSeed ?? range[1]);
const lastSeed = Number(singleSeed ?? range[2] ?? range[1]);
if (!Number.isSafeInteger(firstSeed) || !Number.isSafeInteger(lastSeed) || lastSeed < firstSeed) {
  throw new Error('Invalid seed range');
}
const url = pathToFileURL(path.resolve(file)).href;
const guestOnly = width === 390;
const storageKey = 'auralis-shop-demo-v3';
const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);
const all = Object.values;
const amt = (text = '') => {
  const match = text.match(/([−-]?)฿([\d,]+)/);
  return match ? Number(match[2].replaceAll(',', '')) * (match[1] ? -1 : 1) : null;
};
const minute = (day, time) => day * 1440 + Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const action = (name, value) => `[data-action=${JSON.stringify(name)}]` +
  (value == null ? '' : `[data-value=${JSON.stringify(String(value))}]`);
const overlay = (name, value) => '#overlay ' + action(name, value);
const row = ref => `[data-row="${ref}"]`;
const routes = guestOnly ? ['shop', 'account'] : ['shop', 'account', 'pos', 'settings'];

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

class Unavailable extends Error {}
class Violation {
  constructor(check, subject, actual, expected) {
    Object.assign(this, { check, subject, actual, expected });
  }
  toString() {
    return `${this.check} (${this.subject}) actual=${JSON.stringify(this.actual)} expected=${JSON.stringify(this.expected)}`;
  }
}

// Activate rendered controls through the delegated DOM handlers. The fast path
// avoids pointer auto-waits on a page whose entire DOM repaints on every input.
async function controls(input) {
  async function apply({ kind, selector, value }) {
    const modal = document.querySelector('#overlay [role=dialog]');
    const elements = [...document.querySelectorAll(selector)].filter(el => {
      const collapsed = el.closest('details:not([open])');
      return (!modal || modal.contains(el)) && !el.matches(':disabled,[aria-disabled=true]') &&
        (!collapsed || collapsed.querySelector('summary')?.contains(el)) &&
        el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' && !el.closest('[inert]');
    });
    if (kind === 'choices') {
      return elements.map(el => ({
        value: el.dataset.value ?? el.value ?? null,
        selected: el.matches('[aria-pressed=true],[aria-current=true],:checked'),
        text: el.textContent.trim(),
        options: el.tagName === 'SELECT' ? [...el.options].filter(o => !o.disabled).map(o => o.value) : [],
      }));
    }
    const el = elements[0];
    if (!el) return false;
    if (kind === 'click') {
      el.click();
    } else {
      if (kind === 'select' && ![...el.options].some(o => o.value === value && !o.disabled)) return false;
      el.value = value;
      if (el.value !== value) return false;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await writes;
    return true;
  }
  if (!Array.isArray(input)) return apply(input);
  for (const op of input) if (!await apply(op)) return false;
  return true;
}

function readPage(key) {
  const text = (root, sel) => root.querySelector(sel)?.textContent.trim() ?? '';
  const nodes = (root, sel) => [...root.querySelectorAll(sel)];
  const map = (root, sel, read) => Object.fromEntries(nodes(root, sel).map(read));
  const amounts = el => {
    const raw = el?.dataset.money;
    try { return raw ? JSON.parse(raw) : null; } catch { return raw; }
  };
  const app = document.querySelector('#app');
  const dialog = document.querySelector('#overlay [role=dialog]');
  const hash = location.hash.slice(1).split('/');
  const active = document.querySelector('[data-action=pos-session][aria-pressed=true]');
  const roster = nodes(app, '.roster-seated [data-row]').map(el => el.dataset.row);
  const history = nodes(app, '.roster-history [data-row]').map(el => el.dataset.row);
  const queue = nodes(app, '[data-q]').map(el => [el.dataset.q, text(el, '.qno')]);
  const ledger = (root, selector) => nodes(root, selector).map(el => [
    el.dataset.receipt, text(el, 'b.num:last-child'), el.textContent.trim(),
  ]);
  const account = hash[0] === 'account' && hash[1] === 'booking' ? {
    ref: hash[2],
    money: amounts(app.querySelector('.bd-head')),
    values: map(app, '[aria-labelledby=h-pay] .ln', el => [text(el, 'span'), text(el, 'b')]),
    receipts: ledger(app, '[data-receipt]'),
    expiredNotice: !!app.querySelector('#expired-notice'),
    codeAction: !!app.querySelector('[data-action=code-open]'),
    guestActions: nodes(app, '[data-action=ask-open],[data-action=cancel-open],[data-action=resched-open]').map(el => el.dataset.action),
    pending: map(app, '[data-pending]', el => [el.dataset.pending, text(el, 'b.num:last-child')]),
  } : null;
  const record = dialog && dialog.querySelector('#rec-spent') ? {
    values: ['rec-spent', 'rec-still', 'rec-pending'].map(id => text(dialog, '#' + id)),
    rows: map(dialog, '[data-row]', el => [el.dataset.row, amounts(el)]),
    receipts: ledger(dialog, '[data-receipt]'),
  } : null;
  const takings = dialog && dialog.querySelector('#tk-total') ? {
    values: map(dialog, '[id^=tk-].num', el => [el.id.slice(3), el.textContent.trim()]),
    receipts: ledger(dialog, '[data-receipt]'),
    due: map(dialog, '#tk-due-list li', row => [text(row,'.r'),text(row,'b')]),
    missed: map(dialog, '#tk-missed-list li', row => [text(row,'.r'),text(row,'b')]),
    closed: map(dialog, '#tk-closed-list li', row => [text(row,'.r'),text(row,'b')]),
  } : null;
  const confirmation = app.querySelector('[data-confirmation]');
  const code = dialog?.querySelector('[data-code-booking]');
  const ticket = (ref, root, title, detail) => ({
    ref, qr: !!root.querySelector('[role=img][aria-label^="Check-in code"]'), title, detail,
  });
  return {
    state: JSON.parse(localStorage.getItem(key) || 'null'),
    route: hash[0],
    clock: [...document.querySelectorAll('#clock option')].map(el => Number(el.value)),
    width: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    dialog: dialog ? text(dialog, '#ov-title') : '',
    active: active?.dataset.value ?? null,
    slots: nodes(app, '[data-action=slot]').map(el => [el.dataset.value, text(el, 'small')]),
    counts: nodes(app, '[data-action=pos-session]').map(el => [el.dataset.value, text(el, '[data-count]')]),
    booked: text(app, '#stat-booked'),
    posMoney: nodes(app, '[data-row], [data-q]').map(el => [el.dataset.row ?? el.dataset.q, amounts(el)]),
    roster, history, queue, account, record, takings,
    chase: text(dialog ?? app, '#ov-title') === 'To chase' ? {
      count: text(app, '#chase-btn'), refs: nodes(dialog, '[data-chase]').map(el => el.dataset.chase),
    } : null,
    tickets: [
      confirmation && ticket(confirmation.dataset.confirmation, confirmation, text(confirmation,'h1'), text(confirmation,'p[id^=confirm-].note')),
      code && ticket(code.dataset.codeBooking, dialog, text(dialog,'#ov-title'), code.textContent.trim()),
    ].filter(Boolean),
    quote: app.querySelector('#sum-due') ? {
      service: hash[1],
      type: text(app, '#sum-term'),
      guests: Number(text(app, '#guest-count') || text(app, '.summary .lines .ln span').match(/× (\d+)/)?.[1] || 1),
      list: text(app, '#sum-list'),
      member: text(app, '#sum-member'),
      total: text(app, '#sum-total') || text(app, '#sum-list'),
      now: text(app, '#sum-due'),
      later: text(app, '#sum-later'),
    } : null,
    eligible: {
      collects: nodes(document, '[data-action=collect]').map(el => el.dataset.value),
      checkins: nodes(app, '[data-action=checkin]').map(el => el.dataset.value),
      call: nodes(app, '[data-action=call-next]:not(:disabled)').map(el => el.dataset.value),
    },
  };
}

const endedStatus = new Set(['cancelled', 'no-show']);
const advancedStatus = new Set([...endedStatus, 'checked-in', 'completed']);
const takesSeat = b => ['booked', 'checked-in'].includes(b.status);
function moneyOf(b) {
  const paid = sum(b.payments.filter(p => p.amount > 0), p => p.amount);
  const refunded = sum(b.payments.filter(p => p.amount < 0), p => -p.amount);
  const refundPending = sum(b.pending ?? [], p => p.amount);
  const stillToPay = endedStatus.has(b.status) ? 0 : b.total - paid + refunded;
  return { total: b.total, paid, refunded, refundPending, stillToPay };
}
function sessionOf(state, id) {
  // The first render can create a session after the last localStorage write.
  const [serviceId, day, time] = id.split('|');
  return state.sessions[id] ?? { id, serviceId, day: Number(day), time, limit: null };
}
function seatInfo(state, id) {
  const session = sessionOf(state, id);
  const service = state.services[session.serviceId];
  const bookings = all(state.bookings).filter(b => b.sessionId === id);
  const seated = bookings.filter(takesSeat);
  const queued = bookings.filter(b => b.status === 'queued');
  const limit = session.frozen?.limit ?? (service.kind === 'private' ? 1 : session.limit ?? service.capacity);
  const used = sum(seated, b => b.guests);
  return { seated, queued, limit, used, left: limit - used };
}
function deadline(state, b) {
  if (b.freeUntil != null) return b.freeUntil;
  // Also supports pre-r6 saves, where the deadline was derived from the visit.
  const session = state.sessions[b.sessionId];
  if (!session && b.type !== 'dated') return 1e9;
  if (!b.terms.cancel.freeHours) return -1e9;
  const start = session ? minute(session.day, session.time) :
    Math.max(...state.services[b.serviceId].schedule.times.map(time => minute(b.day, time)));
  return start - b.terms.cancel.freeHours * 60;
}
const accountingFields = ['Total', 'Paid', 'Refunded', 'Refund pending', 'Still to pay'];
const sorted = values => [...values].sort();

const activeRequest = b => Object.values(b.requests ?? {}).some(r => r.state === 'open');
const expired = (state, b) => b.type === 'open' && b.validUntil != null && state.now >= (b.validUntil + 1) * 1440;
const startMinute = session => minute(session.day, session.time);
// r9 B8: the member % comes off the list price; the deposit is taken from the discounted total
// r13: the % is the guest's membership plan (customers[id].membership.pct); no membership means no discount
const memberPctOf = (state, customerId) => state.customers[customerId]?.membership?.pct ?? 0;
const memberOff = (list, pct) => Math.floor((list * pct + 50) / 100);
const depositOn = (policy, total, guests) => policy.kind === 'fixed' ?
  Math.min(policy.value * guests, total) : Math.floor((policy.value * total + 50) / 100);

function verify(snapshot, previous, errors) {
  const issues = [];
  const eq = (check, subject, actual, expected) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) issues.push(new Violation(check, subject, actual, expected));
  };
  const atMost = (check, subject, actual, limit) => {
    if (!(actual <= limit)) issues.push(new Violation(check, subject, actual, `≤ ${limit}`));
  };
  const { state } = snapshot;
  eq('browser errors', snapshot.route, [...errors], []);
  atMost('horizontal overflow', snapshot.dialog || snapshot.route, snapshot.width[0], snapshot.width[1]);
  if (!state) {
    eq('persistence', storageKey, state, 'persisted state');
    return issues;
  }
  const bookings = all(state.bookings);
  const receipts = new Set();
  const pendingIds = new Set();
  for (const b of bookings) {
    const { paid, refunded, refundPending, stillToPay } = moneyOf(b);
    const session = state.sessions[b.sessionId];
    if (b.status === 'queued' && session && state.now >= endMinute(state, session)) {
      eq('closed queue has no desk collect button', b.ref, snapshot.eligible.collects.includes(b.ref), false);
      const prior = previous?.bookings[b.ref];
      if (previous?.generation === state.generation && previous.now >= endMinute(previous, session) && prior?.status === 'queued') {
        eq('closed queue takes no new payment', b.ref, b.payments.filter(p => p.amount > 0), prior.payments.filter(p => p.amount > 0));
      }
    }
    if (b.paid != null) eq('paid field', b.ref, b.paid, paid);
    if (b.balance != null) eq('balance field', b.ref, b.balance, stillToPay);
    atMost('paid refunds', b.ref, refunded, paid);
    atMost('paid and pending refunds', b.ref, refunded + refundPending, paid);
    if (!endedStatus.has(b.status)) atMost('nonnegative balance', b.ref, paid - refunded, b.total);
    for (const p of b.payments) {
      eq('settled payment amount', p.receipt, Number.isSafeInteger(p.amount) && p.amount !== 0, true);
      eq('unique receipt', p.receipt, receipts.has(p.receipt), false);
      receipts.add(p.receipt);
      if (p.tendered != null) {
        eq('cash tender is whole baht', p.receipt, Number.isSafeInteger(p.tendered) && p.tendered >= p.amount, true);
        eq('cash change', p.receipt, p.change, p.tendered - p.amount);
      }
    }
    for (const p of b.pending ?? []) {
      eq('unique pending refund', p.id, pendingIds.has(p.id), false);
      eq('pending has no settled receipt', p.id, p.receipt ?? null, null);
      // r13: only online PromptPay refunds go through Stripe ('stripe', or 'stripe-failed' once the guest didn't reply);
      // desk PromptPay and cash are sent by staff
      const online = p.method === 'PromptPay' && p.channel === 'online';
      eq('Stripe refund leg', p.id, online ? ['stripe', 'stripe-failed'].includes(p.via) : p.via ?? null, online ? true : null);
      pendingIds.add(p.id);
    }
    const claims = b.payments.filter(p => p.amount < 0).map(p => ({ ...p, amount: -p.amount })).concat(b.pending ?? []);
    for (const original of new Set(claims.map(p => p.of))) {
      const payment = b.payments.find(p => p.receipt === original && p.amount > 0);
      const returns = claims.filter(p => p.of === original);
      atMost('refund source cap', `${b.ref} ${original}`, sum(returns, p => p.amount), payment?.amount ?? 0);
      if (payment) for (const p of returns) {
        eq('refund source method and channel', b.ref, [p.method, p.channel], [payment.method, payment.channel]);
      }
    }
    if (b.sessionId) eq('booking session exists', b.ref, !!state.sessions[b.sessionId], true);
    if (b.status === 'queued') eq('queue assignment', b.ref, !!b.sessionId && Number.isInteger(b.queueNo) && b.queueNo > 0, true);
    if (advancedStatus.has(b.status)) eq('request after terminal action', b.ref, activeRequest(b), false);
    if (expired(state,b) && b.status==='booked') eq('expired pass check-in hidden', b.ref, snapshot.eligible.checkins.includes(b.ref), false);
    const before = previous?.bookings[b.ref];
    if (before) atMost('free cancellation deadline (r6-M4)', b.ref, deadline(state, b), deadline(previous, before));
    if (previous) verifyBookingTransition(state, previous, b, before, eq);
    if (b.sessionId && b.status==='booked' && state.now<startMinute(state.sessions[b.sessionId])-60) {
      eq('fixed check-in hidden before opening', b.ref, snapshot.eligible.checkins.includes(b.ref), false);
    }
  }

  // r8 vouchers: every voucher payment names a voucher of the same guest; balances stay within 0..amount;
  // a settlement splits exactly what was paid into refund, voucher and kept
  const vouchers = state.vouchers ?? {};
  const voucherPays = bookings.flatMap(b => b.payments.filter(p => p.method === 'Voucher').map(p => ({ ...p, b })));
  for (const p of voucherPays) {
    eq('voucher payment source', p.receipt, vouchers[p.voucher]?.customerId ?? null, p.b.customerId);
  }
  for (const v of all(vouchers)) {
    const balance = v.amount - sum(voucherPays.filter(p => p.voucher === v.id), p => p.amount);
    eq('voucher balance within amount', v.id, balance >= 0 && balance <= v.amount, true);
    let remaining = v.amount;
    for (const p of voucherPays.filter(p => p.voucher === v.id).sort((a, b) => +a.receipt.slice(2) - +b.receipt.slice(2))) {
      if (p.amount > 0) {
        atMost('voucher cannot redeem beyond balance', p.receipt, p.amount, remaining);
        atMost('voucher must be live when redeemed', p.receipt, p.at, (v.until + 1) * 1440 - 1);
      }
      remaining -= p.amount;
    }
  }
  for (const b of bookings.filter(b => b.settle)) {
    const { paid, refund, voucher, kept, voucherId } = b.settle;
    eq('settlement adds up', b.ref, [refund + voucher + kept === paid, [paid, refund, voucher, kept].every(n => Number.isSafeInteger(n) && n>=0)], [true, true]);
    eq('settlement refund trace', b.ref, moneyOf(b).refunded + moneyOf(b).refundPending, refund);
    eq('settlement original collection', b.ref, moneyOf(b).paid, paid);
    eq('settlement voucher', b.ref, voucherId ? vouchers[voucherId]?.amount : 0, voucher);
    if (b.source === 'walk-in') eq('walk-in settlement returns the full payment', b.ref, [refund, voucher, kept], [paid, 0, 0]);
  }
  if (snapshot.chase) {
    const {count, refs} = snapshot.chase;
    eq('To chase count agrees with its items', 'drawer', count, `To chase · ${refs.length}`);
    for (const b of bookings.filter(b => phaseOf(state, b) === 'missed' && (moneyOf(b).paid > 0 || activeRequest(b)))) {
      eq('missed booking contributes one chase item', b.ref, refs.filter(ref => ref === b.ref).length, 1);
    }
  }

  for (const s of all(state.sessions)) {
    const { used, limit, queued } = seatInfo(state, s.id);
    atMost('session seat limit', s.id, used, limit);
    for (const b of queued) atMost('queued party fits session', b.ref, b.guests, limit);
    if (previous?.sessions[s.id]?.frozen) eq('started plan and end immutable', s.id, s.frozen, previous.sessions[s.id].frozen);
    if (snapshot.eligible.call.includes(s.id)) {
      eq('Call next opens within 60 minutes', s.id, state.now>=startMinute(s)-60 && state.now<endMinute(state,s), true);
    }
    eq('unique queue numbers', s.id, queued.length, new Set(queued.map(b => b.queueNo)).size);
  }
  for (const [id, value] of snapshot.slots) {
    const { left } = seatInfo(state, id);
    const service = state.services[sessionOf(state, id).serviceId];
    const expected = left <= 0 ? 'Full' : service.kind === 'private' ? 'Available' :
      `${left} seat${left === 1 ? '' : 's'} left`;
    eq('Shop seats left', id, value, expected);
  }
  for (const [id, value] of snapshot.counts) {
    const { used, limit } = seatInfo(state, id);
    eq('POS seat count', id, value, `${used}/${limit}`);
  }
  if (snapshot.active) {
    const { seated, queued, used, limit } = seatInfo(state, snapshot.active);
    const refs = snapshot.roster.concat(snapshot.queue.map(([ref]) => ref));
    const allRefs = refs.concat(snapshot.history);
    eq('roster, queue and history exclusivity', snapshot.active, allRefs.length, new Set(allRefs).size);
    for (const ref of refs) {
      if (endedStatus.has(state.bookings[ref]?.status)) {
        eq('terminal booking on roster or queue', ref, state.bookings[ref].status, 'absent');
      }
    }
    eq('POS seated roster members', snapshot.active, sorted(snapshot.roster), sorted(seated.map(b => b.ref)));
    const history = bookings.filter(b => b.sessionId === snapshot.active && endedStatus.has(b.status));
    eq('POS roster history members', snapshot.active, sorted(snapshot.history), sorted(history.map(b => b.ref)));
    eq('POS queue members and numbers', snapshot.active, sorted(snapshot.queue.map(pair => pair.join(':'))),
      sorted(queued.map(b => `${b.ref}:Q${b.queueNo}`)));
    eq('POS booked stat', snapshot.active, snapshot.booked, `${used}/${limit}`);
    if (queued.length) {
      const s = sessionOf(state, snapshot.active), first = [...queued].sort((a,b) => a.queueNo-b.queueNo)[0];
      eq('Call next keeps existing queue eligibility', s.id, snapshot.eligible.call.includes(s.id),
        s.day === 0 && state.now >= startMinute(s)-60 && state.now < endMinute(state,s) && limit-used >= first.guests);
    }
  }
  for (const [ref, amounts] of snapshot.posMoney.concat(Object.entries(snapshot.record?.rows ?? {}))) {
    eq('POS row money', ref, amounts, state.bookings[ref] ? moneyOf(state.bookings[ref]) : 'known booking');
  }
  verifyResources(state,eq);
  if (previous?.generation === state.generation) verifyDatedPassCapacity(state, previous, eq);
  if (snapshot.quote) {
    const { service, guests, type, list, member, total, now, later }=snapshot.quote;
    const v=state.services[service];
    const gross=v.price*guests, off=memberOff(gross, memberPctOf(state, 'c1')), price=gross-off;
    const due=type==='Pay in full online'?price:type==='Deposit online'?depositOn(v.policy.deposit,price,guests):0;
    eq('Shop quote', service, [amt(list),Math.abs(amt(member)??0),amt(total),amt(now),amt(later)], [gross,off,price,due,price-due]);
  }
  if (snapshot.account) verifyAccount(snapshot.account, state, eq);
  for (const ticket of snapshot.tickets) {
    const b = state.bookings[ticket.ref], phase = phaseOf(state, b);
    eq('ticket QR matches booking phase', ticket.ref, ticket.qr, phase === 'booked');
    if (phase !== 'booked') eq('inactive ticket gives the current status', ticket.ref,
      ticket.detail.length > 0 && !/check-in code|your place is held|your pass is ready/i.test(ticket.title), true);
    if (phase === 'no-show') {
      eq('no-show ticket status', ticket.ref, ticket.title, 'Missed');
      eq('no-show ticket explains why it ended', ticket.ref, ticket.detail.startsWith('The resort marked this booking as missed.'), true);
      if (b.settle?.refund) eq('no-show ticket explains refund', ticket.ref, /refund|sending|back|put back|collect/i.test(ticket.detail), true);
      if (b.settle?.voucher) eq('no-show ticket explains voucher', ticket.ref, /voucher/i.test(ticket.detail), true);
      if (b.settle?.kept) eq('no-show ticket explains kept amount', ticket.ref, /kept/i.test(ticket.detail), true);
    }
  }
  if (snapshot.takings) verifyTakings(snapshot.takings, bookings, eq, state);
  return issues;
}

function verifyBookingTransition(state, previous, b, before, eq) {
  const service=state.services[b.serviceId], session=state.sessions[b.sessionId];
  if (!before) {
    // r9 B8: a member's discount is snapshotted on every new booking (Shop and desk) and the total reconciles
    const list=b.unitPrice*b.guests, pct=memberPctOf(state,b.customerId);
    // r13: the snapshot also names the plan the guest held when booking
    eq('member discount snapshot',b.ref,[b.unitPrice,b.discount?.pct??0,b.discount?.amount??0,b.total,b.discount?.plan??null],
      [service.price,pct,memberOff(list,pct),list-memberOff(list,pct),memberOff(list,pct)?state.customers[b.customerId].membership.name:null]);
  }
  if (!before && b.source==='online') {
    const full=b.total;
    const deposit=depositOn(service.policy.deposit,b.total,b.guests);
    const expected=b.terms.payment==='full'?full:b.terms.payment==='deposit'?deposit:0;
    eq('whole-party deposit snapshot',b.ref,b.terms.depositTotal,deposit);
    if(b.terms.payment==='deposit')eq('new deposit is payable',b.ref,deposit>=1&&deposit<full,true);
    eq('online initial payment',b.ref,sum(b.payments,p=>p.amount),expected);
    const validity=service.policy.passDays;
    const until=b.type==='open'&&validity ? Math.floor(b.createdAt/1440)+validity : null;
    eq('open-pass validity at purchase',b.ref,b.validUntil,until);
  }
  if (before?.type==='open' && b.type==='open' && b.validUntil!==before.validUntil) {
    eq('only an expired pass can be extended',b.ref,expired(state,before),true);
    eq('new pass expiry is measured from today',b.ref,[30,60,90].includes(b.validUntil-Math.floor(state.now/1440)),true);
  }
  if (!before && b.source==='phone') {
    // r9 B2: the desk books ahead whenever check-in for the chosen session is not open yet, later today included
    eq('desk booking ahead holds a seat before check-in opens',b.ref,!!session && session.day===b.day && (b.day>0 || b.createdAt<startMinute(session)-60) && b.status==='booked' && !b.checkedInAt,true);
    eq('phone booking payment',b.ref,[0,b.total].includes(sum(b.payments,p=>p.amount)),true);
    eq('phone booking was on sale',b.ref,service.schedule.days.includes(b.day) && service.schedule.times.includes(session?.time),true);
  }
  if (session && ['queued','checked-in'].includes(b.status) && b.status!==before?.status && !b.late) {
    const instant=b.status==='queued'?b.queuedAt:b.checkedInAt;
    eq('arrival accepts only open sessions',b.ref,session.day===0 && instant>=startMinute(session)-60 && instant<endMinute(state,session),true);
    eq('expired pass was not used',b.ref,b.type==='open' && b.validUntil!=null && instant>=(b.validUntil+1)*1440,false);
    if ((!before && b.source === 'walk-in') || (before?.status === 'booked' && !before.sessionId)) {
      const {left, limit, queued} = seatInfo(previous, session.id);
      const expected = arrivalPlacement(service.policy.queue, left, limit, queued.length, b.guests);
      eq('unscheduled arrival honors waiting queue', b.ref, b.status === 'queued' ? 'queue' : 'seat', expected);
    }
  }
  if (before?.status==='booked' && b.status==='booked' && b.type!=='open' && (before.day!==b.day || before.sessionId!==b.sessionId)) {
    eq('move preserves total and receipts',b.ref,[b.total,b.payments],[before.total,before.payments]);
    const starts=session?[startMinute(session)]:service.schedule.times.map(t=>minute(b.day,t));
    eq('move stays on sale',b.ref,service.schedule.days.includes(b.day) && starts.some(t=>t>state.now),true);
    if (session) eq('timed move day and time',b.ref,session.day===b.day && service.schedule.times.includes(session.time),true);
  }
}
function verifyDatedPassCapacity(state, previous, eq) {
  const relevant = v => JSON.stringify([v.kind, v.capacity, v.duration, v.schedule, v.policy.queue]);
  for (const v of all(state.services)) {
    if (!previous.services[v.id]) continue;
    const plansChanged = all(state.sessions).some(s => s.serviceId === v.id && previous.sessions[s.id] &&
      JSON.stringify([s.limit,s.plan]) !== JSON.stringify([previous.sessions[s.id].limit,previous.sessions[s.id].plan]));
    const policyChanged = relevant(v) !== relevant(previous.services[v.id]);
    for (const [day, parties] of passGroups(state, v.id)) {
      const kept = parties.some(b => previous.bookings[b.ref]?.status === 'queued');
      if (!plansChanged && !policyChanged && !kept) continue;
      eq('Paid dated parties fit remaining sessions', v.id + ' day ' + day,
        canFitParties(parties.map(b => b.guests), passSeats(state, v, day), v.policy.queue), true);
    }
  }
}

const roomSeats = {'Main pavilion':8, 'Garden studio':4, 'Sea sala':12, 'Treatment room':1};
function scheduledSessions(state, v) {
  const listed = v.draft && !v.policy.listed ? [] : v.schedule.days.flatMap(day => v.schedule.times.map(time =>
    sessionOf(state, `${v.id}|${day}|${time}`)));
  const retained = all(state.sessions).filter(s => s.serviceId === v.id && !listed.some(x => x.id === s.id) &&
    (s.frozen || all(state.bookings).some(b => b.sessionId === s.id && !endedStatus.has(b.status) &&
      b.status !== 'completed' && (b.status !== 'checked-in' || state.now < endMinute(state,s)))));
  return [...listed, ...retained];
}
function phaseOf(state, b) {
  if (!b) return 'unavailable';
  const s = state.sessions[b.sessionId], v = state.services[b.serviceId];
  const visits = b.type === 'dated' && !s ? scheduledSessions(state, v).filter(s => s.day === b.day) : [];
  const end = s ? endMinute(state, s) : b.type !== 'dated' ? Infinity :
    visits.length ? Math.max(...visits.map(s => endMinute(state,s))) : (b.day+1)*1440;
  const expiry = b.type === 'open' && b.validUntil != null ? (b.validUntil+1)*1440 : Infinity;
  return guestTicketPhase(b.status, state.now, end, expiry);
}
function passGroups(state, id) {
  const groups = new Map();
  for (const b of all(state.bookings)) {
    if (b.serviceId !== id || b.type !== 'dated' || b.sessionId || phaseOf(state, b) !== 'booked' ||
        sum(b.payments, p => p.amount) <= 0) continue;
    if (!groups.has(b.day)) groups.set(b.day, []);
    groups.get(b.day).push(b);
  }
  return groups;
}
function passSeats(state, v, day) {
  const schedule = all(state.services).flatMap(service => scheduledSessions(state, service)).map(s => ({
    ...s, rows: s.frozen?.plan ?? s.plan ?? state.services[s.serviceId].schedule.plan,
  }));
  return schedule.filter(s => s.serviceId === v.id && s.day === day && endMinute(state,s) > state.now).flatMap(s => {
    const {limit, left} = seatInfo(state,s.id), duration = s.frozen?.duration ?? v.duration;
    const enoughRoom = Array.from({length:Math.ceil(duration/5)}, (_, i) => i*5).every(t => {
      const active = s.rows.filter(([,from,to]) => from <= t && t < to).map(([name]) => name);
      return active.length === new Set(active).size && active.some(name => !(name in roomSeats)) &&
        sum(active, name => roomSeats[name] ?? 0) >= limit;
    });
    const start = startMinute(s);
    const clashes = schedule.some(x => x.id !== s.id && s.rows.some(([name,from,to]) => {
      const otherStart = startMinute(x);
      return x.rows.some(([other,a,b]) => name === other && start+from < otherStart+b && otherStart+a < start+to);
    }));
    if (!enoughRoom || clashes || s.rows.some(([,from,to]) => from >= to || to > duration)) return [];
    return [Math.max(0, v.policy.queue === 'off' ? left : limit)];
  });
}
function verifyResources(state,eq) {
  const byResource=new Map();
  for(const s of Object.values(state.sessions)){
    const v=state.services[s.serviceId];
    const live=!v.draft&&v.schedule.days.includes(s.day)&&v.schedule.times.includes(s.time);
    if(!s.frozen&&!live)continue;
    if(endMinute(state,s)<=state.now)continue;
    const assignment = s.frozen?.plan ?? s.plan ?? v.schedule.plan;
    const { limit } = seatInfo(state, s.id);
    const duration = s.frozen?.duration ?? v.duration;
    for (const minute of new Set([0, ...assignment.flatMap(([,from,to]) => [from,to])])) {
      if (minute >= duration) continue;
      const resources = new Set(assignment.filter(([,from,to]) => from <= minute && minute < to).map(([name]) => name));
      eq('effective room capacity', s.id + ' +' + minute, sum([...resources], name => roomSeats[name] ?? 0) >= limit, true);
    }
    for(const [name,from,to] of assignment){
      const block={id:s.id,from:startMinute(s)+from,to:startMinute(s)+to};
      const peers=byResource.get(name)??[];
      for(const other of peers)if(block.id!==other.id){
        eq('resource overlap',name,block.from<other.to && other.from<block.to,false);
      }
      peers.push(block);
      byResource.set(name,peers);
    }
  }
}

function verifyReceipts(check, subject, rendered, expected, eq, posTakings = false) {
  const amounts = items => sorted(items.map(([id, amount]) => `${id}:${amount}`));
  eq(check, subject, amounts(rendered.map(([id, money]) => [id, amt(money)])),
    amounts(expected.map(p => [p.receipt, p.amount])));
  const byId = new Map(expected.map(p => [p.receipt, p]));
  for (const [id, , label] of rendered) {
    const p = byId.get(id);
    if (!p) continue;
    eq(check, id + ' method', label.includes(p.method), true);
    eq(check, id + ' channel', label.includes(p.channel === 'online' ? 'Online' : posTakings ? 'Shop' : 'At the'), true);
  }
}
function verifyAccount(account, state, eq) {
  const b = state.bookings[account.ref];
  const expected = moneyOf(b);
  eq('expiry notice',b.ref,account.expiredNotice,b.status==='booked'&&expired(state,b));
  eq('My account offers a code only for booked visits', b.ref, account.codeAction, phaseOf(state,b) === 'booked');
  const session=state.sessions[b.sessionId];
  // r9 B6: a paid guest the queue never seated (session over, still queued) may ask the resort; nothing else after start
  const unseated=b.status==='queued'&&session&&state.now>=endMinute(state,session)&&(m=>m.paid-m.refunded>0)(moneyOf(b))&&!activeRequest(b);
  if (session&&state.now>=startMinute(session)) eq('guest actions after start',b.ref,account.guestActions,unseated?['ask-open']:[]);
  const values = accountingFields.map((label, index) =>
    amt(account.values[label]) ?? ([2, 3].includes(index) ? 0 : null));
  eq('My account money', b.ref, account.money, expected);
  eq('My account displayed amounts', b.ref, values, all(expected));
  verifyReceipts('My account receipts', b.ref, account.receipts, b.payments, eq);
  eq('My account pending receipts', b.ref,
    sorted(Object.entries(account.pending).map(([id, amount]) => `${id}:${amt(amount)}`)),
    sorted((b.pending ?? []).map(p => `${p.id}:${-p.amount}`)));
}
function verifyTakings(takings, bookings, eq, state) {
  const receipts = bookings.flatMap(b => b.payments.filter(p => p.at >= 0 && p.at < 1440));
  // vouchers aren't cash (r8): voucher payments and refunds stay out of Collected and are totalled apart
  const by = predicate => sum(receipts.filter(predicate), p => p.amount);
  const cash = p => p.method !== 'Voucher';
  const totals = {
    total: by(cash), cash: by(p => p.method === 'Cash'), card: by(p => p.method === 'Card'),
    pp: by(p => p.method === 'PromptPay'), online: by(p => cash(p) && p.channel === 'online'),
    shop: by(p => cash(p) && p.channel === 'shop'), refunds: by(p => cash(p) && p.amount < 0),
    pending: sum(bookings, b => moneyOf(b).refundPending), voucher: by(p => !cash(p)),
    issued: sum(all(state.vouchers ?? {}).filter(v => v.issuedAt >= 0 && v.issuedAt < 1440), v => v.amount),
  };
  const due = {}, missed = {}, closed = {};
  let paidMissed = 0;
  for (const b of bookings) {
    const session = state.sessions[b.sessionId];
    if (session ? session.day !== 0 : b.type !== 'dated' || b.day !== 0) continue;
    const end = session ? endMinute(state, session) : Math.max(...all(state.sessions)
      .filter(s => s.serviceId === b.serviceId && s.day === b.day && (s.frozen ||
        state.services[s.serviceId].schedule.days.includes(s.day) && state.services[s.serviceId].schedule.times.includes(s.time)))
      .map(s => endMinute(state, s)));
    const {paid,refunded,stillToPay} = moneyOf(b);
    if (b.status === 'booked' && state.now >= (Number.isFinite(end) ? end : 1440)) {
      missed[b.ref] = [paid-refunded,stillToPay]; paidMissed += paid-refunded;
    } else if (b.status === 'queued' && state.now >= end) {
      if (paid > refunded) closed[b.ref] = paid-refunded;
    } else if (['booked','queued','checked-in'].includes(b.status) && stillToPay > 0) {
      due[b.ref] = stillToPay;
    }
  }
  totals.missed = paidMissed;
  totals.due = sum(Object.values(due), x => x);
  for (const [key, expected] of Object.entries(totals)) eq('Takings ' + key, 'Saturday', amt(takings.values[key]), expected);
  const entries = (rows, value) => Object.entries(rows).sort(([a],[b]) => a.localeCompare(b)).map(([ref,text]) => [ref,value(text)]);
  eq('Takings due list', 'Saturday', entries(takings.due,amt), entries(due,x=>x));
  eq('Takings missed list', 'Saturday', entries(takings.missed,text => text.split(' · ').map(x => amt(x.replace(/^(Paid|Due) /,'')))), entries(missed,x=>x));
  eq('Takings closed queue list', 'Saturday', entries(takings.closed,amt), entries(closed,x=>x));
  verifyReceipts('Takings receipts', 'Saturday', takings.receipts, receipts, eq, true);
}

function verifyRecord(snapshot, ref, account) {
  const issues = [];
  const eq = (check, subject, actual, expected) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) issues.push(new Violation(check, subject, actual, expected));
  };
  const { state, record } = snapshot;
  const b = state.bookings[ref];
  if (!record || !Object.hasOwn(record.rows, ref)) {
    eq('POS customer record booking', ref, record?.rows[ref] ?? null, 'booking row');
    return issues;
  }
  const paidOut = record.receipts.filter(([, , label]) => label.includes(ref));
  eq('Guest/POS booking money', ref, record.rows[ref], account.money);
  verifyReceipts('POS customer record receipts', ref, paidOut, b.payments, eq);
  const mine = all(state.bookings).filter(other => other.customerId === b.customerId), money = mine.map(moneyOf);
  // Spent counts real money only (r8): voucher payments and voucher refunds are left out
  eq('POS customer money totals', b.customerId, record.values.map(amt), [
    sum(mine, o => sum(o.payments.filter(p => p.method !== 'Voucher'), p => p.amount)) - sum(money, m => m.refundPending),
    sum(money, m => m.stillToPay), sum(money, m => m.refundPending),
  ]);
  return issues;
}

class Driver {
  constructor(page, seed, coverage) {
    this.page = page;
    this.random = rng(seed);
    this.coverage = coverage;
    this.errors = [];
    this.recorded = null;
    this.observe = null;
    this.compared = new Set();
    page.on('console', message => {
      if (message.type() === 'error') this.errors.push('console: ' + message.text());
    });
    page.on('pageerror', error => this.errors.push('pageerror: ' + error.message));
  }
  pick(list) {
    return list[Math.floor(this.random() * list.length)];
  }
  prefer(list, score) {
    const weighted = list.flatMap(item => Array.from({ length: score(item) }, () => item));
    return this.pick(weighted);
  }
  cover(name) {
    this.coverage.set(name, (this.coverage.get(name) ?? 0) + 1);
  }
  async fresh() {
    this.compared.clear();
    if (this.page.url() === 'about:blank' || this.errors.length) {
      this.errors.length = 0;
      await this.page.goto(url + '#shop');
    } else {
      for (let i = 0; i < 2; i++) await this.maybe('#overlay .ov-head ' + action('close'));
      await this.go('shop');
    }
    await this.do({ kind: 'click', selector: action('reset') });
    return this.read();
  }
  read() {
    return this.page.evaluate(readPage, storageKey);
  }
  async do(op) {
    if (!await this.page.evaluate(controls, op)) throw new Unavailable(JSON.stringify(op));
    if (this.recorded) {
      this.recorded.push(op);
      await this.observe?.(op);
    }
  }
  click(selector) {
    return this.do({ kind: 'click', selector });
  }
  fill(selector, value) {
    return this.do({ kind: 'fill', selector, value: String(value) });
  }
  select(selector, value) {
    return this.do({ kind: 'select', selector, value: String(value) });
  }
  choices(selector) {
    return this.page.evaluate(controls, { kind: 'choices', selector });
  }
  async exists(selector) {
    return (await this.choices(selector)).length > 0;
  }
  async maybe(selector) {
    if (await this.exists(selector)) await this.click(selector);
  }
  async chooseAction(name, scope = '', exclude = () => false) {
    const options = (await this.choices(scope + action(name))).filter(option => !option.selected && !exclude(option.value));
    const option = this.pick(options);
    if (option) await this.click(scope + action(name, option.value));
    return option?.value;
  }
  go(route) {
    return this.click('.db ' + action('go', route));
  }
  close() {
    return this.click('#overlay .ov-head ' + action('close'));
  }
  async booking(ref) {
    await this.go('account');
    await this.click('#app ' + action('acct-tab', 'bookings'));
    await this.click(`[data-booking="${ref}"]`);
  }
  async check(snapshot, previous) {
    const issues = verify(snapshot, previous, this.errors);
    if (!snapshot.account || snapshot.dialog || guestOnly) return issues;
    const { account, state } = snapshot;
    if (!state?.bookings[account.ref]) return issues;
    const customer = state.bookings[account.ref].customerId;
    const key = JSON.stringify([account.ref, all(state.bookings).filter(b => b.customerId === customer), account.money]);
    if (this.compared.has(key)) return issues;
    const recorded = this.recorded;
    this.recorded = null;
    try {
      await this.go('pos');
      await this.fill('#pos-search', account.ref);
      await this.click(`.results ${row(account.ref)} ` + action('record', customer));
      const pos = await this.read();
      issues.push(...verify(pos, state, this.errors), ...verifyRecord(pos, account.ref, account));
      await this.close();
      await this.click('.results ' + action('clear-search'));
      await this.booking(account.ref);
      this.compared.add(key);
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      issues.push(new Violation('POS customer record navigation', account.ref, error.message, 'reachable record'));
    } finally {
      this.recorded = recorded;
    }
    return issues;
  }

  async payment() {
    if (await this.exists('#pay-use-voucher') && this.random() < 0.4) {
      await this.click('#pay-use-voucher');
      if (await this.exists(overlay('pay-voucher-only'))) {
        await this.click(overlay('pay-voucher-only'));
        this.cover('Balance by voucher');
        return;
      }
      this.cover('Balance voucher split');
    }
    await this.chooseAction('pay-tab', '#overlay ', () => this.random() < 0.25);
    if (await this.exists(overlay('card-pay'))) {
      if (this.random() < 0.35) {
        await this.click(overlay('card-decline'));
        this.cover('Declined Card');
      }
      await this.click(overlay('card-pay'));
      this.cover('Online Card');
    } else if (await this.exists(overlay('pp-confirm'))) {
      await this.click(overlay('pp-confirm'));
      this.cover('Online PromptPay');
    }
  }
  async shop(state) {
    const offers = all(state.services).filter(v => v.policy.listed).flatMap(v =>
      Object.entries(v.policy.terms).filter(([type, term]) => term && canBook(state, v, type))
        .map(([type, term]) => ({ v, type, term })));
    const offer = this.prefer(offers, x => this.coverage.has(`${x.type}/${x.term}`) ? 2 : 5);
    await this.go('shop');
    if (!await this.exists(action('book'))) await this.go('shop');
    if (!offer) return;
    const { v, type, term } = offer;
    await this.click(action('book', v.id));
    await this.maybe(action('type', type) + ':not([aria-pressed=true])');
    const days = await this.choices(action('day'));
    const usable = days.filter(d => type !== 'timed' || v.schedule.times.some(time =>
      minute(Number(d.value), time) > state.now && seatInfo(state, `${v.id}|${d.value}|${time}`).left > 0));
    const day = this.prefer(usable, d => d.value === '0' ? 3 : 1);
    if (day && !day.selected) await this.click(action('day', day.value));
    await this.chooseAction('slot');
    const extraGuests = this.pick([0, 0, 1, 2]);
    for (let i = 0; i < extraGuests; i++) await this.maybe(action('guests', 1));
    await this.click(action('to-details'));
    await this.useVoucher('#f-voucher');
    await this.chooseAction('method', '#app ', () => this.random() < 0.5);
    await this.click(action('checkout'));
    await this.payment();
    if (await this.exists('#confirm-ref')) this.cover(`${type}/${term}`);
  }
  async account(state) {
    const bookings = all(state.bookings).filter(b => b.customerId === 'c1');
    // Give fresh and actionable bookings more attention while retaining history coverage.
    const b = this.prefer(bookings, b => endedStatus.has(b.status) || b.status === 'completed' ? 1 :
      activeRequest(b) ? 2 : Number(b.ref.slice(3)) >= state.seq.ref - 3 ? 7 : 4);
    await this.booking(b.ref);
    const names = ['paybal-open', 'resched-open', 'cancel-open', 'ask-open'];
    if (Number(b.ref.slice(3)) % 3 === 0) names.push('code-open');
    const choices = (await Promise.all(names.map(async name =>
      (await this.choices(action(name))).map(option => ({ name, ...option }))))).flat();
    const choice = this.pick(choices);
    if (!choice) return;
    await this.click(action(choice.name, choice.value));
    switch (choice.name) {
      case 'code-open':
        this.cover('Open check-in code');
        break;
      case 'paybal-open':
        await this.payment();
        if (await this.exists('#overlay .ov-head ' + action('close'))) await this.close();
        this.cover('Pay balance online');
        break;
      case 'cancel-open':
        await this.click(overlay('cancel-confirm', b.ref));
        this.cover('Guest cancel');
        break;
      case 'resched-open':
        await this.move('Guest move');
        break;
      case 'ask-open': {
        const kind = choice.value.split(':')[0];
        if (kind === 'change') {
          const [days] = await this.choices('#ask-day');
          if (days?.options.length > 1 && this.random() < 0.8) {
            await this.select('#ask-day', this.pick(days.options.slice(1)));
          }
          const [times] = await this.choices('#ask-time');
          if (times?.options.length > 1 && this.random() < 0.45) {
            await this.select('#ask-time', this.pick(times.options.slice(1)));
          }
        }
        if (this.random() < 0.5) await this.fill('#ask-msg', 'Please help with my reservation.');
        await this.click(overlay('ask-send', choice.value));
        this.cover('Ask to ' + kind);
        break;
      }
    }
  }
  async move(label) {
    await this.chooseAction('resched-day', '#overlay ', () => this.random() < 0.45);
    await this.chooseAction('resched-slot', '#overlay ', () => this.random() < 0.45);
    if (await this.exists(overlay('resched-confirm'))) {
      await this.click(overlay('resched-confirm'));
      this.cover(label);
    } else {
      await this.close();
    }
  }
  // r8 settle sheet (staff cancel, no-show, expired pass, queue): a preset, or a random refund/voucher split
  async staffCancel(label = 'Settle') {
    if (!await this.exists(overlay('settle-confirm'))) return;
    const paid = amt(await this.page.evaluate(() => document.querySelector('#overlay fieldset legend')?.textContent ?? ''));
    if (paid > 0 && this.random() < 0.3 && await this.exists('#settle-refund')) {
      const refund = Math.floor(this.random() * (paid + 1)), voucher = Math.floor(this.random() * (paid - refund + 1));
      await this.fill('#settle-refund', String(refund));
      await this.fill('#settle-voucher', String(voucher));
      this.cover(label + ' split');
    } else {
      const preset = await this.chooseAction('settle-preset', '#overlay ', () => this.random() < 0.4);
      this.cover(`${label} ${preset ?? 'suggested'}`);
    }
    if (await this.exists(overlay('settle-confirm'))) await this.click(overlay('settle-confirm'));
  }
  async useVoucher(selector) {
    if (this.random() < 0.4 && await this.exists(selector)) {
      await this.click(selector);
      this.cover('Voucher tender');
    }
  }
  async collect(kind) {
    await this.useVoucher(kind === 'walkin' ? '#wi-use-voucher' : '#pos-voucher');
    await this.chooseAction('pos-method', '#overlay ', () => this.random() < 0.35);
    const [cash] = await this.choices('#tendered');
    if (cash) {
      const amounts = await this.choices(overlay('tender'));
      await this.click(overlay('tender', this.pick(amounts).value));
    }
    const selector = kind === 'walkin' ? overlay('wi-collect') :
      overlay('pos-collect') + ':not([data-value])';
    const only = kind !== 'walkin' && this.random() < 0.26 && await this.exists(overlay('pos-collect', 'only'));
    if (only || await this.exists(selector)) {
      const methods = await this.choices(overlay('pos-method'));
      await this.click(only ? overlay('pos-collect', 'only') : selector);
      this.cover('Desk ' + (methods.find(m => m.selected)?.value ?? 'Voucher'));
      if (only) this.cover('Collect only');
      this.cover(kind);
    } else if (await this.exists(overlay('pos-checkin-unpaid'))) {
      await this.click(overlay('pos-checkin-unpaid'));
      this.cover('Check in without collection');
    }
  }
  async walkin(state) {
    const available = all(state.services).flatMap(v => v.schedule.days.includes(0) ?
      v.schedule.times.filter(time => placement(state, v, time, 1)).map(time => ({ v, time })) : []);
    const target = this.pick(available);
    if (!target) return;
    const { v, time } = target;
    await this.click(action('walkin'));
    await this.click(overlay('wi-svc', v.id));
    await this.click(overlay('wi-session', `${v.id}|0|${time}`));
    const party = this.pick([1, 1, 2, 3]);
    for (let n = 2; n <= party && placement(state, v, time, n); n++) await this.maybe(overlay('wi-guests', 1));
    if (this.random() < 0.22) {
      await this.fill('#wi-name', state.customers.c1.name);
      if (state.seq.ref % 2 === 0) {
        await this.fill('#wi-phone', state.customers.c1.phone.replace(/^\+66\s*/, '0'));
        this.cover('Desk member matched by phone');
      } else {
        await this.click(overlay('wi-customer', 'c1'));
      }
    } else {
      await this.fill('#wi-name', `Fuzz Guest ${state.seq.ref}`);
    }
    await this.collect('walkin');
  }
  async phoneBooking(state) {
    const candidates=all(state.services).filter(v=>!v.draft&&v.policy.shop.length).flatMap(v=>
      v.schedule.days.flatMap(day=>v.schedule.times
        .filter(time=>(day>0||minute(0,time)-60>state.now)&&seatInfo(state,`${v.id}|${day}|${time}`).left>0).map(time=>({v,day,time}))));
    const c=this.pick(candidates);
    if(!c)return;
    await this.click(action('walkin'));
    await this.click(overlay('wi-svc',c.v.id));
    await this.click(overlay('wi-day',c.day));
    await this.click(overlay('wi-session',`${c.v.id}|${c.day}|${c.time}`));
    if(c.day===0)this.cover('Book ahead later today');
    await this.fill('#wi-name',`Phone Fuzz ${state.seq.ref}`);
    if(this.random()<0.5){
      await this.click(overlay('wi-pay','later'));
      await this.click(overlay('wi-collect'));
      this.cover('Phone booking unpaid');
    }else{
      await this.collect('walkin');
      this.cover('Phone booking prepaid');
    }
  }
  async chase() {
    await this.click(action('chase-open'));
    const names = ['staff-change', 'staff-cancel', 'chase-decline', 'refund-sent', 'refund-replied', 'refund-noreply', 'pass-extend', 'pass-settle', 'q-refund', 'q-keep'];
    const options = (await Promise.all(names.map(async name =>
      (await this.choices(overlay(name))).map(option => ({ name, ...option }))))).flat();
    const choice = this.prefer(options, option => option.name === 'chase-decline' ? 1 : 3);
    if (!choice) return;
    await this.click(overlay(choice.name, choice.value));
    if (choice.name === 'staff-cancel') await this.staffCancel();
    if (choice.name === 'staff-change') await this.move('Staff move');
    if (choice.name === 'pass-extend') await this.extend();
    if (choice.name === 'pass-settle') await this.staffCancel('Settle expired');
    if (choice.name === 'q-refund') await this.staffCancel('Settle unseated');
    if (choice.name === 'chase-decline') {
      await this.fill('#decline-reply', 'We could not make that change today.');
      await this.click(overlay('chase-decline-send', choice.value));
    }
    this.cover(choice.name);
  }
  async pos(state) {
    await this.go('pos');
    const waiting = all(state.bookings).some(b => activeRequest(b) || b.pending?.length);
    const queues = all(state.sessions).filter(s => seatInfo(state, s.id).queued.length > 0);
    const mode = this.pick(['roster', 'roster', 'roster', 'walkin', 'walkin', 'phone',
      ...(waiting ? ['chase', 'chase', 'chase'] : []), ...(queues.length ? ['queue', 'queue'] : [])]);
    if (mode === 'walkin') await this.walkin(state);
    if (mode === 'phone') await this.phoneBooking(state);
    if (mode === 'chase') await this.chase();
    if (mode === 'queue') {
      const session = this.pick(queues);
      await this.click(action('pos-day', session.day));
      await this.maybe(action('pos-filter', 'all') + ':not([aria-pressed=true])');
      await this.click(action('pos-session', session.id));
      const next = action('call-next', session.id);
      const remove = (await this.choices('[data-q] ' + action('q-remove') + ', [data-q] ' + action('q-refund')));
      if (await this.exists(next) && (!remove.length || this.random() < 0.60)) {
        await this.click(next);
        this.cover('Call next');
        if (await this.exists('#pay-when')) await this.collect('Collect and call');
      } else if (remove.length) {
        const b = this.pick(remove);
        const name = await this.exists(action('q-remove', b.value)) ? 'q-remove' : 'q-refund';
        await this.click(action(name, b.value));
        this.cover('Queue remove');
        if (this.random() < 0.25 && await this.exists(overlay('q-keep', b.value))) {
          await this.click(overlay('q-keep', b.value));
          this.cover('Queue keep as pass');
        } else {
          await this.staffCancel();
        }
      }
    }
    if (mode === 'roster') await this.staffBooking(state);
    // A normal workflow can leave two layers (To chase plus a resolution).
    for (let i = 0; i < 2; i++) await this.maybe('#overlay .ov-head ' + action('close'));
  }
  async extend() {
    await this.chooseAction('extend-days', '#overlay ', () => this.random() < 0.5);
    await this.click(overlay('extend-confirm'));
    this.cover('Extend pass');
  }
  async staffBooking(state) {
    const options = all(state.bookings).filter(b => b.status === 'booked' ||
      (['checked-in', 'queued'].includes(b.status) && moneyOf(b).stillToPay > 0));
    const b = this.prefer(options, b => activeRequest(b) ? 8 :
      b.customerId === 'c1' ? 4 : b.day === 0 || b.type === 'open' ? 3 : 1);
    if (!b) return;
    let scope = '.results ';
    if (b.sessionId && takesSeat(b) && b.day >= 0 && this.random() < 0.45) {
      await this.click(action('pos-day', b.day));
      await this.click(action('pos-session', b.sessionId));
      scope = '.roster ';
    } else {
      await this.fill('#pos-search', b.ref);
    }
    const prefix = scope + row(b.ref) + ' ';
    await this.maybe(prefix + 'summary');
    const optionsByName = await Promise.all(['checkin', 'collect', 'staff-cancel', 'noshow', 'chase-focus', 'staff-move', 'pass-extend', 'pass-settle']
      .map(async name => [name, await this.choices(prefix + action(name, b.ref))]));
    const optionsShown = optionsByName.filter(([, actions]) => actions.length);
    const chosen = this.prefer(optionsShown, ([name]) => name === 'staff-cancel' ? 1 : name === 'checkin' ? 4 : 2);
    if (!chosen) return;
    const [name, [control]] = chosen;
    await this.click(prefix + action(name, b.ref));
    if (name === 'staff-cancel') await this.staffCancel();
    if (name === 'checkin' || name === 'collect') {
      const late = control.text.startsWith('Late');
      if (await this.exists('#pay-when')) {
        await this.collect(late ? 'Late check-in collection' : name === 'collect' ? 'Collect only' : 'Check-in collection');
      }
      this.cover(late ? 'Late check-in' : name);
    }
    if (name === 'noshow') { await this.staffCancel('No-show settle'); this.cover('No-show'); }
    if (name === 'staff-move') await this.move('Staff move (menu)');
    if (name === 'pass-extend') await this.extend();
    if (name === 'pass-settle') await this.staffCancel('Settle expired');
  }
  async settings(state) {
    await this.go('settings');
    const v = this.pick(all(state.services));
    await this.click(action('set-svc', v.id));
    const proposed = structuredClone(v);
    const { terms, queue, deposit, cancel } = v.policy;
    const kind = this.pick(['price', 'deposit', 'type', 'type', 'queue', 'days', 'duration', 'resources', 'member']);
    if (kind === 'member') {
      await this.select('#demo-plan', this.pick(['0', '5', '10', '15', '20'].filter(n => n !== String(memberPctOf(state, 'c1')))));
      this.cover('Settings membership plan');
      return;
    }
    if (kind==='duration') await this.select('#s-duration',this.pick(['30','45','60','75','90','120']));
    if (kind==='resources') {
      const [rooms]=await this.choices('#pl-set-0-0');
      if(rooms?.options.length)await this.select('#pl-set-0-0',this.pick(rooms.options));
    }
    if (kind === 'price') {
      await this.fill('#s-price', v.price + this.pick([25, 50, 100]));
    }
    if (kind === 'deposit') {
      if (await this.exists('#s-depval')) {
        const value = deposit.kind === 'percent' ? (deposit.value === 35 ? 45 : 35) :
          (deposit.value === 180 ? 240 : 180);
        await this.fill('#s-depval', value);
      } else {
        const type = this.pick(Object.keys(terms).filter(t => terms[t]));
        await this.select('#s-term-' + type, 'deposit');
      }
    }
    if (kind === 'type') {
      const options = Object.keys(terms).flatMap(type =>
        ['', 'full', 'deposit', 'shop'].filter(term => term !== terms[type] &&
          (term || Object.values(terms).filter(Boolean).length > 1) &&
          (terms[type] !== 'deposit' || term === 'deposit' || cancel.late !== 'keep-deposit' ||
            Object.values(terms).filter(t => t === 'deposit').length > 1)).map(term => ({ type, term })));
      const { type, term } = this.prefer(options, x => this.coverage.has(`${x.type}/${x.term}`) ? 1 : 3);
      if (!!terms[type] !== !!term) await this.click('#s-on-' + type);
      if (term) await this.select('#s-term-' + type, term);
    }
    if (kind === 'queue') {
      proposed.policy.queue = this.pick(['arrival', 'full', 'off'].filter(rule => rule !== queue));
      await this.click('#s-queue-' + proposed.policy.queue);
    }
    if (kind === 'days') {
      const days = [0, 1, 2].filter(day => !v.schedule.days.includes(day) ||
        (v.schedule.days.length > 1 && !all(state.bookings).some(b =>
          b.serviceId === v.id && b.day === day && !advancedStatus.has(b.status)) &&
          !all(state.bookings).some(b => b.serviceId === v.id && b.day === day && b.status === 'checked-in' &&
            (!b.sessionId || state.now < endMinute(state, sessionOf(state, b.sessionId))))));
      if (days.length) {
        const day = this.pick(days);
        proposed.schedule.days = proposed.schedule.days.includes(day) ? proposed.schedule.days.filter(d => d !== day) : [...proposed.schedule.days,day];
        await this.click('#s-day-' + day);
      }
    }
    if (await this.exists(action('save-settings'))) {
      const proposal = {...state, services:{...state.services, [v.id]:proposed}};
      const stranded = [...passGroups(state, v.id)].flatMap(([day, parties]) =>
        canFitParties(parties.map(b => b.guests), passSeats(proposal, proposed, day), proposed.policy.queue) ? [] : parties);
      await this.click(action('save-settings'));
      this.cover('Settings ' + kind);
      if (await this.exists(action('first-error'))) {
        const capacity = await this.page.locator('#e-s-capacity').textContent({timeout: 500}).catch(() => '');
        const protectedRef = capacity.match(/^(AC-\d+) needs \d+ seats? on .*Move or settle that pass before saving\.$/)?.[1];
        if (!['duration','resources'].includes(kind) && !stranded.some(b => b.ref === protectedRef)) {
          throw new Unavailable('Valid Settings edit was rejected: ' + kind + ' on ' + v.id + ' · ' +
            (await this.page.locator('#app .err').allTextContents()).join(' '));
        }
        this.cover('Rejected Settings ' + kind);
        await this.click(action('discard-settings'));
      } else if (stranded.length && !['duration','resources'].includes(kind)) {
        throw new Unavailable('Settings stranded a paid day pass: ' + stranded.map(b => b.ref).join(', '));
      }
    }
  }
  async step(snapshot, step) {
    const { state, clock } = snapshot;
    // Takings always uses Saturday's ledger even when POS is viewing another day.
    if (!guestOnly && step % 10 === 0) {
      if (snapshot.dialog) await this.close();
      await this.go('pos');
      await this.click(action('takings-open'));
      this.cover('Takings');
      return 'Takings';
    }
    if (snapshot.dialog) {
      await this.close();
      return 'Close ' + snapshot.dialog;
    }
    const options = ['shop', 'shop', 'account', 'account', 'switch'];
    if (!guestOnly) options.push('pos', 'pos', 'pos', 'settings');
    const nextClock = clock.find(time => time > state.now);
    if (nextClock != null) options.push('clock');
    const kind = this.pick(options);
    if (kind === 'clock') await this.select('#clock', nextClock);
    else if (kind === 'switch') await this.go(this.pick(routes.filter(route => route !== snapshot.route)));
    else await this[kind](state);
    return kind;
  }
}

function endMinute(state, session) {
  return minute(session.day, session.time) + (session.frozen?.duration ?? state.services[session.serviceId].duration);
}
function canBook(state, v, type) {
  if (type === 'open') return true;
  return v.schedule.days.some(day => v.schedule.times.some(time => minute(day, time) > state.now &&
    ((type === 'dated' && v.policy.queue !== 'off') || seatInfo(state, `${v.id}|${day}|${time}`).left > 0)));
}
function placement(state, v, time, guests) {
  const s = sessionOf(state, `${v.id}|0|${time}`);
  if (startMinute(s)-60>state.now||endMinute(state,s)<=state.now) return false;
  const { left, queued, limit } = seatInfo(state, s.id);
  return ['seat', 'queue'].includes(arrivalPlacement(v.policy.queue, left, limit, queued.length, guests));
}

const signature = issue => issue.check + (issue.actual?.status ? '/' + issue.actual.status : '');
const describe = op => op.kind === 'click' ? op.selector : `${op.kind} ${op.selector} = ${op.value}`;
const line = group => `${group.name}: ${group.ops.map(describe).join(' → ') || '(no action)'}`;
function printTrace(groups) {
  return groups.length ? groups.map((group, index) => `  ${index + 1}. ${line(group)}`).join('\n') : '  (initial state)';
}

function createdIds(previous, current) {
  const bookings = all(current.bookings);
  const oldPending = new Set(all(previous.bookings).flatMap(b => (b.pending ?? []).map(p => p.id)));
  return {
    bookings: bookings.filter(b => !previous.bookings[b.ref]).map(b => b.ref),
    pending: bookings.flatMap(b => (b.pending ?? []).map(p => p.id)).filter(id => !oldPending.has(id)),
  };
}

async function replay(driver, trace, wanted) {
  const original = await driver.fresh();
  let before = original;
  const references = new Map(Object.keys(original.state.bookings).map(ref => [ref, ref]));
  const pending = new Map();
  const rerun = [];
  const rebase = (text, pattern, ids) => text.replace(pattern, id => {
    if (!ids.has(id)) throw new Unavailable('Removed prerequisite ' + id);
    return ids.get(id);
  });
  try {
    for (const [index, group] of trace.entries()) {
      const ops = group.ops.map(op => {
        const rewrite = text => rebase(rebase(text, /\bAC-\d+\b/g, references), /(?<=\|)P\d+\b/g, pending);
        const rebased = { ...op, selector: rewrite(op.selector) };
        if (op.kind === 'fill' && op.selector === '#pos-search') rebased.value = rewrite(op.value);
        return rebased;
      });
      if (!await driver.page.evaluate(controls, ops)) return null;
      rerun.push({ ...group, ops });
      const after = await driver.read();
      const actual = createdIds(before.state, after.state);
      for (const [kind, map] of [['bookings', references], ['pending', pending]]) {
        if (group.created[kind].length === actual[kind].length) {
          group.created[kind].forEach((id, index) => map.set(id, actual[kind][index]));
        }
      }
      if (index === trace.length - 1) {
        const issues = await driver.check(after, before.state);
        if (issues.some(issue => signature(issue) === wanted)) return rerun;
      }
      before = after;
    }
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
  }
  return null;
}

async function shrink(driver, trace, issue) {
  let best = trace.filter(group => group.ops.length);
  let attempts = 0;
  let chunks = 2;
  let rerun = best;
  const wanted = signature(issue);
  const matches = async candidate => {
    attempts++;
    const result = await replay(driver, candidate, wanted);
    if (result) rerun = result;
    return !!result;
  };
  // Start with the last operation and the operations that created its targets.
  // This often drops unrelated bookings before trying contiguous deletions.
  const required = new Set();
  const dependencies = [...best].reverse().filter((group, index) => {
    if (index !== 0 && !group.created.bookings.concat(group.created.pending).some(id => required.has(id))) return false;
    for (const op of group.ops) {
      for (const id of `${op.selector} ${op.value ?? ''}`.match(/\b(?:AC-|P)\d+\b/g) ?? []) required.add(id);
    }
    return true;
  }).reverse();
  if (dependencies.length && dependencies.length < best.length && await matches(dependencies)) best = dependencies;
  // Remove whole operations first, then simplify their choices. A candidate
  // with a missing prerequisite is discarded rather than counted as a failure.
  while (best.length > 1 && attempts < 18) {
    const size = Math.ceil(best.length / chunks);
    let reduced = false;
    for (let index = 0; index < best.length && attempts < 18; index += size) {
      const candidate = best.slice(0, index).concat(best.slice(index + size));
      if (await matches(candidate)) {
        best = candidate;
        chunks = Math.max(2, chunks - 1);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (size === 1) break;
      chunks = Math.min(best.length, chunks * 2);
    }
  }
  if (best.length <= 10) {
    let index = 0;
    while (attempts < 32) {
      const flat = best.flatMap((group, g) => group.ops.map((_, o) => [g, o]));
      if (index >= flat.length) break;
      const [groupIndex, opIndex] = flat[index];
      const candidate = best.map((group, g) => g === groupIndex ?
        { ...group, ops: group.ops.filter((_, o) => o !== opIndex) } : group).filter(group => group.ops.length);
      if (candidate.length && await matches(candidate)) {
        best = candidate;
      } else {
        index++;
      }
    }
  }
  return rerun;
}

async function runSeed(browser, seed) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const coverage = new Map();
  const driver = new Driver(await context.newPage(), seed, coverage);
  const trace = [];
  const failures = new Map();
  const addIssues = (issues, step, prefixLength) => {
    for (const issue of issues) {
      const key = signature(issue);
      if (!failures.has(key)) failures.set(key, { issue, step, prefixLength });
    }
  };
  try {
    let before = await driver.fresh();
    addIssues(await driver.check(before, null), 0);
    for (let step = 1; step <= steps && before.state; step++) {
      const group = { name: 'UI action', ops: [] };
      let current = before;
      driver.recorded = group.ops;
      driver.observe = async () => {
        const after = await driver.read();
        addIssues(verify(after, current.state, driver.errors), step, group.ops.length);
        current = after;
      };
      trace.push(group);
      try {
        group.name = await driver.step(before, step);
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        addIssues([new Violation('UI driver', group.name, error.message, 'available, valid control')], step, group.ops.length);
        break;
      } finally {
        driver.recorded = null;
        driver.observe = null;
        group.created = createdIds(before.state, current.state);
      }
      if (verbose) console.log(`[${width}px seed ${seed} step ${step}] ${line(group)}`);
      addIssues(await driver.check(current, before.state), step, group.ops.length);
      before = current;
    }
    if (!failures.size) console.log(`PASS ${width}px seed ${seed} · ${steps} steps`);
    const reported = [];
    for (const { issue, step, prefixLength } of failures.values()) {
      const prefix = trace.slice(0, step);
      if (step) prefix[step - 1] = { ...prefix[step - 1], ops: prefix[step - 1].ops.slice(0, prefixLength) };
      const minimal = step && issue.check !== 'UI driver' ? await shrink(driver, prefix, issue) : prefix;
      reported.push({ issue, step, minimal });
      console.log(`FAIL ${width}px seed ${seed} step ${step} · ${issue}\nAction trace:\n${printTrace(prefix)}\n` +
        `Minimal trace found (${minimal.length}/${prefix.length} operations):\n${printTrace(minimal)}`);
    }
    return { seed, coverage, failures: reported };
  } finally {
    await context.close();
  }
}

async function verifySharedStorage(browser,seed) {
  const context=await browser.newContext({viewport:{width,height:900}});
  const drivers=await Promise.all([0,1].map(async () => new Driver(await context.newPage(),seed,new Map())));
  const [a,b]=drivers, random=rng(seed);
  const require=(check,actual,expected)=>{
    if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Violation(check,'two tabs',actual,expected);
  };
  async function prepare(driver,service,day,time,useCredit=false){
    await driver.go('shop');
    if(!await driver.exists(action('book')))await driver.go('shop');
    await driver.click(action('book',service));
    await driver.maybe(action('day',day)+':not([aria-pressed=true])');
    await driver.click(action('slot',`${service}|${day}|${time}`));
    await driver.click(action('to-details'));
    if(useCredit)await driver.click('#f-voucher');
    await driver.click(action('checkout'));
  }
  async function settle(driver,ref){
    await driver.go('pos');
    await driver.fill('#pos-search',ref);
    await driver.click('.results '+row(ref)+' summary');
    await driver.click('.results '+row(ref)+' '+action('staff-cancel'));
    await driver.click(overlay('settle-preset','voucher'));
  }
  try{
    const first=(await a.fresh()).state;
    await b.page.goto(url + '#shop');
    const pick=random()<0.5?['10:00','13:00']:['08:00','15:00'];
    await prepare(a,'movement',2,pick[0]);
    await prepare(b,'massage',2,pick[1]);
    await Promise.all([a.click(overlay('pp-confirm')),b.click(overlay('card-pay'))]);
    const sales=(await a.read()).state;
    const newBookings=Object.values(sales.bookings).filter(x=>!first.bookings[x.ref]);
    require('concurrent sale count',newBookings.length,2);
    require('concurrent refs and receipts',[...new Set(newBookings.map(x=>x.ref))].length+
      new Set(newBookings.flatMap(x=>x.payments.map(p=>p.receipt))).size,4);
    await Promise.any(drivers.map(d=>d.page.locator('.db-update').waitFor({timeout:3000})));
    await settle(a,'AC-102');
    await settle(b,'AC-113');
    await Promise.all([a.click(overlay('settle-confirm')),b.click(overlay('settle-confirm'))]);
    const vouchers=(await b.read()).state.vouchers;
    require('concurrent voucher issue sources',Object.values(vouchers).filter(v=>v.from!=='points').map(v=>v.from).sort(),['AC-102','AC-113']);
    await Promise.all(drivers.map(d=>d.close()));

    await a.go('settings');
    await a.click(action('set-svc','massage'));
    // ฿1,500 less Maya's 10% member discount (r9) = ฿1,350, still above her ฿1,300 credit, so card pays the rest
    await a.fill('#s-price',1500);
    await a.click(action('save-settings'));
    // Two quotes each see the same existing voucher credit. Only one can redeem it at that quote.
    await prepare(a,'massage',1,'13:00',true);
    await prepare(b,'massage',1,'15:00',true);
    const beforeCredit=(await b.read()).state;
    await Promise.all(drivers.map(d=>d.click(overlay('card-pay'))));
    const after=await a.read();
    require('only one quoted voucher redemption committed',Object.keys(after.state.bookings).length,Object.keys(beforeCredit.bookings).length+1);
    require('no shared-storage browser errors',drivers.flatMap(d=>d.errors),[]);
    const issues=verify(after,null,[]);
    if(issues.length)throw issues[0];
    console.log(`PASS ${width}px shared storage seed ${seed} · concurrent sales, voucher IDs and credit`);
    return true;
  }catch(error){
    console.log(`FAIL ${width}px shared storage seed ${seed} · ${error}`);
    return false;
  }finally{await context.close()}
}

const started = performance.now();
const browser = await chromium.launch();
const results = [];
let sharedStorageFailed=false;
try {
  if(!guestOnly)for(const seed of [firstSeed,lastSeed].filter((seed,i,a)=>a.indexOf(seed)===i)){
    if(!await verifySharedStorage(browser,seed))sharedStorageFailed=true;
  }
  for (const seed of [...new Set([firstSeed, lastSeed])]) {
    try {
      const cases = await runRound9Fuzz(browser, url, seed, width);
      console.log(`PASS ${width}px round 9 fixtures seed ${seed} · ${cases.map(n => 'A'+n).join(', ')}`);
      const round10 = await runRound10Fuzz(browser, url, seed, width);
      console.log(`PASS ${width}px round 10 fixtures seed ${seed} · ${round10.map(n => 'A'+n).join(', ')}`);
      const round11 = await runRound11Fuzz(browser, url, seed, width);
      console.log(`PASS ${width}px round 11 fixtures seed ${seed} · ${round11.map(n => 'A'+n).join(', ')}`);
      await runRound12NoShowFuzz(browser, url, seed, width);
      console.log(`PASS ${width}px round 12 fixture seed ${seed} · no-show closes both payment sheets`);
    } catch (error) {
      console.log(`FAIL ${width}px fixtures seed ${seed} · ${error.stack}`);
      sharedStorageFailed = true;
    }
  }
  let nextSeed = firstSeed;
  async function worker() {
    while (nextSeed <= lastSeed) {
      const seed = nextSeed++;
      results.push(await runSeed(browser, seed));
    }
  }
  // Seed RNGs and per-seed coverage weights remain independent of worker order.
  const workers = await Promise.allSettled(Array.from({ length: Math.min(2, lastSeed - firstSeed + 1) }, worker));
  for (const result of workers) if (result.status === 'rejected') throw result.reason;
} finally {
  await browser.close();
}
const totals = new Map();
const broken = new Map();
for (const { seed, coverage, failures } of results.sort((a, b) => a.seed - b.seed)) {
  for (const [name, count] of coverage) totals.set(name, (totals.get(name) ?? 0) + count);
  for (const { issue } of failures) {
    const name = signature(issue);
    if (!broken.has(name)) broken.set(name, []);
    broken.get(name).push(seed);
  }
}
console.log(`\n${width}px · ${results.length} seeds · ${results.filter(result => result.failures.length).length} failed · ${((performance.now() - started) / 1000).toFixed(1)}s`);
for (const [name, seeds] of broken) console.log(`  ${name}: seeds ${seeds.join(', ')}`);
console.log('Coverage: ' + [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `${name}=${count}`).join(', '));
if (broken.size || sharedStorageFailed) process.exitCode = 1;
