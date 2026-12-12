// Pins what cn() (tailwind-merge 3.5, default config) does with logical and axis padding, margin and
// inset pairs. Primitives rely on these results: tailwind-merge 3.7 makes `px` drop an earlier
// `pe`/`ps`, so an upgrade must fail here first and be reviewed against each primitive.
import { describe, expect, it } from 'vitest';
import { cn } from '@/lib/utils';

describe('cn() logical and axis pairs (tailwind-merge 3.5)', () => {
  it.each([
    // An earlier logical longhand survives a later axis class. Tailwind emits .pe-10 after .px-5, so
    // pe-10 wins at the same variant whatever the class order. 3.7 drops pe-10 from the first case.
    [['pe-10', 'px-5'], 'pe-10 px-5'],
    [['px-5', 'pe-10'], 'px-5 pe-10'],
    [['ps-3 pe-10', 'px-4'], 'ps-3 pe-10 px-4'],
    [['pe-8', 'px-6'], 'pe-8 px-6'],
    [['pe-10', 'sm:px-6'], 'pe-10 sm:px-6'],
    [['me-2', 'mx-4'], 'me-2 mx-4'],
    [['ms-2', 'mx-4'], 'ms-2 mx-4'],
    [['mx-4', 'me-2'], 'mx-4 me-2'],
    [['end-2', 'inset-x-0'], 'end-2 inset-x-0'],
    [['start-0', 'inset-x-4'], 'start-0 inset-x-4'],
    // Physical sides and block sides do merge into a later shorthand.
    [['pr-10', 'px-5'], 'px-5'],
    [['pe-10', 'p-4'], 'p-4'],
    [['pt-5', 'py-3'], 'py-3'],
    [['pb-4', 'py-3'], 'py-3'],
    [['py-3', 'pt-5'], 'py-3 pt-5'],
  ])('cn(%j)', (inputs, expected) => {
    expect(cn(...inputs)).toBe(expected);
  });

  it('keeps SheetHeader end padding next to a caller padding (F-20)', () => {
    // SheetHeader's base (src/components/ui/sheet.tsx) with EditorSheet's padding (MarketingBits.tsx).
    // F-20: below 640px pe-10 survives, but its 40px is still narrower than the close button's footprint
    // (right-2 plus size-9, or size-11 on touch), so a long title runs under it. From sm up, sm:px-6 comes
    // later in the cascade and resets the end padding to 24px. L4a moves the close button into its own column.
    expect(cn('flex flex-col gap-1.5 pe-10 text-left', 'px-5 sm:px-6')).toBe('flex flex-col gap-1.5 pe-10 text-left px-5 sm:px-6');
    expect(cn('flex flex-col gap-1.5 pe-10 text-left', 'border-b border-border px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6'))
      .toBe('flex flex-col gap-1.5 pe-10 text-left border-b border-border px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6');
  });
});
