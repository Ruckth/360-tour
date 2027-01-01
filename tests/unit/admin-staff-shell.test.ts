// @vitest-environment happy-dom
// The real shell with staff access from auth/staffAccess.myAccess; auth, transport and router are mocked.
import type { Window as HappyDOMWindow } from 'happy-dom';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IntlProvider } from 'use-intl';
import commerce from '../../messages/commerce/en.json';
import { getFunctionName, makeFunctionReference, type FunctionReference } from 'convex/server';
import { AdminShell } from '@/components/admin/AdminShell';
import { branchStorageKeys } from '@/components/admin/branch/branch-selection';
import { useKeptQuery } from '@/shared/convex/kept-queries';
import { StockSectionShell } from '@/components/stock/StockSectionNav';
import { KOH_SAMUI, PHUKET, staffAccessFor, type ShellRole } from './admin-shell-convex';

const state = vi.hoisted(() => ({
  pathname: '/admin/chats',
  tab: null as string | null,
  /** The page still on screen while the router heads to `pathname`/`tab`; null once there. */
  page: null as { pathname: string; tab: string | null } | null,
  access: undefined as unknown,
  pending: 0,
  stale: false,
  approvalsUnavailable: false,
  replace: vi.fn(),
  claim: vi.fn(async () => null),
  claimMarketing: vi.fn(async () => null),
  /** Reads the shell keeps after a page closes: one entry until it is let go. */
  kept: new Set<object>(),
  client: {},
  user: 'user_lek',
  auth: { isAuthenticated: true, isLoading: false },
  /** Whether the shell has asked for staff access. */
  asked: false,
}));
vi.mock('@clerk/tanstack-react-start', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: { id: state.user } }),
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: state.user }),
  UserButton: Object.assign(() => null, { MenuItems: () => null, Action: () => null }),
  useClerk: () => ({ signOut: () => Promise.resolve() }),
  SignInButton: () => null,
  SignOutButton: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('convex/react', () => ({
  useConvex: () => state.client,
  useConvexAuth: () => state.auth,
  useQuery: (ref: FunctionReference<'query'>, args: unknown) => {
    if (args === 'skip') return undefined;
    const name = getFunctionName(ref);
    if (name === 'auth/staffAccess:myAccess') { state.asked = true; return state.access; }
    return { businessName: 'Audit resort' };
  }, useMutation: (ref: FunctionReference<'mutation'>) => (getFunctionName(ref) === 'auth/staffAccess:claimInvite' ? state.claim : getFunctionName(ref) === 'marketing/access:claimInvite' ? state.claimMarketing : async () => null), usePaginatedQuery: (ref: FunctionReference<'query'>, args: unknown) => {
    if (state.approvalsUnavailable && args !== 'skip' && getFunctionName(ref) === 'pos/staffApprovals:pendingPage') throw new Error('Approval queue offline');
    const pending = args !== 'skip' && getFunctionName(ref) === 'pos/staffApprovals:pendingPage' ? state.pending : 0;
    const now = Date.now();
    const stale = pending > 0 && state.stale;
    const results = Array.from({ length: pending + (stale ? 2 : 0) }, (_, i) => ({
      _id: `appr${i}`,
      kind: 'discount',
      requesterEmail: 'mint@example.com',
      createdAt: now - 120_000,
      expiresAt: now + (stale && i === pending ? -60_000 : 60_000),
      status: 'pending',
      label: 'discount',
      summary: { amount: 100 },
    }));
    return { results, status: 'Exhausted', loadMore: () => undefined };
  }, useQueries: (queries: Record<string, { query: FunctionReference<'query'> }>) => Object.fromEntries(
    Object.entries(queries).map(([id, { query }]) => [id, getFunctionName(query) === 'pos/staffApprovals:recentExpired' ? [] : state.stale && id === `appr${state.pending + 1}` ? 'revoked' : 'pending']),
  ) }));
vi.mock('@/platform/navigation', () => ({
  useSettledEntry: () => 0,
  usePathname: () => state.pathname,
  useSelectedLayoutSegment: () => state.pathname.split('/')[3],
  useSearchParams: () => new URLSearchParams(state.tab ? `tab=${state.tab}` : ''),
  useRouter: () => ({ push: vi.fn(), replace: state.replace, latestLocation: () => ({ pathname: state.pathname, search: state.tab ? `tab=${state.tab}` : '' }) }),
  usePagePathname: () => state.page?.pathname ?? state.pathname,
  usePageSearchParams: () => {
    const tab = state.page ? state.page.tab : state.tab;
    return new URLSearchParams(tab ? `tab=${tab}` : '');
  },
  useNavigationPending: () => false,
  usePageChange: () => {},
  useNavigationBlocker: () => undefined,
}));

let root: Root;
const initialViewport = { width: window.innerWidth, height: window.innerHeight };
const render = () => act(async () => root.render(createElement(AdminShell, null, createElement('p', { id: 'page' }, 'Page'))));
const as = (role: ShellRole) => { state.access = staffAccessFor(role); };
const sidebarLinks = () => [...document.querySelectorAll('[data-sidebar="sidebar"] a')].map((a) => a.textContent?.trim());
const navs = () => document.querySelectorAll('nav[aria-label="Admin sections"], [data-sidebar="sidebar"]');
/** Approvals, beside the sidebar's search on desktops (the admin has no top bar). */
const approvals = () => document.querySelector('[data-testid="approvals-button"]');
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(state, { pathname: '/admin/chats', tab: null, page: null, access: undefined, pending: 0, stale: false, approvalsUnavailable: false, auth: { isAuthenticated: true, isLoading: false }, asked: false });
  state.replace.mockClear();
  state.claim.mockClear();
  // Wide enough for the full sidebar rather than the drawer.
  (window as unknown as HappyDOMWindow).happyDOM.setWindowSize({ width: 1440, height: 900 });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  (window as unknown as HappyDOMWindow).happyDOM.setWindowSize(initialViewport);
  vi.unstubAllGlobals();
});

it('waits for staff access before showing any page', async () => {
  await render();
  expect(document.getElementById('page')).toBeNull();
  expect(document.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Checking access');
});

it('asks for staff access while sign-in is still being confirmed, and never calls that No access', async () => {
  state.auth = { isAuthenticated: false, isLoading: true };
  // What the server says to nobody.
  state.access = staffAccessFor(null);
  await render();
  expect(state.asked).toBe(true);
  expect(document.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Connecting');
  expect(document.body.textContent).not.toContain('No access');

  state.auth = { isAuthenticated: true, isLoading: false };
  state.access = staffAccessFor('owner');
  await render();
  expect(document.getElementById('page')).not.toBeNull();
});

it('sends a cashier from another admin page to checkout without rendering it', async () => {
  as('cashier');
  await render();
  expect(state.replace).toHaveBeenCalledWith('/admin/checkout', { ignoreBlocker: true, onlyWhileOn: state.pathname });
  expect(document.getElementById('page')).toBeNull();
});

it('keeps the page on screen while a link to a page this person may not open is redirected', async () => {
  as('manager');
  // A manager on Chats follows a link to Settings › Team: the router heads there while Chats is still rendered.
  state.pathname = '/admin/settings';
  state.tab = 'team';
  state.page = { pathname: '/admin/chats', tab: null };
  await render();
  expect(state.replace).toHaveBeenCalledWith('/admin/settings', { ignoreBlocker: true, onlyWhileOn: '/admin/settings' });
  expect(document.getElementById('page')).not.toBeNull();

  // Had that page rendered anyway, it would stay hidden behind the spinner until the redirect lands.
  state.page = null;
  await render();
  expect(document.getElementById('page')).toBeNull();
});

it('gives a cashier the till alone: no top bar, navigation or approvals (their account is in the till)', async () => {
  as('cashier');
  state.pathname = '/admin/checkout';
  await render();
  expect(state.replace).not.toHaveBeenCalled();
  expect(document.getElementById('page')).not.toBeNull();
  expect(document.querySelector('header')).toBeNull();
  expect(navs()).toHaveLength(0);
  expect(approvals()).toBeNull();
  expect(document.body.textContent).not.toContain('Concierge operations');
  // The page is still named, for screen readers.
  expect(document.querySelector('h1.sr-only')?.textContent).toBe('Checkout');
  // This page has no till bar (as when checkout fails to load), so the frame shows the account menu.
  expect(document.querySelector('[aria-label="Account menu"]')).not.toBeNull();
});

it("keeps a cashier's account on receipts, where the till's bar is gone", async () => {
  as('cashier');
  state.pathname = '/admin/receipt/order_1';
  await render();
  expect(document.querySelector('[aria-label="Account menu"]')).not.toBeNull();
});

it("lets a till-only cashier open Guest transfers from their account menu, with no navigation there (WIRE-1a)", async () => {
  as('cashier');
  state.pathname = '/admin/transfers';
  await render();
  expect(state.replace).not.toHaveBeenCalled();
  expect(navs()).toHaveLength(0);
  const menu = document.querySelector<HTMLElement>('[aria-label="Account menu"]')!;
  await act(async () => menu.click());
  expect(document.querySelector('a[href="/admin/transfers"]')?.textContent?.trim()).toBe('Guest transfers');
});

it('sends a manager from Settings › Team to Settings, with Approvals and the count in the sidebar', async () => {
  as('manager');
  state.pending = 3;
  state.stale = true;
  state.pathname = '/admin/settings';
  state.tab = 'team';
  await render();
  expect(state.replace).toHaveBeenCalledWith('/admin/settings', { ignoreBlocker: true, onlyWhileOn: '/admin/settings' });
  expect(approvals()?.textContent).toBe('Approvals3 waiting');
  expect(approvals()?.closest('[data-sidebar="sidebar"]')).not.toBeNull();
  expect(document.querySelector('header')).toBeNull();
});

it('opens Settings › Branches to owners only: a manager is sent to Settings', async () => {
  state.pathname = '/admin/settings';
  state.tab = 'branches';
  as('manager');
  await render();
  expect(state.replace).toHaveBeenCalledWith('/admin/settings', { ignoreBlocker: true, onlyWhileOn: '/admin/settings' });
  expect(document.getElementById('page')).toBeNull();
  state.replace.mockClear();
  as('owner');
  await render();
  expect(state.replace).not.toHaveBeenCalled();
  expect(document.getElementById('page')).not.toBeNull();
});

it('shows a manager Approvals on every page, not only checkout', async () => {
  as('manager');
  for (const path of ['/admin/chats', '/admin/hotel', '/admin/questions']) {
    state.pathname = path;
    await render();
    expect(approvals(), path).not.toBeNull();
  }
});

it('shows owners every section and Approvals without a count when nothing waits', async () => {
  as('owner');
  await render();
  expect(state.replace).not.toHaveBeenCalled();
  expect(sidebarLinks()).toEqual(['Today', 'Chats', 'Hotel bookings', 'Staff bookings', 'Checkout', 'Guest transfers', 'Customers', 'Stock', 'Business facts', 'Properties', 'Leads', 'Marketing', 'Ask AI', 'Settings']);
  // My services is for someone linked to a therapist, My pay for someone who has it.
  expect(document.querySelector('a[href="/my-pay"]')).toBeNull();
  expect(approvals()?.textContent).toBe('Approvals');
  expect(document.querySelector('[data-approval-count]')).toBeNull();
});

it('shows a signed-in person without a role "No access" with Sign out, never the owner navigation', async () => {
  as(null);
  await render();
  expect(state.replace).not.toHaveBeenCalled();
  expect(document.getElementById('page')).toBeNull();
  expect(navs()).toHaveLength(0);
  expect(document.querySelector('h1')?.textContent).toBe('No access');
  expect(button('Sign out')).toBeDefined();
});

it('keeps a closed page’s read for the way back, and drops it as soon as access ends', async () => {
  state.kept.clear();
  state.client = { watchQuery: () => ({
    localQueryResult: () => 'loaded',
    onUpdate: () => {
      const read = {};
      state.kept.add(read);
      return () => state.kept.delete(read);
    },
  }) };
  function Board() {
    useKeptQuery(makeFunctionReference<'query', { day: string }, string>('desk:get'), { day: '24 Dec' });
    return null;
  }
  as('manager');
  const open = (page: ReactNode) => act(async () => root.render(createElement(AdminShell, null, page)));
  await open(createElement(Board));
  expect(state.kept.size).toBe(0);
  await open(null);
  expect(state.kept.size).toBe(1);
  state.access = staffAccessFor(null);
  await open(null);
  expect(document.body.textContent).toContain('Your access has changed');
  expect(state.kept.size).toBe(0);
});

it.each([
  ['nothing is kept for someone with their own list, whose access ends by the clock', { ownList: true }, 'user_lek', 0],
  ['the next person to sign in on the tablet starts without what the last one read', {}, 'user_nok', 0],
  ['the same person on their way back still has it', {}, 'user_lek', 1],
] as const)('%s', async (_, more, next, held) => {
  state.kept.clear();
  state.user = 'user_lek';
  state.client = { watchQuery: () => ({
    localQueryResult: () => 'loaded',
    onUpdate: () => {
      const read = {};
      state.kept.add(read);
      return () => state.kept.delete(read);
    },
  }) };
  function Board() {
    useKeptQuery(makeFunctionReference<'query', { day: string }, string>('desk:get'), { day: '24 Dec' });
    return null;
  }
  state.access = { ...staffAccessFor('manager'), ...more };
  const open = (page: ReactNode) => act(async () => root.render(createElement(AdminShell, null, page)));
  await open(createElement(Board));
  await open(null);
  state.user = next;
  await open(null);
  expect(state.kept.size).toBe(held);
});

it('says access changed when a member is removed mid-session', async () => {
  state.access = staffAccessFor('manager', 'lek@example.com');
  await render();
  expect(document.getElementById('page')).not.toBeNull();
  state.access = staffAccessFor(null, 'lek@example.com');
  await render();
  expect(document.getElementById('page')).toBeNull();
  expect(document.querySelector('h1')?.textContent).toBe('Your access has changed');
  expect(document.body.textContent).toContain('lek@example.com no longer has admin access.');
});

it('lets an invited person activate their access explicitly', async () => {
  state.access = { ...staffAccessFor(null, 'lek@example.com'), pendingInvitation: { role: 'cashier', expiresAt: Date.now() + 86_400_000, branchIds: [KOH_SAMUI.id], branches: [KOH_SAMUI] } };
  await render();
  expect(document.body.textContent).toContain('lek@example.com is invited as Cashier at Koh Samui.');
  expect(document.getElementById('page')).toBeNull();
  await act(async () => button('Activate access')!.click());
  expect(state.claim).toHaveBeenCalledWith({});
});

it('lets a Marketing-only invitee claim from the admin shell before any page mounts', async () => {
  const base = staffAccessFor(null, 'market@example.com');
  state.access = { ...base, marketingInvitation: { role: 'viewer', expiresAt: Date.now() + 60_000 } };
  state.pathname = '/admin/marketing';
  await render();
  expect(document.getElementById('page')).toBeNull();
  await act(async () => button('Activate Marketing access')!.click());
  expect(state.claimMarketing).toHaveBeenCalledWith({});
  state.access = { ...base, marketingRole: 'viewer', capabilities: { ...base.capabilities, marketing: true } };
  await render();
  expect(document.getElementById('page')).not.toBeNull();
});

it('offers the pending owner invitation to an existing desk member', async () => {
  state.access = { ...staffAccessFor('cashier'), pendingInvitation: { role: 'owner', expiresAt: null, branchIds: [], branches: [] } };
  await render();
  expect(document.body.textContent).toContain('is invited as Owner.');
  expect(document.getElementById('page')).toBeNull();
  await act(async () => button('Activate access')!.click());
  expect(state.claim).toHaveBeenCalledWith({});
});

it('keeps a pending Marketing invite reachable after a desk invite is claimed', async () => {
  state.access = { ...staffAccessFor('manager'), marketingInvitation: { role: 'viewer', expiresAt: Date.now() + 60_000 } };
  await render();
  expect(document.getElementById('page')).not.toBeNull();
  expect(document.querySelector('a[href="/admin/marketing"]')?.textContent).toBe('Review invitation');
});

it('recovers a first Stock bookmark in place with an assigned branch', async () => {
  state.pathname = '/admin/stock/balances';
  state.access = staffAccessFor('manager', 'first-stock@example.com', [KOH_SAMUI, PHUKET]);
  const intl = { locale: 'en', messages: commerce, timeZone: 'Asia/Bangkok', children: null };
  const page = createElement(IntlProvider, intl, createElement(StockSectionShell, null, 'Branch stock balances'));
  await act(async () => root.render(createElement(AdminShell, null, page)));
  const prompt = document.querySelector('section[aria-labelledby="stock-choose-branch"]')!;
  expect(prompt.textContent).toContain('Select a working branch');
  expect(document.body.textContent).not.toContain('Branch stock balances');
  const choice = [...prompt.querySelectorAll('button')].find(option => option.textContent?.includes('Koh Samui'))!;
  await act(async () => choice.click());
  expect(document.body.textContent).toContain('Branch stock balances');
  expect(state.replace).not.toHaveBeenCalled();
});

it('keeps the phone branch switcher available during an approvals failure and restores the queue count on retry', async () => {
  (window as unknown as HappyDOMWindow).happyDOM.setWindowSize({ width: 390, height: 844 });
  state.pathname = '/admin/stock/balances';
  const email = 'queue-retry@example.com';
  state.access = staffAccessFor('manager', email, [KOH_SAMUI, PHUKET]);
  window.sessionStorage.setItem(branchStorageKeys(email).session, KOH_SAMUI.id);
  state.approvalsUnavailable = true;
  // React logs errors caught by the boundary in the test renderer.
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await render();
    // On a phone, Approvals and the branch are in the menu.
    await act(async () => document.querySelector<HTMLButtonElement>('[data-admin-menu]')!.click());
    const drawer = document.querySelector('[data-mobile="true"]')!;
    const trigger = drawer.querySelector<HTMLButtonElement>('[aria-label="Approvals unavailable"]')!;
    expect(trigger).toBeTruthy();
    expect(drawer.querySelector('[data-branch-switcher]')?.textContent).toContain('Koh Samui');
    expect(button('Try again')).toBeUndefined();
    await act(async () => trigger.click());
    expect(document.querySelector('[role="dialog"][aria-label="Approvals unavailable"]')?.textContent).toContain('could not be loaded');
    state.pending = 2;
    state.approvalsUnavailable = false;
    await act(async () => button('Try again')!.click());
    expect(approvals()?.textContent).toBe('Approvals2 waiting');
  } finally {
    logged.mockRestore();
  }
});
