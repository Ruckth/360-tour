// @vitest-environment happy-dom
// The browser build, by its path: the package name resolves to the server SDK under Node.
// @ts-expect-error -- that path has no types of its own; they are the package's.
import * as browser from "../../node_modules/@sentry/tanstackstart-react/build/esm/client/index.js";
import type * as Package from "@sentry/tanstackstart-react";
import { afterAll, expect, it, vi } from "vitest";
import { SENTRY_DATA_COLLECTION, scrubBreadcrumb, scrubEvent } from "@/lib/sentry-privacy";

/* The app's own options, given to the real SDK; only the network is replaced. What is read here is the bytes. */
const Sentry = browser as typeof Package;
const sent: string[] = [];
afterAll(() => Sentry.close());

it("sends no label, title, alt, name, value or text of an element", async () => {
  Sentry.init({
    dsn: "https://key@example.invalid/1", tracesSampleRate: 0, dataCollection: SENTRY_DATA_COLLECTION,
    beforeBreadcrumb: scrubBreadcrumb, beforeSend: scrubEvent,
    transport: () => ({ send: async (envelope: unknown) => { sent.push(JSON.stringify(envelope)); return {}; }, flush: async () => true }),
  });
  document.body.innerHTML = `<main id="page"><div role="group" aria-label="Zzlabel group" title="Zztitle">
    <button data-testid="save" aria-label="Zzlabel 0.0049" name="Zzname" value="Zzvalue" title="Zztitle"><img alt="Zzalt">Zztext</button>
    <input name="Zzname" aria-label="Zzlabel" value="Zzvalue"></div></main>`;
  const button = document.querySelector("button")!;
  const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
  button.click();
  await new Promise((done) => setTimeout(done, 20));
  document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keypress", { key: "a", bubbles: true }));
  Object.assign(button, { "__reactProps$x": { "aria-label": "Zzlabel props" } });
  console.log("pressed", button, { target: button });
  quiet.mockRestore();
  Sentry.captureException(new Error("boom"));
  await Sentry.flush(2000);
  const report = sent.find((envelope) => envelope.includes("boom"))!;
  expect(report).toContain("ui.click");
  expect(report).toContain("ui.input");
  expect(report).toContain('div[role=\\"group\\"] > button[data-testid=\\"save\\"]');
  expect(sent.join("")).not.toMatch(/Zz(label|title|alt|name|value|text)/);
});
