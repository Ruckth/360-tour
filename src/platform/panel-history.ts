/*
 * Back closes the top panel. Every open sheet or dialog (`Sheet`, `Dialog`) stands on one step of browser
 * history above the page's own entry, so Back lands on the step below and closes the panel on top.
 *
 *   page's entry ─ step 1 (a sheet) ─ step 2 (a question over it)
 *
 * Only the number of open panels counts, never which one stands on which step: a panel that opens another
 * as it closes keeps its step, and closing with ×, Escape, a press outside or a save goes back over the
 * steps no longer needed. A step has the page's own address. The router never hears of it: this module
 * swallows every move between the page's entry and its steps, and `writePage` makes the page's own URL
 * writes on the page's entry, whatever step the browser is on. A link followed from a panel takes the
 * place of its step, so nothing dead stays behind it.
 *
 * Steps already passed can stay ahead (browsers can't drop them): Forward onto one goes straight back, and
 * the next panel uses it again. Reusing it matters: browsers skip an entry left without a tap on the page.
 *
 * It is installed by `createGuardedHistory`, which the leave guard shares (see `Hold` in navigation.ts).
 * Without that (browser fixtures, isolated views) panels just have no steps.
 */

/** What an open sheet or dialog tells: how to close it as Escape would, and the panel it is drawn inside. */
export type Panel = { close: () => void; within: Panel | null };

type Method = "pushState" | "replaceState";
export type HistoryWrite = (method: Method, state: unknown, url?: string | URL | null) => void;
type Host<Entry> = {
  /** The browser's own pushState/replaceState, which TanStack doesn't hear. */
  write: HistoryWrite;
  entry: () => Entry;
  distance: (from: Entry, to: Entry) => number;
  /** The leave guard holds the browser on the page's entry: no step is made or taken meanwhile. */
  held: () => boolean;
  /** Takes the browser back to `entry`, ignoring moves until they pause. `crossed`: another move is on its way. */
  returnTo: (entry: Entry, crossed: boolean) => void;
};

/** Kept in `history.state`: which page entry this belongs to, and how many steps above it (0: the entry itself). */
const MARK = "__panelStep";
type Mark = { page: string; depth: number };
/** Kept in `history.state` of an entry pushed on the page it shows: the address it was opened over (see `address-panel.ts`). */
const OVER = "__openedOver";
/** How long a move may take before it counts as lost, and how many lost ones in a row before giving up. */
const LOST_MS = 1000;
const MAX_LOST = 3;
/** How long another document may take to load before a step no longer needed is gone back over after all. */
const LEAVING_MS = 10_000;

let host: Host<unknown> | null = null;
/** Open panels, in the order they opened, with the path of the page each belongs to. */
const panels = new Map<Panel, string>();
/** The page on screen: its mark's id (none before its first panel), its path and its own entry, once seen. */
let page: string | undefined;
let path = "";
let home: unknown = null;
/** The step the browser was last on, and the highest one known to exist over this page. */
let at = 0;
let ahead = 0;
/** What the page's URL write made on a step should have made of the entries below: done on reaching them. */
let stale: { state: unknown; href: string } | null = null;
/** The move on its way: to a step, or away from the page (`goBack`). */
let move: { to: number | "away"; unasked?: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
let lost = 0;
/** A `goBack` is waiting or on its way: pressed twice, Close still goes back once. */
let goingBack = false;
/** Until when another document is taken to be loading: a move would cancel that (Chromium). */
let leavingUntil = 0;
/** Page writes and `goBack`s that wait until the browser is where they can be made. */
let waiting: (() => void)[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

const mark = () => (window.history.state as { [MARK]?: Mark } | null)?.[MARK];
const depth = () => mark()?.depth ?? 0;
/** The address this entry was opened over, when it was pushed on the page it shows. */
export const openedOver = () => (window.history.state as { [OVER]?: string } | null)?.[OVER];
const pagePath = () => window.location.pathname.replace(/(.)\/+$/, "$1");
const marked = (state: unknown, value: Mark) => ({ ...(state as object | null), [MARK]: value });
function unmarked(state: unknown) {
  if (!state || typeof state !== "object" || !(MARK in state)) return state;
  const rest: Record<string, unknown> = { ...state };
  delete rest[MARK];
  return rest;
}

/** Open panels of the page on screen. During a page change those of the page being left don't count (see `pageSettled`). */
const open = () => [...panels.keys()].filter((panel) => panels.get(panel) === path);

/** The panel on top: the last one opened, or one drawn inside it (opened in one render, the inner one comes first). */
function top() {
  const candidates = open();
  let panel = candidates.at(-1);
  for (let inner = panel; inner; inner = candidates.find((other) => other.within === panel)) panel = inner;
  return panel;
}

/** Reads where the browser is, after any move or write that isn't between a page and its steps. */
function arrive() {
  const here = mark();
  page = here?.page;
  path = pagePath();
  at = ahead = here?.depth ?? 0;
  // On a step (a refresh with a panel open), whether the entry below has this address isn't known: write it again.
  stale = at ? { state: unmarked(window.history.state), href: window.location.href } : null;
  home = at ? null : host?.entry();
}

function schedule() {
  if (!host) return;
  clearTimeout(timer);
  // After React has drawn all this press does: a panel that closes as another opens keeps its step, and a save
  // that goes to another page takes the step's place.
  timer = setTimeout(reconcile, 0);
}

/** Makes the waiting writes, then brings the browser to as many steps as there are open panels. */
function reconcile() {
  if (!host || move || host.held()) return;
  while (waiting.length && !move) waiting.shift()!();
  if (move) return;
  const want = open().length;
  const leaving = leavingUntil - Date.now();
  if (at > want && leaving > 0) timer = setTimeout(reconcile, leaving);
  else if (at > want) go(want);
  else if (ahead > at && want > at) go(Math.min(want, ahead));
  else while (at < want) addStep(host);
}

function addStep({ write, entry }: Host<unknown>) {
  let here = mark();
  if (!here) {
    here = { page: Math.random().toString(36).slice(2), depth: 0 };
    write("replaceState", marked(window.history.state, here));
    page = here.page;
    home = entry();
  }
  at = ahead = here.depth + 1;
  write("pushState", marked(window.history.state, { page: here.page, depth: at }));
}

/** False when it makes no move: the browser is there, or has refused too often. */
function go(to: number | "away", unasked?: boolean) {
  const delta = to === "away" ? -1 - depth() : to - depth();
  if (!delta || lost >= MAX_LOST) return false;
  move = {
    to,
    unasked,
    timer: setTimeout(() => {
      // The entry is gone, or the browser refused to move.
      move = null;
      goingBack = false;
      lost++;
      at = ahead = depth();
      schedule();
    }, LOST_MS),
  };
  window.history.go(delta);
  return true;
}

function landed() {
  if (move) clearTimeout(move.timer);
  if (move?.to === "away") goingBack = false;
  move = null;
  lost = 0;
}

/** Follows an open sheet or dialog; call the result when it has closed. */
export function openPanel(panel: Panel) {
  panels.set(panel, path);
  lost = 0;
  schedule();
  return () => {
    panels.delete(panel);
    lost = 0;
    schedule();
  };
}

/**
 * `history.back()` for page code: over the page's own entry, from whatever step the browser is on. `unasked`: the
 * page has asked about unsaved work already. A panel in the address closes with `closeAddressPanel` instead.
 */
export function goBack({ unasked }: { unasked?: boolean } = {}) {
  if (!host) return window.history.back();
  if (goingBack) return;
  goingBack = true;
  lost = 0;
  const back = () => { goingBack = go("away", unasked); };
  if (!move && !waiting.length && !host.held()) return back();
  waiting.push(back);
  schedule();
}

/** A page's own pushState/replaceState, made by `write` (TanStack's, `quiet` when the router made it and knows). */
export function writePage(method: Method, state: unknown, url: string | URL | null | undefined, write: HistoryWrite, quiet: boolean) {
  const pushOverStep = method === "pushState" && depth() > 0;
  if (!host || (!move && !waiting.length && !(pushOverStep && host.held()))) return writeNow(method, state, url, write, quiet);
  waiting.push(() => writeNow(method, state, url, write, quiet));
  schedule();
}

function writeNow(method: Method, state: unknown, url: string | URL | null | undefined, write: HistoryWrite, quiet: boolean) {
  const here = mark();
  if (method === "replaceState") {
    // An entry keeps its mark and what it was opened over, and a step the router's own position too.
    const over = openedOver();
    const kept = here?.depth ? state ?? unmarked(window.history.state) : state;
    const next = kept && over !== undefined ? { ...kept, [OVER]: over } : kept;
    write(method, here && next ? marked(next, here) : next, url);
    if (!here?.depth) return arriveWith(ahead);
    path = pagePath();
    stale = { state: next, href: window.location.href };
    return;
  }
  const target = new URL(url ?? "", window.location.href);
  const pushed = target.pathname === window.location.pathname
    ? { ...(unmarked(state) as object | null), [OVER]: window.location.pathname + window.location.search } : unmarked(state);
  if (here?.depth) {
    // Usually one step, which the new page simply takes. Else from the page's own entry, which also drops the steps.
    if (host && quiet && here.depth === 1 && ahead === 1 && !stale) host.write("replaceState", pushed, url);
    else if (go(0)) {
      waiting.unshift(() => writeNow(method, state, url, write, quiet));
      return;
    // The browser won't go back to the page's entry (see `MAX_LOST`): the write is made where it is.
    } else write(method, pushed, url);
  } else write(method, pushed, url);
  arrive();
  schedule();
}

/** The page's own entry was rewritten: the steps ahead of it stay, while it keeps its mark. */
function arriveWith(steps: number) {
  arrive();
  if (page) ahead = steps;
}

/** The router (or the leave guard, for good) follows the browser to another entry. */
export function pageMoved() {
  arrive();
  schedule();
}

/** The router has drawn the page it went to: panels still open (the admin's own) belong to that one now. */
export function pageSettled() {
  for (const panel of panels.keys()) panels.set(panel, path);
  schedule();
}

/** The leave guard has let go of the browser. */
export const panelsResume = schedule;

/** Whether a move of this module's is on its way, which the leave guard leaves alone. */
export const panelMoving = () => move !== null;

/**
 * Hears every Back/Forward first. True for one between a page and its steps, which nothing else may hear; "unasked"
 * for a `goBack` the leave guard has nothing to ask about.
 */
export function panelPop(): boolean | "unasked" {
  if (!host) return false;
  if (move?.to === "away") {
    const { unasked } = move;
    landed();
    return unasked ? "unasked" : false;
  }
  const here = mark();
  const from = at;
  // A step left over from another page: that page's own entry is below it.
  if (here?.depth && here.page !== page) {
    window.history.go(-1);
    return true;
  }
  if (here && here.page === page) {
    at = here.depth;
    if (stale) {
      host.write("replaceState", marked(stale.state, here), stale.href);
      if (!at) stale = null;
    }
    if (!at) home = host.entry();
    if (move) {
      // A press crossed it, and it is still to land.
      if (at !== move.to) return true;
      landed();
    } else if (at < from) top()?.close();
    // Forward onto a step nobody stands on goes back again.
    if (waiting.length) reconcile();
    else schedule();
    return true;
  }
  // Back past the page with a panel open: a quick second press, or a browser that skipped the page's entry. It
  // counts as a press on the panel, and the page stays.
  if (home && open().length && host.distance(home, host.entry()) < 0) {
    const crossed = move !== null;
    landed();
    at = 0;
    top()?.close();
    host.returnTo(home, crossed);
    return true;
  }
  return false;
}

/** Installed by `createGuardedHistory`, in the browser only. */
export function installPanelHistory<Entry>(next: Host<Entry>) {
  if (move) clearTimeout(move.timer);
  move = null;
  waiting = [];
  lost = 0;
  goingBack = false;
  if (!host) {
    window.addEventListener("beforeunload", () => { leavingUntil = Date.now() + LEAVING_MS; });
    // Back from the other document, on the page as it was left.
    window.addEventListener("pageshow", () => { leavingUntil = 0; schedule(); });
  }
  host = next as Host<unknown>;
  arrive();
  // A refresh, or a return from another site, with a panel open: the page starts on its step.
  if (!at) return;
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
}
