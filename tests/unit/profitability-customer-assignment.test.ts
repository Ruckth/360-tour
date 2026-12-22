// @vitest-environment happy-dom
import { createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../support/checkout-act';
import { CustomerAssignment, defaultCustomer } from '@/components/admin/profitability/CustomerAssignment';
import { financeEntryMonth } from '@/components/admin/profitability/report-model';
import { StaffAccessProvider } from '@/components/admin/staff-access';
import type { StaffAccessView } from '@/components/admin/admin-access';
import { DEFAULT_CASHIER_RULES } from 'convex/shared/staffTypes';
import type { Id } from 'convex/_generated/dataModel';

type Suggestion = { id: Id<'customers'>; name: string; phoneEnding: string; match: 'current' | 'phone' | 'email' | 'name' | 'similar' };
const answers = vi.hoisted(() => ({ suggestions: [] as unknown[] }));
vi.mock('convex/react', () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args === 'skip' ? undefined : getFunctionName(ref).endsWith(':suggestCustomers') ? answers.suggestions : [],
  useMutation: () => vi.fn(),
}));

const id = (value: string) => value as Id<'customers'>;
const suggestion = (key: string, match: Suggestion['match']): Suggestion => ({ id: id(key), name: `Guest ${key}`, phoneEnding: '4821', match });

describe('who the customer editor chooses for you', () => {
  it('keeps the current customer when editing', () => {
    expect(defaultCustomer([suggestion('a', 'current'), suggestion('b', 'phone')], id('a'))).toBe('a');
  });
  it('chooses only a single phone or email match', () => {
    expect(defaultCustomer([suggestion('a', 'phone'), suggestion('b', 'similar')], null)).toBe('a');
    expect(defaultCustomer([suggestion('a', 'email')], null)).toBe('a');
    // Two people share the contact: a person picks.
    expect(defaultCustomer([suggestion('a', 'phone'), suggestion('b', 'email')], null)).toBeNull();
    // A name alone is never enough.
    expect(defaultCustomer([suggestion('a', 'name')], null)).toBeNull();
    expect(defaultCustomer(undefined, null)).toBeNull();
  });
});

describe('the month Finance inputs opens on', () => {
  it('is the latest month without accounts that has ended', () => {
    expect(financeEntryMonth(['2026-10', '2026-11', '2026-12'], '2026-12')).toBe('2026-11');
    expect(financeEntryMonth(['2026-12'], '2026-12')).toBeNull();
    expect(financeEntryMonth([], '2026-12')).toBeNull();
    expect(financeEntryMonth(undefined, '2026-12')).toBeNull();
  });
});

describe('CustomerAssignment', () => {
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    root = createRoot(document.body.appendChild(document.createElement('div')));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  const props: ComponentProps<typeof CustomerAssignment> = {
    visit: 'visit' as Id<'appointments'>, expected: null, reference: 'SPA-2611-0142',
    onDirty: vi.fn(), onSaving: vi.fn(), done: vi.fn(), close: vi.fn(),
  };
  async function show(suggestions: Suggestion[], extra: Partial<typeof props> = {}, access?: StaffAccessView) {
    answers.suggestions = suggestions;
    const editor = createElement(CustomerAssignment, { ...props, ...extra });
    await act(async () => root.render(access ? createElement(StaffAccessProvider, { access }, editor) : editor));
  }
  const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  const confirm = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Confirm customer')!;

  it('chooses the one same-phone profile, ready to confirm', async () => {
    await show([suggestion('a', 'phone'), suggestion('b', 'similar')]);
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    expect(confirm().disabled).toBe(false);
  });

  it('chooses nobody for a name-only match or two contact matches', async () => {
    await show([suggestion('a', 'name'), suggestion('b', 'similar')]);
    expect(radios().some((r) => r.checked)).toBe(false);
    expect(confirm().disabled).toBe(true);
    await show([suggestion('a', 'phone'), suggestion('b', 'email')]);
    expect(radios().some((r) => r.checked)).toBe(false);
    expect(confirm().disabled).toBe(true);
  });

  it('lists the current customer as Current and keeps it chosen when editing', async () => {
    await show([suggestion('a', 'current'), suggestion('b', 'phone')], { expected: id('a') });
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    expect(radios()[0].closest('label')?.textContent).toContain('Current');
    // Keeping the current customer is no change.
    expect(confirm().disabled).toBe(true);
    expect([...document.querySelectorAll('button')].some((b) => b.textContent === 'Remove assignment')).toBe(true);
  });

  it('links to Customers only for people who can open it', async () => {
    await show([]);
    expect(document.body.textContent).toContain('No matching profile.');
    expect(document.querySelector('a')?.textContent).toBe('Add the profile in Customers');
    const marketingOnly: StaffAccessView = {
      email: 'finance@example.test', role: 'manager', companyScope: false, branches: [], pendingInvitation: null,
      marketingInvitation: null, marketingRole: 'finance', cashierRules: DEFAULT_CASHIER_RULES,
      capabilities: {
        checkout: false, approve: false, operations: false, manageTeam: false, settings: false, bookings: false, services: false,
        customers: false, orders: false, chats: false, properties: false, roster: false, reports: false, marketing: true, staffPay: false,
      },
    };
    await show([], {}, marketingOnly);
    expect(document.querySelector('a')).toBeNull();
    expect(document.body.textContent).toContain('Add the profile in Customers, then search here.');
  });
});
