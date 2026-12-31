// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import type { Doc, Id } from "convex/_generated/dataModel";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withCommerceMessages } from "../support/commerce-intl";
import { validateAdminPropertySearch } from "@/start-app/admin/admin-route";

const intl = { locale: "en", messages: commerce, children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;

const state = vi.hoisted(() => ({
  properties: [] as Doc<"properties">[],
  propertyDetail: null as { property: Doc<"properties">; rooms: Doc<"tourScenes">[]; deleteBlocker: string | null; slugLocked: boolean } | null,
  tabParam: "" as unknown,
  push: vi.fn(),
  mutations: [] as [string, unknown][],
  mutationError: null as unknown,
  failNextCreateRoom: false,
  mediaAction: vi.fn(),
  confirm: vi.fn(),
  lighterCopies: vi.fn(),
}));
vi.mock("@/lib/pictures/shrink", async (original) => ({ ...await original<object>(), lighterCopies: state.lighterCopies }));

vi.mock("@/platform/navigation", async () => ({
  ...(await import("../browser/navigation-mock")),
  useRouter: () => ({ latestLocation: () => ({ pathname: "/", search: "" }), push: state.push }),
}));
vi.mock("@/platform/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode; [key: string]: unknown }) =>
    createElement("a", { href, ...props }, children),
}));
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => state.confirm }));
vi.mock("@/components/admin/RecordHistoryPanel", () => ({
  RecordHistoryPanel: () => null,
  ConfigurationHistoryRecords: () => null,
  HistoryDisclosure: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/admin/OtaRatesDialog", () => ({
  OtaRatesPanel: () => createElement("input", { "data-testid": "ota-draft", defaultValue: "2000" }),
}));
vi.mock("@/components/admin/IcalSourcesDialog", () => ({
  IcalSourcesPanel: () => createElement("div", { "data-testid": "ical-panel" }, "iCal panel"),
}));
vi.mock("convex/react", () => ({
  useAction: (ref: FunctionReference<"action">) => async (args: unknown) => getFunctionName(ref) === "catalog/adminProperties:saveUploadedImage"
    ? { url: "https://cdn.example.test/pano.webp" } : state.mediaAction(getFunctionName(ref), args),
  useQuery: (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref);
    if (name === "catalog/properties:adminList") return state.properties;
    if (name === "catalog/adminProperties:get") return state.propertyDetail;
    return undefined;
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    return async (args: unknown) => {
      state.mutations.push([name, args]);
      if (name === "catalog/adminProperties:createRoom" && state.failNextCreateRoom) {
        state.failNextCreateRoom = false;
        throw new Error("Temporary room save error");
      }
      if (state.mutationError) throw state.mutationError;
      if (name === "catalog/adminProperties:generateUploadUrl") return "https://upload.example.test/put";
      return "room-new";
    };
  },
}));

import { AdminPropertiesView } from "@/components/admin/AdminPropertiesView";
import { AdminPropertyEditor } from "@/components/admin/AdminPropertyEditor";
import { PropertyPhotosEditor } from "@/components/admin/PropertyPhotosEditor";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PropertyRoomsEditor } from "@/components/admin/PropertyRoomsEditor";
import { RoomHotspotList } from "@/components/admin/RoomHotspotList";

/** The bytes of a whole PNG, 57 and `more` long: uploads are read before they go. */
function png(more = 0) {
  const chunk = (type: string, body: number[]) => [0, 0, 0, body.length, ...[...type].map((c) => c.charCodeAt(0)), ...body, 1, 2, 3, 4];
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk("IHDR", [0, 0, 0, 16, 0, 0, 0, 8, 8, 2, 0, 0, 0]), ...chunk("IDAT", Array<number>(more).fill(7)), ...chunk("IEND", [])]);
}
const pngFile = (name: string, more?: number) => new File([png(more)], name, { type: "image/png" });

function makeProperty(overrides: Partial<Doc<"properties">> = {}): Doc<"properties"> {
  return {
    _id: "prop-1" as Id<"properties">,
    _creationTime: 1,
    slug: "sunset",
    name: "Villa Sunset",
    tagline: "",
    description: "",
    pricePerNight: 850000,
    currency: "THB",
    directDiscountPercent: 1000,
    maxGuests: 4,
    bedrooms: 2,
    bathrooms: 2,
    area: 120,
    amenities: [],
    images: ["/a.jpg", "/b.jpg", "/c.jpg", "/d.jpg", "/pool.jpg"],
    tourRoomIds: [],
    status: "active",
    ...overrides,
  };
}

let root: Root;
let host: HTMLDivElement;

const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, node)));
const setInput = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.properties = [];
  state.propertyDetail = { property: makeProperty(), rooms: [], deleteBlocker: null, slugLocked: false };
  state.tabParam = "";
  state.mediaAction.mockReset();
  state.push.mockReset();
  state.mutations = [];
  state.mutationError = null;
  state.failNextCreateRoom = false;
  state.lighterCopies.mockReset().mockImplementation(async (_picture: Blob, name: string) => ({
    width: 8192,
    copies: [4096, 2048].map((width) => ({ width, file: pngFile(`${name}-${width}.png`) })),
  }));
  state.confirm.mockReset().mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  withCommerceMessages(root);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("Villas index search & status composition (M30)", () => {
  it("filters by name or slug while keeping the selected status and restoring status on Clear search", async () => {
    state.properties = [
      ...Array.from({ length: 18 }, (_, i) =>
        makeProperty({
          _id: `prop-${i}` as Id<"properties">,
          name: `Villa Breeze ${i + 1}`,
          slug: `breeze-${i + 1}`,
          status: "active",
        }),
      ),
      makeProperty({ _id: "prop-sunset" as Id<"properties">, name: "Villa Sunset", slug: "sunset-ridge", status: "active" }),
      makeProperty({ _id: "prop-arch" as Id<"properties">, name: "Sunset Archive", slug: "sunset-old", status: "archived" }),
    ];

    await render(createElement(AdminPropertiesView));
    const search = host.querySelector<HTMLInputElement>("#villa-search")!;
    expect(host.textContent).toContain("20 villas");

    // Search by slug matches both active and archived when All is selected.
    await setInput(search, "/sunset-ridge");
    expect(host.textContent).toContain("1 villa");
    expect(host.textContent).toContain("Villa Sunset");
    expect(host.textContent).not.toContain("Villa Breeze 1");

    // Non-matching search shows Clear search and keeps status.
    await setInput(search, "does-not-exist");
    expect(host.textContent).toContain("0 villas");
    const clearBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Clear search")!;
    await act(async () => clearBtn.click());
    expect(search.value).toBe("");
    expect(host.textContent).toContain("20 villas");
  });
});

const renderEditor = () => render(createElement(AdminPropertyEditor, {
  propertyId: "prop-1",
  tab: validateAdminPropertySearch({ tab: state.tabParam }).tab,
}));

describe("Addressable villa editor sections & OTA-to-direct jump (M32, M33)", () => {
  it("M32: validates all 5 section tabs, falls back invalid values to Details, and drives tab state from URL", async () => {
    expect(validateAdminPropertySearch({ tab: "pricing", extra: "1" })).toEqual({ tab: "pricing", extra: "1" });
    // Staff-typed reviews are retired (W9): an old ?tab=reviews link opens Details.
    expect(validateAdminPropertySearch({ tab: "reviews" })).toEqual({ tab: "details" });
    expect(validateAdminPropertySearch({ tab: "calendar" })).toEqual({ tab: "calendar" });
    expect(validateAdminPropertySearch({ tab: "details" })).toEqual({ tab: "details" });
    expect(validateAdminPropertySearch({ tab: "bogus" })).toEqual({ tab: "details" });
    expect(validateAdminPropertySearch({ tab: ["pricing", "calendar"] })).toEqual({ tab: "details" });

    state.tabParam = "pricing";
    await renderEditor();
    expect(host.querySelector('[data-testid="ota-draft"]')).not.toBeNull();
    expect(host.querySelector('#villa-tab-pricing')?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector('#villa-tab-pricing')?.getAttribute("href")).toBe("/admin/properties/prop-1?tab=pricing");
    expect(host.querySelector('#villa-tab-reviews')).toBeNull();
    expect(host.querySelector('#villa-tab-calendar')?.getAttribute("href")).toBe("/admin/properties/prop-1?tab=calendar");

    // Invalid tab opens Details.
    state.tabParam = "invalid-section";
    await renderEditor();
    expect(host.querySelector('#villa-tab-details')?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector<HTMLInputElement>("#pr-price")).not.toBeNull();

    // Calendar sync writes a history entry, then the validated route selects the section.
    await act(async () => host.querySelector<HTMLAnchorElement>("#villa-tab-calendar")!.click());
    expect(state.push).toHaveBeenCalledWith("/admin/properties/prop-1?tab=calendar", { scroll: false });
    state.tabParam = "calendar";
    await renderEditor();
    expect(host.querySelector('[data-testid="ical-panel"]')).not.toBeNull();
    state.tabParam = ["pricing", "calendar"];
    await renderEditor();
    expect(host.querySelector('#villa-tab-details')?.getAttribute("aria-selected")).toBe("true");
  });

  it("M33: links from OTA rates to Details and focuses direct nightly price without resetting unsaved Details edits", async () => {
    await renderEditor();
    const nameInput = host.querySelector<HTMLInputElement>("#pr-name")!;
    await setInput(nameInput, "Unsaved Villa Title");

    // Go to Pricing & OTA.
    await act(async () => host.querySelector<HTMLAnchorElement>("#villa-tab-pricing")!.click());
    state.tabParam = "pricing";
    await renderEditor();
    const otaDraft = host.querySelector<HTMLInputElement>('[data-testid="ota-draft"]')!;
    await setInput(otaDraft, "2750");
    const jumpLink = [...host.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("Edit direct price and discount"),
    )!;
    expect(jumpLink).not.toBeUndefined();

    await act(async () => jumpLink.click());
    state.tabParam = undefined;
    await renderEditor();
    expect(host.querySelector('#villa-tab-details')?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(host.querySelector("#pr-price"));
    expect(nameInput.value).toBe("Unsaved Villa Title");
    expect(otaDraft.closest("[hidden]")).not.toBeNull();
    state.tabParam = "pricing";
    await renderEditor();
    expect(otaDraft.closest("[hidden]")).toBeNull();
    expect(otaDraft.value).toBe("2750");
    expect(state.mutations).toEqual([]);
  });
});

describe("A colleague saves while the villa form is open (218, 226)", () => {
  const field = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`)!;
  const editor = () => render(createElement(AdminPropertyEditor, { propertyId: "prop-1" }));
  const colleague = async (patch: Partial<Doc<"properties">>) => {
    state.propertyDetail = { ...state.propertyDetail!, property: { ...state.propertyDetail!.property, revision: 1, ...patch } };
    await editor();
  };
  // Not requestSubmit: happy-dom reads step="0.01" on a round price as a mismatch.
  const submitDetails = () => act(async () => { field("pr-name").form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  const button = (text: string) => [...host.querySelectorAll("button")].find((node) => node.textContent === text);

  it("shows their new price and never sends the old one back", async () => {
    await editor();
    await setInput(field("pr-tagline"), "By the sea");
    await colleague({ pricePerNight: 990000 });
    expect(field("pr-price").value).toBe("9900");
    expect(field("pr-tagline").value).toBe("By the sea");
    await submitDetails();
    expect(state.mutations).toEqual([["catalog/properties:update", { propertyId: "prop-1", tagline: "By the sea", expectedRevision: 1 }]]);
  });

  it("asks before replacing a field they also changed, and keeps my edits on reload", async () => {
    await editor();
    await setInput(field("pr-tagline"), "Mine");
    await colleague({ tagline: "Theirs", area: 200 });
    expect(field("pr-tagline").value).toBe("Mine");
    expect(field("pr-area").value).toBe("200");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Tagline");
    await act(async () => button("Reload & keep my edits")!.click());
    expect(field("pr-tagline").value).toBe("Mine");
    await submitDetails();
    expect(state.mutations).toEqual([["catalog/properties:update", { propertyId: "prop-1", tagline: "Mine", expectedRevision: 1 }]]);
  });

  it("saves one language without touching the English", async () => {
    state.propertyDetail!.property = makeProperty({ translations: [{ locale: "th", tagline: "เดิม" }] });
    await editor();
    await setInput(field("tr-tagline"), "ใหม่");
    await act(async () => { field("tr-tagline").form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(state.mutations).toEqual([["catalog/adminProperties:setTranslation", {
      propertyId: "prop-1", locale: "th", tagline: "ใหม่", description: "", amenities: [], expected: { tagline: "เดิม", description: "", amenities: [] },
    }]]);
  });

  it("has no currency box; a villa stored in another currency says so and is corrected without converting", async () => {
    await editor();
    expect(host.querySelector("#pr-currency")).toBeNull();
    expect(host.querySelector('[data-testid="villa-currency"]')).toBeNull();
    state.propertyDetail!.property = makeProperty({ currency: "USD" });
    await editor();
    expect(host.querySelector('[data-testid="villa-currency"]')!.textContent).toContain("stored in USD, so Checkout leaves it out");
    await act(async () => button("Change to ฿")!.click());
    expect(field("pr-price").value).toBe("8500");
    await submitDetails();
    expect(state.mutations).toEqual([["catalog/properties:update", { propertyId: "prop-1", currency: "THB", expectedRevision: 0 }]]);
  });

  it("sends nothing when nothing was changed", async () => {
    await editor();
    await submitDetails();
    expect(state.mutations).toEqual([]);
  });
});

describe("A colleague moves arrows while mine are unsaved (224)", () => {
  const room = (hotspots: Doc<"tourScenes">["hotspots"]) => ({ _id: "room-1", slug: "living", name: "Living", hotspots }) as unknown as Doc<"tourScenes">;
  const other = { _id: "room-2", slug: "pool", name: "Pool", hotspots: [] } as unknown as Doc<"tourScenes">;
  const arrow = (id: string, label: string) => ({ id, label, targetRoomSlug: "pool", position: [0, 0, -4] });
  const list = (hotspots: Doc<"tourScenes">["hotspots"]) => render(createElement(RoomHotspotList, { room: room(hotspots), rooms: [room(hotspots), other] }));
  const labels = () => [...host.querySelectorAll<HTMLInputElement>('input[aria-label="Hotspot label"]')].map((input) => input.value);

  it("keeps theirs and mine, and saves against what it now shows", async () => {
    await list([arrow("a", "Pool")]);
    await setInput(host.querySelector<HTMLInputElement>('input[aria-label="Hotspot label"]')!, "Swim");
    await list([arrow("a", "Pool"), arrow("b", "Deck")]);
    expect(labels()).toEqual(["Swim"]);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Someone else changed these arrows");
    await act(async () => [...host.querySelectorAll("button")].find((node) => node.textContent === "Reload & keep my edits")!.click());
    expect(labels()).toEqual(["Swim", "Deck"]);
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect((state.mutations[0][1] as { expected: unknown }).expected).toEqual([arrow("a", "Pool"), arrow("b", "Deck")]);
  });

  it("follows their arrows when I have changed none", async () => {
    await list([arrow("a", "Pool")]);
    await list([arrow("a", "Terrace")]);
    expect(labels()).toEqual(["Terrace"]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("Publishing checklist (170)", () => {
  const editor = () => render(createElement(AdminPropertyEditor, { propertyId: "prop-1" }));
  const publish = () => [...host.querySelectorAll("button")].find((node) => node.textContent === "Publish")!;

  it("holds Publish back without a price or a photo and says what else is thin", async () => {
    state.propertyDetail!.property = makeProperty({ status: "draft", images: [], pricePerNight: 0 });
    await editor();
    expect(publish().disabled).toBe(true);
    const list = host.querySelector('[aria-labelledby="before-publishing"]')!;
    expect([...list.querySelectorAll("a")].map((row) => row.getAttribute("href"))).toEqual([
      "/admin/properties/prop-1", "/admin/properties/prop-1?tab=photos", "/admin/properties/prop-1", "/admin/properties/prop-1?tab=tourScenes",
    ]);
  });

  it("lets a priced villa with one photo be published, and shows nothing once live", async () => {
    state.propertyDetail!.property = makeProperty({ status: "draft", images: ["/a.jpg"] });
    await editor();
    expect(publish().disabled).toBe(false);
    state.propertyDetail = { ...state.propertyDetail!, property: makeProperty({ status: "active" }) };
    await editor();
    expect(host.querySelector('[aria-labelledby="before-publishing"]')).toBeNull();
  });
});

describe("Gallery cover one-step reorder (M35)", () => {
  it("moves photo 5 to cover in one save while preserving relative order of the remaining photos", async () => {
    const property = makeProperty({ images: ["/1.jpg", "/2.jpg", "/3.jpg", "/4.jpg", "/5.jpg"] });
    await render(createElement(PropertyPhotosEditor, { property }));

    // Cover photo (1) has no Make cover button; photo 5 has Make photo 5 cover.
    expect(host.querySelector('button[aria-label="Make photo 1 cover"]')).toBeNull();
    const makeCover5 = host.querySelector<HTMLButtonElement>('button[aria-label="Make photo 5 cover"]')!;
    expect(makeCover5).not.toBeNull();

    await act(async () => makeCover5.click());
    expect(state.mutations).toEqual([
      [
        "catalog/properties:update",
        { propertyId: "prop-1", expectedRevision: 0, images: ["/5.jpg", "/1.jpg", "/2.jpg", "/3.jpg", "/4.jpg"] },
      ],
    ]);
  });
});

describe("R2 gallery upload", () => {
  it("checks the receipt after two lost replies, then renews an expired receipt once", async () => {
    const property = makeProperty({});
    const url = "https://media.helpgueststay.com/two.png";
    state.mediaAction.mockResolvedValueOnce({ receiptId: "old", uploadUrl: "https://upload.example.test/old" })
      .mockRejectedValueOnce(new ConvexError({ code: "UPLOAD_EXPIRED" }))
      .mockResolvedValueOnce({ receiptId: "new", uploadUrl: "https://upload.example.test/new" })
      .mockResolvedValueOnce(url);
    const put = vi.fn().mockRejectedValueOnce(new TypeError("network")).mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal("fetch", put);
    await render(createElement(PropertyPhotosEditor, { property, r2Uploads: true }));
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [pngFile("two.png")] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(put).toHaveBeenCalledTimes(3);
    expect(state.mediaAction.mock.calls.map(([name]) => name.split(":")[1])).toEqual(["start", "finish", "start", "finish"]);
    expect(state.mutations).toContainEqual(["catalog/properties:appendUploadedPhotos", { propertyId: property._id, urls: [url] }]);
  });

  it("reuses the original gallery receipt on a manual retry after an inconclusive finalize", async () => {
    const property = makeProperty({});
    const uploadUrl = "https://upload.example.test/retry";
    const url = "https://media.helpgueststay.com/retry.png";
    state.mediaAction.mockResolvedValueOnce({ receiptId: "first", uploadUrl })
      .mockRejectedValueOnce(new Error("missing")).mockRejectedValueOnce(new Error("missing")).mockResolvedValueOnce(url);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError()).mockRejectedValueOnce(new TypeError())
      .mockResolvedValue({ status: 412 }));
    await render(createElement(PropertyPhotosEditor, { property, r2Uploads: true }));
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [pngFile("retry.png")] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    const retry = [...host.querySelectorAll("button")].find(button => button.textContent === "Retry upload");
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(state.mediaAction.mock.calls.map(([name]) => name.split(":")[1])).toEqual(["start", "finish", "finish", "finish"]);
    expect(state.mutations).toContainEqual(["catalog/properties:appendUploadedPhotos", { propertyId: property._id, urls: [url] }]);
  });

  it("reconciles an interrupted write and saves the completed part of a batch", async () => {
    const property = makeProperty({});
    const uploadUrl = "https://upload.example.test/fixture";
    const url = "https://media.helpgueststay.com/one.png";
    state.mediaAction.mockImplementation(async (name: string) => name.endsWith(":start") ? { receiptId: "receipt", uploadUrl } : url);
    const put = vi.fn().mockRejectedValueOnce(new TypeError("connection lost")).mockResolvedValue({ ok: false, status: 412 });
    vi.stubGlobal("fetch", put);
    await render(createElement(PropertyPhotosEditor, { property, r2Uploads: true }));
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = pngFile("one.png");
    Object.defineProperty(input, "files", { value: [file, new File(["bad"], "bad.txt", { type: "text/plain" })] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(put).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledWith(uploadUrl, {
      method: "PUT", body: file, headers: { "Content-Type": "image/png", "If-None-Match": "*" },
    });
    expect(state.mutations).toContainEqual(["catalog/properties:appendUploadedPhotos", { propertyId: property._id, urls: [url] }]);
    expect(host.textContent).toContain("bad.txt");
  });
});

describe("Room panorama file-to-URL switch & upload retry (M36)", () => {
  it("clears selected file to re-enable URL entry while keeping room name and preserves cached-upload retry", async () => {
    // Lighter copies (73) upload after the room is saved; a small picture needs none.
    state.lighterCopies.mockResolvedValue({ width: 1600, copies: [] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ storageId: "st-1" }), { status: 200 })));
    await render(createElement(PropertyRoomsEditor, { propertyId: "prop-1" as Id<"properties">, rooms: [] }));

    const nameInput = host.querySelector<HTMLInputElement>("#new-room-name")!;
    const fileInput = host.querySelector<HTMLInputElement>("#new-room-file")!;
    const urlInput = host.querySelector<HTMLInputElement>("#new-room-url")!;

    await setInput(nameInput, "Pool Deck");
    const file = pngFile("pool-360.png");
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));

    expect(urlInput.disabled).toBe(true);
    expect(host.textContent).toContain("Selected file: pool-360.png");
    expect(host.textContent).toContain("Upload mode");

    // Removing the selected file re-enables URL entry and keeps the room name intact.
    const removeFileBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Remove selected file"),
    )!;
    await act(async () => removeFileBtn.click());

    expect(urlInput.disabled).toBe(false);
    expect(nameInput.value).toBe("Pool Deck");
    expect(host.textContent).toContain("Selected file removed. Panorama URL input is enabled.");
    expect(host.textContent).not.toContain("Selected file: pool-360.png");

    // A delayed image check for the removed file must not reintroduce its warning.
    const bitmapReady = Promise.withResolvers<{ width: number; height: number; close: () => void }>();
    vi.stubGlobal("createImageBitmap", vi.fn(() => bitmapReady.promise));
    await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    const removeAgain = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Remove selected file"),
    )!;
    await act(async () => removeAgain.click());
    await act(async () => bitmapReady.resolve({ width: 100, height: 100, close: vi.fn() }));
    expect(host.textContent).not.toContain("not 2:1");

    // Re-pick file and fail createRoom once: retry reuses cached upload without re-uploading.
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    state.failNextCreateRoom = true;
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(host.textContent).toContain("Temporary room save error");

    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(state.mutations.filter(([m]) => m === "catalog/adminProperties:generateUploadUrl")).toHaveLength(1);
    expect(state.mutations.filter(([m]) => m === "catalog/adminProperties:createRoom")).toHaveLength(2);
  });
});

describe("Three villa photos go up at a time (101)", () => {
  it("keeps going past one that fails, saves the rest in the order picked, and retries only that one", async () => {
    const property = makeProperty({});
    state.mediaAction.mockImplementation(async (name: string, args: { receiptId?: string; size?: number }) =>
      name.endsWith(":start") ? { receiptId: `r${args.size}`, uploadUrl: `https://upload.example.test/${args.size}` } : `https://media.helpgueststay.com/${args.receiptId}.png`);
    const waiting: (() => void)[] = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise((done) => waiting.push(() => done({ ok: true, status: 200 })))));
    await render(createElement(PropertyPhotosEditor, { property, r2Uploads: true }));
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const photo = (more: number) => pngFile(`${more}.png`, more);
    const bad = new File(["bad"], "bad.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { value: [photo(1), photo(2), bad, photo(4), photo(5)] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => {});
    expect(waiting).toHaveLength(3);
    expect(host.textContent).toContain("Uploading 2 of 5");
    // The last one started finishes first.
    while (waiting.length) await act(async () => waiting.pop()!());
    const appended = () => state.mutations.filter(([name]) => name === "catalog/properties:appendUploadedPhotos");
    expect(appended()).toEqual([[
      "catalog/properties:appendUploadedPhotos",
      { propertyId: property._id, urls: [1, 2, 4, 5].map((more) => `https://media.helpgueststay.com/r${57 + more}.png`) },
    ]]);
    expect(host.textContent).toContain("1 of 5 photos didn’t upload");
    const starts = state.mediaAction.mock.calls.length;
    const retry = [...host.querySelectorAll("button")].find((button) => button.textContent === "Retry upload")!;
    await act(async () => retry.click());
    expect(state.mediaAction.mock.calls).toHaveLength(starts);
    expect(host.textContent).toContain("bad.txt");
  });
});

describe("Lighter copies of room pictures (73)", () => {
  const uploaded = "https://media.helpgueststay.com/properties/prop-1/panorama/a.jpg";
  const room = (id: string, imagePath: string, more: object = {}) =>
    ({ _id: id, _creationTime: 1, propertyId: "prop-1", name: id, slug: id, imagePath, hotspots: [], initialYaw: 0, initialPitch: 0, ...more }) as unknown as Doc<"tourScenes">;
  const button = (name: string) => [...host.querySelectorAll("button")].find((each) => each.textContent?.trim() === name);
  const saved = () => state.mutations.filter(([name]) => name === "catalog/adminProperties:setLighterCopies").map(([, args]) => (args as { roomId: string }).roomId);
  const stubUpload = () => vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? new Response(JSON.stringify({ storageId: "st-1" })) : new Response(new Blob(["picture"]))));
  const editor = (rooms: Doc<"tourScenes">[]) => render(createElement(PropertyRoomsEditor, { propertyId: "prop-1" as Id<"properties">, rooms }));

  it("offers them only for uploaded pictures without copies, and does nothing until asked", async () => {
    stubUpload();
    await editor([room("Bundled", "/pool-villa-veranda.webp"), room("Done", uploaded, { lighter: { of: uploaded, width: 8192 } })]);
    expect(button("Make lighter copies")).toBeUndefined();
    await editor([room("Pool", uploaded), room("Deck", `${uploaded}?2`)]);
    expect(host.textContent).toContain("2 room pictures load slowly on phones.");
    expect(state.lighterCopies).not.toHaveBeenCalled();
    await act(async () => button("Make lighter copies")!.click());
    await vi.waitFor(() => expect(saved()).toEqual(["Pool", "Deck"]));
    expect(fetch).toHaveBeenCalledWith(uploaded, expect.objectContaining({ cache: "reload" }));
  });

  it("stops after the picture in hand and leaves the rest for next time", async () => {
    stubUpload();
    const first = Promise.withResolvers<void>();
    const make = state.lighterCopies.getMockImplementation()!;
    state.lighterCopies.mockImplementationOnce(async (...args: unknown[]) => { await first.promise; return make(...args); });
    await editor([room("Pool", uploaded), room("Deck", `${uploaded}?2`)]);
    await act(async () => button("Make lighter copies")!.click());
    expect(host.textContent).toContain("Making lighter copies 1 of 2: Pool");
    await act(async () => button("Stop")!.click());
    await act(async () => first.resolve());
    expect(state.lighterCopies).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual([]);
    expect(button("Make lighter copies")).toBeDefined();
  });

  it("asked again after the second copy failed, sends only that one", async () => {
    let fail = true;
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response(new Blob(["picture"]));
      const { name } = init.body as File;
      posts.push(name);
      return new Response(JSON.stringify({ storageId: "st-1" }), { status: fail && name.includes("2048") ? 500 : 200 });
    }));
    await editor([room("Pool", uploaded), room("Bundled", "/pool-villa-veranda.webp")]);
    await act(async () => button("Make lighter copies")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("upload failed"));
    fail = false;
    await act(async () => button("Make lighter copies")!.click());
    await vi.waitFor(() => expect(saved()).toEqual(["Pool"]));
    expect(posts).toEqual(["Pool-4096.png", "Pool-2048.png", "Pool-2048.png"]);
  });

  it("shows a room as one row that opens, with Replace instead of the picture's address, and marks what is typed (82)", async () => {
    await render(createElement(TooltipProvider, null, createElement(PropertyRoomsEditor, { propertyId: "prop-1" as Id<"properties">, rooms: [room("Pool", uploaded)] })));
    const row = () => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(row().textContent).toBe("1. Pool");
    expect(host.querySelector("#room-Pool-name")).toBeNull();
    await act(async () => row().click());
    expect(button("Replace")).toBeDefined();
    expect([...host.querySelectorAll("input")].map((input) => input.value)).not.toContain(uploaded);
    await setInput(host.querySelector<HTMLInputElement>("#room-Pool-name")!, "Pool deck");
    await act(async () => row().click());
    expect(row().textContent).toBe("1. Pool · not saved");
    expect(host.querySelector<HTMLInputElement>("#room-Pool-name")!.value).toBe("Pool deck");
  });

  it("makes them from the picked file when a room is added", async () => {
    stubUpload();
    await editor([]);
    await setInput(host.querySelector<HTMLInputElement>("#new-room-name")!, "Pool Deck");
    const input = host.querySelector<HTMLInputElement>("#new-room-file")!;
    const file = pngFile("pool-360.png");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await vi.waitFor(() => expect(saved()).toEqual(["room-new"]));
    expect(state.lighterCopies).toHaveBeenCalledWith(file, "Pool Deck");
  });
});

it("keeps the web address and callback time folded, and opens one that holds something unsaved (83)", async () => {
  state.propertyDetail = { property: makeProperty(), rooms: [], slugLocked: false, deleteBlocker: null };
  await render(createElement(AdminPropertyEditor, { propertyId: "prop-1" }));
  const fold = (title: string) => [...document.querySelectorAll("details")].find((node) => node.querySelector("summary")!.textContent!.startsWith(title))!;
  expect(fold("Web address").open).toBe(false);
  expect(fold("Callback time").open).toBe(false);
  const input = document.querySelector<HTMLInputElement>("#pr-slug")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "new-address");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(fold("Web address").open).toBe(true);
  expect(fold("Web address").querySelector("summary")!.textContent).toContain("not saved");
  expect(fold("Callback time").open).toBe(false);
});
