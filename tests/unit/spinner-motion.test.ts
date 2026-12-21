// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SPIN_CLASSES, Spinner } from "@/components/ui/spinner";

// Spinners turn only when the person allows motion; with reduced motion they fade, so activity still shows.
const SPIN = "motion-safe:animate-spin";
const FADE = "motion-reduce:animate-pulse";

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function render(props: Parameters<typeof Spinner>[0]) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(createElement(Spinner, props)));
  return host.querySelector("svg")!;
}

const classes = (element: Element) => (element.getAttribute("class") ?? "").split(/\s+/);

describe("Spinner", () => {
  it("turns only with motion allowed and fades with reduced motion, keeping its status role and label", () => {
    const svg = render({ label: "Loading orders" });
    expect(classes(svg)).toEqual(expect.arrayContaining([SPIN, FADE]));
    expect(classes(svg)).not.toContain("animate-spin");
    expect(svg.getAttribute("role")).toBe("status");
    expect(svg.getAttribute("aria-label")).toBe("Loading orders");
  });

  it("keeps both motion variants when a caller sizes or colours it, and when it is decorative", () => {
    const svg = render({ className: "size-7 text-gold", "aria-hidden": true });
    expect(classes(svg)).toEqual(expect.arrayContaining(["size-7", "text-gold", SPIN, FADE]));
    expect(svg.getAttribute("role")).toBeNull();
    expect(svg.getAttribute("aria-label")).toBeNull();
  });
});

describe("every spinner in src", () => {
  const src = path.resolve(import.meta.dirname, "../../src");
  // The vendored kit keeps its upstream classes.
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|tsx)$/.test(file) && !file.split(path.sep).join("/").startsWith("components/reui/"));

  it("spins only through SPIN_CLASSES: the motion-safe spin with a reduced-motion fade", () => {
    expect(SPIN_CLASSES.split(" ")).toEqual([SPIN, FADE]);
    // The one definition (and its doc comment) lives in the Spinner's file.
    const home = path.join("components", "ui", "spinner.tsx");
    let users = 0;
    const problems: string[] = [];
    for (const file of files) {
      const text = readFileSync(path.join(src, file), "utf8");
      if (file !== home && text.includes("SPIN_CLASSES")) users++;
      text.split("\n").forEach((line, index) => {
        const where = `${file}:${index + 1}`;
        // A spinner that stops under reduced motion hides the activity (a still skeleton is fine: it is not a spinner).
        if (/animate-spin|SPIN_CLASSES/.test(line) && line.includes("motion-reduce:animate-none")) problems.push(`${where}: motion-reduce:animate-none hides the activity`);
        if (line.includes("animate-spin") && file !== home) problems.push(`${where}: use SPIN_CLASSES or <Spinner> instead of animate-spin`);
      });
    }
    // The scan reads real files: the direct spinners (outside <Spinner>) all use the constant.
    expect(users).toBeGreaterThanOrEqual(8);
    expect(problems).toEqual([]);
  });

  it("never overrides the Spinner's motion variants from a caller (cn keeps the caller's, so the fade would be lost)", () => {
    let uses = 0;
    const problems: string[] = [];
    for (const file of files) {
      const text = readFileSync(path.join(src, file), "utf8");
      // Each whole <Spinner … /> element, attributes on several lines included.
      for (const match of text.matchAll(/<Spinner\b[\s\S]*?\/>/g)) {
        uses++;
        const override = /motion-(?:reduce|safe):animate-[\w-]+/.exec(match[0]);
        if (override) problems.push(`${file}:${text.slice(0, match.index).split("\n").length}: ${override[0]}`);
      }
      // Every use is self-closing, so the scan above saw all of them.
      expect(text.match(/<Spinner\b/g)?.length ?? 0, file).toBe([...text.matchAll(/<Spinner\b[\s\S]*?\/>/g)].length);
    }
    expect(uses).toBeGreaterThanOrEqual(200);
    expect(problems).toEqual([]);
  });
});
