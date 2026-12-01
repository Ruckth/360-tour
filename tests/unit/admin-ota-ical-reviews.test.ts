// @vitest-environment happy-dom
import type { Doc, Id } from "convex/_generated/dataModel";
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  otaRates: [] as Doc<"otaRates">[],
  icalSources: [] as Doc<"icalSources">[],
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
      return "ok";
    };
  },
  useAction: () => vi.fn(),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
}));

import { IcalSourcesPanel } from "@/components/admin/IcalSourcesDialog";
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

describe("iCal private export copy without rotation (M38)", () => {
  it("copies the exact private export URL with status feedback and zero rotation mutations, keeping rotation confirmed", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    await render(createElement(IcalSourcesPanel, { propertyId: "prop-1" as Id<"properties"> }));
    const copyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Copy feed URL")!;
    expect(copyBtn).not.toBeUndefined();

    await act(async () => copyBtn.click());
    expect(writeText).toHaveBeenCalledWith("https://resort.convex.site/ical/export?token=tok_abc123");
    expect(host.textContent).toContain("Copied");
    expect(state.mutations).toEqual([]);

    // Rotation lives behind Manage feed URL and still requires confirmation.
    const manageDetails = host.querySelector("details")!;
    expect(manageDetails.open).toBe(false);
    expect(manageDetails.querySelector("summary")?.textContent?.trim()).toBe("Manage feed URL");

    state.confirm.mockResolvedValueOnce(false);
    const rotateBtn = [...manageDetails.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Rotate export URL"),
    )!;
    await act(async () => rotateBtn.click());
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Rotate the export URL?" }));
    expect(state.mutations).toEqual([]);
  });
});

describe("Google review settings replace the staff-typed review editor (W9)", () => {
  const field = (id: string) => host.querySelector<HTMLInputElement>(`#google-${id}`)!;
  const saveButton = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save Google settings")!;

  it("needs a link before showing it, accepts only https Google links, and saves with the Settings revision", async () => {
    await render(createElement(GoogleReviewSettingsCard));
    expect(saveButton().disabled).toBe(true);

    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => saveButton().click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Add a Google review link before showing it to guests.");

    await setInput(field("readUrl"), "http://example.com/reviews");
    await act(async () => saveButton().click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("https link on a Google address");
    expect(state.mutations).toEqual([]);

    await setInput(field("readUrl"), " https://maps.app.goo.gl/abc123 ");
    await setInput(field("writeUrl"), "https://g.page/r/CTEST/review");
    await act(async () => saveButton().click());
    expect(state.mutations).toEqual([[
      "settings/googleReviews:save",
      { expectedRevision: 4, placeId: "", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "https://g.page/r/CTEST/review", showLink: true },
    ]]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Google review settings saved.");
  });

  it("is read-only for managers", async () => {
    state.google = { placeId: "ChIJN1t_tDeuEmsRUsoyG83frY4", readUrl: "https://maps.app.goo.gl/abc123", writeUrl: "", showLink: true, revision: 2 };
    await render(createElement(GoogleReviewSettingsCard, { readOnly: true }));
    expect(field("placeId").value).toBe("ChIJN1t_tDeuEmsRUsoyG83frY4");
    expect(field("readUrl").disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
    expect(saveButton()).toBeUndefined();
  });
});
