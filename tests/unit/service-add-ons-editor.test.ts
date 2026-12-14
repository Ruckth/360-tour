// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getFunctionName, type FunctionReference } from 'convex/server';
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
  addOns: [] as unknown[], services: [] as unknown[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));
const mutation = (name: string) => {
  if (!state.mutations.has(name)) state.mutations.set(name, vi.fn().mockResolvedValue(null));
  return state.mutations.get(name)!;
};
vi.mock('@/platform/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/admin/RecordHistoryPanel', () => ({
  RecordHistoryPanel: ({ entityType, entityId }: { entityType: string; entityId: string }) => `history ${entityType} ${entityId}`,
  ConfigurationHistoryRecords: () => null,
  HistoryDisclosure: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('convex/react', () => ({
  useMutation: (ref: FunctionReference<'mutation'>) => mutation(getFunctionName(ref).split(':').pop()!),
  useAction: () => vi.fn(),
  useQuery: (ref: FunctionReference<'query'>, args: unknown) => {
    const name = getFunctionName(ref).split(':').pop();
    if (args === 'skip') return undefined;
    if (name === 'listAddOns') {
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
}));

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

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.mutations.clear();
  state.services = [thai, foot, couples];
  state.addOns = [hot, aroma, herbal, scalp];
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
    expect(guestsSee).toBe('Guests see: Hot stones · +15 min · +฿400 — with Thai massage.');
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

describe('Service dialog and add-ons', () => {
  const openThai = async () => {
    await render(createElement(AdminStaffServicesManager, { section: 'services' }));
    await act(async () => button('Edit Thai massage').click());
  };

  it('shows the add-ons for this service read-only, with the longest booking', async () => {
    await openThai();
    const excerpt = document.querySelector('section[aria-labelledby="sv-addons"]')!;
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
