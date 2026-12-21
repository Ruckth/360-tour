import { expect, test } from "@playwright/test";

/*
 * The QR offer card's terms, measured as drawn (qr-card-fixture.ts): they stay inside the card, clear
 * of the short link, the QR code and the bottom band, in every format. Typed terms with no " · " once
 * ran in one line under the short link on the Square post.
 */
type Box = { x: number; y: number; right: number; bottom: number };
const FORMATS = ["square", "story", "a6"] as const;
const KINDS = ["prose", "long", "generated"] as const;

for (const kind of KINDS)
  for (const format of FORMATS)
    test(`${kind} terms on the ${format} card stay clear of the link, the code and the band`, async ({ page }) => {
      await page.goto("/tests/browser/qr-card.html");
      await page.locator("body[data-fixture-ready]").waitFor({ state: "attached" });
      const card = page.locator(`svg[data-format="${format}"][data-terms="${kind}"]`);
      const m = await card.evaluate((svg: SVGSVGElement) => {
        const box = (el: SVGGraphicsElement): Box => {
          const b = el.getBBox();
          return { x: b.x, y: b.y, right: b.x + b.width, bottom: b.y + b.height };
        };
        const texts = [...svg.querySelectorAll("text")];
        const terms = texts.find((t) => t.getAttribute("fill") === "#5d6676" && (t.textContent ?? "").length > 20)!;
        const url = texts.find((t) => t.textContent === "auraliscove.co/songkran15")!;
        const panel = svg.querySelector<SVGRectElement>('rect[fill="#f5efe4"]')!;
        const band = [...svg.querySelectorAll<SVGRectElement>('rect[fill="#1d293d"]')].sort((a, b) => b.y.baseVal.value - a.y.baseVal.value)[0]!;
        return {
          width: svg.viewBox.baseVal.width,
          lines: [...terms.querySelectorAll("tspan")].map((line) => line.textContent ?? ""),
          terms: box(terms), url: box(url), panel: box(panel), band: box(band),
        };
      });
      const apart = (a: Box, b: Box) => a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;
      expect(m.lines.length).toBeLessThanOrEqual(2);
      expect(apart(m.terms, m.url), `terms ${JSON.stringify(m.terms)} clear of the link ${JSON.stringify(m.url)}`).toBe(true);
      expect(apart(m.terms, m.panel), "clear of the QR code").toBe(true);
      expect(m.terms.bottom).toBeLessThanOrEqual(m.band.y);
      expect(m.terms.x).toBeGreaterThanOrEqual(40);
      expect(m.terms.right).toBeLessThanOrEqual(m.width - 40);
      // Prose that fits two lines is printed whole; longer terms end in "…".
      if (kind === "prose") expect(m.lines.join(" ")).toBe("15% off villas and spa for stays 10–20 April 2027. Minimum 2 nights. One code per booking.");
      if (kind === "long") expect(m.lines.at(-1)).toMatch(/…$/);
    });
