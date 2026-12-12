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

  it('keeps a base end padding next to later axis padding (F-20)', () => {
    // The F-20 shape: a sheet-header base with pe-10, then caller axis padding. tailwind-merge 3.5 keeps
    // pe-10 next to px-5, so pe-10 applies below sm; sm:px-6 comes later in the cascade and sets the end
    // padding from sm up. These are merge results only, not any component's current padding.
    expect(cn('flex flex-col gap-1.5 pe-10 text-left', 'px-5 sm:px-6')).toBe('flex flex-col gap-1.5 pe-10 text-left px-5 sm:px-6');
    expect(cn('flex flex-col gap-1.5 pe-10 text-left', 'border-b border-border px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6'))
      .toBe('flex flex-col gap-1.5 pe-10 text-left border-b border-border px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6');
  });
});
