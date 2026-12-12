/*
 * The in-page half of the layout suite: one geometry pass. Playwright serializes `audit` into the
 * page, so it must stay self-contained (no imports, no outer names).
 *
 * Blocking results are sure things: the document or a pane scrolls sideways. Everything else is a
 * report: layers or positioned controls past the viewport, overlaps, escapes, clipped text and
 * small touch targets. Results carry locators, roles, sizes and rects only, never text or
 * attribute values that could hold guest data.
 */

type Box = { x: number; y: number; w: number; h: number };
export type Finding = {
  check: string;
  locator: string;
  role?: string;
  rect: Box;
  /** How far past its limit, in CSS px. */
  by?: number;
  axis?: "x" | "y";
  /** The other element of an overlap, or the box an element escapes. */
  other?: string;
  otherRect?: Box;
};
export type AuditInput = {
  /** Named panes: always measured, and named that way in locators. */
  panes: Array<{ name: string; selector: string }>;
  /**
   * The exact horizontal scrollers that may scroll sideways, each with its reason. Matched with
   * `Element.matches` on the scroller itself. Named panes, dialogs, sheets and landmarks are always
   * measured, so an entry can't exempt them, and a scroller's own box still counts in its parent.
   */
  allow: Array<{ check: "pane-scroll-x"; selector: string; reason: string }>;
};
/** `elements` and `modal` describe what was audited: an empty report over 0 elements means nothing. */
type AuditResult = { blocking: Finding[]; report: Finding[]; elements: number; modal: boolean };

export function audit({ panes, allow }: AuditInput): AuditResult {
  const TOL = 1;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const blocking: Finding[] = [];
  const report: Finding[] = [];
  const style = (el: Element) => getComputedStyle(el);
  const box = (r: DOMRect): Box => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });

  // Locators use tags, roles, developer ids (data-slot, data-testid) and sibling positions only.
  // Names given to panes by the spec win. No text, labels or other attribute values.
  const names = new Map<Element, string>();
  for (const { name, selector } of panes) for (const el of document.querySelectorAll(selector)) names.set(el, name);
  const LANDMARK = /^(ASIDE|NAV|SECTION|MAIN|FORM|HEADER|FOOTER|UL|OL|TABLE|DIALOG)$/;
  const token = (el: Element) => {
    let out = el.tagName.toLowerCase();
    for (const attr of ["data-slot", "data-testid", "role"]) {
      const value = el.getAttribute(attr);
      if (value && /^[\w-]{1,40}$/.test(value)) out += `[${attr}=${value}]`;
    }
    if (el.hasAttribute("aria-label")) out += "[aria-label]";
    const parent = el.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter((child) => child.tagName === el.tagName);
      if (same.length > 1) out += `:nth-of-type(${same.indexOf(el) + 1})`;
    }
    return out;
  };
  const anchor = (el: Element) =>
    el.hasAttribute("data-slot") || el.hasAttribute("data-testid") || /^(dialog|alertdialog|menu|listbox|tablist|grid)$/.test(el.getAttribute("role") ?? "") || LANDMARK.test(el.tagName);
  const path = (el: Element, short: boolean): string => {
    const steps: string[] = [];
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
      const named = names.get(node);
      if (named) { steps.unshift(`«${named}»`); break; }
      steps.unshift(token(node));
      if (short && (steps.length >= 6 || (node !== el && anchor(node)))) break;
    }
    return steps.join(" > ");
  };
  // A short path, unless another element already has it; then the full path, then a counter.
  const taken = new Map<string, Element>();
  const locate = (el: Element): string => {
    for (const candidate of [path(el, true), path(el, false)]) {
      const owner = taken.get(candidate);
      if (!owner || owner === el) { taken.set(candidate, el); return candidate; }
    }
    const full = path(el, false);
    let n = 2;
    while (taken.has(`${full} ~${n}`) && taken.get(`${full} ~${n}`) !== el) n++;
    taken.set(`${full} ~${n}`, el);
    return `${full} ~${n}`;
  };
  const roleOf = (el: Element) => el.getAttribute("role") ?? ({ A: "link", BUTTON: "button", INPUT: "textbox", SELECT: "combobox", TEXTAREA: "textbox", SUMMARY: "button" } as Record<string, string>)[el.tagName];

  // Layers: dialogs, sheets, menus and popovers. Only an exiting layer's content counts as closed;
  // a trigger's own data-state="closed" means nothing here.
  const LAYER = "[role=dialog],[role=alertdialog],[data-modal-content],dialog[open],[role=menu],[role=listbox],[data-radix-popper-content-wrapper] > *";
  const MODAL = "[data-modal-content],[aria-modal=true],[role=alertdialog],dialog:modal";
  const HIDDEN = '[aria-hidden="true"],[inert]';
  const CLOSED = `:is(${LAYER})[data-state="closed"]`;
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false; // also skips sr-only
    return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  // While a layer is open, layer libraries hide the rest of the page from assistive tech: they set
  // aria-hidden or inert on the siblings of each node from the layer up to body. They never hide a
  // live region or its ancestors, so they walk into its branch and hide the siblings along that path
  // too. That page is still on screen, so those nodes stay in view here; any other aria-hidden or
  // inert subtree is skipped.
  const hiddenFor = new Set<Element>();
  const open = Array.from(document.querySelectorAll(LAYER)).filter((el) => shown(el) && !el.closest(CLOSED));
  const kept = open.length ? [...open, ...Array.from(document.querySelectorAll("[aria-live]"))] : [];
  for (const keep of kept) {
    for (let node = keep, parent = node.parentElement; parent && node !== document.body; node = parent, parent = node.parentElement) {
      for (const sibling of Array.from(parent.children)) if (sibling !== node && sibling.matches(HIDDEN)) hiddenFor.add(sibling);
    }
  }
  const visible = (el: Element) => {
    if (!shown(el) || el.closest(CLOSED)) return false;
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) if (node.matches(HIDDEN) && !hiddenFor.has(node)) return false;
    return true;
  };
  const layers = Array.from(document.querySelectorAll(LAYER)).filter((el) =>
    visible(el) && !el.parentElement?.closest(LAYER) && !el.matches("[role=tooltip]") && !el.querySelector("[role=tooltip]"));
  // Only a modal dialog replaces the page behind it (that page was checked in its own state): one
  // marked modal, or a dialog while page nodes hidden for it, with something on screen, sit beside
  // it. A library's own marker without real hiding (Base UI marks the page for every popup) doesn't
  // count. Menus and selects never replace the page, even modal ones: the page is still on screen,
  // so it is checked with them. A modal popover (role=dialog, page hidden) does count. Known gap: a
  // decorative aria-hidden element on screen beside an open non-modal dialog also counts.
  const hidesPage = (layer: Element) => [...hiddenFor].some((node) =>
    !node.contains(layer) && !layer.contains(node) && [node, ...Array.from(node.querySelectorAll("*"))].some(shown));
  const modal = layers.some((el) => el.matches(MODAL) || (el.matches("[role=dialog]") && hidesPage(el)));
  const roots: Element[] = modal ? layers : [document.body];
  const inScope = (el: Element) => roots.some((root) => root.contains(el));
  const all = roots.flatMap((root) => [root, ...Array.from(root.querySelectorAll("*"))]).filter(visible);

  // 1 · blocking: the document scrolls sideways.
  const doc = document.scrollingElement ?? document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + TOL) blocking.push({ check: "page-scroll-x", locator: "document", rect: { x: 0, y: 0, w: doc.scrollWidth, h: doc.scrollHeight }, by: doc.scrollWidth - doc.clientWidth });

  // 2 · blocking: a pane scrolls sideways, or its content spills out of it. Panes are the spec's
  // named panes, dialogs, sheets and landmarks, and every scroll owner (a computed overflow-y of
  // auto or scroll, which an overflow-x of auto also produces). Only the spec's exact horizontal
  // scrollers are exempt.
  const PANE = "[role=dialog],[role=alertdialog],[data-modal-content],main,aside,[role=main],[role=complementary]";
  const exempt = (el: Element) => !names.has(el) && !el.matches(PANE) && allow.some((entry) => entry.check === "pane-scroll-x" && el.matches(entry.selector));
  for (const el of all) {
    if (!names.has(el) && !el.matches(PANE) && !/auto|scroll/.test(style(el).overflowY)) continue;
    if (exempt(el)) continue;
    const by = el.scrollWidth - el.clientWidth;
    if (by > TOL) blocking.push({ check: "pane-scroll-x", locator: locate(el), role: roleOf(el), rect: box(el.getBoundingClientRect()), by });
  }

  // Whether a clipping ancestor hides this point of the element, per axis.
  const clippedAt = (el: Element, x: number, y: number) => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const cs = style(node), r = node.getBoundingClientRect();
      if (cs.overflowX !== "visible" && (x < r.left || x > r.right)) return true;
      if (cs.overflowY !== "visible" && (y < r.top || y > r.bottom)) return true;
    }
    return false;
  };

  // 3 · report: an open layer, or a fixed or absolutely placed control, past the viewport's edges
  // (one its scroll container hides can still be scrolled to).
  for (const layer of layers) {
    const r = layer.getBoundingClientRect();
    const by = Math.max(-r.left, r.right - vw);
    if (by > TOL) report.push({ check: "layer-off-viewport", locator: locate(layer), role: roleOf(layer), rect: box(r), by: Math.round(by) });
  }
  const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=option],[tabindex]:not([tabindex="-1"])';
  const controls = all.filter((el) => el.matches(INTERACTIVE) && !el.parentElement?.closest(INTERACTIVE));
  const rects = new Map(controls.map((el) => [el, el.getBoundingClientRect()]));
  const fixedOf = (el: Element) => {
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) if (style(node).position === "fixed") return true;
    return false;
  };
  for (const el of controls) {
    const fixed = fixedOf(el);
    if (!fixed && !/absolute|sticky/.test(style(el).position)) continue;
    const r = rects.get(el)!;
    if (clippedAt(el, r.left + r.width / 2, r.top + r.height / 2)) continue;
    const by = Math.max(-r.left, r.right - vw, fixed ? Math.max(-r.top, r.bottom - vh) : 0);
    if (by > TOL) report.push({ check: "control-off-viewport", locator: locate(el), role: roleOf(el), rect: box(r), by: Math.round(by) });
  }

  // 4 · report: interactive elements that overlap or are painted over.
  const onScreen = (r: DOMRect) => r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
  for (let i = 0; i < controls.length; i++) {
    const a = controls[i]!, ra = rects.get(a)!;
    if (!onScreen(ra)) continue;
    for (let j = i + 1; j < controls.length; j++) {
      const b = controls[j]!, rb = rects.get(b)!;
      const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (ix <= 2 || iy <= 2) continue;
      // Scrolled content passing under a sticky footer is clipped there, not overlapped.
      const x = Math.max(ra.left, rb.left) + ix / 2, y = Math.max(ra.top, rb.top) + iy / 2;
      if (clippedAt(a, x, y) || clippedAt(b, x, y)) continue;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(a.contains(hit) || b.contains(hit))) continue;
      report.push({ check: "overlap", locator: locate(a), role: roleOf(a), rect: box(ra), other: locate(b), otherRect: box(rb), by: Math.round(Math.min(ix, iy)) });
    }
    const cx = Math.min(Math.max(ra.left + ra.width / 2, 0), vw - 1), cy = Math.min(Math.max(ra.top + ra.height / 2, 0), vh - 1);
    const top = document.elementFromPoint(cx, cy);
    if (top && !a.contains(top) && !top.contains(a) && inScope(top) && !clippedAt(a, cx, cy)) {
      report.push({ check: "obscured", locator: locate(a), role: roleOf(a), rect: box(ra), other: locate(top), otherRect: box(top.getBoundingClientRect()) });
    }
  }

  // 5 · report: an element outside its nearest real box (a clipping ancestor, or one with a
  // background or border), per axis. Scroller contents may scroll; the scroller is checked above.
  const transparent = (color: string) => color === "transparent" || /rgba\(.*,\s*0\)$/.test(color);
  const hasBox = (cs: CSSStyleDeclaration) => !transparent(cs.backgroundColor) || ["top", "right", "bottom", "left"].some((side) => parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0);
  const escaped = new Set<Element>();
  for (const el of all) {
    const cs = style(el);
    if (/absolute|fixed/.test(cs.position) || cs.display === "contents" || el.closest("svg") || (el.parentElement && escaped.has(el.parentElement))) continue;
    const r = el.getBoundingClientRect();
    for (const axis of ["x", "y"] as const) {
      for (let node = el.parentElement; node && node !== document.body && inScope(node); node = node.parentElement) {
        const ns = style(node);
        if (ns.display === "contents") continue;
        const overflow = axis === "x" ? ns.overflowX : ns.overflowY;
        if (/auto|scroll/.test(overflow)) break;
        if (overflow === "visible" && !hasBox(ns)) continue;
        const p = node.getBoundingClientRect();
        const by = axis === "x" ? Math.max(p.left - r.left, r.right - p.right) : Math.max(p.top - r.top, r.bottom - p.bottom);
        if (by > TOL) {
          escaped.add(el);
          report.push({ check: "escape", axis, locator: locate(el), role: roleOf(el), rect: box(r), other: locate(node), otherRect: box(p), by: Math.round(by) });
        }
        break;
      }
    }
  }

  // 6 · report: text cut off without an ellipsis that can render.
  for (const el of all) {
    if (!Array.from(el.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) continue;
    const cs = style(el);
    if (cs.overflowX === "visible" || el.scrollWidth <= el.clientWidth + TOL) continue;
    const ellipsis = cs.textOverflow === "ellipsis" && !/flex|grid/.test(cs.display);
    const clamp = cs.getPropertyValue("-webkit-line-clamp");
    if (ellipsis || (clamp && clamp !== "none")) continue;
    report.push({ check: cs.textOverflow === "ellipsis" ? "ellipsis-on-flex" : "clipped-text", locator: locate(el), role: roleOf(el), rect: box(el.getBoundingClientRect()), by: el.scrollWidth - el.clientWidth });
  }

  // 7 · report: touch targets under 44px where the pointer is coarse (inline text links excepted).
  if (matchMedia("(pointer: coarse)").matches) {
    for (const el of controls) {
      const r = rects.get(el)!;
      if (r.width >= 43.5 && r.height >= 43.5) continue;
      if (el.tagName === "A" && style(el).display === "inline") continue;
      report.push({ check: "small-target", locator: locate(el), role: roleOf(el), rect: box(r), by: Math.round(44 - Math.min(r.width, r.height)) });
    }
  }
  return { blocking, report, elements: all.length, modal };
}
