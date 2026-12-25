import { describe, expect, it } from "vitest";
import { redactSecrets, scrubBreadcrumb, scrubEvent } from "@/lib/sentry-privacy";

const SECRET = "Xy9_secret-AbC";

describe("pairing secrets in Sentry reports", () => {
  it("redacts a pair= fragment or query parameter, keeping the rest of the URL", () => {
    expect(redactSecrets(`https://shop.test/display#pair=${SECRET}&name=This%20computer`)).toBe("https://shop.test/display#pair=[redacted]&name=This%20computer");
    expect(redactSecrets(`/display?x=1&pair=${SECRET}`)).toBe("/display?x=1&pair=[redacted]");
    expect(redactSecrets("/admin/checkout?order=k17abc")).toBe("/admin/checkout?order=k17abc");
  });

  it("keeps only the template of a guest secret-link URL, in any spelling", () => {
    expect(redactSecrets(`https://shop.test/th/trip/${SECRET}?x=1#top`)).toBe("https://shop.test/trip/$token");
    expect(redactSecrets(`navigated to /PAY/${SECRET}/return`)).toBe("navigated to /pay/$token");
    expect(redactSecrets(`GET /%74rip/${SECRET} failed`)).toBe("GET /trip/$token failed");
    // A malformed escape never hides the encoded prefix before it.
    expect(redactSecrets(`GET https://shop.test/%74rip/${SECRET}% failed`)).toBe("GET https://shop.test/trip/$token failed");
    expect(redactSecrets(`/chat?returnTo=%2F%74rip%2F${SECRET}%&x=1`)).toBe("/chat?returnTo=[redacted]&x=1");
    expect(redactSecrets(`/zh-CN/booking/pay?bookingId=b1&token=${SECRET}`)).toBe("/booking/pay");
    expect(redactSecrets(`/booking/success?bookingToken=${SECRET}#top`)).toBe("/booking/success");
    expect(redactSecrets(`(see /booking/pay?proposal=${SECRET}&coupon=X)`)).toBe("(see /booking/pay)");
    expect(redactSecrets(`url:/trip/${SECRET}`)).toBe("url:/trip/$token");
    expect(redactSecrets(`https://shop.test/th/results/${SECRET}?x=1`)).toBe("https://shop.test/results/$token");
    expect(redactSecrets(`GET /%72esults/${SECRET}% failed`)).toBe("GET /results/$token failed");
    expect(redactSecrets(`resort.example/trip/${SECRET}`)).toBe("resort.example/trip/$token");
    expect(redactSecrets(`https://r.example/#/trip/${SECRET}`)).toBe("https://r.example/#/trip/$token");
    expect(redactSecrets(`https://r.example/#/pay/${SECRET}?x=1`)).toBe("https://r.example/#/pay/$token");
  });

  it("blanks secret values on other URLs, encoded keys and embedded links included", () => {
    expect(redactSecrets(`/x?%74oken=${SECRET}&keep=1`)).toBe("/x?%74oken=[redacted]&keep=1");
    expect(redactSecrets(`/chat?returnTo=%2Fbooking%2Fpay%3Ftoken%3D${SECRET}&property=v`)).toBe("/chat?returnTo=[redacted]&property=v");
    expect(redactSecrets(`https://shop.test/chat?returnTo=${encodeURIComponent(`/th/trip/${SECRET}`)}`)).toBe("https://shop.test/chat?returnTo=[redacted]");
    expect(redactSecrets(`/rooms/x?accessToken=${SECRET}&keep=1`)).toBe("/rooms/x?accessToken=[redacted]&keep=1");
    expect(redactSecrets(`/rooms/x?access_token=${SECRET}`)).toBe("/rooms/x?access_token=[redacted]");
    expect(redactSecrets("/rooms/pool-villa?checkin=2026-12-01")).toBe("/rooms/pool-villa?checkin=2026-12-01");
  });

  it("scrubs navigation, fetch and XHR breadcrumbs", () => {
    const navigation = scrubBreadcrumb({ category: "navigation", data: { from: `/display#pair=${SECRET}`, to: "/display" } });
    const fetch = scrubBreadcrumb({ category: "fetch", data: { url: `/x?pair=${SECRET}`, status_code: 200 } });
    // The SDK's console breadcrumb repeats the raw console arguments in data.arguments.
    const console = scrubBreadcrumb({ category: "console", message: `opened /display#pair=${SECRET}`, data: { arguments: [`opened /display#pair=${SECRET}`, 3], logger: "console" } });
    expect(JSON.stringify([navigation, fetch, console])).not.toContain(SECRET);
    expect(navigation.data).toEqual({ from: "/display#pair=[redacted]", to: "/display" });
    expect(fetch.data?.status_code).toBe(200);
    expect(console.data).toEqual({ arguments: ["opened /display#pair=[redacted]", 3], logger: "console" });
  });

  it("scrubs the event URL, its name and its breadcrumbs", () => {
    const event = scrubEvent({
      request: { url: `https://shop.test/display#pair=${SECRET}` },
      transaction: `/display#pair=${SECRET}`,
      breadcrumbs: [{ data: { from: `/display#pair=${SECRET}`, to: "/display" } }],
    });
    expect(JSON.stringify(event)).not.toContain(SECRET);
  });

  it("scrubs a whole serialized event: messages, exceptions and nested console arguments", () => {
    const event = scrubEvent({
      request: { url: `https://shop.test/ru/booking/pay?bookingId=b1&token=${SECRET}` },
      transaction: `/ja/trip/${SECRET}`,
      message: `Could not load /th/receipt/${SECRET}`,
      logentry: { message: "failed %s", params: [`/gift/${SECRET}`] },
      exception: { values: [{ value: `TypeError at https://shop.test/menu/${SECRET}?x=1` }] },
      breadcrumbs: [
        { category: "console", data: { arguments: [{ page: { href: `https://shop.test/villa/${SECRET}` } }, [`/pay/${SECRET}`]], logger: "console" } },
        { category: "navigation", data: { from: `/booking/success?token=${SECRET}`, to: `/%70ay/${SECRET}` } },
      ],
    });
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(SECRET);
    expect(event.request.url).toBe("https://shop.test/booking/pay");
    expect(event.exception.values[0].value).toBe("TypeError at https://shop.test/menu/$token");
    expect(event.breadcrumbs[0].data.arguments).toEqual([{ page: { href: "https://shop.test/villa/$token" } }, ["/pay/$token"]]);
  });

  it("scrubs a thrown object the SDK serialized, and secret-named fields at any depth", () => {
    // The browser SDK reports a thrown non-Error object with its keys in the message and the object in extra.__serialized__.
    const thrown = { page: { href: `https://shop.test/trip/${SECRET}` }, token: SECRET, booking: { accessToken: SECRET, id: "b1" } };
    const event = scrubEvent({
      exception: { values: [{ value: "Object captured as exception with keys: booking, page, token" }] },
      extra: { __serialized__: thrown },
    });
    expect(JSON.stringify(event)).not.toContain(SECRET);
    expect(event.extra?.__serialized__).toMatchObject({ page: { href: "https://shop.test/trip/$token" }, token: "[redacted]", booking: { accessToken: "[redacted]", id: "b1" } });

    const structured = scrubEvent({
      extra: { request: { proposal: SECRET, pairSecret: SECRET } },
      contexts: { booking: { bookingToken: SECRET, nights: 2 } },
      tags: { page: `/booking/pay?token=${SECRET}` },
      exception: { values: [{ value: "failed", mechanism: { data: { url: `/gift/${SECRET}` } } }] },
      breadcrumbs: [{ category: "console", data: { arguments: [{ token: SECRET, step: "pay" }], logger: "console" } }],
    });
    expect(JSON.stringify(structured)).not.toContain(SECRET);
    expect(structured.contexts.booking.nights).toBe(2);
    expect(structured.breadcrumbs[0].data.arguments).toEqual([{ token: "[redacted]", step: "pay" }]);
  });

  it("redacts a secret parameter outside any URL, such as a display pairing fragment on its own", () => {
    expect(redactSecrets(`pairing failed for #pair=${SECRET}&name=Till`)).toBe("pairing failed for #pair=[redacted]&name=Till");
    expect(redactSecrets(`retry with token=${SECRET}, proposal=${SECRET}`)).toBe("retry with token=[redacted], proposal=[redacted]");
    expect(redactSecrets("tokens=3 kept")).toBe("tokens=3 kept");
  });
});
