import { describe, expect, it } from 'vitest';
import type { Id } from '../_generated/dataModel';
import {
  FREEZE, PATH_KIND, PROGRAMME_DEFAULTS, SETTING_KEYS, bahtText, commissionFor, diffProgramme, freezeGroup, getPath,
  offerFor, pathKind, programmeProblems, rateFor, rewardFor, setPath, settingKeyOf, validThaiTaxId,
  type ProgrammeSettings,
} from './referralProgram';

const andaman = 'k_andaman' as Id<'marketingAffiliates'>;
const edit = (fn: (s: ProgrammeSettings) => void): ProgrammeSettings => {
  const copy = structuredClone(PROGRAMME_DEFAULTS);
  fn(copy);
  return copy;
};

describe('programme defaults and bounds', () => {
  it('ships valid defaults in satang and basis points', () => {
    expect(programmeProblems(PROGRAMME_DEFAULTS)).toEqual([]);
    expect(PROGRAMME_DEFAULTS.invites.reward).toEqual({ kind: 'fixed', amount: 50_000 });
    expect(PROGRAMME_DEFAULTS.partners.types.find(t => t.id === 'creator')?.rates.stays).toEqual({ kind: 'percent', bps: 800 });
    expect(PROGRAMME_DEFAULTS.attribution.approveAbove).toBe(500_000);
    expect(PROGRAMME_DEFAULTS.payouts.withholding.find(w => w.payee === 'individual')?.bps).toBeNull();
  });

  it('classifies every setting by who edits it and when it applies', () => {
    for (const key of SETTING_KEYS) {
      expect(PATH_KIND[key]).toBeDefined();
      expect(FREEZE[key]).toBeDefined();
    }
    expect(pathKind('invites.offers.stays')).toBe('money');
    expect(pathKind('partners.types.driver')).toBe('money');
    expect(pathKind('partners.overrides.k1.stays')).toBe('money');
    expect(pathKind('payouts.resortTaxId')).toBe('instant');
    expect(pathKind('attribution.deviceLimit')).toBe('sharing');
    expect(pathKind('portal.mediaKit')).toBe('sharing');
    expect(pathKind('portal.showAmounts')).toBe('instant');
    expect(freezeGroup('payouts.holdDays')).toBe('sale');
    expect(freezeGroup('payouts.payday')).toBe('statement');
    expect(freezeGroup('invites.message')).toBe('display');
    expect(settingKeyOf('invites.offers')).toBeNull();
    expect(settingKeyOf('invites.nope')).toBeNull();
  });

  it('refuses out-of-bound values with readable messages', () => {
    const bad = edit(s => {
      s.invites.offers.push({ id: 'o-stays-2', category: 'stays', benefit: { kind: 'fixed', amount: 12_345 }, minimum: { kind: 'none' } });
      s.invites.usableAt = ['stays', 'spa'];
      s.invites.message.en = 'Hi {name}, {coupon}';
      s.partners.types[0]!.rates.spa = { kind: 'percent', bps: 75 };
      s.partners.overrides = [
        { affiliateId: andaman, category: 'stays', rate: { kind: 'percent', bps: 1000 } },
        { affiliateId: andaman, category: 'stays', rate: { kind: 'percent', bps: 1200 } },
      ];
      s.attribution.clickDays = 120;
      s.attribution.order = ['code', 'code', 'invite'];
      s.attribution.selfChecks.card = true;
      s.payouts.payday = 29;
      s.payouts.withholding[1]!.bps = 500;
      s.payouts.resortTaxId = '0-1055-61012-34-5';
      s.portal.joining = 'apply';
    });
    const problems = programmeProblems(bad);
    expect(problems).toEqual(expect.arrayContaining([
      'Add at most one friend offer per category.',
      'Friend offer · Stays: a fixed amount is ฿100–5,000 in ฿100 steps.',
      "Credit can't pay stays yet: checkout can't take credit on a stay.",
      'Share message (en): only {name}, {offer}, {resort} and {link} can be filled in.',
      'Drivers and taxis · Spa: a percent rate is 0.5–30% in 0.5% steps.',
      'A partner has at most one own rate per category.',
      'Click window: 1–90 days.',
      'Order code, partner link and guest invite, each once.',
      "The same-card check isn't available: card fingerprints aren't recorded yet.",
      'Payday: day 1–28 of the month.',
      "Thai individual withholding is progressive (40(2)); finance enters it per statement.",
      "The resort's tax ID is 13 digits with a valid check digit.",
      "Joining by a public apply form isn't available yet: partners join by invite.",
    ]));
  });

  it('checks the Thai tax ID check digit', () => {
    expect(validThaiTaxId('0105561012346')).toBe(true);
    expect(validThaiTaxId('0-1055-61012-34-6')).toBe(true);
    expect(validThaiTaxId('0105561012345')).toBe(false);
    expect(validThaiTaxId('12345')).toBe(false);
  });
});

describe('diffs and paths', () => {
  it('diffs one row at a time with readable values and the money flag', () => {
    const next = edit(s => {
      s.partners.types.find(t => t.id === 'driver')!.rates.spa = { kind: 'percent', bps: 1200 };
      s.invites.offers[0]!.benefit = { kind: 'fixed', amount: 80_000 };
    });
    expect(diffProgramme(PROGRAMME_DEFAULTS, next)).toEqual({
      money: true,
      changes: [
        { path: 'invites.offers.stays', before: '฿500 off a first stay of 2+ nights', after: '฿800 off a first stay of 2+ nights' },
        { path: 'partners.types.driver', before: 'Drivers and taxis: Spa 10%', after: 'Drivers and taxis: Spa 12%' },
      ],
    });
    const sharing = edit(s => { s.invites.channels = ['line', 'copy']; });
    expect(diffProgramme(PROGRAMME_DEFAULTS, sharing)).toEqual({
      money: false,
      changes: [{ path: 'invites.channels', before: 'LINE, WhatsApp, Messenger, Copy link, QR code', after: 'LINE, Copy link' }],
    });
    expect(diffProgramme(PROGRAMME_DEFAULTS, structuredClone(PROGRAMME_DEFAULTS)).changes).toEqual([]);
  });

  it('reads fixed rates as once a sale, the highest when a type has several', () => {
    const fixed = edit(s => {
      s.partners.types.find(t => t.id === 'driver')!.rates = { stays: { kind: 'fixed', amount: 30_000 }, spa: { kind: 'fixed', amount: 10_000 }, dining: { kind: 'off' } };
    });
    expect(diffProgramme(PROGRAMME_DEFAULTS, fixed).changes).toEqual([{
      path: 'partners.types.driver', before: 'Drivers and taxis: Spa 10%',
      after: 'Drivers and taxis: Stays ฿300 a sale · Spa ฿100 a sale (one fixed amount a sale: the highest)',
    }]);
  });

  it('adds, replaces and removes keyed list items by path', () => {
    const override = { affiliateId: andaman, category: 'stays' as const, rate: { kind: 'percent' as const, bps: 1000 } };
    const added = setPath(PROGRAMME_DEFAULTS, `partners.overrides.${andaman}.stays`, override);
    expect(added.partners.overrides).toEqual([override]);
    expect(diffProgramme(PROGRAMME_DEFAULTS, added).changes).toEqual([
      { path: `partners.overrides.${andaman}.stays`, before: "Type's rate", after: 'Stays 10%' },
    ]);
    expect(getPath(added, `partners.overrides.${andaman}.stays`)).toEqual(override);
    const removed = setPath(added, `partners.overrides.${andaman}.stays`, undefined);
    expect(removed.partners.overrides).toEqual([]);
    const noSpa = setPath(PROGRAMME_DEFAULTS, 'invites.offers.spa', undefined);
    expect(noSpa.invites.offers.map(o => o.category)).toEqual(['stays']);
    expect(setPath(PROGRAMME_DEFAULTS, 'attribution.clickDays', 60).attribution.clickDays).toBe(60);
    expect(PROGRAMME_DEFAULTS.attribution.clickDays).toBe(30);
  });

  it('formats baht with grouping and satang', () => {
    expect(bahtText(50_000)).toBe('฿500');
    expect(bahtText(125_050)).toBe('฿1,250.50');
    expect(bahtText(-1_000_000)).toBe('-฿10,000');
  });
});

describe('commission and rewards', () => {
  const settings = edit(s => {
    s.partners.overrides = [{ affiliateId: andaman, category: 'stays', rate: { kind: 'percent', bps: 1000 } }];
    s.partners.types.push({ id: 'boat', name: 'Boats', note: '', rates: { stays: { kind: 'fixed', amount: 30_000 }, spa: { kind: 'off' }, dining: { kind: 'off' } } });
  });

  it('uses the partner own rate before the type rate, else off', () => {
    expect(rateFor(settings, { affiliateId: andaman, partnerType: 'agency' }, 'stays')).toEqual({ kind: 'percent', bps: 1000 });
    expect(rateFor(settings, { affiliateId: andaman, partnerType: 'agency' }, 'spa')).toEqual({ kind: 'percent', bps: 500 });
    expect(rateFor(settings, { partnerType: 'unknown' }, 'spa')).toEqual({ kind: 'off' });
    expect(rateFor(settings, {}, 'stays')).toEqual({ kind: 'off' });
  });

  it('works out bps and fixed commission, and fixed or percent rewards', () => {
    expect(commissionFor({ kind: 'percent', bps: 800 }, 1_000_000)).toBe(80_000);
    expect(commissionFor({ kind: 'percent', bps: 850 }, 33_333)).toBe(2_833);
    expect(commissionFor({ kind: 'fixed', amount: 30_000 }, 1_000_000)).toBe(30_000);
    expect(commissionFor({ kind: 'fixed', amount: 30_000 }, 0)).toBe(0);
    expect(commissionFor({ kind: 'off' }, 1_000_000)).toBe(0);
    expect(rewardFor(PROGRAMME_DEFAULTS, 900_000)).toBe(50_000);
    expect(rewardFor(edit(s => { s.invites.reward = { kind: 'percent', bps: 1000 }; }), 900_000)).toBe(90_000);
    expect(rewardFor(PROGRAMME_DEFAULTS, 0)).toBe(0);
    expect(offerFor(PROGRAMME_DEFAULTS, 'spa')?.benefit).toEqual({ kind: 'percent', bps: 1500 });
    expect(offerFor(PROGRAMME_DEFAULTS, 'dining')).toBeUndefined();
  });
});
