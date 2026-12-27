import { describe, expect, it } from 'vitest';
import { sessionShare } from './commerce/returns';
import { includedServiceVat, sessionWorth } from './serviceVat';

describe('what each session of a package is worth', () => {
  it('closes to the package\'s own share and VAT, however unevenly they divide', () => {
    for (const units of [2, 3, 5, 7, 12, 30]) for (const paidShare of [1_000_00, 999_99, 5_400_00, 1_01, 107_01]) {
      const part = { paidShare, vatBase: paidShare, units }, vat = includedServiceVat(paidShare);
      // The receipt's own share-out can give this part a satang more or less than its VAT alone.
      for (const counted of [vat, vat + 1, vat - 1].filter(value => value >= 0)) {
        const each = Array.from({ length: units }, (_, index) => sessionWorth(part, index + 1, counted));
        expect(each.reduce((sum, worth) => sum + worth.share, 0), `${units} of ${paidShare}`).toBe(paidShare);
        expect(each.reduce((sum, worth) => sum + worth.vat, 0), `VAT of ${units} of ${paidShare}`).toBe(counted);
      }
      expect(sessionWorth(part, units, null)).toEqual({ share: sessionShare(paidShare, units, units), vat: includedServiceVat(sessionShare(paidShare, units, units)) });
    }
  });
});
