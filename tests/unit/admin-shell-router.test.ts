// @vitest-environment happy-dom
// The real admin shell on the real router (memory history); only auth and Convex are mocked. While
// another page loads, the page on screen stays mounted as it is, acts on its own URL, and focus is
// never stranded on <body>.
import type { Window as HappyDOMWindow } from 'happy-dom';
import { act, createElement, useEffect, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { AdminShell } from '@/components/admin/AdminShell';
import { useAdminBranch } from '@/components/admin/branch/branch-context';
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard';
import { branchStorageKeys } from '@/components/admin/branch/branch-selection';
import { StockBalancesView } from '@/components/stock/StockBalancesView';
import { parseUrlSearch, stringifyUrlSearch } from '@/platform/search';
import { IntlProvider } from 'use-intl';
import commerce from '../../messages/commerce/en.json';
import { KOH_SAMUI, PHUKET } from './admin-shell-convex';

/** The manager's branches; null for the default (Koh Samui only). */
const access = vi.hoisted(() => ({ branches: null as null | typeof KOH_SAMUI[] }));
/** Stock: whether this person receives goods, and the linked-item lookup (undefined while it loads). */
const stock = vi.hoisted(() => ({ receiver: false, lookup: [] as unknown[] | undefined }));

vi.mock('@clerk/tanstack-react-start', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: {} }),
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: 'user_1' }),
  UserButton: Object.assign(() => null, { MenuItems: () => null, Action: () => null }),
  useClerk: () => ({ signOut: () => Promise.resolve() }),
  SignInButton: () => null,
  SignOutButton: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('convex/react', async (importOriginal) => {
  const { shellConvex, staffAccessFor } = await import('./admin-shell-convex');
  const shell = shellConvex({ role: 'manager' });
  return {
    ...await importOriginal<typeof import('convex/react')>(),
    useConvex: () => ({ watchQuery: () => ({ localQueryResult: () => undefined, onUpdate: () => () => undefined }) }),
    useConvexAuth: () => ({ isAuthEnabled: true, isAuthenticated: true }),
    ...shell,
    useQuery: (ref: FunctionReference<'query'>, args: unknown) => {
      const name = args === 'skip' ? null : getFunctionName(ref);
      // Approvals' expired requests: none.
      if (name === 'pos/staffApprovals:recentExpired') return [];
      if (name === 'auth/staffAccess:myAccess' && access.branches) return staffAccessFor('manager', 'staff@example.com', access.branches);
      // The real Stock balances page: a stock reader with nothing in stock.
      if (name === 'commerce/stock:access') return { read: true, receiver: stock.receiver, canManageGrants: false };
      if (name === 'commerce/stock:selectedBalances') return stock.lookup;
      // A stock reader at one branch only: no All branches tab.
      if (name === 'commerce/stockCompare:branches') return { branches: [], capped: false };
      // Expired lots still loading: the card stays out of these router checks.
      if (name === 'commerce/stockLots:expiredLotsReview') return undefined;
      return shell.useQuery(ref, args);
    },
    // The balances rows wait for the expired lots above them: none here.
    useQueries: (requests: Record<string, unknown>) =>
      (requests.expired ? { expired: { canWriteOff: false, more: false, lots: [] } } : shell.useQueries()),
  };
});

type LoaderGate = { promise: Promise<void>; release: () => void };
/** Test-controlled loader barrier: when held, route loaders stay pending until release(). */
let loaderGate: LoaderGate | null = null;
function releaseLoaders() {
  const gate = loaderGate;
  loaderGate = null;
  gate?.release();
}
function holdLoaders() {
  releaseLoaders();
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  loaderGate = { promise, release };
  return async () => {
    if (loaderGate?.promise === promise) loaderGate = null;
    await act(async () => {
      release();
      await promise;
    });
  };
}
const slow = () => loaderGate?.promise ?? Promise.resolve();

/** Chats, where staff may be halfway through a reply: a remount would lose it. */
let chatsMounts = 0;
function ChatsPage() {
  useEffect(() => {
    chatsMounts += 1;
  }, []);
  return createElement('textarea', { id: 'reply', 'aria-label': 'Reply' });
}

/** Stock balances with the working branch, and a way to switch it (as the sidebar's branch control does). */
function BalancesPage() {
  const branch = useAdminBranch();
  return createElement('div', null,
    createElement('p', null, `Balances page · ${branch.current?.name ?? 'no branch'}`),
    createElement('button', { type: 'button', onClick: () => void branch.select(PHUKET.id) }, 'Use Phuket'));
}

/** The stand-in with typed work that leaving would lose. */
function DirtyBalancesPage() {
  useUnsavedGuard(true);
  return createElement(BalancesPage);
}

/** What /admin/stock/balances renders: the stand-in above, or the real page. */
let balancesView: () => ReturnType<typeof createElement> | null = BalancesPage;

/** The admin route supplies the Commerce messages (CommerceMessages); here, English. */
const intl = { locale: 'en', messages: commerce, timeZone: 'Asia/Bangkok', children: null } satisfies ComponentProps<typeof IntlProvider>;

function shellRouter(entries: string[], index = entries.length - 1) {
  const root = createRootRoute({ component: () => createElement(IntlProvider, intl, createElement(Outlet)) });
  const admin = createRoute({ getParentRoute: () => root, path: '/admin', component: () => createElement(AdminShell, null, createElement(Outlet)) });
  const page = (path: string, text: string) =>
    createRoute({ getParentRoute: () => admin, path, loader: slow, component: () => createElement('p', null, text) });
  return createRouter({
    routeTree: root.addChildren([
      admin.addChildren([
        createRoute({ getParentRoute: () => admin, path: '/chats', component: ChatsPage }),
        page('/hotel', 'Hotel page'),
        page('/settings', 'Settings page'),
        createRoute({ getParentRoute: () => admin, path: '/stock/balances', loader: slow, component: () => createElement(balancesView) }),
        page('/checkout', 'Checkout page'),
        page('/staff/calendar', 'Staff calendar page'),
      ]),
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
  releaseLoaders();
  chatsMounts = 0;
  access.branches = null;
  stock.receiver = false;
  stock.lookup = [];
  balancesView = BalancesPage;
  sessionStorage.clear();
  localStorage.clear();
  // Wide enough for the full sidebar rather than the drawer.
  (window as unknown as HappyDOMWindow).happyDOM.setWindowSize({ width: 1440, height: 900 });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  releaseLoaders();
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

/** Flush React work and microtasks until the router (and any post-settle replace effect) is idle. */
async function settle(router: ReturnType<typeof shellRouter>) {
  for (let pass = 0; pass < 20; pass++) {
    await wait(0);
    if (router.state.status === 'idle') {
      await wait(0);
      if (router.state.status === 'idle') return;
    }
  }
}

const hasText = (text: string) => document.body.textContent?.includes(text) ?? false;

/** `page`: text the first page shows, checked so a render error can't make the checks below pass vacuously. */
async function open(entries: string[], page = 'Reply') {
  const router = shellRouter(entries);
  await act(async () => {
    await router.load();
    root.render(createElement(RouterProvider, { router }));
  });
  await wait(0);
  expect(hasText(page) || document.querySelector(`[aria-label="${page}"]`) !== null, document.body.textContent?.slice(0, 300)).toBe(true);
  return router;
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const approvalsButton = () => document.querySelector<HTMLButtonElement>('[data-testid="approvals-button"]')!;
const button = (text: string) => [...document.querySelectorAll('button')].find((element) => element.textContent?.trim() === text)!;
/** Opens Approvals (focusing it first, as a keyboard does, or not, as a click in Safari doesn't) and closes it with Escape. */
async function openAndEscapeApprovals(focused: boolean) {
  if (focused) await act(async () => approvalsButton().focus());
  await act(async () => approvalsButton().click());
  expect(dialog()).not.toBeNull();
  await act(async () => {
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await wait(20);
  expect(dialog()).toBeNull();
}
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

  const release = holdLoaders();
  await act(async () => router.history.back());
  await wait(0);
  // The shell has sent the router on from Team to Settings, which is still loading.
  expect(router.state.status).toBe('pending');
  expect(router.state.location.pathname).toBe('/admin/settings');
  expect(router.state.location.search).toEqual({});
  expect(document.querySelector('#reply')).toBe(reply);
  expect(reply.value).toBe('Unsent reply');
  expect(chatsMounts).toBe(1);

  await release();
  await settle(router);
  expect(hasText('Settings page')).toBe(true);
});

it('keeps the page on screen mounted while a page of another branch scope loads', async () => {
  const router = await open(['/admin/chats']);
  const reply = typeReply('Unsent reply');
  // Chats shows the resort's data; Stock, the working branch's.
  const release = holdLoaders();
  await act(async () => {
    void router.navigate({ href: '/admin/stock/balances' });
  });
  await wait(0);
  expect(router.state.status).toBe('pending');
  expect(document.querySelector('#reply')).toBe(reply);
  expect(reply.value).toBe('Unsent reply');
  expect(chatsMounts).toBe(1);

  await release();
  await settle(router);
  expect(hasText('Balances page')).toBe(true);
});

it.each([['by keyboard', true], ['by a click that focuses nothing (Safari)', false]])(
  "gives focus back to Approvals, opened %s, when the page loading behind it is left with Back",
  async (_how, focused) => {
    const router = await open(['/admin/chats']);
    const hotel = [...document.querySelectorAll<HTMLAnchorElement>('[data-sidebar="sidebar"] a')].find((link) => link.textContent?.trim() === 'Hotel bookings')!;
    const release = holdLoaders();
    if (focused) await act(async () => hotel.focus());
    await act(async () => hotel.click());
    await wait(0);
    expect(document.querySelector('main')?.getAttribute('aria-busy')).toBe('true');

    // Approvals opened and closed with Escape while Hotel bookings loads: focus waits for that page.
    await openAndEscapeApprovals(focused);
    expect(document.activeElement).toBe(document.body);

    // Back before it loads: the router settles on Chats again, so focus returns to Approvals.
    await act(async () => router.history.back());
    await release();
    await settle(router);
    expect(router.state.status).toBe('idle');
    expect(router.state.location.pathname).toBe('/admin/chats');
    expect(hasText('Hotel page')).toBe(false);
    expect(document.activeElement).toBe(approvalsButton());
  },
);

/** A Koh Samui manager who may also work in Phuket. */
function inKohSamui() {
  access.branches = [KOH_SAMUI, PHUKET];
  const keys = branchStorageKeys('staff@example.com');
  sessionStorage.setItem(keys.session, KOH_SAMUI.id);
  return keys;
}
const sidebarLink = (label: string) =>
  [...document.querySelectorAll<HTMLAnchorElement>('[data-sidebar="sidebar"] a')].find((link) => link.textContent?.trim() === label)!;
/** Back or Forward, and the page it settles on. */
async function step(router: ReturnType<typeof shellRouter>, direction: 'back' | 'forward') {
  await act(async () => router.history[direction]());
  releaseLoaders();
  await settle(router);
  expect(router.state.status).toBe('idle');
  return router.state.location.href;
}

it.each([
  ['a sidebar click, from filtered Stock', '/admin/stock/balances?q=Samui', () => sidebarLink('Hotel bookings').click(), '/admin/hotel', 'Hotel page'],
  ['a Staff appointment link, from unfiltered Stock', '/admin/stock/balances', (router: ReturnType<typeof shellRouter>) => {
    void router.navigate({ href: '/admin/staff/calendar?appointment=123' });
  }, '/admin/staff/calendar?appointment=123', 'Staff calendar page'],
])('lets %s that is still loading open in the newly chosen branch, writing no history', async (_what, stock, go, destination, text) => {
  const keys = inKohSamui();
  const router = await open(['/admin/settings', stock], 'Balances page · Koh Samui');
  const release = holdLoaders();
  await act(async () => go(router));
  await wait(0);
  expect(router.state.status).toBe('pending');
  expect(router.history.length).toBe(3);

  await act(async () => button('Use Phuket').click());
  await release();
  await settle(router);
  // Phuket is saved, and staff land where they clicked: the switch wrote no URL.
  expect(sessionStorage.getItem(keys.session)).toBe(PHUKET.id);
  expect(router.state.status).toBe('idle');
  expect(router.state.location.href).toBe(destination);
  expect(hasText(text)).toBe(true);
  expect(router.history.length).toBe(3);
  // Back steps through the entries as they were: Stock, untouched (its page checks its own params), then Settings.
  expect(await step(router, 'back')).toBe(stock);
  expect(hasText('Balances page · Phuket')).toBe(true);
  expect(await step(router, 'back')).toBe('/admin/settings');
});

it('lets Back that is still loading land when the branch is switched meanwhile, leaving the entry it left as it was', async () => {
  inKohSamui();
  const router = await open(['/admin/hotel', '/admin/stock/balances?q=Samui'], 'Balances page · Koh Samui');
  const release = holdLoaders();
  await act(async () => router.history.back());
  await wait(0);
  expect(router.state.status).toBe('pending');

  await act(async () => button('Use Phuket').click());
  await release();
  await settle(router);
  // Before, the switch replaced the entry Back had reached (Hotel bookings) with Stock.
  expect(router.state.location.href).toBe('/admin/hotel');
  expect(hasText('Hotel page')).toBe(true);
  expect(router.history.length).toBe(2);
  expect(await step(router, 'forward')).toBe('/admin/stock/balances?q=Samui');
  expect(hasText('Balances page · Phuket')).toBe(true);
});

it('cleans the page up once the router settles back on it after a switch made while leaving', async () => {
  inKohSamui();
  const router = await open(['/admin/settings', '/admin/stock/balances?q=Samui'], 'Balances page · Koh Samui');
  holdLoaders();
  await act(async () => sidebarLink('Hotel bookings').click());
  await wait(0);
  await act(async () => button('Use Phuket').click());
  await wait(0);
  // Nothing is written while the router is on its way.
  expect(router.state.location.href).toBe('/admin/hotel');

  // Back before Hotel bookings loads: the router settles on Stock again, which drops Koh Samui's search.
  expect(await step(router, 'back')).toBe('/admin/stock/balances');
  expect(hasText('Balances page · Phuket')).toBe(true);
  expect(hasText('Hotel page')).toBe(false);
  expect(router.history.length).toBe(3);
  expect(await step(router, 'back')).toBe('/admin/settings');
});

it('cleans the page up at once when the switch comes during a navigation the leave guard holds back', async () => {
  inKohSamui();
  balancesView = DirtyBalancesPage;
  const router = await open(['/admin/settings', '/admin/stock/balances?q=Samui'], 'Balances page · Koh Samui');
  await act(async () => sidebarLink('Hotel bookings').click());
  await wait(0);
  const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]')?.textContent ?? '';
  expect(question()).toContain('Discard unsaved changes?');
  // The guard holds the click back, so the router hasn't moved.
  expect(router.state.location.href).toBe('/admin/stock/balances?q=Samui');

  // The switch asks its own question, which answers the click's as Keep editing.
  await act(async () => button('Use Phuket').click());
  await wait(0);
  expect(question()).toContain('Discard unsaved changes and switch to Phuket?');
  await act(async () => button('Discard and switch').click());
  await settle(router);
  expect(router.state.location.href).toBe('/admin/stock/balances');
  expect(hasText('Balances page · Phuket')).toBe(true);
  expect(hasText('Hotel page')).toBe(false);
  expect(router.history.length).toBe(2);
  expect(await step(router, 'back')).toBe('/admin/settings');
});

it("keeps Stock balances' search on screen while another page loads", async () => {
  balancesView = StockBalancesView;
  const router = await open(['/admin/stock/balances?q=Samui'], 'Balances');
  const box = () => document.querySelector<HTMLInputElement>('input[aria-label="Search catalog by name or SKU"]')!;
  expect(box().value).toBe('Samui');

  const release = holdLoaders();
  await act(async () => {
    void router.navigate({ href: '/admin/checkout' });
  });
  await wait(0);
  expect(router.state.status).toBe('pending');
  expect(router.state.location.pathname).toBe('/admin/checkout');
  // The page on screen still shows its own filter, not Checkout's empty query.
  expect(box().value).toBe('Samui');

  await release();
  await settle(router);
  expect(hasText('Checkout page')).toBe(true);
});

it('shows what staff type in the Stock balances search at once, before the URL commits', async () => {
  balancesView = StockBalancesView;
  const router = await open(['/admin/stock/balances'], 'Balances');
  const box = () => document.querySelector<HTMLInputElement>('input[aria-label="Search catalog by name or SKU"]')!;
  /** A keystroke, and what the box shows straight after it: the page's own URL hasn't committed yet. */
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), value);
    box().dispatchEvent(new Event('input', { bubbles: true }));
    return box().value;
  };
  const release = holdLoaders();
  await act(async () => {
    expect(type('S')).toBe('S');
    expect(type('Sa')).toBe('Sa');
  });
  await release();
  await settle(router);
  expect(router.state.location.href).toBe('/admin/stock/balances?q=Sa');
  expect(box().value).toBe('Sa');
});

/** Typing in the real Stock balances search: one keystroke, as an input event. */
function typeInStockSearch(value: string) {
  const box = document.querySelector<HTMLInputElement>('input[aria-label="Search catalog by name or SKU"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, value);
  box.dispatchEvent(new Event('input', { bubbles: true }));
}
const stockSearch = () => document.querySelector<HTMLInputElement>('input[aria-label="Search catalog by name or SKU"]')!.value;

it.each([
  ['Back', (router: ReturnType<typeof shellRouter>) => router.history.back(), '/admin/stock/balances?q=Earlier', 'Earlier'],
  ['a link to another search', (router: ReturnType<typeof shellRouter>) => {
    void router.navigate({ href: '/admin/stock/balances?q=Linked' });
  }, '/admin/stock/balances?q=Linked', 'Linked'],
])('shows the URL again when %s overtakes what was typed in the Stock balances search', async (_what, overtake, href, shown) => {
  balancesView = StockBalancesView;
  const router = await open(['/admin/stock/balances?q=Earlier', '/admin/stock/balances?q=Current'], 'Balances');
  expect(stockSearch()).toBe('Current');
  const release = holdLoaders();
  await act(async () => {
    typeInStockSearch('New');
    expect(stockSearch()).toBe('New');
    // Before that write lands.
    overtake(router);
  });
  await release();
  await settle(router);
  expect(router.state.location.href).toBe(href);
  expect(stockSearch()).toBe(shown);
});

it('shows the search of the entry Back lands on, even with keystrokes still on their way', async () => {
  balancesView = StockBalancesView;
  const router = await open(['/admin/stock/balances?q=Sa', '/admin/stock/balances'], 'Balances');
  const release = holdLoaders();
  await act(async () => {
    typeInStockSearch('S');
    typeInStockSearch('Sa');
    typeInStockSearch('Sam');
    // Before those writes land.
    router.history.back();
  });
  await release();
  await settle(router);
  expect(router.state.location.href).toBe('/admin/stock/balances?q=Sa');
  expect(stockSearch()).toBe('Sa');
});

it('keeps what staff typed when Stock balances drops a prefill flag it has used', async () => {
  balancesView = StockBalancesView;
  stock.receiver = true;
  // The linked item is still being looked up.
  stock.lookup = undefined;
  const router = await open(['/admin/stock/balances?q=Old&receiveVariantId=k17variant00001'], 'Balances');
  expect(stockSearch()).toBe('Old');
  const release = holdLoaders();
  await act(async () => {
    // The lookup finishes (the item isn't in this branch) as staff type, before their write lands.
    stock.lookup = [];
    typeInStockSearch('New');
  });
  await release();
  await settle(router);
  // Only the flag went: the search is what staff typed.
  expect(router.state.location.href).toBe('/admin/stock/balances?q=New');
  expect(stockSearch()).toBe('New');
  expect(hasText('That item could not be prefilled')).toBe(true);
});

it("drops a Stock search edit made while another page loads, leaving that page's entry alone", async () => {
  balancesView = StockBalancesView;
  const router = await open(['/admin/settings', '/admin/stock/balances'], 'Balances');
  const release = holdLoaders();
  await act(async () => sidebarLink('Hotel bookings').click());
  await wait(0);
  expect(router.state.status).toBe('pending');

  await act(async () => typeInStockSearch('New'));
  await release();
  await settle(router);
  // Before, the edit replaced Hotel bookings' entry with Stock and pulled the router back.
  expect(router.state.location.href).toBe('/admin/hotel');
  expect(hasText('Hotel page')).toBe(true);
  expect(router.history.length).toBe(3);
  expect(await step(router, 'back')).toBe('/admin/stock/balances');
});

it("cleans the old branch's search once the router settles back on Stock after a revocation while leaving", async () => {
  const keys = inKohSamui();
  balancesView = StockBalancesView;
  const router = await open(['/admin/settings', '/admin/stock/balances?q=Samui'], 'Balances');
  expect(stockSearch()).toBe('Samui');

  // Koh Samui is taken away while Hotel bookings loads: staff now work in Phuket.
  const release = holdLoaders();
  access.branches = [PHUKET];
  await act(async () => sidebarLink('Hotel bookings').click());
  await wait(0);
  expect(router.state.status).toBe('pending');
  expect(sessionStorage.getItem(keys.session)).toBe(PHUKET.id);

  // Back before Hotel bookings loads: Stock, in Phuket, without Koh Samui's search.
  expect(await step(router, 'back')).toBe('/admin/stock/balances');
  await release();
  expect(stockSearch()).toBe('');
  expect(hasText('Hotel page')).toBe(false);
  expect(router.history.length).toBe(3);
});

const stockTab = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent?.trim() === label)!;
const searchParam = (router: ReturnType<typeof shellRouter>, name: string) => new URLSearchParams(router.state.location.searchStr).get(name);

it('writes a Stock search typed while leaving once Back settles on Stock again, so the box and the URL agree', async () => {
  balancesView = StockBalancesView;
  const router = await open(['/admin/settings', '/admin/stock/balances?q=original'], 'Balances');
  const release = holdLoaders();
  await act(async () => sidebarLink('Hotel bookings').click());
  await wait(0);
  expect(router.state.status).toBe('pending');
  // Its write is dropped while Hotel bookings loads, but the edit stays on screen.
  await act(async () => typeInStockSearch('new filter'));
  expect(stockSearch()).toBe('new filter');
  expect(router.state.location.pathname).toBe('/admin/hotel');

  // Back before Hotel bookings loads: the same Stock entry, which then takes the edit.
  await act(async () => router.history.back());
  await release();
  await settle(router);
  expect(router.state.status).toBe('idle');
  expect(router.state.location.pathname).toBe('/admin/stock/balances');
  expect(searchParam(router, 'q')).toBe('new filter');
  expect(stockSearch()).toBe('new filter');
  expect(hasText('Hotel page')).toBe(false);
  expect(router.history.length).toBe(3);
});

it('keeps a Stock view chosen before a prefill lookup finishes when it drops the used flag', async () => {
  balancesView = StockBalancesView;
  stock.receiver = true;
  stock.lookup = undefined;
  const router = await open(['/admin/stock/balances?q=Old&receiveVariantId=k17variant00001'], 'Balances');
  const release = holdLoaders();
  await act(async () => {
    // The lookup finishes (the item isn't in this branch) as staff pick Low stock, before that write lands.
    stock.lookup = [];
    stockTab('Low stock').click();
  });
  await release();
  await settle(router);
  expect(router.state.status).toBe('idle');
  // Before, the cleanup was built from the Catalog URL and replaced staff's choice.
  expect(router.state.location.href).toBe('/admin/stock/balances?view=low-stock');
  expect(stockTab('Low stock').getAttribute('aria-selected')).toBe('true');
  expect(hasText('That item could not be prefilled')).toBe(true);
});

it('drops a used prefill flag once Back settles on Stock, when the lookup finished while another page loaded', async () => {
  balancesView = StockBalancesView;
  stock.receiver = true;
  stock.lookup = undefined;
  const router = await open(['/admin/settings', '/admin/stock/balances?q=Old&receiveVariantId=k17variant00001'], 'Balances');
  const release = holdLoaders();
  await act(async () => {
    // The lookup finishes as Hotel bookings starts loading.
    stock.lookup = [];
    sidebarLink('Hotel bookings').click();
  });
  await wait(0);
  expect(router.state.status).toBe('pending');
  expect(hasText('That item could not be prefilled')).toBe(true);

  await act(async () => router.history.back());
  await release();
  await settle(router);
  expect(router.state.status).toBe('idle');
  // Before, the flag stayed: a reload or a return to this entry would prefill again.
  expect(router.state.location.href).toBe('/admin/stock/balances?q=Old');
  expect(stockSearch()).toBe('Old');
  expect(hasText('Hotel page')).toBe(false);
  expect(router.history.length).toBe(3);
});

it('drops only a used prefill flag, keeping the rest of the committed URL as it is', async () => {
  balancesView = StockBalancesView;
  // The lookup finishes at once: the item isn't in this branch.
  stock.receiver = true;
  const router = await open(['/admin/stock/balances?view=low-stock&q=linen&receiveVariantId=k17variant00001'], 'Balances');
  await settle(router);
  expect(router.state.status).toBe('idle');
  // Before, the cleanup rebuilt the URL for the Low stock view, which has no search, and lost `q`.
  expect(router.state.location.href).toBe('/admin/stock/balances?view=low-stock&q=linen');
  expect(hasText('That item could not be prefilled')).toBe(true);
  expect(router.history.length).toBe(1);
});

it('sets data-hotel-pages only when the desktop sidebar is expanded and omits it in icon-collapsed mode', async () => {
  await open(['/admin/hotel'], 'Hotel page');
  // Expanded desktop sidebar shows Hotel sub-pages and sets data-hotel-pages.
  expect(document.querySelector('[data-hotel-pages]')).not.toBeNull();

  // Collapsing the sidebar to icon mode omits data-hotel-pages so the in-page Hotel tab strip stays visible.
  const toggle = document.querySelector<HTMLButtonElement>('[data-sidebar-toggle]')!;
  expect(toggle).not.toBeNull();
  await act(async () => toggle.click());
  await wait(0);
  expect(document.querySelector('[data-hotel-pages]')).toBeNull();

  // Expanding again restores data-hotel-pages.
  const expand = document.querySelector<HTMLButtonElement>('[data-sidebar-toggle]') ?? button('Expand sidebar');
  await act(async () => expand.click());
  await wait(0);
  expect(document.querySelector('[data-hotel-pages]')).not.toBeNull();
});

// A morning stock digest link names its branch: the tab works there, the device default stays, the filter stays.
it('opens a digest link in the branch it names, keeping the filter and the device default', async () => {
  access.branches = [KOH_SAMUI, PHUKET];
  const keys = branchStorageKeys('staff@example.com');
  // A lead at both branches who last worked in Koh Samui on this device, opening the link in a new tab.
  localStorage.setItem(keys.device, KOH_SAMUI.id);
  balancesView = StockBalancesView;
  const router = await open([`/admin/stock/balances?view=low-stock&branch=${PHUKET.id}&openExternalBrowser=1`], 'Balances');
  await settle(router);

  // LINE's openExternalBrowser goes with the branch param.
  expect(router.state.location.href).toBe('/admin/stock/balances?view=low-stock');
  expect(stockTab('Low stock').getAttribute('aria-selected')).toBe('true');
  expect(hasText('No items are at or below their reorder point at Phuket.')).toBe(true);
  expect(sessionStorage.getItem(keys.session)).toBe(PHUKET.id);
  expect(localStorage.getItem(keys.device)).toBe(KOH_SAMUI.id);
  expect(router.history.length).toBe(1);
  expect(hasText("That link is for a branch you can't open")).toBe(false);
});

it('says once that a digest link is for a branch this person may not open, and drops it from the URL', async () => {
  const keys = inKohSamui();
  balancesView = StockBalancesView;
  const router = await open(['/admin/stock/balances?view=low-stock&branch=branch_elsewhere'], 'Balances');
  await settle(router);

  expect(router.state.location.href).toBe('/admin/stock/balances?view=low-stock');
  expect(hasText('No items are at or below their reorder point at Koh Samui.')).toBe(true);
  expect(sessionStorage.getItem(keys.session)).toBe(KOH_SAMUI.id);
  const notice = () => [...document.querySelectorAll('[role="status"]')].find((element) => element.textContent?.includes("That link is for a branch you can't open"));
  expect(notice()?.textContent).toContain("That link is for a branch you can't open; showing Koh Samui.");
  await act(async () => button('Dismiss').click());
  expect(notice()).toBeUndefined();
});

it('keeps the refused-link notice on the page the link opened, not the pages after it', async () => {
  inKohSamui();
  balancesView = StockBalancesView;
  const router = await open(['/admin/stock/balances?view=low-stock&branch=branch_elsewhere'], 'Balances');
  await settle(router);
  const noticeShown = () => hasText("That link is for a branch you can't open");
  expect(noticeShown()).toBe(true);

  await act(async () => {
    void router.navigate({ href: '/admin/staff/calendar' });
  });
  await settle(router);
  expect(hasText('Staff calendar page')).toBe(true);
  expect(noticeShown()).toBe(false);
  // Back on the page it opened, it has been said.
  expect(await step(router, 'back')).toBe('/admin/stock/balances?view=low-stock');
  expect(noticeShown()).toBe(false);
});
