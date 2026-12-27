import type { Target } from "convex/shared/guides/types";

/**
 * Finds a target on the screen the way a screen reader names it: role plus accessible name, exact, one match.
 * It never guesses. No match, two matches or a control something else covers is a problem, reported with the
 * closest names. CI plays the same guide through Playwright's getByRole, so two resolvers have to agree.
 */
export class Lost extends Error {}

type Role = Target["role"] | NonNullable<Target["within"]>["role"];
const SELECTORS: Record<Exclude<Role, "text">, string> = {
  button: "button,[role=button],summary",
  link: "a[href]",
  textbox: "input:not([type]):not([role]),input[type=text]:not([role]),input[type=tel]:not([role]),input[type=email]:not([role]),input[type=url]:not([role]),textarea,[role=textbox]",
  searchbox: "input[type=search],[role=searchbox]",
  radio: "input[type=radio],[role=radio]",
  checkbox: "input[type=checkbox],[role=checkbox]",
  spinbutton: "input[type=number],[role=spinbutton]",
  combobox: "[role=combobox]",
  option: "[role=option]",
  tab: "[role=tab]",
  menuitem: "[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio]",
  gridcell: "[role=gridcell],[role=grid] td",
  group: "[role=group],fieldset",
  dialog: "[role=dialog],[role=alertdialog]",
  region: "[role=region],section[aria-label],section[aria-labelledby]",
  listitem: "li,[role=listitem]",
  row: "tr,[role=row]",
  article: "article,[role=article]",
};

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

function visible(element: Element) {
  if (element.closest("[data-guide-overlay]")) return false;
  if (element.closest("[aria-hidden=true],[inert]")) return false;
  if (!element.getClientRects().length) return false;
  return getComputedStyle(element).visibility !== "hidden";
}

/** Text as it is read out: decorative (aria-hidden) parts are left out. */
function readText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? "";
  if (!(node instanceof Element)) return "";
  if (node.getAttribute("aria-hidden") === "true" || node.matches("style,script")) return "";
  const label = node.getAttribute("aria-label");
  if (label) return label;
  const inline = getComputedStyle(node).display.startsWith("inline") && getComputedStyle(node).display !== "inline-flex";
  const inner = [...node.childNodes].map(readText).join("");
  return inline ? inner : ` ${inner} `;
}

function nameOf(element: Element): string {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const text = squash(labelledBy.split(/\s+/).map((id) => { const node = document.getElementById(id); return node ? readText(node) : ""; }).join(" "));
    if (text) return text;
  }
  const label = element.getAttribute("aria-label");
  if (label) return squash(label);
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const labels = [...(element.labels ?? [])].map(readText).join(" ");
    return squash(labels) || element.title || element.placeholder;
  }
  if (element.matches("fieldset")) {
    const legend = element.querySelector("legend");
    return legend ? squash(readText(legend)) : "";
  }
  // A radio or checkbox made of a button, named by the label around it or pointing at it. A choice box is named by
  // that label too: the words on it are its value.
  if (element.id) {
    const outside = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
    if (outside && (element.getAttribute("role") === "combobox" || !squash(readText(element)))) return squash(readText(outside));
  }
  const text = squash(readText(element));
  if (text) return text;
  const around = element.closest("label");
  return around ? squash(readText(around)) : (element.getAttribute("title") ?? "");
}

export type Named = { role: Target["role"]; name: string; starts?: true; within?: { role: NonNullable<Target["within"]>["role"]; name: string; starts?: true } };

function candidates(role: Role, root: ParentNode): Element[] {
  if (role !== "text") return [...root.querySelectorAll(SELECTORS[role])].filter(visible);
  // The deepest elements that hold text of their own.
  return [...root.querySelectorAll("p,span,h1,h2,h3,h4,div,dt,dd,legend,label,td,th,li")]
    .filter((element) => visible(element) && !element.classList.contains("sr-only") && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim()));
}

const matches = (name: string, wanted: Named | { name: string; starts?: true }) => (wanted.starts ? name.startsWith(wanted.name) : name === wanted.name);

function closeness(a: string, b: string) {
  const words = new Set(a.toLowerCase().split(/\s+/));
  const shared = b.toLowerCase().split(/\s+/).filter((word) => words.has(word)).length;
  let head = 0;
  while (head < Math.min(a.length, b.length) && a[head].toLowerCase() === b[head].toLowerCase()) head++;
  return shared * 4 + head - Math.abs(a.length - b.length) / 10;
}

export function describe(wanted: Named) {
  return `${wanted.role} “${wanted.name}${wanted.starts ? "…" : ""}”${wanted.within ? ` in ${wanted.within.role} “${wanted.within.name}”` : ""}`;
}

export function find(wanted: Named): HTMLElement {
  let root: ParentNode = document;
  if (wanted.within) {
    const parts = candidates(wanted.within.role, document).filter((part) => matches(nameOf(part), wanted.within!));
    if (parts.length !== 1) throw new Lost(`${wanted.within.role} “${wanted.within.name}”: ${parts.length ? `${parts.length} on this screen` : "not on this screen"}.`);
    root = parts[0];
  }
  const all = candidates(wanted.role, root).map((element) => ({ element, name: wanted.role === "text" ? squash(readText(element)) : nameOf(element) }));
  const found = all.filter((item) => matches(item.name, wanted));
  // Text inside text: keep the deepest.
  const deepest = found.filter((item) => !found.some((other) => other !== item && item.element.contains(other.element)));
  if (deepest.length === 1) return deepest[0].element as HTMLElement;
  if (deepest.length > 1) throw new Lost(`${describe(wanted)}: ${deepest.length} matches. Say which part with "within".`);
  const near = [...new Set(all.map((item) => item.name))].filter((name) => name && name.length < 60)
    .sort((a, b) => closeness(b, wanted.name) - closeness(a, wanted.name)).slice(0, 3);
  throw new Lost(`${describe(wanted)}: not on this screen.${near.length ? ` Closest: ${near.map((name) => `“${name}”`).join(", ")}.` : ""}`);
}

export function isCovered(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2, y = box.top + box.height / 2;
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
  const top = document.elementFromPoint(x, y);
  if (!top || top === document.documentElement || top === document.body) return false;
  const label = element.closest("label");
  return !(element.contains(top) || top.contains(element) || label?.contains(top));
}
