// @vitest-environment happy-dom
/*
 * What a handheld scanner, good or bad, leaves in a quantity box. The box is a controlled React input behind the real
 * scan listener; keys carry their own time stamps and the timers follow them. Whatever the timing, the box ends as it
 * was, or holds something the quantity rule refuses: never a number made out of a barcode that could be saved or posted.
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every position of every code is many keys, each its own React update.
vi.setConfig({ testTimeout: 120_000 });
import { useScanTarget, type ScanDoubt } from "@/components/stock/scan/use-scan-target";
import { parseWholeQuantity } from "@/components/stock/stock-format";

let root: Root;
let clock = 0;
let scanned: string[] = [];
let doubts: ScanDoubt[] = [];
/** What the lookup knows; by default nothing, as on a screen that never needs to ask. */
let items: string[] = [];
let looked: string[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  clock = 10_000;
  scanned = [];
  doubts = [];
  items = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Sheet({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  // The real screens leave the box a scan was read in.
  const scan = useScanTarget({
    onScan: (code, { doubt }) => { scanned.push(code); if (doubt) doubts.push(doubt); (document.activeElement as HTMLElement | null)?.blur(); },
    known: async (code) => { looked.push(code); return items.includes(code); },
  });
  return createElement("form", null, scan.marker,
    createElement("input", { id: "qty", inputMode: "numeric", value, onChange: (event: { target: HTMLInputElement }) => setValue(event.target.value) }),
    createElement("button", { type: "button", id: "post" }, "Post"));
}

const box = () => document.getElementById("qty") as HTMLInputElement;
async function mount(initial: string, select = false) {
  await act(async () => root.render(createElement(Sheet, { key: `${clock}${initial}`, initial })));
  box().focus();
  if (select) box().select(); else box().setSelectionRange(initial.length, initial.length);
}

/** Time passes, then a key goes down on whatever has the focus; unless it is stopped, it does what a browser would. */
async function key(name: string, gap: number) {
  await act(async () => { vi.advanceTimersByTime(gap); });
  clock += gap;
  const target = (document.activeElement ?? document.body) as HTMLInputElement;
  const event = new KeyboardEvent("keydown", { key: name, code: /\d/.test(name) ? `Digit${name}` : "", bubbles: true, cancelable: true });
  Object.defineProperty(event, "timeStamp", { value: clock });
  await act(async () => { target.dispatchEvent(event); });
  if (!event.defaultPrevented && name.length === 1 && target instanceof HTMLInputElement && target.type === "text") {
    const [from, to] = [target.selectionStart ?? target.value.length, target.selectionEnd ?? target.value.length];
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(target, target.value.slice(0, from) + name + target.value.slice(to));
      target.setSelectionRange(from + 1, from + 1);
      target.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  return event;
}

type End = "Enter" | "Tab" | "CRLF" | "none";
/** A scan: `gaps[i]` is the pause before character `i` (the first one comes long after whatever went before). */
async function scanIn(code: string, gaps: number[], end: End) {
  let prevented = 0;
  for (let i = 0; i < code.length; i += 1) await key(code[i], i ? gaps[i] : 2000);
  if (end !== "none") {
    if ((await key(end === "Tab" ? "Tab" : "Enter", 5)).defaultPrevented) prevented += 1;
    if (end === "CRLF") await key("Enter", 5);
  }
  await act(async () => { vi.advanceTimersByTime(2000); });
  clock += 2000;
  return { prevented };
}

const steady = (code: string, gap: number) => [...code].map(() => gap);
const stalled = (code: string, at: number, stall: number) => [...code].map((_, i) => (i === at ? stall : 10));
/** Seeded, so a failure can be run again. */
function jitter(code: string, seed: number) {
  let state = seed;
  return [...code].map(() => { state = (state * 48271) % 2147483647; return state % 5 === 0 ? 60 + (state % 221) : 3 + (state % 90); });
}

const CODES = ["12345670", "036000291452", "8850000000024", "18850000000021", "00000000000017", "ABC-1234-XY"];
const ENDS: End[] = ["Enter", "Tab", "CRLF", "none"];
const STATES: { name: string; initial: string; select?: boolean }[] = [
  { name: "empty", initial: "" }, { name: "filled", initial: "24" }, { name: "selected", initial: "24", select: true },
];
const usable = (value: string) => parseWholeQuantity(value, { allowZero: true }).ok;

/** The box after a scan: as it was, or refused. */
function expectHarmless(initial: string, what: string) {
  const value = box().value;
  if (value !== initial) expect(usable(value), `${what}: box "${value}"`).toBe(false);
}

describe("a stalled scan", () => {
  it("is looked up once, with an end key or without", async () => {
    for (const end of ENDS) {
      for (const stall of [120, 280]) {
        await mount("");
        scanned = [];
        looked = [];
        await scanIn("8850000000024", stalled("8850000000024", 5, stall), end);
        expect(scanned, `${stall} ms, ${end}`).toEqual(["8850000000024"]);
        expect(looked.length, `${stall} ms, ${end}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("a scan with one pause of up to 300 ms anywhere", () => {
  for (const code of CODES) {
    it(`takes every character of ${code} out again and looks up the whole code`, async () => {
      for (const state of STATES) {
        for (let at = 1; at < code.length; at += 1) {
          for (const stall of [60, 120, 200, 280]) {
            const end = ENDS[(at + stall) % ENDS.length];
            await mount(state.initial, state.select);
            scanned = [];
            await scanIn(code, stalled(code, at, stall), end);
            const what = `${state.name}, ${stall} ms before character ${at}, ${end}`;
            expect(box().value, what).toBe(state.initial);
            expect(scanned, what).toEqual([code]);
          }
        }
      }
    });
  }

  it("ends on every suffix at every speed up to 50 ms", async () => {
    for (const code of CODES) {
      for (const gap of [5, 30, 49]) {
        for (const end of ENDS) {
          await mount("24");
          scanned = [];
          const { prevented } = await scanIn(code, steady(code, gap), end);
          expect(box().value, `${code} ${gap} ${end}`).toBe("24");
          expect(scanned, `${code} ${gap} ${end}`).toEqual([code]);
          if (end !== "none") expect(prevented, `${code} ${gap} ${end}`).toBe(1);
        }
      }
    }
  });
});

describe("a slow or uneven scanner", () => {
  it("leaves the box as it was or with something the quantity rule refuses", async () => {
    for (const code of CODES) {
      for (const state of STATES) {
        for (const gap of [51, 80, 120]) {
          for (const end of ENDS) {
            await mount(state.initial, state.select);
            await scanIn(code, steady(code, gap), end);
            expectHarmless(state.initial, `${code} ${state.name} ${gap} ms ${end}`);
          }
        }
        for (let seed = 1; seed <= 25; seed += 1) {
          await mount(state.initial, state.select);
          await scanIn(code, jitter(code, seed), ENDS[seed % ENDS.length]);
          expectHarmless(state.initial, `${code} ${state.name} jitter ${seed}`);
        }
      }
    }
  });
});

describe("a scan that stops for more than 300 ms", () => {
  it("still leaves no usable number, once three characters had come", async () => {
    for (const code of CODES) {
      for (const state of STATES) {
        for (let at = 3; at < code.length; at += 1) {
          for (const stall of [320, 600, 850]) {
            const end = ENDS[(at + stall) % ENDS.length];
            await mount(state.initial, state.select);
            await scanIn(code, stalled(code, at, stall), end);
            expectHarmless(state.initial, `${code} ${state.name} ${stall} ms before character ${at}, ${end}`);
          }
        }
      }
    }
  });

  it("takes back whatever came before a long stop, once the whole code turns out to be an item", async () => {
    for (const code of CODES) {
      items = [code];
      for (const state of STATES) {
        for (let at = 1; at < code.length; at += 1) {
          for (const stall of [600, 1200, 4000]) {
            for (const end of ["Enter", "none"] as const) {
              await mount(state.initial, state.select);
              scanned = [];
              await scanIn(code, stalled(code, at, stall), end);
              const what = `${code} ${state.name}, ${stall} ms before character ${at}, ${end}`;
              // A rest too short to be read as anything is left in no box once the first part was read and the box left.
              expect(box().value, what).toBe(state.initial);
              expect(scanned.at(-1), what).toBe(code);
            }
          }
        }
      }
    }
  });

  it("names the box and puts the old number back where neither part is an item", async () => {
    await mount("");
    await scanIn("8850000000024", stalled("8850000000024", 2, 1200), "Enter");
    expect(box().value).toBe("88");
    expect(doubts.map(({ now, before }) => [now, before])).toEqual([["88", ""]]);
    await act(async () => doubts[0].putBack());
    expect(box().value).toBe("");
  });
});

describe("a person typing", () => {
  it("keeps four or five digits typed fast on a number pad and ended with Enter", async () => {
    for (const typed of ["1250", "12500"]) {
      await mount("");
      scanned = [];
      const { prevented } = await scanIn(typed, steady(typed, 20), "Enter");
      expect([box().value, scanned, prevented], typed).toEqual([typed, [], 0]);
    }
  });

  it("keeps a count typed just before a scan", async () => {
    await mount("");
    await key("2", 2000);
    await key("4", 140);
    scanned = [];
    for (let i = 0; i < 13; i += 1) await key("8850000000024"[i], i ? 10 : 400);
    await key("Enter", 10);
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect([box().value, scanned]).toEqual(["24", ["8850000000024"]]);
  });
});

describe("a scan with the cursor on a choice, not a box", () => {
  it("is still read, from a radio button or a checkbox", async () => {
    for (const type of ["radio", "checkbox"]) {
      await mount("");
      const choice = document.body.appendChild(document.createElement("input"));
      choice.type = type;
      document.querySelector("form")!.appendChild(choice);
      choice.focus();
      scanned = [];
      await scanIn("8850000000024", steady("8850000000024", 10), "Enter");
      expect(scanned, type).toEqual(["8850000000024"]);
      choice.remove();
    }
  });
});

/** A page with its own search box (`kind` "search"), or a window with a box that only finds items ("find"). */
function Finder({ kind, heard }: { kind: "search" | "find"; heard: unknown[] }) {
  const [value, setValue] = useState("");
  const scan = useScanTarget({
    // What the box held when the screen was told: emptied, its list would have changed under a finger.
    onScan: (code, { searched }) => { heard.push([code, searched === true, box().value]); },
    known: async (code) => items.includes(code),
  });
  return createElement("div", { "data-scan-find": kind === "search" ? "search" : "" }, scan.marker,
    createElement("input", { id: "qty", type: "text", value, onChange: (event: { target: HTMLInputElement }) => setValue(event.target.value) }));
}

async function finder(kind: "search" | "find") {
  const heard: unknown[] = [];
  await act(async () => root.render(createElement(Finder, { key: `${clock}`, kind, heard })));
  box().focus();
  return heard;
}

describe("a code in the page's own search box", () => {
  it("with no end key is a search: the box keeps it, whatever the code or the speed", async () => {
    for (const code of CODES) {
      for (const gap of [0, 5, 49]) {
        const heard = await finder("search");
        await scanIn(code, steady(code, gap), "none");
        expect([heard, box().value], `${code} ${gap}`).toEqual([[[code, true, code]], code]);
      }
    }
  });

  it("with no end key stays in the box when a tap ends it at once", async () => {
    const heard = await finder("search");
    for (let i = 0; i < 12; i += 1) await key("ADJ-12ab34cd"[i], i ? 0 : 2000);
    await act(async () => { window.dispatchEvent(new Event("pointerdown")); });
    expect([heard, box().value]).toEqual([[["ADJ-12ab34cd", true, "ADJ-12ab34cd"]], "ADJ-12ab34cd"]);
  });

  it("with no end key and one pause ends as the whole code, only ever as a search", async () => {
    for (const code of CODES) {
      for (const stall of [120, 280, 600]) {
        items = [code];
        const heard = await finder("search");
        await scanIn(code, stalled(code, 9, stall), "none");
        expect(box().value, `${code} ${stall}`).toBe(code);
        expect(heard.filter((call) => !(call as [string, boolean])[1]), `${code} ${stall}`).toEqual([]);
      }
    }
  });

  it("with Enter is a scan as anywhere, taken out of the box", async () => {
    const heard = await finder("search");
    await scanIn("ABC-1234-XY", steady("ABC-1234-XY", 5), "Enter");
    expect([heard, box().value]).toEqual([[["ABC-1234-XY", false, ""]], ""]);
  });

  it("is still a scan in a window's find box, end key or not", async () => {
    const heard = await finder("find");
    await scanIn("8850000000024", steady("8850000000024", 5), "none");
    expect([heard, box().value]).toEqual([[["8850000000024", false, ""]], ""]);
  });
});
