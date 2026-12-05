// @vitest-environment happy-dom
// The real admin shell on the real router (memory history); only auth and Convex are mocked. While
// another page loads, the page on screen stays mounted as it is, and focus is never stranded on <body>.
import type { Window as HappyDOMWindow } from 'happy-dom';
import { act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { AdminShell } from '@/components/admin/AdminShell';
import { parseUrlSearch, stringifyUrlSearch } from '@/platform/search';

vi.mock('@/platform/auth', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: {} }),
  UserButton: () => null,
  SignInButton: () => null,
  SignOutButton: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('convex/react', async (importOriginal) => ({
  ...await importOriginal<typeof import('convex/react')>(),
  useConvex: () => ({}),
  useConvexAuth: () => ({ isAuthEnabled: true, isAuthenticated: true }),
  ...(await import('./admin-shell-convex')).shellConvex({ role: 'manager' }),
}));

const SLOW_MS = 300;
const slow = () => new Promise((resolve) => setTimeout(resolve, SLOW_MS));

/** Chats, where staff may be halfway through a reply: a remount would lose it. */
let chatsMounts = 0;
function ChatsPage() {
  useEffect(() => {
    chatsMounts += 1;
  }, []);
  return createElement('textarea', { id: 'reply', 'aria-label': 'Reply' });
}

function shellRouter(entries: string[], index = entries.length - 1) {
  const root = createRootRoute({ component: () => createElement(AdminShell, null, createElement(Outlet)) });
  const page = (path: string, text: string) =>
    createRoute({ getParentRoute: () => root, path, loader: slow, component: () => createElement('p', null, text) });
  return createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/admin/chats', component: ChatsPage }),
      page('/admin/hotel', 'Hotel page'),
      page('/admin/settings', 'Settings page'),
      page('/admin/stock/balances', 'Balances page'),
    ]),
    history: createMemoryHistory({ initialEntries: entries, initialIndex: index }),
    defaultPreload: 'intent',
    parseSearch: parseUrlSearch,
    stringifySearch: stringifyUrlSearch,
  });
}

let root: Root;
const initialViewport = { width: window.innerWidth, height: window.innerHeight };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  chatsMounts = 0;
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

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function open(entries: string[], index?: number) {
  const router = shellRouter(entries, index);
  await act(async () => {
    await router.load();
    root.render(createElement(RouterProvider, { router }));
  });
  await wait(0);
  // A render error would show the router's error screen and make every check below pass vacuously.
  expect(document.querySelector('#reply'), document.body.textContent?.slice(0, 300)).not.toBeNull();
  return router;
}

const hasText = (text: string) => document.body.textContent?.includes(text) ?? false;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const typeReply = (text: string) => {
  const reply = document.querySelector<HTMLTextAreaElement>('#reply')!;
  reply.value = text;
  return reply;
};

it('keeps the page on screen mounted, unsent reply and all, while Back to a page this person may not open redirects', async () => {
  // A manager on Chats, with Settings › Team (owners only) one step back in history.
  const router = await open(['/admin/settings?tab=team', '/admin/chats']);
  const reply = typeReply('Unsent reply');
  expect(chatsMounts).toBe(1);

  await act(async () => router.history.back());
  await wait(SLOW_MS / 2);
  // The shell has sent the router on from Team to Settings, which is still loading.
  expect(router.state.status).toBe('pending');
  expect(router.state.location.pathname).toBe('/admin/settings');
  expect(router.state.location.search).toEqual({});
  expect(document.querySelector('#reply')).toBe(reply);
  expect(reply.value).toBe('Unsent reply');
  expect(chatsMounts).toBe(1);

  await wait(SLOW_MS + 100);
  expect(hasText('Settings page')).toBe(true);
});

it('keeps the page on screen mounted while a page of another branch scope loads', async () => {
  const router = await open(['/admin/chats']);
  const reply = typeReply('Unsent reply');
  // Chats shows the resort's data; Stock, the working branch's.
  await act(async () => {
    void router.navigate({ href: '/admin/stock/balances' });
  });
  await wait(SLOW_MS / 2);
  expect(router.state.status).toBe('pending');
  expect(document.querySelector('#reply')).toBe(reply);
  expect(reply.value).toBe('Unsent reply');
  expect(chatsMounts).toBe(1);

  await wait(SLOW_MS + 100);
  expect(hasText('Balances page')).toBe(true);
});

it("gives focus back to a dialog's opener when the page loading behind it is left with Back", async () => {
  const router = await open(['/admin/chats']);
  const hotel = [...document.querySelectorAll<HTMLAnchorElement>('[data-sidebar="sidebar"] a')].find((link) => link.textContent?.trim() === 'Hotel bookings')!;
  await act(async () => hotel.focus());
  await act(async () => hotel.click());
  await wait(SLOW_MS / 3);
  expect(document.querySelector('main')?.getAttribute('aria-busy')).toBe('true');

  // Approvals opened and closed with Escape while Hotel bookings loads: focus waits for that page.
  const approvals = document.querySelector<HTMLButtonElement>('header [data-testid="approvals-button"]')!;
  await act(async () => approvals.focus());
  await act(async () => approvals.click());
  expect(dialog()).not.toBeNull();
  await act(async () => {
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await wait(20);
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(document.body);

  // Back before it loads: the router settles on Chats again, so focus returns to Approvals.
  await act(async () => router.history.back());
  await wait(SLOW_MS);
  expect(router.state.status).toBe('idle');
  expect(router.state.location.pathname).toBe('/admin/chats');
  expect(hasText('Hotel page')).toBe(false);
  expect(document.activeElement).toBe(approvals);
});
