import { expect, it } from "vitest";
import { assertionProblems, reportProblems } from "../../scripts/lighthouse-checks.mjs";

const base = "http://localhost:4100";
const pages = ["/", "/rooms/pool-villa"];
const report = (page: string, urls: { finalUrl?: string, finalDisplayedUrl?: string, mainDocumentUrl?: string } = {}) => ({
  requestedUrl: `${base}${page}`, finalUrl: `${base}${page}`, finalDisplayedUrl: `${base}${page}`, mainDocumentUrl: `${base}${page}`, ...urls,
});
const complete = pages.flatMap(page => [report(page), report(page), report(page)]);
const villaThird = (urls: Parameters<typeof report>[1]) => [...complete.slice(0, 5), report("/rooms/pool-villa", urls)];

it("accepts exactly three reports per page that stay on the requested route", () => {
  expect(reportProblems(complete, base, pages, 3)).toEqual([]);
  expect(reportProblems(villaThird({ finalUrl: `${base}/rooms/pool-villa?utm=x`, finalDisplayedUrl: `${base}/rooms/pool-villa?utm=x` }), base, pages, 3)).toEqual([]);
});

it("rejects missing or extra runs and reports for unbudgeted pages", () => {
  expect(reportProblems(complete.slice(1), base, pages, 3)).toEqual(["/: 2 reports, expected 3"]);
  expect(reportProblems([...complete, report("/rooms/pool-villa")], base, pages, 3)).toEqual(["/rooms/pool-villa: 4 reports, expected 3"]);
  expect(reportProblems([...complete, report("/terms")], base, pages, 3)).toEqual(["1 reports for pages without budgets"]);
});

it("checks every URL field LHCI or the report uses, not just the displayed one", () => {
  // The main document was /terms while the address bar still showed the villa: LHCI groups by finalUrl.
  expect(reportProblems(villaThird({ finalUrl: `${base}/terms`, mainDocumentUrl: `${base}/terms` }), base, pages, 3)).toEqual([
    `/rooms/pool-villa: finalUrl is ${base}/terms, expected ${base}/rooms/pool-villa`,
    `/rooms/pool-villa: mainDocumentUrl is ${base}/terms, expected ${base}/rooms/pool-villa`,
  ]);
  expect(reportProblems(villaThird({ finalDisplayedUrl: `${base}/rooms/pool-villa/` }), base, pages, 3)).toHaveLength(1);
  expect(reportProblems(villaThird({ finalUrl: "https://example.com/rooms/pool-villa" }), base, pages, 3)).toHaveLength(1);
  expect(reportProblems(villaThird({ finalUrl: undefined }), base, pages, 3)).toEqual(["/rooms/pool-villa: a report has no finalUrl"]);
});

it("requires every budget applied once per page, on exactly three samples", () => {
  const budgets = ["categories:performance", "largest-contentful-paint"];
  const applied = (url: string, values = [1, 2, 3]) => [
    { url, auditId: "categories", auditProperty: "performance", values }, { url, auditId: "largest-contentful-paint", values },
  ];
  expect(assertionProblems([...applied(`${base}/`), ...applied(`${base}/rooms/pool-villa?utm=x`)], pages, budgets, 3)).toEqual([]);
  expect(assertionProblems(applied(`${base}/`), pages, budgets, 3)).toEqual([
    "/rooms/pool-villa: budget never applied: categories:performance",
    "/rooms/pool-villa: budget never applied: largest-contentful-paint",
  ]);
  expect(assertionProblems([...applied(`${base}/`), ...applied(`${base}/rooms/pool-villa`, [13000, 19000])], pages, budgets, 3)).toEqual([
    "/rooms/pool-villa: categories:performance judged on 2 samples, expected 3",
    "/rooms/pool-villa: largest-contentful-paint judged on 2 samples, expected 3",
  ]);
  const split = [...applied(`${base}/`), ...applied(`${base}/rooms/pool-villa`, [1, 2]), ...applied(`${base}/rooms/pool-villa?x`, [3])];
  expect(assertionProblems(split, pages, budgets, 3)).toEqual([
    "/rooms/pool-villa: categories:performance judged 2 times (reports split across URLs)",
    "/rooms/pool-villa: largest-contentful-paint judged 2 times (reports split across URLs)",
  ]);
});
