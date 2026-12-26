#!/usr/bin/env node
// Opens the main pages of the live site in a real browser and fails when one is broken: `bun run check:live`.
// .github/workflows/live-check.yml runs it after every Production release. LIVE_URL checks another address.
//
// It reads only. It declines analytics, never opens the chat (that creates a session), and refuses to pass on
// any Convex mutation or action or any other write to the site or its backend, reporting it instead.
import { appendFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const site = new URL(process.env.LIVE_URL || "https://tour.helpgueststay.com").origin;
const convex = /(^|\.)convex\.(cloud|site)$/;

/** Each page and what a guest or staff member must be able to see on it. @type {{ path: string, see: (page: import('@playwright/test').Page) => import('@playwright/test').Locator }[]} */
const pages = [
  { path: "/", see: page => page.locator("h1") },
  { path: "/th", see: page => page.locator("h1") },
  { path: "/services", see: page => page.locator("h1") },
  { path: "/booking", see: page => page.locator("h1") },
  // Clerk's own form: missing or wrong sign-in keys leave this page empty.
  { path: "/sign-in", see: page => page.locator('input[name="identifier"]') },
  { path: "/admin/today", see: page => page.getByRole("button", { name: "Sign in" }).or(page.getByRole("link", { name: "Sign in" })) },
];

/** The first villa in the sitemap, so the check follows the catalog. */
async function villaPath() {
  const response = await fetch(`${site}/sitemap.xml`, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`/sitemap.xml answered ${response.status}`);
  const path = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => new URL(url).pathname).find(url => /^\/rooms\/[^/]+$/.test(url));
  if (!path) throw new Error("/sitemap.xml lists no villa");
  return path;
}

/** Convex sync messages are JSON; anything else is not ours to judge. @param {string | Buffer} message */
function parse(message) {
  try { return JSON.parse(String(message)); } catch { return null; }
}

/** @param {import('@playwright/test').Browser} browser @param {typeof pages[number]} target @returns {Promise<string[]>} */
async function problemsOn(browser, { path, see }) {
  /** @type {Set<string>} */
  const problems = new Set();
  const context = await browser.newContext({ locale: "en-GB", viewport: { width: 1280, height: 900 } });
  try {
    await context.addInitScript(() => localStorage.setItem("analytics-consent-v2", "no"));
    const isOurs = (/** @type {URL} */ url) => url.origin === site || convex.test(url.hostname);
    await context.route(isOurs, route => {
      const request = route.request();
      if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return route.continue();
      problems.add(`tried to write: ${request.method()} ${new URL(request.url()).pathname}`);
      return route.abort();
    });
    let answered = false;
    await context.routeWebSocket(url => convex.test(url.hostname), socket => {
      const server = socket.connectToServer();
      socket.onMessage(message => {
        const sent = parse(message);
        if (sent?.type === "Mutation" || sent?.type === "Action") problems.add(`tried to write: ${sent.type} ${sent.udfPath}`);
        else server.send(message);
      });
      server.onMessage(message => {
        const got = parse(message);
        if (got?.type === "FatalError") problems.add(`backend error: ${got.error}`);
        for (const change of got?.modifications ?? []) {
          if (change.type === "QueryUpdated") answered = true;
          if (change.type === "QueryFailed") problems.add(`backend error: ${change.errorMessage}`);
        }
        socket.send(message);
      });
    });

    const page = await context.newPage();
    page.on("pageerror", error => problems.add(`page crashed: ${error.message}`));
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.origin === site && response.status() >= 400) problems.add(`${url.pathname} answered ${response.status()}`);
    });
    const response = await page.goto(site + path, { waitUntil: "load", timeout: 30_000 });
    if (!response?.ok()) problems.add(`answered ${response?.status() ?? "nothing"}`);
    await see(page).first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => problems.add("its main content never appeared"));
    // Staff pages ask the backend for nothing until someone signs in.
    if (!path.startsWith("/admin")) for (let i = 0; i < 40 && !answered; i++) await page.waitForTimeout(250);
    if (!answered && !path.startsWith("/admin")) problems.add("the backend never answered");
    // Late errors: lazy chunks and the first queries after the page is up.
    await page.waitForTimeout(2_000);
  } catch (error) {
    problems.add(error instanceof Error ? error.message.split("\n")[0] : String(error));
  } finally {
    await context.close();
  }
  return [...problems].map(problem => `${path}: ${problem.slice(0, 300)}`);
}

/** The first villa in the sitemap, retried once so one transient error does not raise the alarm. */
async function resolveVillaPath() {
  try { return await villaPath(); }
  catch (error) {
    console.log(`checking again: /sitemap.xml (${error instanceof Error ? error.message : error})`);
    await new Promise(resolve => setTimeout(resolve, 10_000));
    return await villaPath();
  }
}

const browser = await chromium.launch();
/** @type {string[]} */
let problems = [];
try {
  let left = pages;
  try { left = [...pages, { path: await resolveVillaPath(), see: page => page.locator("h1") }]; }
  catch (error) { problems = [error instanceof Error ? error.message : String(error)]; }
  const found = await Promise.all(left.map(async page => ({ page, list: await problemsOn(browser, page) })));
  for (const { page, list } of found) console.log(list.length ? `checking again: ${list.join("; ")}` : `ok  ${page.path}`);
  // A second look, so one lost request does not raise the alarm.
  const broken = found.filter(({ list }) => list.length).map(({ page }) => page);
  if (broken.length) await new Promise(resolve => setTimeout(resolve, 10_000));
  const retried = await Promise.all(broken.map(async page => ({ page, list: await problemsOn(browser, page) })));
  for (const { page, list } of retried) if (!list.length) console.log(`ok (retry) ${page.path}`);
  problems.push(...retried.flatMap(({ list }) => list));
} finally {
  await browser.close();
}
for (const problem of problems) console.error(`::error::${problem.replaceAll("\n", " ")}`);
if (process.env.GITHUB_OUTPUT) {
  // Page text can hold anything, so the list goes out as one JSON string.
  appendFileSync(process.env.GITHUB_OUTPUT, `problems=${JSON.stringify(problems.map(problem => `- ${problem}`).join("\n"))}\n`);
}
if (problems.length) process.exitCode = 1; else console.log(`${site} works.`);
