// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PageLink } from '@/components/admin/customers/PageLink';

const access = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const reads = vi.hoisted(() => ({ count: 0, answer: null as null | { customerId: string | null } }));
vi.mock('@/components/admin/staff-access', () => ({ useStaffAccess: () => access.value }));
vi.mock('convex/react', () => ({ useQuery: () => { reads.count++; return reads.answer; } }));

afterEach(() => { reads.count = 0; reads.answer = null; });

async function show(who: Record<string, unknown>, answer: typeof reads.answer = null) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  access.value = who;
  reads.answer = answer;
  const box = document.createElement('div');
  const root = createRoot(box);
  const props: ComponentProps<typeof PageLink> = { target: { visit: 'a_abc' }, off: 'as before', closed: 'closed', children: (href) => `link ${href}` };
  await act(async () => root.render(createElement(PageLink, props)));
  const text = box.textContent;
  await act(async () => root.unmount());
  return text;
}

const on = { customerSwitches: { visit: true } };

it('shows what was there before, and reads nothing, while the page is off', async () => {
  expect(await show({ role: 'owner' }, { customerId: 'c1' })).toBe('as before');
  expect(await show({ role: 'manager', customerPages: true }, { customerId: 'c1' })).toBe('as before');
  expect(reads.count).toBe(0);
});

it('asks nothing for someone without a switch of their own', async () => {
  expect(await show({ role: 'cashier', ...on })).toBe('closed');
  expect(reads.count).toBe(0);
});

it('links only when the server says the page opens', async () => {
  expect(await show({ role: 'owner', ...on })).toBe('closed');
  expect(await show({ role: 'owner', ...on }, { customerId: 'c1' })).toBe('link /admin/customers/c1?visit=a_abc');
  expect(await show({ role: 'cashier', customerPages: true, ...on }, { customerId: null })).toBe('link /admin/customers/visit/a_abc');
});
