import { brotliCompressSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { stepsOf } from "../../src/guides/words";
import { allGuides, ask, doByHand, guides, missingTexts, openGuide, pathsOf } from "./frame";

test.afterEach(() => { expect(missingTexts()).toEqual([]); });

// Every guide has to work on today's screens, or it does not go live: each step finds its control by name, presses it
// and sees its proof. A renamed button, a removed one, a page out of the menu or sample data that no longer fits fails here.
for (const guide of guides) for (const screen of guide.screens) {
  for (const language of ["en", "th"] as const) {
    test(`${guide.id} plays on a ${screen}, app in ${language}`, async ({ page }) => {
      await openGuide(page, guide, screen, language);
      for (const path of pathsOf(guide)) {
        const { lines } = await ask(page, { type: "check", run: 1, path }, "checked");
        expect(lines.filter((line) => !line.ok).map((line) => `${path} › ${line.id}: ${line.problem}`)).toEqual([]);
        expect(lines, path).toHaveLength(stepsOf(guide, path, screen).length);
      }
    });
  }
  test(`${guide.id} can be done by hand on a ${screen}, from the menu to the last step`, async ({ page }) => {
    // Without gliding: the presses are what is tested.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const frame = await openGuide(page, guide, screen);
    for (const path of pathsOf(guide)) for (const [index, step] of stepsOf(guide, path, screen).entries()) {
      // Practice mode, with a real mouse and keyboard: it has to notice every press and see the step's proof.
      const practised = ask(page, { type: "practise", run: 1, path, index, fresh: index === 0 }, "done");
      practised.catch(() => undefined);
      await doByHand(frame, step);
      await practised.catch((problem: Error) => { throw new Error(`${path} › ${step.id}: ${problem.message}`); });
    }
  });
}

test("a quick press while the frame still moves to the control is not lost", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const frame = await openGuide(page, allGuides.find(({ id }) => id === "settings.phone")!, "phone");
  const practised = ask(page, { type: "practise", run: 1, path: "way", index: 0, fresh: true }, "done");
  practised.catch(() => undefined);
  await frame.getByRole("button", { name: "Menu", exact: true }).click();
  const more = frame.getByRole("button", { name: "Show Settings pages" }), business = frame.getByRole("link", { name: "Business", exact: true });
  await more.waitFor();
  // The app ignores a press in the first 0.7 s of a new sheet (use-opening-guard).
  await page.waitForTimeout(800);
  await more.click();
  // Pressed at once and held as long as a finger is: the menu may not scroll away under it.
  await business.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await business.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.waitForTimeout(400);
  await page.mouse.up();
  await practised;
});

// A small phone's window, less the player's own bars.
for (const guide of guides.filter(({ screens }) => screens.includes("phone"))) {
  test(`${guide.id} plays on a short phone`, async ({ page }) => {
    await openGuide(page, guide, "phone", "en", { width: 360, height: 480 });
    for (const path of pathsOf(guide)) {
      const { lines } = await ask(page, { type: "check", run: 1, path }, "checked");
      expect(lines.filter((line) => !line.ok).map((line) => `${path} › ${line.id}: ${line.problem}`)).toEqual([]);
    }
  });
}

// A slow phone waits for bytes and for one file naming the next: the page lists what a guide needs, and it stays small.
for (const guide of guides) {
  test(`${guide.id} fetches its files together, and they stay small`, async ({ page, request }) => {
    const html = await (await request.get("/guide-stage/index.html")).text();
    const { files, needs } = JSON.parse(/const \{ files, needs \} = (.+);/.exec(html)![1]!) as { files: string[]; needs: Record<string, number[]> };
    const listed = new Set(["frame", guide.id, `${guide.id}/en`].flatMap((part) => needs[part]!).map((at) => files[at]!));
    const asked = new Set<string>();
    page.on("request", (one) => { const file = /\/assets\/(.+\.js)$/.exec(one.url())?.[1]; if (file) asked.add(file); });
    await openGuide(page, guide, guide.screens[0]!);
    // main (index) names the list itself; the menu and the calendar come after the first screen.
    const late = new Set(needs.late!.map((at) => files[at]!));
    expect([...asked].filter((file) => !listed.has(file) && !late.has(file) && !/^index-/.test(file))).toEqual([]);
    const sizes = await Promise.all([...listed].map(async (file) => brotliCompressSync(await (await request.get(`/guide-stage/assets/${file}`)).body()).length));
    expect(sizes.reduce((sum, size) => sum + size, 0) / 1024, "KB of code before the first screen").toBeLessThan(290);
  });
}

test("the frame reaches nothing outside its own folder", async ({ page, baseURL }) => {
  const outside: string[] = [];
  page.on("request", (request) => { if (!request.url().startsWith(baseURL!) && !/^(data|blob):/.test(request.url())) outside.push(request.url()); });
  await openGuide(page, guides[0]!, "phone");
  // Before the attempts below: a browser reports those as requests too, and then blocks them.
  expect(outside).toEqual([]);
  const frame = page.frames().find((item) => item.url().includes("/guide-stage/"))!;
  const tried = await frame.evaluate(async (home) => {
    const load = (make: () => HTMLElement) => new Promise<string>((resolve) => {
      const element = make();
      element.onload = () => resolve("REACHED");
      element.onerror = () => resolve("blocked");
      document.head.append(element);
    });
    const attempt = (run: () => unknown) => { try { run(); return "REACHED"; } catch { return "blocked"; } };
    return {
      fetch: await fetch(home, { mode: "no-cors" }).then(() => "REACHED", () => "blocked"),
      socket: await new Promise<string>((resolve) => {
        try { const socket = new WebSocket(home.replace("http", "ws")); socket.onopen = () => resolve("REACHED"); socket.onerror = () => resolve("blocked"); } catch { resolve("blocked"); }
      }),
      image: await load(() => Object.assign(document.createElement("img"), { src: "https://example.com/x.png" })),
      script: await load(() => Object.assign(document.createElement("script"), { src: "https://example.com/x.js" })),
      appImage: await load(() => Object.assign(document.createElement("img"), { src: `${home}/favicon.ico` })),
      // Forms may run their own code (saving is a form in the app), but none may be sent anywhere.
      form: await new Promise<string>((resolve) => {
        document.addEventListener("securitypolicyviolation", ({ effectiveDirective }) => { if (effectiveDirective === "form-action") resolve("blocked"); });
        const form = Object.assign(document.createElement("form"), { action: home, method: "post" });
        document.body.append(form);
        // Firefox throws where the others report.
        try { form.submit(); } catch { resolve("blocked"); }
        setTimeout(() => resolve("REACHED"), 1000);
      }),
      parent: attempt(() => parent.document.title),
      cookie: attempt(() => document.cookie),
    };
  }, baseURL!);
  expect(tried).toEqual({ fetch: "blocked", socket: "blocked", image: "blocked", script: "blocked", appImage: "blocked", form: "blocked", parent: "blocked", cookie: "blocked" });
});
