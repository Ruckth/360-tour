// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberPageLocale } from "@/start-app/locale-memory";

const saved = () => /NEXT_LOCALE=([^;]*)/.exec(document.cookie)?.[1];
beforeEach(() => vi.stubGlobal("navigator", { languages: ["en-US", "en"] }));
afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = "NEXT_LOCALE=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT";
});

it("remembers a language opened by its own address, as the server does on other pages", () => {
  rememberPageLocale("/th/services");
  expect(saved()).toBe("th");
  rememberPageLocale("/zh-CN");
  expect(saved()).toBe("zh-CN");
});

it("keeps the saved choice when the address names no language or the server decides", () => {
  document.cookie = "NEXT_LOCALE=fr; path=/";
  for (const path of ["/", "/services", "/en/services", "/th/booking", "/th/trip/s3cret", "/xx"]) {
    rememberPageLocale(path);
    expect(saved(), path).toBe("fr");
  }
});

it("saves nothing when the browser already asks for that language", () => {
  vi.stubGlobal("navigator", { languages: ["th-TH", "en"] });
  rememberPageLocale("/th");
  expect(saved()).toBeUndefined();
});
