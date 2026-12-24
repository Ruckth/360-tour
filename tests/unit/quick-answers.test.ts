import { describe, expect, it } from 'vitest';
import { STATIC_SUGGESTION_KEYS } from '../../convex/shared/chatSuggestions';
import { quickAnswer } from '../../convex/shared/quickAnswers';
import { resolveBookingRules, SITE_DEFAULTS } from '../../convex/shared/siteSettings';

const villa = (name: string, maxGuests: number, bedrooms: number, pricePerNight: number, extra: Record<string, unknown> = {}) => ({
  slug: name.toLowerCase().replace(/ /g, '-'), name, maxGuests, bedrooms, pricePerNight, directDiscountPercent: 1000, currency: 'THB', amenities: ['Private pool', 'Fast wifi', `${name} view`], ...extra,
});
const villas = [villa('Pool Villa', 4, 2, 10_000_00), villa('Garden Suite', 2, 1, 5_000_00), villa('Family House', 8, 4, 20_000_00, { directDiscountPercent: 1500, rangedPrice: { minimum: 18_000_00, maximum: 25_000_00, conditions: 'season' } })] as unknown as Parameters<typeof quickAnswer>[1]['villas'];
const settings = { ...SITE_DEFAULTS, bookingRules: resolveBookingRules(null), policyRevision: 0, allInRates: true };
const ask = (question: Parameters<typeof quickAnswer>[0], extra: Partial<Parameters<typeof quickAnswer>[1]> = {}) => quickAnswer(question, { villas, settings, locale: 'en', ...extra });
const LOCALES = ['en', 'th', 'zh-CN', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'it', 'hi'];

describe('answers to tapped questions', () => {
  it('quotes the current direct price per night, a range where staff set the final price', () => {
    expect(ask('totalPrice')).toEqual({ outcome: 'awaiting_guest', text: 'Our direct rates per night:\n- Pool Villa: ฿9,000\n- Garden Suite: ฿4,500\n- Family House: ฿18,000–฿25,000\nVAT and service charge are included.\nSend me your dates and the number of guests for the exact total.' });
    expect(ask('totalPrice', { propertySlug: 'garden-suite' })!.text).not.toContain('Pool Villa');
    expect(ask('totalPrice', { settings: { ...settings, allInRates: false } })!.text).not.toContain('VAT');
  });
  it('picks villas by size, not by opinion', () => {
    expect(ask('couple')!.text).toMatch(/Garden Suite: up to 2 guests, 1 bedroom, ฿4,500 per night\n- Pool Villa/);
    expect(ask('family')!.text).toMatch(/Family House: up to 8 guests, 4 bedrooms, ฿18,000–฿25,000 per night\n- Pool Villa/);
    expect(ask('family')!.text).not.toContain('Garden Suite');
    expect(ask('guests')).toMatchObject({ outcome: 'answered', text: expect.stringContaining('- Garden Suite: up to 2 guests, 1 bedroom') });
  });
  it('lists the perks the Terms promise, and drops the late check-out when it is no perk', () => {
    expect(ask('direct')!.text).toBe('When you book direct with us you get:\n- up to 15% off our standard rate\n- free airport pickup on arrival for stays of 3 nights or more\n- free late check-out until 14:00\n- a welcome basket\nVAT and service charge are included.');
    expect(ask('direct', { settings: { ...settings, checkOutTime: '14:00' } })!.text).not.toContain('late check-out');
    expect(ask('direct', { villas: [{ ...villas[0], directDiscountPercent: 0 }] })!.text).not.toContain('%');
  });
  it('gives only the contact ways that are set', () => {
    const text = ask('contact', { settings: { ...settings, whatsapp: '+66 1', lineId: '', lineUrl: '', contactPhone: '', contactEmail: 'stay@resort.example' } })!.text;
    expect(text).toBe('You can reach our team here:\n- WhatsApp: +66 1\n- Email: stay@resort.example');
  });
  it('links the tour only where the reply has no button under it', () => {
    expect(ask('tour')!.text).not.toContain('http');
    expect(ask('tour', { siteUrl: 'https://resort.example/' })!.text).toContain('https://resort.example/#villas');
    expect(ask('tour', { siteUrl: 'https://resort.example', propertySlug: 'pool-villa' })!.text).toContain('https://resort.example/rooms/pool-villa');
  });
  it('says what every villa has, or what this one has', () => {
    expect(ask('amenitiesIncluded')!.text).toBe('Every villa includes: Private pool, Fast wifi.');
    expect(ask('amenitiesIncluded', { propertySlug: 'pool-villa' })!.text).toBe('Pool Villa includes: Private pool, Fast wifi, Pool Villa view.');
  });
  it('leaves written policies, distances, long lists and missing facts to the concierge', () => {
    for (const question of ['cancellation', 'location'] as const) expect(ask(question)).toBeNull();
    expect(ask('amenitiesIncluded', { locale: 'th' })).toBeNull();
    expect(ask('guests', { locale: 'pt' })).toBeNull();
    for (const question of ['guests', 'totalPrice', 'couple', 'family', 'tour', 'amenitiesIncluded'] as const) expect(ask(question, { villas: [] })).toBeNull();
    expect(ask('totalPrice', { villas: Array.from({ length: 9 }, () => villas[0]) })).toBeNull();
  });
  it('answers in every site language with the same facts', () => {
    for (const locale of LOCALES) for (const question of STATIC_SUGGESTION_KEYS) {
      const answer = ask(question, { locale });
      if (['cancellation', 'location', 'amenitiesIncluded'].includes(question)) continue;
      expect(answer?.text, `${locale} ${question}`).toBeTruthy();
      expect(answer!.text).not.toMatch(/undefined|NaN|\[\[/);
      if (question === 'totalPrice') for (const price of ['฿9,000', '฿4,500', '฿18,000–฿25,000']) expect(answer!.text).toContain(price);
      if (question === 'direct') expect(answer!.text).toMatch(/15.*3.*14:00/s);
      if (question === 'airport') expect(answer!.text).toContain('3');
      if (locale !== 'en') expect(answer!.text).not.toBe(ask(question)!.text);
    }
  });
});
