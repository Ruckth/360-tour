// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlProvider } from 'use-intl';
import { AdminServiceAddOnsView } from '@/components/admin/AdminServiceAddOnsView';
import { AdminStaffServicesManager } from '@/components/admin/AdminStaffServicesManager';
import { ConfirmProvider } from '@/components/admin/ConfirmDialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import commerce from '../../messages/commerce/en.json';

const ranged = { minimum: 300000, maximum: 450000, deposit: 100000, conditions: 'Package' };
const thai = {
  _id: 'thai', slug: 'thai', name: 'Thai massage', description: '', category: 'Massage', status: 'active',
  durationMin: 90, bufferMin: 15, price: 120000, currency: 'THB', staffIds: ['staff'], revision: 1,
  options: [{ durationMin: 60, price: 80000 }, { durationMin: 90, price: 120000 }, { durationMin: 120, price: 150000 }],
};
const foot = { ...thai, _id: 'foot', slug: 'foot', name: 'Foot reflexology', category: 'Feet', durationMin: 60, price: 60000, options: [{ durationMin: 60, price: 60000 }] };
const couples = { ...thai, _id: 'couples', slug: 'couples', name: 'Couples spa', category: 'Massage', durationMin: 60, price: ranged.minimum, options: [{ durationMin: 60, price: ranged.minimum, rangedPrice: ranged }] };
const addOn = (fields: Record<string, unknown>) => ({
  _id: 'hot', name: 'Hot stones', price: 40000, currency: 'THB', durationMin: 15, categories: ['Massage'], serviceIds: [], status: 'active', revision: 0, ...fields,
});
const hot = addOn({});
const aroma = addOn({ _id: 'aroma', name: 'Aroma oil upgrade', price: 20000, durationMin: 0 });
const herbal = addOn({ _id: 'herbal', name: 'Herbal compress', price: 25000, durationMin: 10, categories: [], serviceIds: ['thai'] });
const scalp = addOn({ _id: 'scalp', name: 'Scalp treatment', price: 35000, categories: ['Feet'], status: 'archived' });

const state = vi.hoisted(() => ({
  addOns: [] as unknown[], services: [] as unknown[], addOnsLoading: false,
  // Like Convex, queries re-render their components when the data changes.
  version: 0, listeners: new Set<() => void>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));
const mutation = (name: string) => {
  if (!state.mutations.has(name)) state.mutations.set(name, vi.fn().mockResolvedValue(null));
  return state.mutations.get(name)!;
};
vi.mock('@/platform/navigation', async () => ({
  ...(await import("../browser/navigation-mock")), useRouter: () => ({ latestLocation: () => ({ pathname: "/", search: "" }), push: vi.fn() }) }));
vi.mock('@/components/admin/RecordHistoryPanel', () => ({
  RecordHistoryPanel: ({ entityType, entityId }: { entityType: string; entityId: string }) => `history ${entityType} ${entityId}`,
  ConfigurationHistoryRecords: () => null,
  HistoryDisclosure: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('convex/react', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
  useMutation: (ref: FunctionReference<'mutation'>) => mutation(getFunctionName(ref).split(':').pop()!),
  useAction: () => vi.fn(),
  useQuery: (ref: FunctionReference<'query'>, args: unknown) => {
    useSyncExternalStore((listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    }, () => state.version);
    const name = getFunctionName(ref).split(':').pop();
    if (args === 'skip') return undefined;
    if (name === 'listAddOns') {
      if (state.addOnsLoading) return undefined;
      const all = state.addOns as Array<{ status: string }>;
      return (args as { includeArchived?: boolean }).includeArchived ? all : all.filter(row => row.status === 'active');
    }
    if (name === 'listServices') return state.services;
    if (name === 'listStaff') return [{ _id: 'staff', name: 'Nok', role: 'Therapist', color: '#0f766e', status: 'active', workingHours: [], breaks: [] }];
    if (name === 'upcomingOptionUsage') return [];
    if (name === 'countUpcomingAppointments') return 0;
    if (name === 'getServiceProfile') return { revision: 'fixture', catalog: [], baseline: {}, preferences: {}, preset: {}, baselinePlacements: {}, placements: {} };
    return undefined;
  },
  useConvex: () => ({}),
  usePaginatedQuery: () => ({ results: [], status: 'Exhausted', loadMore: vi.fn() }),
  };
});

let root: Root;
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')]
  .find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label) as HTMLButtonElement;
const field = (label: string) => {
  const id = [...document.querySelectorAll('label')].find(l => l.textContent?.trim() === label)?.getAttribute('for');
  return document.getElementById(id!) as HTMLInputElement;
};
const checkbox = (label: string) => [...document.querySelectorAll('label')]
  .find(l => l.textContent?.trim().startsWith(label))!.querySelector('input') as HTMLInputElement;
const type = (element: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = (element: HTMLInputElement) => act(async () => { element.focus(); element.blur(); });
const intl = { locale: 'en', messages: commerce, children: null };
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl,
  createElement(TooltipProvider, null, createElement(ConfirmProvider, null, node)))));

type Row = { _id: string; status: string };
/** The list as the server would return it after a write, so the editor sees its own saves. */
const patchAddOn = (addOnId: string, patch: Record<string, unknown>) => {
  state.addOns = (state.addOns as Row[]).map(row => (row._id === addOnId ? { ...row, ...patch } : row));
  state.version += 1;
  for (const listener of state.listeners) listener();
  return null;
};
const saveState = () => document.querySelector('[data-save-state]')?.getAttribute('data-save-state');
const row = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('ul[aria-label="Add-ons"] button')]
  .find(b => b.textContent?.startsWith(name))!;
const heading = () => document.querySelector('h2')?.textContent;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.mutations.clear();
  state.services = [thai, foot, couples];
  state.addOns = [hot, aroma, herbal, scalp];
  state.addOnsLoading = false;
  mutation('updateAddOn').mockImplementation(async ({ addOnId, ...patch }: { addOnId: string }) => patchAddOn(addOnId, patch));
  mutation('archiveAddOn').mockImplementation(async ({ addOnId }: { addOnId: string }) => patchAddOn(addOnId, { status: 'archived' }));
  mutation('restoreAddOn').mockImplementation(async ({ addOnId }: { addOnId: string }) => patchAddOn(addOnId, { status: 'active' }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Staff bookings › Add-ons', () => {
  it('shows the empty state and adds the first add-on', async () => {
    state.addOns = [];
    await render(createElement(AdminServiceAddOnsView));
    expect(text()).toContain('No add-ons yet');
    await act(async () => button('Add add-on').click());
    expect(mutation('createAddOn')).toHaveBeenCalledWith({ name: 'New add-on', price: 0, durationMin: 0, categories: [], serviceIds: [] });
  });

  it('lists active add-ons with their terms and links, and archived ones behind the toggle with Restore', async () => {
    await render(createElement(AdminServiceAddOnsView));
    const rows = () => [...document.querySelectorAll('ul[aria-label="Add-ons"] > li')].map(li => li.textContent);
    expect(rows()).toEqual([
      expect.stringContaining('Hot stones+15 min · ฿400Massage category'),
      expect.stringContaining('Aroma oil upgradeNo extra time · ฿200Massage category'),
      expect.stringContaining('Herbal compress+10 min · ฿250Thai massage'),
    ]);
    expect(text()).not.toContain('Extras');
    await act(async () => button('Show archived (1)').click());
    expect(rows()[3]).toContain('Scalp treatmentArchived+15 min · ฿350 · not offered');
    await act(async () => button('Restore').click());
    expect(mutation('restoreAddOn')).toHaveBeenCalledWith({ addOnId: 'scalp' });
  });

  it('saves the price as satang with Undo, and keeps range-priced services out', async () => {
    await render(createElement(AdminServiceAddOnsView));
    expect(text()).toContain('Edit Hot stones');
    const price = field('Price ฿');
    await type(price, '450');
    await blur(price);
    expect(mutation('updateAddOn')).toHaveBeenCalledWith({ addOnId: 'hot', price: 45000 });
    expect(document.querySelector('[data-save-state]')?.getAttribute('data-save-state')).toBe('saved');
    expect(price.value).toBe('450');
    await act(async () => button('Undo price').click());
    expect(mutation('updateAddOn')).toHaveBeenLastCalledWith({ addOnId: 'hot', price: 40000 });
    expect(price.value).toBe('400');

    await type(price, '-1');
    await blur(price);
    expect(text()).toContain('Enter a price from 0 to');
    expect(mutation('updateAddOn')).toHaveBeenCalledTimes(2);

    const rangedRow = checkbox('Couples spa');
    expect(rangedRow.disabled).toBe(true);
    expect(text()).toContain('Can’t take add-ons: it has a price range, and Checkout can’t charge a range.');
    // Massage counts Thai massage only: Couples spa has a range.
    expect(checkbox('Massage').closest('label')?.textContent).toContain('Massage1');
    await act(async () => checkbox('Feet').click());
    expect(mutation('updateAddOn')).toHaveBeenLastCalledWith({ addOnId: 'hot', categories: ['Massage', 'Feet'] });
    const guestsSee = [...document.querySelectorAll('p')].find(p => p.textContent?.startsWith('Guests see:'))!.textContent;
    // Staff copy may say turnaround; what guests see never does.
    expect(guestsSee).toBe('Guests see: Hot stones · +15 min · +฿400 — with Foot reflexology and Thai massage.');
    expect(text()).toContain('history serviceAddOn hot');
  });

  it('steps extra time in 5 minutes up to what fits in one day, then saves once', async () => {
    // Thai massage 120 min + 15 min turnaround + Herbal compress 10 min leaves Hot stones 1,295 min.
    state.addOns = [addOn({ durationMin: 1290 }), herbal];
    await render(createElement(AdminServiceAddOnsView));
    await act(async () => button('More extra time').click());
    expect(text()).toContain('1,295 min');
    await act(async () => button('More extra time').click());
    expect(button('More extra time').getAttribute('aria-disabled')).toBe('true');
    expect(text()).toContain('Too long for one day');
    expect(mutation('updateAddOn')).not.toHaveBeenCalled();
    await act(async () => new Promise(resolve => setTimeout(resolve, 600)));
    expect(mutation('updateAddOn')).toHaveBeenCalledExactlyOnceWith({ addOnId: 'hot', durationMin: 1295 });
  });
});

const addOnsExcerpt = () => [...document.querySelectorAll('section')]
  .find(section => section.querySelector('h3')?.textContent === 'Add-ons for this service');

describe('Service dialog and add-ons', () => {
  const openThai = async () => {
    await render(createElement(AdminStaffServicesManager, { section: 'services' }));
    await act(async () => button('Edit Thai massage').click());
  };

  it('shows the add-ons for this service read-only, with the longest booking', async () => {
    await openThai();
    const excerpt = addOnsExcerpt()!;
    expect(excerpt.textContent).toContain('Add-ons for this serviceEdit in Add-ons');
    expect(excerpt.querySelector('a')?.getAttribute('href')).toBe('/admin/staff/addons');
    expect([...excerpt.querySelectorAll('li')].map(li => li.textContent)).toEqual([
      'Hot stones +15 min · ฿400Massage category',
      'Aroma oil upgrade No extra time · ฿200Massage category',
      'Herbal compress +10 min · ฿250This service',
    ]);
    expect(excerpt.textContent).toContain('With every add-on the longest booking is 145 min, then 15 min turnaround. It fits in one day.');
  });

  it('warns before a category rename drops add-ons and can keep the old name', async () => {
    await openThai();
    const category = field('Category');
    await type(category, 'Massages');
    expect(text()).toContain('2 add-ons go with “Massage”. Saved as “Massages”, Thai massage won’t offer Hot stones or Aroma oil upgrade any more.');
    await act(async () => button('Keep “Massage”').click());
    expect(category.value).toBe('Massage');
    expect(text()).not.toContain('add-ons go with');
  });

  it('counts every add-on in the one-day check for lengths and turnaround', async () => {
    state.addOns = [addOn({ durationMin: 1290 })];
    await openThai();
    await type(field('Turnaround (min)'), '35');
    await act(async () => {
      document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(text()).toContain('Duration, every add-on and turnaround must fit in one day');
    expect(mutation('updateService')).not.toHaveBeenCalled();
  });
});

describe('Add-on editor: one add-on at a time', () => {
  const view = () => render(createElement(AdminServiceAddOnsView));

  it('shows a refusal with Retry, then saves on Retry', async () => {
    mutation('updateAddOn').mockRejectedValueOnce(new ConvexError({ code: 'refused', message: 'Too long for one day. Thai massage 120 min with every add-on.' }));
    await view();
    const price = field('Price ฿');
    await type(price, '450');
    await blur(price);
    expect(saveState()).toBe('error');
    expect(document.querySelector('[data-save-state]')?.textContent).toBe('Not saved · Too long for one day. Thai massage 120 min with every add-on.');
    // What was typed stays, so Retry sends it again.
    expect(price.value).toBe('450');
    await act(async () => button('Retry').click());
    expect(mutation('updateAddOn')).toHaveBeenLastCalledWith({ addOnId: 'hot', price: 45000 });
    expect(saveState()).toBe('saved');
  });

  it('saves waiting extra time at once when another add-on is chosen, and keeps each status to its own add-on', async () => {
    await view();
    await act(async () => button('More extra time').click());
    expect(mutation('updateAddOn')).not.toHaveBeenCalled();
    await act(async () => row('Aroma oil upgrade').click());
    expect(mutation('updateAddOn')).toHaveBeenCalledExactlyOnceWith({ addOnId: 'hot', durationMin: 20 });
    expect(heading()).toBe('Edit Aroma oil upgrade');
    expect(saveState()).toBe('idle');
    await act(async () => new Promise(resolve => setTimeout(resolve, 600)));
    expect(mutation('updateAddOn')).toHaveBeenCalledTimes(1);
    expect(saveState()).toBe('idle');

    // A Saved · Undo on one add-on isn't shown on the next.
    const price = field('Price ฿');
    await type(price, '250');
    await blur(price);
    expect(button('Undo price')).toBeDefined();
    await act(async () => row('Herbal compress').click());
    expect(saveState()).toBe('idle');
    expect(button('Undo price')).toBeUndefined();

    // Nor is a failure.
    mutation('updateAddOn').mockRejectedValueOnce(new ConvexError({ code: 'refused', message: 'No.' }));
    const name = field('Name');
    await type(name, 'Herbal ball');
    await blur(name);
    expect(saveState()).toBe('error');
    await act(async () => row('Hot stones').click());
    expect(saveState()).toBe('idle');
    expect(button('Retry')).toBeUndefined();
  });

  it('says so when a waiting change fails after its editor closed', async () => {
    mutation('updateAddOn').mockRejectedValueOnce(new ConvexError({ code: 'refused', message: 'Too long for one day.' }));
    await view();
    await act(async () => button('More extra time').click());
    await act(async () => row('Aroma oil upgrade').click());
    expect(text()).toContain('Extra time for Hot stones wasn’t saved: Too long for one day.');
  });

  it('keeps two quick checkbox clicks: the second builds on the first', async () => {
    const gates: Array<() => void> = [];
    mutation('updateAddOn').mockImplementation(({ addOnId, ...patch }: { addOnId: string }) =>
      new Promise(resolve => gates.push(() => resolve(patchAddOn(addOnId, patch)))));
    await view();
    await act(async () => checkbox('Feet').click());
    await act(async () => checkbox('Massage').click());
    expect(mutation('updateAddOn').mock.calls.map(([args]) => args)).toEqual([
      { addOnId: 'hot', categories: ['Massage', 'Feet'] },
      { addOnId: 'hot', categories: ['Feet'] },
    ]);
    expect([checkbox('Feet').checked, checkbox('Massage').checked]).toEqual([true, false]);
    await act(async () => gates[0]!());
    // The first save landing doesn't bring back what the second removed.
    expect([checkbox('Feet').checked, checkbox('Massage').checked]).toEqual([true, false]);
    await act(async () => gates[1]!());
    expect((state.addOns[0] as { categories: string[] }).categories).toEqual(['Feet']);
    expect([checkbox('Feet').checked, checkbox('Massage').checked]).toEqual([true, false]);
  });

  it('shows saved, undone and outside edits in the fields, but not over what is being typed', async () => {
    await view();
    const name = field('Name');
    await type(name, 'Lava stones');
    await blur(name);
    expect(name.value).toBe('Lava stones');
    await act(async () => button('Undo name').click());
    expect(mutation('updateAddOn')).toHaveBeenLastCalledWith({ addOnId: 'hot', name: 'Hot stones' });
    expect(name.value).toBe('Hot stones');

    await type(name, 'Basalt');
    patchAddOn('hot', { name: 'Volcanic stones', price: 50000 });
    await view();
    expect(name.value).toBe('Basalt');
    expect(field('Price ฿').value).toBe('500');
  });

  it('keeps the first add-on open with Undo after archiving it, even the last active one', async () => {
    await view();
    expect(heading()).toBe('Edit Hot stones');
    await act(async () => button('Archive').click());
    expect(mutation('archiveAddOn')).toHaveBeenCalledWith({ addOnId: 'hot' });
    expect(heading()).toBe('Edit Hot stonesArchived');
    await act(async () => button('Undo archiving Hot stones').click());
    expect(mutation('restoreAddOn')).toHaveBeenCalledWith({ addOnId: 'hot' });

    state.addOns = [hot];
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await view();
    await act(async () => button('Archive').click());
    expect(text()).toContain('Every add-on is archived.');
    expect(heading()).toBe('Edit Hot stonesArchived');
    expect(button('Undo archiving Hot stones')).toBeDefined();
  });

  it('searches the list and clears the search', async () => {
    await view();
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Search add-ons"]')!, 'zzz');
    expect(text()).toContain('No add-ons match “zzz”.');
    await act(async () => button('Clear search').click());
    expect(document.querySelectorAll('ul[aria-label="Add-ons"] > li')).toHaveLength(3);
  });

  it('lists an archived linked service to uncheck, and never sends a range-priced one', async () => {
    const old = { ...foot, _id: 'old', slug: 'old', name: 'Old ritual', category: 'Body', status: 'archived' };
    state.services = [thai, foot, couples, old];
    state.addOns = [addOn({ ...herbal, serviceIds: ['thai', 'old', 'couples'] })];
    await view();
    expect(row('Herbal compress').textContent).toContain('Thai massage · Old ritual (archived)');
    expect(row('Herbal compress').textContent).not.toContain('Couples spa');
    const oldRow = checkbox('Old ritual');
    expect([oldRow.checked, oldRow.disabled]).toEqual([true, false]);
    expect(oldRow.closest('label')?.textContent).toContain('Archived, so not offered. Uncheck to remove it.');
    await act(async () => oldRow.click());
    expect(mutation('updateAddOn')).toHaveBeenLastCalledWith({ addOnId: 'herbal', serviceIds: ['thai'] });
    await act(async () => checkbox('Foot reflexology').click());
    expect(mutation('updateAddOn')).toHaveBeenLastCalledWith({ addOnId: 'herbal', serviceIds: ['thai', 'foot'] });
  });

  it('fits the extra-time stepper to its buttons, so the limit note sits under +', async () => {
    await view();
    const group = document.querySelector<HTMLElement>('[role="group"]')!;
    expect(group.className).toContain('w-fit');
    expect((group.firstElementChild as HTMLElement).className).toContain('w-fit');
  });

  it('selects a new add-on’s name once, not on every later focus', async () => {
    mutation('createAddOn').mockImplementation(async () => {
      state.addOns = [...state.addOns, addOn({ _id: 'new', name: 'New add-on', durationMin: 0, price: 0, categories: [] })];
      return 'new';
    });
    await view();
    await act(async () => button('Add add-on').click());
    const name = field('Name');
    expect(document.activeElement).toBe(name);
    await act(async () => { name.blur(); name.setSelectionRange(2, 2); name.focus(); });
    expect([name.selectionStart, name.selectionEnd]).toEqual([2, 2]);
  });

  it('on a phone, moves to the editor heading when a row is chosen', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(width < 48rem)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const scrolled = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrolled;
    await view();
    await act(async () => row('Aroma oil upgrade').click());
    expect(scrolled).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toBe('Edit Aroma oil upgrade');
  });

  it('records add-on prices in baht and its links by name in history', async () => {
    const { historyChanges } = await vi.importActual<typeof import('@/components/admin/RecordHistoryPanel')>('@/components/admin/RecordHistoryPanel');
    const before = { name: 'Hot stones', price: 40000, currency: 'THB', extraMin: 15, categories: ['Massage'], services: [], status: 'active' };
    expect(historyChanges({ before, after: { ...before, price: 45000, extraMin: 20, categories: ['Massage', 'Feet'], services: ['Foot reflexology'] } }))
      .toEqual([
        { field: 'price', label: 'Price', before: '฿400', after: '฿450' },
        { field: 'extraMin', label: 'Extra time (minutes)', before: '15', after: '20' },
        { field: 'categories', label: 'Whole categories', before: 'Massage', after: 'Massage; Feet' },
        { field: 'services', label: 'Single services', before: 'None', after: 'Foot reflexology' },
      ]);
    // A service's price is satang too.
    expect(historyChanges({ before: { price: 120000 }, after: { price: 150000 } })).toEqual([{ field: 'price', label: 'Price', before: '฿1,200', after: '฿1,500' }]);
  });
});

describe('Service dialog: when the add-ons note shows', () => {
  it('hides it for a range-priced service and never warns about its category', async () => {
    await render(createElement(AdminStaffServicesManager, { section: 'services' }));
    await act(async () => button('Edit Couples spa').click());
    expect(addOnsExcerpt()).toBeUndefined();
    await type(field('Category'), 'Rituals');
    expect(text()).not.toContain('add-ons go with');
  });

  it('shows it for a new service once its category has add-ons', async () => {
    await render(createElement(AdminStaffServicesManager, { section: 'services' }));
    await act(async () => button('Add service').click());
    expect(addOnsExcerpt()).toBeUndefined();
    await type(field('Category'), 'Massage');
    expect(addOnsExcerpt()?.textContent).toContain('Hot stones');
  });

  it('says it is loading rather than “none”, and never shows NaN for a blank turnaround', async () => {
    state.addOnsLoading = true;
    await render(createElement(AdminStaffServicesManager, { section: 'services' }));
    await act(async () => button('Edit Thai massage').click());
    expect(addOnsExcerpt()?.textContent).toContain('Loading add-ons…');
    expect(addOnsExcerpt()?.textContent).not.toContain('No add-ons go with this service.');
    state.addOnsLoading = false;
    await type(field('Turnaround (min)'), '');
    expect(addOnsExcerpt()?.textContent).toContain('Hot stones');
    expect(addOnsExcerpt()?.textContent).not.toContain('NaN');
    expect(addOnsExcerpt()?.textContent).not.toContain('With every add-on');
  });
});
