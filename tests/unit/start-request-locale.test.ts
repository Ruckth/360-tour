import { expect, it, vi } from "vitest";
import { requestLanguage } from "@/start-app/locale-preference.server";

it("negotiates region variants and weighted language ranges", () => {
  expect(requestLanguage("de-AT;q=0.3,th-TH;q=0.9")).toBe("th");
  expect(requestLanguage("zh-Hans-CN,fr;q=0.6")).toBe("zh-CN");
  expect(requestLanguage("ZH-cn")).toBe("zh-CN");
  expect(requestLanguage("fr-CA, fr;q=0.9, en;q=0.8")).toBe("fr");
  expect(requestLanguage("ja;q=0.5, ko;q=0.5")).toBe("ja");
  expect(requestLanguage("pt-BR, it;q=0.4")).toBe("it");
});

it("skips refused ranges and sends unsupported languages to the default locale", () => {
  expect(requestLanguage("th;q=0, de;q=0.1")).toBe("de");
  expect(requestLanguage("pt-BR,pt;q=0.9")).toBe("en");
  expect(requestLanguage("zh-TW,zh;q=0.8")).toBe("zh-CN");
  expect(requestLanguage("zh-Hant-TW, zh-HK;q=0.8")).toBe("zh-CN");
  expect(requestLanguage("fr;q=Infinity, de;q=0x1, it;q=0.2")).toBe("it");
});

it("leaves absent, wildcard and invalid headers available for locale-cookie synchronization", () => {
  for (const value of [null, "", "*", "@", "th;q=0"]) expect(requestLanguage(value)).toBeUndefined();
});

const setHeader = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start/server", () => ({
  getCookie: () => undefined,
  setCookie: vi.fn(),
  setResponseHeader: setHeader,
}));

it("builds all alternate language links from the public path", async () => {
  const { siteRedirect } = await import("@/start-app/site-redirect.server");
  setHeader.mockClear();
  await siteRedirect(new Request("https://example.test/rooms/pool-villa?checkin=2026-12-01&mk=campaign"));
  const links = setHeader.mock.calls.find(([key]) => key === "link")?.[1];
  expect(typeof links).toBe("string");
  expect(links.match(/hreflang=/g)).toHaveLength(12);
  expect(links).toContain("<https://example.test/th/rooms/pool-villa>");
  expect(links).not.toContain("?");
});

it("offers no alternates for a secret-link page, its locale redirect or its 404", async () => {
  const { siteRedirect } = await import("@/start-app/site-redirect.server");
  for (const path of ["/booking/pay?bookingId=b1&token=test-value", "/en/booking/success?token=test-value", "/th/trip/test-value", "/xx/pay/test-value"]) {
    setHeader.mockClear();
    const response = await siteRedirect(new Request("https://example.test" + path));
    expect(setHeader.mock.calls.filter(([key]) => key === "link"), path).toEqual([]);
    expect(JSON.stringify(setHeader.mock.calls), path).not.toContain("test-value");
    if (path.startsWith("/en/")) expect(response?.headers.get("location")).toBe("https://example.test/booking/success?token=test-value");
  }
});

it("lets Clerk attach headers to admin and locale redirects", async () => {
  const { siteRedirect } = await import("@/start-app/site-redirect.server");
  for (const [path, destination] of [["/admin", "/admin/today"], ["/en/services?q=spa", "/services?q=spa"]]) {
    const response = await siteRedirect(new Request("https://example.test" + path));
    expect(response?.status).toBe(307);
    expect(response?.headers.get("location")).toBe("https://example.test" + destination);
    response!.headers.append("set-cookie", "test=1");
  }
});
