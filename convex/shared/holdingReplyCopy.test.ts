import { describe, expect, it } from 'vitest';
import { locales } from './conciergeCopy';
import { HOLDING_REPLY_COUNT, HOLDING_REPLY_LOCALES, holdingReply, nextHoldingReplyIndex } from './holdingReplyCopy';

describe('holding reply copy', () => {
  it('has the same number of distinct, short variants in every concierge locale', () => {
    expect([...HOLDING_REPLY_LOCALES].sort()).toEqual([...locales].sort());
    for (const locale of locales) {
      const replies = Array.from({ length: HOLDING_REPLY_COUNT }, (_, index) => holdingReply(locale, index));
      expect(new Set(replies).size, locale).toBe(HOLDING_REPLY_COUNT);
      for (const reply of replies) expect(reply.length, reply).toBeLessThanOrEqual(80);
    }
  });

  it('never promises a wait time', () => {
    for (const locale of locales) {
      for (let index = 0; index < HOLDING_REPLY_COUNT; index += 1) expect(holdingReply(locale, index)).not.toMatch(/\d/);
    }
  });

  it('keeps the Thai concierge voice', () => {
    for (let index = 0; index < HOLDING_REPLY_COUNT; index += 1) expect(holdingReply('th', index)).toMatch(/ค่ะ…$/);
  });

  it('falls back to English for a missing or unknown locale', () => {
    expect(holdingReply(undefined, 0)).toBe(holdingReply('en', 0));
    expect(holdingReply('pt-BR', 2)).toBe(holdingReply('en', 2));
    for (const key of ['constructor', 'toString', '__proto__']) expect(holdingReply(key, 1)).toBe(holdingReply('en', 1));
  });
});

describe('nextHoldingReplyIndex', () => {
  it('can pick any variant the first time', () => {
    const picks = [0, 0.2, 0.4, 0.6, 0.8, 0.999].map(value => nextHoldingReplyIndex(undefined, () => value));
    expect(new Set(picks)).toEqual(new Set([0, 1, 2, 3, 4]));
  });

  it('never repeats the previous variant and still reaches every other one', () => {
    for (let previous = 0; previous < HOLDING_REPLY_COUNT; previous += 1) {
      const picks = new Set([0, 0.25, 0.5, 0.75, 0.999, 1].map(value => nextHoldingReplyIndex(previous, () => value)));
      expect(picks.has(previous)).toBe(false);
      expect(picks.size).toBe(HOLDING_REPLY_COUNT - 1);
    }
  });

  it('ignores a stored index that is out of range', () => {
    expect(nextHoldingReplyIndex(9, () => 0.999)).toBe(4);
    expect(nextHoldingReplyIndex(-1, () => 0)).toBe(0);
  });
});
