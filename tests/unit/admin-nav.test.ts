// @vitest-environment happy-dom
// The real shell with the phone tab bar and iPad rail; only auth, transport and router are mocked.
import type { Window as HappyDOMWindow } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminShell } from '@/components/admin/AdminShell';
import { ADMIN_NAV, ADMIN_TAB_BAR } from '@/components/admin/admin-routes';

const route = vi.hoisted(() => ({ pathname: '/admin/chats' }));
vi.mock('@clerk/tanstack-react-start', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: {} }),
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user_1' }),
  UserButton: Object.assign(() => null, { MenuItems: () => null, Action: () => null }),
  useClerk: () => ({ signOut: () => Promise.resolve() }),
  SignInButton: () => null,
}));
vi.mock('convex/react', async (importOriginal) => ({ ...await importOriginal<typeof import('convex/react')>(), useConvex: () => ({}), useConvexAuth: () => ({ isAuthEnabled: true, isAuthenticated: true }), ...await (async () => (await import('./admin-shell-convex')).shellConvex({ role: 'owner' }))() }));
vi.mock('@/platform/navigation', () => ({
  useSettledEntry: () => 0,
  usePathname: () => route.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
  usePagePathname: () => route.pathname,
  usePageSearchParams: () => new URLSearchParams(),
  useNavigationPending: () => false,
  usePageChange: () => {},
  useNavigationBlocker: () => undefined,
}));

let root: Root;
const initialViewport = { width: window.innerWidth, height: window.innerHeight };
const viewport = (width: number) => (window as unknown as HappyDOMWindow).happyDOM.setWindowSize({ width, height: 900 });
const render = () => act(async () => root.render(createElement(AdminShell, null, 'Page')));
const navs = () => [...document.querySelectorAll<HTMLElement>('nav[aria-label="Admin sections"]')];
const tabBar = () => navs().find((nav) => nav.closest('[data-admin-chrome]'))!;
const rail = () => navs().find((nav) => nav.className.includes('xl:hidden') && !nav.className.includes('md:hidden'))!;
const tile = (nav: HTMLElement, text: string) =>
  [...nav.querySelectorAll<HTMLElement>('a, button')].find((el) => el.textContent?.trim() === text)!;
const pills = (nav: HTMLElement) => [...nav.querySelectorAll<HTMLElement>('[data-pill="current"]')].map((el) => el.textContent!.trim());
const drawer = () => document.querySelector('[role=dialog][data-mobile=true]');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  route.pathname = '/admin/chats';
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  (window as unknown as HappyDOMWindow).happyDOM.setWindowSize(initialViewport);
  vi.unstubAllGlobals();
});

it('puts Menu first, then the daily sections and Checkout, on the phone tab bar, marking the current one', async () => {
  viewport(360);
  route.pathname = '/admin/hotel';
  await render();
  const labels = [...tabBar().children].map((el) => el.textContent?.trim());
  expect(labels).toEqual(['Menu', 'Chats', 'Hotel (Hotel bookings)', 'Spa (Staff bookings)', 'Checkout']);
  expect(ADMIN_TAB_BAR.map((item) => item.href)).toEqual(['/admin/chats', '/admin/hotel', '/admin/staff/calendar', '/admin/checkout']);
  expect(tile(tabBar(), 'Hotel (Hotel bookings)').getAttribute('aria-current')).toBe('page');
  expect(tile(tabBar(), 'Chats').getAttribute('aria-current')).toBeNull();
});

it('marks Menu as the way back on sections that are not on the tab bar', async () => {
  viewport(360);
  route.pathname = '/admin/settings';
  await render();
  expect(pills(tabBar())).toEqual(['Menu']);
  expect(tile(tabBar(), 'Menu').className).toContain('grow-[2.4]');
  expect(tile(tabBar(), 'Chats').className).not.toContain('grow-[2.4]');
});

it('grows only the current tab into a pill, and keeps every tab named by its label', async () => {
  viewport(360);
  route.pathname = '/admin/checkout';
  await render();
  expect(pills(tabBar())).toEqual(['Checkout']);
  expect(tile(tabBar(), 'Checkout').className).toContain('grow-[2.4]');
  expect(tile(tabBar(), 'Checkout').querySelector('[data-pill]')?.className).toContain('bg-sidebar-primary');
  for (const el of tabBar().querySelectorAll('a, button')) {
    // The label is collapsed, not removed: it stays in the DOM, with no aria-hidden on it.
    expect(el.textContent?.trim()).toBeTruthy();
    expect(el.querySelector('[aria-hidden="true"]:not(svg):not([data-testid])')).toBeNull();
  }
  expect(tabBar().querySelector('a[href="/admin/hotel"]')?.getAttribute('title')).toBe('Hotel bookings');
  route.pathname = '/admin/hotel';
  await render();
  expect(pills(tabBar())).toEqual(['Hotel (Hotel bookings)']);
});

it('opens the full sidebar from Menu, with search inside it', async () => {
  viewport(360);
  await render();
  await act(async () => tile(tabBar(), 'Menu').click());
  expect(drawer()).toBeTruthy();
  await act(async () => {
    [...drawer()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Close')!.click();
  });
  expect(drawer()).toBeNull();
  // Search left the tab bar for Checkout; the drawer still has the field.
  expect(tile(tabBar(), 'Search')).toBeUndefined();
  await act(async () => tile(tabBar(), 'Menu').click());
  expect(drawer()!.querySelector('[aria-label="Search admin pages"]')).toBeTruthy();
});

it('lists every section, in sidebar order, on the iPad rail, each icon named in full', async () => {
  viewport(1180);
  route.pathname = '/admin/staff/roster';
  await render();
  const sections = [...rail().querySelectorAll('a')];
  expect(sections.map((a) => a.getAttribute('href'))).toEqual(ADMIN_NAV.map((item) => item.href));
  expect(sections.find((a) => a.getAttribute('aria-current') === 'page')?.textContent?.trim()).toBe('Staff bookings');
});
