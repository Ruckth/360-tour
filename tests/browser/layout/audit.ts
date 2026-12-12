/*
 * The in-page half of the layout suite: one geometry pass over the active layer. Playwright
 * serializes `audit` into the page, so it must stay self-contained (no imports, no outer names).
 *
 * Blocking results are sure things: the document or a pane scrolls sideways, or an open layer
 * leaves the viewport. Everything else is a report: overlaps, escapes, clipped text and small
 * touch targets. Results carry locators, roles, sizes and rects only, never text or attribute
 * values that could hold guest data.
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
  /** Named panes: elements to check for sideways scroll even when nothing else marks them as panes. */
  panes: Array<{ name: string; selector: string }>;
  /** Exempt elements, by check. Each entry carries the reason in the spec. */
  allow: Array<{ check: string; selector: string }>;
};
type AuditResult = { blocking: Finding[]; report: Finding[] };

export function audit({ panes, allow }: AuditInput): AuditResult {
  const TOL = 1;
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const blocking: Finding[] = [];
  const report: Finding[] = [];
  const style = (el: Element) => getComputedStyle(el);
  const box = (r: DOMRect): Box => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });

  // Locators use tags, roles and developer ids only (data-slot, data-testid). Names given to panes
  // by the spec win. No text, labels or other attribute values.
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
    if (parent && !/\[(data-slot|data-testid)=/.test(out)) {
      const same = Array.from(parent.children).filter((child) => child.tagName === el.tagName);
      if (same.length > 1) out += `:nth-of-type(${same.indexOf(el) + 1})`;
    }
    return out;
  };
  const anchor = (el: Element) =>
    names.has(el) || el.hasAttribute("data-slot") || el.hasAttribute("data-testid") || /^(dialog|alertdialog|menu|listbox|tablist|grid)$/.test(el.getAttribute("role") ?? "") || LANDMARK.test(el.tagName);
  const locate = (el: Element): string => {
    const steps: string[] = [];
    for (let node: Element | null = el; node && node !== document.body && steps.length < 6; node = node.parentElement) {
      const named = names.get(node);
      if (named) { steps.unshift(`«${named}»`); return steps.join(" > "); }
      steps.unshift(token(node));
      if (node !== el && anchor(node)) break;
    }
    return steps.join(" > ");
  };
  const roleOf = (el: Element) => el.getAttribute("role") ?? ({ A: "link", BUTTON: "button", INPUT: "textbox", SELECT: "combobox", TEXTAREA: "textbox", SUMMARY: "button" } as Record<string, string>)[el.tagName];
  const allowed = (check: string, el: Element) => allow.some((entry) => entry.check === check && el.closest(entry.selector));

  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false; // also skips sr-only
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    return !el.closest('[inert],[data-state="closed"],[aria-hidden="true"]:not(body)');
  };

  // The active layer: open dialogs, sheets, menus and popovers when any are up (their page was
  // checked in its own state), otherwise the page.
  const layerSelector = '[role=dialog],[role=alertdialog],[data-modal-content],[role=menu],[role=listbox],[data-radix-popper-content-wrapper] > *';
  const layers = Array.from(document.querySelectorAll(layerSelector)).filter((el) =>
    visible(el) && !el.parentElement?.closest(layerSelector) && !el.matches("[role=tooltip]") && !el.querySelector("[role=tooltip]"));
  const roots: Element[] = layers.length ? layers : [document.body];
  const inScope = (el: Element) => roots.some((root) => root.contains(el));
  const all = roots.flatMap((root) => [root, ...Array.from(root.querySelectorAll("*"))]).filter(visible);

  // 1 · blocking: the document scrolls sideways.
  const doc = document.scrollingElement ?? document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + TOL) blocking.push({ check: "page-scroll-x", locator: "document", rect: { x: 0, y: 0, w: doc.scrollWidth, h: doc.scrollHeight }, by: doc.scrollWidth - doc.clientWidth });

  // 2 · blocking: a pane scrolls sideways or its content escapes it. Panes are vertical scroll
  // owners, dialogs and sheets, landmarks and the spec's named panes. Intentional horizontal
  // scrollers (tab strips, carousels, table wrappers that declare overflow-x) are exempt.
  const authoredX = (el: Element) => {
    const classes = el.getAttribute("class") ?? "";
    if (/(^|\s)([\w-]+:)*overflow-(x-)?(auto|scroll)(\s|$)/.test(classes)) return true;
    const inline = (el as HTMLElement).style;
    return Boolean(inline && /auto|scroll/.test(inline.overflowX || inline.overflow));
  };
  const intentionalX = (el: Element) => {
    if (!authoredX(el)) return false;
    const cs = style(el);
    if (/x|both|inline/.test(cs.scrollSnapType) || el.getAttribute("aria-roledescription") === "carousel") return true;
    if (el.matches("[role=tablist],nav,nav *") || el.querySelector("[role=tab],[role=tablist]")) return true;
    return Boolean(el.querySelector("table,[role=grid],[role=table],[role=treegrid]"));
  };
  const paneSelector = "[role=dialog],[role=alertdialog],[data-modal-content],main,aside,[role=main],[role=complementary]";
  const paneSet = new Set<Element>();
  for (const el of all) {
    const cs = style(el);
    if (names.has(el) || el.matches(paneSelector) || /auto|scroll/.test(cs.overflowY)) paneSet.add(el);
  }
  for (const el of names.keys()) if (visible(el) && inScope(el)) paneSet.add(el);
  for (const pane of paneSet) {
    if (intentionalX(pane) || allowed("pane-scroll-x", pane)) continue;
    const by = pane.scrollWidth - pane.clientWidth;
    if (by > TOL) blocking.push({ check: "pane-scroll-x", locator: locate(pane), role: roleOf(pane), rect: box(pane.getBoundingClientRect()), by });
  }
  for (const layer of layers) {
    const r = layer.getBoundingClientRect();
    const by = Math.max(-r.left, r.right - vw);
    if (by > TOL && !allowed("layer-off-viewport", layer)) blocking.push({ check: "layer-off-viewport", locator: locate(layer), role: roleOf(layer), rect: box(r), by: Math.round(by) });
  }

  // 3 · report: interactive elements that overlap or are painted over.
  const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=option],[tabindex]:not([tabindex="-1"])';
  const controls = all.filter((el) => el.matches(INTERACTIVE) && !el.parentElement?.closest(INTERACTIVE));
  const rects = new Map(controls.map((el) => [el, el.getBoundingClientRect()]));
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
      if (clippedByScroller(a, x, y) || clippedByScroller(b, x, y)) continue;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(a.contains(hit) || b.contains(hit))) continue;
      report.push({ check: "overlap", locator: locate(a), role: roleOf(a), rect: box(ra), other: locate(b), otherRect: box(rb), by: Math.round(Math.min(ix, iy)) });
    }
    const cx = Math.min(Math.max(ra.left + ra.width / 2, 0), vw - 1), cy = Math.min(Math.max(ra.top + ra.height / 2, 0), vh - 1);
    const top = document.elementFromPoint(cx, cy);
    if (top && !a.contains(top) && !top.contains(a) && inScope(top) && !clippedByScroller(a, cx, cy)) {
      report.push({ check: "obscured", locator: locate(a), role: roleOf(a), rect: box(ra), other: locate(top), otherRect: box(top.getBoundingClientRect()) });
    }
  }
  function clippedByScroller(el: Element, x: number, y: number) {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const cs = style(node);
      if (!/visible/.test(cs.overflowX) || !/visible/.test(cs.overflowY)) {
        const r = node.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return true;
      }
    }
    return false;
  }

  // 4 · report: an element outside its nearest real box (a clipping ancestor, or one with a
  // background or border), per axis. Scroller contents may scroll; the scroller is checked above.
  const transparent = (color: string) => color === "transparent" || /rgba\(.*,\s*0\)$/.test(color);
  const hasBox = (cs: CSSStyleDeclaration) => !transparent(cs.backgroundColor) || ["Top", "Right", "Bottom", "Left"].some((side) => parseFloat(cs.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0);
  const escaped = new Set<Element>();
  for (const el of all) {
    const cs = style(el);
    if (/absolute|fixed/.test(cs.position) || cs.display === "contents" || el.closest("svg") || el.parentElement && escaped.has(el.parentElement)) continue;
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

  // 5 · report: text cut off without an ellipsis that can render.
  for (const el of all) {
    if (!Array.from(el.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) continue;
    const cs = style(el);
    if (cs.overflowX === "visible" || el.scrollWidth <= el.clientWidth + TOL) continue;
    const ellipsis = cs.textOverflow === "ellipsis" && !/flex|grid/.test(cs.display);
    const clamp = cs.getPropertyValue("-webkit-line-clamp");
    if (ellipsis || (clamp && clamp !== "none")) continue;
    report.push({ check: cs.textOverflow === "ellipsis" ? "ellipsis-on-flex" : "clipped-text", locator: locate(el), role: roleOf(el), rect: box(el.getBoundingClientRect()), by: el.scrollWidth - el.clientWidth });
  }

  // 6 · report: touch targets under 44px where the pointer is coarse (inline text links excepted).
  if (matchMedia("(pointer: coarse)").matches) {
    for (const el of controls) {
      const r = rects.get(el)!;
      if (r.width >= 43.5 && r.height >= 43.5) continue;
      if (el.tagName === "A" && style(el).display === "inline") continue;
      report.push({ check: "small-target", locator: locate(el), role: roleOf(el), rect: box(r), by: Math.round(44 - Math.min(r.width, r.height)) });
    }
  }
  return { blocking, report };
}
