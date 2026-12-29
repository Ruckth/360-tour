// @vitest-environment happy-dom
import type { Doc, Id } from "convex/_generated/dataModel";
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  otaRates: [] as Doc<"otaRates">[],
  icalSources: [] as unknown[],
  linkReads: [] as { key: string; readAt: number }[],
  icalToken: "tok_abc123" as string | null,
  google: { placeId: "", readUrl: "", writeUrl: "", showLink: false, revision: 4 },
  mutations: [] as [string, unknown][],
  confirm: vi.fn(),
}));

vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => state.confirm }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref);
    if (name === "catalog/properties:listOtaRates") return state.otaRates;
    if (name === "bookings/calendar/ical:listSources") return state.icalSources;
    if (name === "bookings/calendar/ical:getExportToken") return state.icalToken;
    if (name === "bookings/calendar/ical:linkReads") return state.linkReads;
    if (name === "settings/googleReviews:get") return state.google;
    return undefined;
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    return async (args: unknown) => {
      state.mutations.push([name, args]);
      if (name === "catalog/adminProperties:generateUploadUrl") return "https://upload.example.test/put";
      if (name === "catalog/adminProperties:saveUploadedImage") {
        const storageId = (args as { storageId: string }).storageId;
        return { url: `https://cdn.example.test/${storageId}` };
      }
      return name === "bookings/calendar/ical:addSource" ? "source-new" : "ok";
    };
  },
  useAction: (ref: FunctionReference<"action">) => async (args: unknown) => {
    state.mutations.push([getFunctionName(ref), args]);
    return { ok: true, blockedNights: 12, conflicts: 2 };
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
}));

import { IcalSourcesDialog, IcalSourcesPanel } from "@/components/admin/IcalSourcesDialog";
import { OtaRatesPanel } from "@/components/admin/OtaRatesDialog";
import { GoogleReviewSettingsCard } from "@/components/admin/GoogleReviewSettings";

let root: Root;
let host: HTMLDivElement;

const render = (node: ReactNode) => act(async () => root.render(node));
const setInput = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://resort.convex.site");
  state.otaRates = [
    {
      _id: "rate-agoda" as Id<"otaRates">,
      _creationTime: 1,
      propertyId: "prop-1" as Id<"properties">,
      platform: "agoda",
      nightlyRate: 499000,
      url: "https://www.agoda.com/villa",
      updatedAt: Date.now(),
    },
  ];
  state.icalSources = [];
  state.icalToken = "tok_abc123";
  state.linkReads = [];
  state.google = { placeId: "", readUrl: "", writeUrl: "", showLink: false, revision: 4 };
  state.mutations = [];
  state.confirm.mockReset().mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("OTA row edit focus & form target heading (M37)", () => {
  it("focuses the nightly price input and names Agoda when activating row Edit, then updates Agoda on save", async () => {
    await render(createElement(OtaRatesPanel, { propertyId: "prop-1" as Id<"properties"> }));
    const editBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Edit")!;
    const rateInput = host.querySelector<HTMLInputElement>("#ota-rate")!;
    const focusValues: string[] = [];
    rateInput.addEventListener("focus", () => focusValues.push(rateInput.value));
    await act(async () => editBtn.click());

    expect(focusValues).toEqual(["4990"]);
    expect(host.querySelector("#ota-form-heading")?.textContent).toBe("Edit Agoda rate");
    expect(rateInput.value).toBe("4990");
    expect(document.activeElement).toBe(rateInput);
    expect(host.querySelector<HTMLInputElement>("#ota-url")?.value).toBe("https://www.agoda.com/villa");

    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(state.mutations).toEqual([
      [
        "catalog/properties:upsertOtaRate",
        {
          propertyId: "prop-1",
          platform: "agoda",
          nightlyRate: 499000,
          urlChange: { kind: "preserve" },
        },
      ],
    ]);
  });

  it("keeps a dirty platform draft when the staff member cancels row Edit", async () => {
    await render(createElement(OtaRatesPanel, { propertyId: "prop-1" as Id<"properties"> }));
    const rate = host.querySelector<HTMLInputElement>("#ota-rate")!;
    await setInput(rate, "6400");
    state.confirm.mockResolvedValueOnce(false);
    const edit = [...host.querySelectorAll("button")].find(button => button.textContent === "Edit")!;
    await act(async () => { edit.focus(); edit.click(); });
    expect(state.confirm).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(edit);
    expect(rate.value).toBe("6400");
    expect(host.querySelector("#ota-form-heading")?.textContent).toContain("Booking.com");
  });
});

describe("calendar links of one villa", () => {
  const propertyId = "prop-1" as Id<"properties">;
  const click = (text: string) => act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent?.trim() === text)!.click());
  const airbnb = { _id: "source-1", propertyId, platform: "airbnb", icalUrl: "https://calendar.example.test/a.ics", linkKey: "airbnb", lastSyncedAt: Date.now() };
  const clipboard = () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return writeText;
  };

  it("copies each site its own link without changing anything", async () => {
    const writeText = clipboard();
    state.icalSources = [airbnb];
    await render(createElement(IcalSourcesPanel, { propertyId }));
    await click("Copy our link for Airbnb");
    expect(writeText).toHaveBeenCalledWith("https://resort.convex.site/ical/export?token=tok_abc123&for=airbnb");
    expect(host.textContent).toContain("Copied");
    expect(host.textContent).toContain("Airbnb has not read our link yet.");
    expect(host.textContent).not.toContain("Old link, still in use");
    expect(state.mutations).toEqual([]);
  });

  it("connects a site in two steps and says at once what the first read closed", async () => {
    const writeText = clipboard();
    await render(createElement(IcalSourcesPanel, { propertyId }));
    await click("Add a site");
    await click("Copy our link for Airbnb");
    expect(writeText).toHaveBeenCalledWith("https://resort.convex.site/ical/export?token=tok_abc123&for=airbnb");
    await setInput(host.querySelector<HTMLInputElement>('input[placeholder="https://"]')!, "https://calendar.example.test/a.ics");
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(state.mutations).toEqual([
      ["bookings/calendar/ical:addSource", { propertyId, platform: "airbnb", icalUrl: "https://calendar.example.test/a.ics", linkKey: "airbnb" }],
      ["bookings/calendar/ical:syncSource", { sourceId: "source-new" }],
    ]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Airbnb is connected. 12 nights closed here. 2 nights overlap another stay: see Today.");
  });

  it("keeps the first link for sites that still read it, and changes all links only after a question", async () => {
    const writeText = clipboard();
    state.linkReads = [{ key: "", readAt: Date.now() }];
    await render(createElement(IcalSourcesPanel, { propertyId }));
    expect(host.textContent).toContain("Old link, still in use");
    await click("Copy old link");
    expect(writeText).toHaveBeenCalledWith("https://resort.convex.site/ical/export?token=tok_abc123");

    state.confirm.mockResolvedValueOnce(false);
    await click("Change all links");
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Change all our links?" }));
    expect(state.mutations).toEqual([]);
  });

  it("says what stays closed after a site is removed, and opens it only after a question", async () => {
    state.icalSources = [{ ...airbnb, removedAt: 1, closedNights: 3 }];
    await render(createElement(IcalSourcesPanel, { propertyId }));
    expect(host.textContent).toContain("Airbnb is removed. 3 nights are still closed, in case guests booked there.");
    state.confirm.mockResolvedValueOnce(false);
    await click("Open the nights");
    expect(state.mutations).toEqual([]);
    await click("Open the nights");
    expect(state.mutations).toEqual([["bookings/calendar/siteStays:openRemoved", { sourceId: "source-1" }]]);
  });

  it("opens at the villa a link names", async () => {
    await render(createElement(IcalSourcesDialog, { open: true, onClose: () => {}, properties: [{ _id: propertyId, name: "Villa Fern" }, { _id: "villa-9" as never, name: "Villa Moss" }], villa: "villa-9" }));
    expect(document.querySelector('[aria-label="Villa"]')?.textContent).toBe("Villa Moss");
  });

  it("names the entry it could not read, and where to look", async () => {
    state.icalSources = [{ ...airbnb, skipped: [{ title: "Reserved", date: "2027-02-03", why: "bad_dates" }] }];
    await render(createElement(IcalSourcesPanel, { propertyId }));
    expect(host.textContent).toMatch(/Look on Airbnb: “Reserved” \(.*3 Feb.*\) ends before it starts\./);
  });
});

describe("Google review settings replace the staff-typed review editor (W9)", () => {
  const field = (id: string) => host.querySelector<HTMLInputElement>(`#google-${id}`)!;
  const saveButton = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save Google settings")!;

  const checkbox = (name: string) => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) => box.closest("label")?.textContent?.includes(name))!;
  const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? "";

  it("needs a read link and the owner's check before showing it, and saves with the current Settings revision", async () => {
    await render(createElement(GoogleReviewSettingsCard));
    expect(saveButton().disabled).toBe(true);

    await act(async () => checkbox("Read our reviews on Google").click());
    await act(async () => saveButton().click());
    expect(alertText()).toBe("Add the read reviews link before showing it to guests.");

    await setInput(field("writeUrl"), "https://g.page/r/CTEST/review");
    await act(async () => saveButton().click());
    expect(alertText()).toBe("Add the read reviews link before showing it to guests.");

    for (const wrong of ["http://example.com/reviews", "https://mail.google.com/", "https://g.page/r/CTEST/review"]) {
      await setInput(field("readUrl"), wrong);
      await act(async () => saveButton().click());
      expect(alertText()).toContain("Read reviews link must be your Google Maps listing");
    }
    await setInput(field("readUrl"), "https://www.google.com/maps/place/Auralis?q=place_id:ChIJN1t_tDeuEmsRUsoyG83frY4");
    await act(async () => saveButton().click());
    expect(alertText()).toContain("contains a place ID");
    expect(state.mutations).toEqual([]);

    await setInput(field("readUrl"), " https://maps.app.goo.gl/abc123 ");
    expect(host.querySelector<HTMLAnchorElement>('a[href="https://maps.app.goo.gl/abc123"]')?.target).toBe("_blank");
    await act(async () => saveButton().click());
    expect(alertText()).toBe("Open each link and confirm where it goes before showing it to guests.");
    expect(state.mutations).toEqual([]);

    await act(async () => checkbox("I opened the links").click());
    await act(async () => saveButton().click());
    expect(state.mutations).toEqual([[
      "settings/googleReviews:save",
      { expectedRevision: 4, placeId: "", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "https://g.page/r/CTEST/review", showLink: true },
    ]]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Google review settings saved.");
  });

  it("never lets an older draft overwrite a newer save, such as another owner switching the link off", async () => {
    state.google = { placeId: "", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "", showLink: true, revision: 4 };
    await render(createElement(GoogleReviewSettingsCard));
    // Owner A starts editing the write link on revision 4.
    await setInput(field("writeUrl"), "https://g.page/r/CTEST/review");
    await act(async () => checkbox("I opened the links").click());

    // Owner B switches the link off meanwhile (revision 5); A's subscription updates.
    state.google = { placeId: "", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "", showLink: false, revision: 5 };
    await render(createElement(GoogleReviewSettingsCard));
    expect(alertText()).toContain("These settings changed while you were editing.");
    expect(saveButton().disabled).toBe(true);
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(state.mutations).toEqual([]);

    // Loading the latest shows B's switch-off; A's next save carries revision 5.
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Load latest")!.click());
    expect(checkbox("Read our reviews on Google").checked).toBe(false);
    expect(field("writeUrl").value).toBe("");
    await setInput(field("writeUrl"), "https://g.page/r/CTEST/review");
    await act(async () => saveButton().click());
    expect(state.mutations).toEqual([[
      "settings/googleReviews:save",
      { expectedRevision: 5, placeId: "", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "https://g.page/r/CTEST/review", showLink: false },
    ]]);
  });

  it("keeps a draft when only other Settings changed, such as the guest website switches", async () => {
    state.google = { placeId: "", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "", showLink: false, revision: 4 };
    await render(createElement(GoogleReviewSettingsCard));
    await setInput(field("writeUrl"), "https://g.page/r/CTEST/review");
    state.google = { ...state.google, revision: 5 };
    await render(createElement(GoogleReviewSettingsCard));
    expect(alertText()).toBe("");
    await act(async () => saveButton().click());
    expect(state.mutations).toEqual([[
      "settings/googleReviews:save",
      { expectedRevision: 5, placeId: "", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "https://g.page/r/CTEST/review", showLink: false },
    ]]);
  });

  it("is read-only for managers", async () => {
    state.google = { placeId: "ChIJN1t_tDeuEmsRUsoyG83frY4", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "", showLink: true, revision: 2 };
    await render(createElement(GoogleReviewSettingsCard, { readOnly: true }));
    expect(field("placeId").value).toBe("ChIJN1t_tDeuEmsRUsoyG83frY4");
    expect(field("readUrl").disabled).toBe(true);
    expect(checkbox("Read our reviews on Google").checked).toBe(true);
    expect(checkbox("I opened the links")).toBeUndefined();
    expect(saveButton()).toBeUndefined();
  });
});
