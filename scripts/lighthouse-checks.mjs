// Checks scripts/lighthouse.mjs runs around `lhci assert`. LHCI groups reports by `finalUrl` and silently skips
// or splits a page whose URL no longer matches its budget pattern (a redirect, query string, trailing slash or
// another main document), judging it on fewer runs or none. Pure, so it is unit-tested.

/** @typedef {{ requestedUrl: string, finalUrl?: string, finalDisplayedUrl?: string, mainDocumentUrl?: string }} Report */
/** @typedef {{ url: string, auditId: string, auditProperty?: string, values?: number[] }} AssertionResult */

/** Every URL a report can be grouped or shown by; each must be the requested route. */
const URL_FIELDS = /** @type {const} */ (["finalUrl", "finalDisplayedUrl", "mainDocumentUrl"]);

/**
 * Every requested page has exactly `runs` reports, each ending on the server's origin and the requested route.
 * @param {Report[]} lhrs @param {string} base @param {string[]} pages @param {number} runs
 */
export function reportProblems(lhrs, base, pages, runs) {
  const origin = new URL(base).origin;
  const problems = [];
  for (const page of pages) {
    const mine = lhrs.filter(lhr => new URL(lhr.requestedUrl).pathname === page);
    if (mine.length !== runs) problems.push(`${page}: ${mine.length} reports, expected ${runs}`);
    for (const lhr of mine) {
      for (const field of URL_FIELDS) {
        const value = lhr[field];
        if (!value) { problems.push(`${page}: a report has no ${field}`); continue; }
        const url = new URL(value, origin);
        if (url.origin !== origin || url.pathname !== page) problems.push(`${page}: ${field} is ${url.href}, expected ${origin}${page}`);
      }
    }
  }
  const extra = lhrs.filter(lhr => !pages.includes(new URL(lhr.requestedUrl).pathname));
  if (extra.length) problems.push(`${extra.length} reports for pages without budgets`);
  return problems;
}

/**
 * Every page received every budget assertion exactly once, judged on exactly `runs` samples
 * (needs `includePassedAssertions`).
 * @param {AssertionResult[]} results @param {string[]} pages @param {string[]} budgets e.g. "categories:performance"
 * @param {number} runs
 */
export function assertionProblems(results, pages, budgets, runs) {
  const problems = [];
  for (const page of pages) {
    const mine = results.filter(result => new URL(result.url).pathname === page);
    for (const budget of budgets) {
      const applied = mine.filter(result => (result.auditProperty ? `${result.auditId}:${result.auditProperty}` : result.auditId) === budget);
      if (!applied.length) problems.push(`${page}: budget never applied: ${budget}`);
      else if (applied.length > 1) problems.push(`${page}: ${budget} judged ${applied.length} times (reports split across URLs)`);
      else if (applied[0].values?.length !== runs) problems.push(`${page}: ${budget} judged on ${applied[0].values?.length ?? 0} samples, expected ${runs}`);
    }
  }
  return problems;
}
