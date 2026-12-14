// @vitest-environment happy-dom

import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StayAddOnsCatalogueView } from "@/components/admin/StayAddOnsCatalogueView";
import type {
  CatalogueProperty,
  StayAddOnView,
} from "@/components/admin/stay-addons/stayAddOnForm";

const poolId = "prop_pool" as Id<"properties">;
const gardenId = "prop_garden" as Id<"properties">;
const oldVillaId = "prop_old" as Id<"properties">;
const addOnId = "addon_1" as Id<"stayAddOns">;
const secondAddOnId = "addon_2" as Id<"stayAddOns">;
const archivedAddOnId = "addon_3" as Id<"stayAddOns">;

type HistoryItem = {
  _id: Id<"recordChanges">;
  recordedAt: number;
  effectiveAt: number;
  actor: string;
  kind: string;
  before?: unknown;
  after?: unknown;
};

const mockState = vi.hoisted(() => ({
  catalogue: undefined as
    | {
        items: StayAddOnView[];
        properties: CatalogueProperty[];
      }
    | undefined,
  history: [] as HistoryItem[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === getFunctionName(api.bookings.stayAddOns.listStayAddOns)) return mockState.catalogue;
    if (name === getFunctionName(api.bookings.stayAddOns.listStayAddOnHistory)) return mockState.history;
    return undefined;
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!mockState.mutations.has(name)) {
      mockState.mutations.set(name, vi.fn().mockResolvedValue({ updated: true, revision: 2 }));
    }
    return mockState.mutations.get(name)!;
  },
  useAction: () => vi.fn(),
}));

const mutationSpy = (ref: FunctionReference<"mutation">) => {
  const name = getFunctionName(ref);
  if (!mockState.mutations.has(name)) mockState.mutations.set(name, vi.fn());
  return mockState.mutations.get(name)!;
};

function makeAddOn(overrides: Partial<StayAddOnView> = {}): StayAddOnView {
  return {
    _id: addOnId,
    name: "Celebration set",
    description: "Flowers, balloons and a small cake.",
    price: 250_000,
    currency: "THB",
    chargeUnit: "per_stay",
    vatProfile: "standard",
    noticeHours: 48,
    limit: { kind: "per_stay", max: 1 },
    propertyScope: "all",
    propertyIds: [],
    requiresConfirmation: true,
    questionPreferences: { menu: "required" },
    status: "active",
    revision: 1,
    createdAt: 1_765_000_000_000,
    updatedAt: 1_765_000_000_000,
    ...overrides,
  };
}

const PROPERTIES: CatalogueProperty[] = [
  { _id: poolId, name: "Pool Villa", slug: "pool-villa", status: "active", archived: false },
  { _id: gardenId, name: "Garden Villa", slug: "garden-villa", status: "active", archived: false },
];

let root: Root;
let compactViewport = false;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  compactViewport = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 1023px)" ? compactViewport : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  mockState.catalogue = { items: [], properties: PROPERTIES };
  mockState.history = [];
  mockState.mutations.clear();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function renderView() {
  await act(async () => {
    root.render(createElement(StayAddOnsCatalogueView));
  });
}

function findButton(label: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`Button "${label}" not found`);
  return btn;
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function chooseSelectOption(ariaLabel: string, optionLabel: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${ariaLabel}"]`)!;
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent?.trim() === optionLabel,
  );
  expect(option).toBeDefined();
  await act(async () => {
    option!.click();
  });
}

describe("StayAddOnsCatalogueView", () => {
  it("shows empty state, validates name and empty default price with aria-invalid/aria-describedby, shows D6 hint, and creates a new add-on", async () => {
    const createMock = mutationSpy(api.bookings.stayAddOns.createStayAddOn).mockResolvedValue(addOnId);
    await renderView();

    expect(document.body.textContent).toContain("No stay add-ons yet");
    expect(document.body.textContent).toContain("Airport pickup and late check-out aren't add-ons.");

    await act(async () => {
      findButton("New add-on").click();
    });

    const nameInput = document.querySelector<HTMLInputElement>('input[name="name"]')!;
    const priceInput = document.querySelector<HTMLInputElement>('input[name="price"]')!;
    // New add-on starts with empty price, not "0".
    expect(priceInput.value).toBe("");

    // D6 hint is hidden while per_stay is selected.
    expect(document.body.textContent).not.toContain("Per guest counts every guest, children included.");

    // Submitting blank name & price sets accessible field-level errors via aria-invalid and aria-describedby.
    await act(async () => {
      findButton("Create add-on").click();
    });
    expect(createMock).not.toHaveBeenCalled();
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(priceInput.getAttribute("aria-invalid")).toBe("true");
    const nameErrId = nameInput.getAttribute("aria-describedby")!;
    const priceErrId = priceInput.getAttribute("aria-describedby")!;
    expect(document.getElementById(nameErrId)?.textContent).toContain("Enter a name of 1–120 characters.");
    expect(document.getElementById(priceErrId)?.textContent).toContain("Enter a price.");

    // Focus-visible ring classes exist on all pill radio groups (Charged, VAT, Villas).
    const pillLabels = [...document.querySelectorAll<HTMLLabelElement>("fieldset label")].filter((l) =>
      l.querySelector('input[type="radio"]'),
    );
    expect(pillLabels.length).toBeGreaterThanOrEqual(9);
    for (const label of pillLabels) {
      expect(label.className).toContain("has-focus-visible:ring-2");
      expect(label.className).toContain("has-focus-visible:ring-ring");
    }

    const descInput = document.querySelector<HTMLTextAreaElement>('textarea[name="description"]')!;
    const perGuestRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="per_guest_per_morning"]')!;
    const vatExemptRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="exempt"]')!;
    const confirmSwitch = document.querySelector<HTMLInputElement>('input[role="switch"]')!;

    await act(async () => {
      setNativeValue(nameInput, "Breakfast in your villa");
      setNativeValue(descInput, "Fresh breakfast served in your villa.");
      setNativeValue(priceInput, "450");
      perGuestRadio.click();
      vatExemptRadio.click();
      confirmSwitch.click();
    });

    // D6 helper hint appears for per-guest charge unit and live preview updates.
    expect(document.body.textContent).toContain("Per guest counts every guest, children included.");
    expect(document.body.textContent).toContain("฿450 per guest per morning");

    // Enable Menu preference question and set to Required (with >= 44px phone touch target class).
    const menuLabel = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Menu preference"))!;
    const menuCheckbox = menuLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => {
      menuCheckbox.click();
    });
    const reqTrigger = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Menu preference requirement"]')!;
    expect(reqTrigger.className).toContain("min-h-11");
    await chooseSelectOption("Menu preference requirement", "Required");

    await act(async () => {
      findButton("Create add-on").click();
    });

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Breakfast in your villa",
        description: "Fresh breakfast served in your villa.",
        price: 45_000,
        chargeUnit: "per_guest_per_morning",
        vatProfile: "exempt",
        noticeHours: 24,
        limit: { kind: "none" },
        propertyScope: "all",
        propertyIds: [],
        requiresConfirmation: true,
        questionPreferences: { menu: "required" },
      }),
    );
    // Currency is locked server-side and never sent by the client.
    expect(createMock.mock.calls[0][0]).not.toHaveProperty("currency");
  });

  it("auto-saves with expectedRevision, passes saved revision to Undo, hides Undo after failed save, and supports archive/restore/history", async () => {
    const updateMock = mutationSpy(api.bookings.stayAddOns.updateStayAddOn)
      .mockResolvedValueOnce({ updated: true, revision: 2 })
      .mockResolvedValueOnce({ updated: true, revision: 3 })
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValue({ updated: true, revision: 4 });
    const archiveMock = mutationSpy(api.bookings.stayAddOns.archiveStayAddOn).mockResolvedValue({
      archived: true,
      revision: 5,
    });
    const restoreMock = mutationSpy(api.bookings.stayAddOns.restoreStayAddOn).mockResolvedValue({
      restored: true,
      revision: 6,
    });

    mockState.catalogue = {
      items: [
        makeAddOn({ revision: 1 }),
        makeAddOn({
          _id: archivedAddOnId,
          name: "Floating breakfast",
          price: 120_000,
          status: "archived",
          archivedAt: 1_765_000_000_000,
          revision: 3,
        }),
      ],
      properties: PROPERTIES,
    };
    mockState.history = [
      {
        _id: "rc_1" as Id<"recordChanges">,
        recordedAt: 1_765_000_000_000,
        effectiveAt: 1_765_000_000_000,
        actor: "owner@example.com",
        kind: "created",
        after: { name: "Celebration set", price: 250_000, vatProfile: "standard" },
      },
    ];

    await renderView();

    // Change VAT to exempt -> sends expectedRevision: 1 and offers Undo.
    const vatExemptRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="exempt"]')!;
    await act(async () => {
      vatExemptRadio.click();
    });
    expect(updateMock).toHaveBeenCalledWith({
      stayAddOnId: addOnId,
      expectedRevision: 1,
      vatProfile: "exempt",
    });

    // Click Undo -> sends expectedRevision: 2 (the revision returned by the save!).
    await act(async () => {
      findButton("Undo").click();
    });
    expect(updateMock).toHaveBeenLastCalledWith({
      stayAddOnId: addOnId,
      expectedRevision: 2,
      vatProfile: "standard",
    });

    // Trigger a failing save -> Undo must NOT be offered; Retry and error status appear instead.
    await chooseSelectOption("Notice", "72 hours");
    expect(updateMock).toHaveBeenLastCalledWith({
      stayAddOnId: addOnId,
      expectedRevision: 3,
      noticeHours: 72,
    });
    expect(
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Undo"),
    ).toBeUndefined();
    expect(findButton("Retry")).toBeTruthy();

    // Open History disclosure and verify history entry renders.
    const historyDetails = [...document.querySelectorAll<HTMLDetailsElement>("details")].find((d) =>
      d.textContent?.includes("History"),
    )!;
    await act(async () => {
      historyDetails.open = true;
      historyDetails.dispatchEvent(new Event("toggle"));
    });
    expect(document.body.textContent).toContain("Celebration set history");
    expect(document.body.textContent).toContain("Created");

    // Archive flow sends expectedRevision.
    await act(async () => {
      findButton("Archive").click();
    });
    const confirmArchiveButtons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent?.trim() === "Archive",
    );
    await act(async () => {
      confirmArchiveButtons[confirmArchiveButtons.length - 1].click();
    });
    expect(archiveMock).toHaveBeenCalledWith({ stayAddOnId: addOnId, expectedRevision: 3 });

    // Switch to Archived filter and click Restore -> sends archived item's expectedRevision.
    await act(async () => {
      findButton("Archived 1").click();
    });
    await act(async () => {
      findButton("Restore").click();
    });
    expect(restoreMock).toHaveBeenCalledWith({ stayAddOnId: archivedAddOnId, expectedRevision: 3 });
  });

  it("preserves unsaved typing and open archive confirmation when server updates arrive for the same item", async () => {
    mockState.catalogue = {
      items: [makeAddOn({ name: "Celebration set", price: 250_000, revision: 1 })],
      properties: PROPERTIES,
    };

    await renderView();

    // User begins typing in Name (dirty, not yet blurred) and opens archive confirmation.
    const nameInput = document.querySelector<HTMLInputElement>('input[name="name"]')!;
    await act(async () => {
      setNativeValue(nameInput, "Celebration set deluxe");
    });
    await act(async () => {
      findButton("Archive").click();
    });
    expect(document.body.textContent).toContain("Archive Celebration set?");

    // Server sends an updated revision (e.g. another manager changed price to ฿3,200).
    mockState.catalogue = {
      items: [
        makeAddOn({
          name: "Celebration set",
          price: 320_000,
          revision: 2,
          updatedAt: 1_765_000_010_000,
        }),
      ],
      properties: PROPERTIES,
    };
    await renderView();

    // Unsaved typing in Name survives, while clean Price field updates from server.
    expect(document.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe("Celebration set deluxe");
    expect(document.querySelector<HTMLInputElement>('input[name="price"]')!.value).toBe("3200");
    // Open archive confirmation stays open.
    expect(document.body.textContent).toContain("Archive Celebration set?");
  });

  it("handles Only some villa picker and per-villa maximum without auto-seeding 1", async () => {
    const updateMock = mutationSpy(api.bookings.stayAddOns.updateStayAddOn).mockResolvedValue({
      updated: true,
      revision: 2,
    });
    mockState.catalogue = {
      items: [
        makeAddOn({
          limit: { kind: "none" },
          propertyScope: "all",
          propertyIds: [],
          revision: 1,
        }),
      ],
      properties: [
        ...PROPERTIES,
        { _id: oldVillaId, name: "Old Villa", slug: "old-villa", status: "archived", archived: true },
      ],
    };

    await renderView();

    // Switch Maximum to Per villa type -> does NOT auto-seed "1" and does NOT fire a save with seeded 1s.
    await chooseSelectOption("Maximum", "Per villa type");
    expect(updateMock).not.toHaveBeenCalled();

    const poolMaxInput = document.querySelector<HTMLInputElement>('input[aria-label="Maximum for Pool Villa"]')!;
    const gardenMaxInput = document.querySelector<HTMLInputElement>('input[aria-label="Maximum for Garden Villa"]')!;
    expect(poolMaxInput.value).toBe("");
    expect(poolMaxInput.placeholder).toBe("No limit");
    expect(poolMaxInput.className).toContain("min-h-11");
    expect(gardenMaxInput.value).toBe("");
    expect(gardenMaxInput.placeholder).toBe("No limit");
    // Unreferenced archived villa is NOT shown in the inputs.
    expect(document.querySelector('input[aria-label*="Old Villa"]')).toBeNull();

    // Enter limit 2 ONLY for Pool Villa and blur -> saves only Pool Villa, Garden Villa stays unlimited.
    await act(async () => {
      poolMaxInput.focus();
      setNativeValue(poolMaxInput, "2");
    });
    await act(async () => {
      poolMaxInput.blur();
    });
    expect(updateMock).toHaveBeenCalledWith({
      stayAddOnId: addOnId,
      expectedRevision: 1,
      limit: { kind: "per_property", byPropertyId: { [poolId]: 2 } },
    });

    // Switch Villas to "Only some" -> defaults to Pool Villa, keeps Pool Villa limit 2 without seeding Garden Villa.
    const selectedRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="selected"]')!;
    await act(async () => {
      selectedRadio.click();
    });
    expect(updateMock).toHaveBeenLastCalledWith({
      stayAddOnId: addOnId,
      expectedRevision: 2,
      propertyScope: "selected",
      propertyIds: [poolId],
      limit: { kind: "per_property", byPropertyId: { [poolId]: 2 } },
    });

    // Tick Garden Villa in "Only some" -> does NOT seed Garden Villa's max to 1!
    const gardenCheckboxLabel = [...document.querySelectorAll("label")].find(
      (l) => l.textContent?.trim() === "Garden Villa",
    )!;
    const gardenCheckbox = gardenCheckboxLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => {
      gardenCheckbox.click();
    });
    expect(updateMock).toHaveBeenLastCalledWith({
      stayAddOnId: addOnId,
      expectedRevision: 2,
      propertyScope: "selected",
      propertyIds: [poolId, gardenId],
      limit: { kind: "per_property", byPropertyId: { [poolId]: 2 } },
    });
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Maximum for Garden Villa"]')!.value).toBe("");
  });

  it("scrolls and moves focus to the panel heading on select or New add-on below lg, but not on desktop", async () => {
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;

    mockState.catalogue = {
      items: [
        makeAddOn({ _id: addOnId, name: "Celebration set" }),
        makeAddOn({ _id: secondAddOnId, name: "Extra bed", price: 150_000 }),
      ],
      properties: PROPERTIES,
    };

    // Compact viewport (< 1024px): clicking a row and clicking New add-on scroll and focus heading.
    compactViewport = true;
    await renderView();
    expect(scrollSpy).not.toHaveBeenCalled();

    const extraBedRow = [...document.querySelectorAll<HTMLButtonElement>("ul button")].find((b) =>
      b.textContent?.includes("Extra bed"),
    )!;
    await act(async () => {
      extraBedRow.click();
    });

    const editorHeading = document.querySelector<HTMLHeadingElement>("h3")!;
    expect(editorHeading.textContent).toBe("Extra bed");
    expect(editorHeading.tabIndex).toBe(-1);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(editorHeading);

    await act(async () => {
      findButton("New add-on").click();
    });
    const newHeading = document.querySelector<HTMLHeadingElement>("h3")!;
    expect(newHeading.textContent).toBe("New stay add-on");
    expect(newHeading.tabIndex).toBe(-1);
    expect(scrollSpy).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(newHeading);

    // Desktop viewport (>= 1024px): clicking a row does NOT scroll or hijack focus.
    compactViewport = false;
    scrollSpy.mockClear();
    const celebrationRow = [...document.querySelectorAll<HTMLButtonElement>("ul button")].find((b) =>
      b.textContent?.includes("Celebration set"),
    )!;
    await act(async () => {
      celebrationRow.focus();
      celebrationRow.click();
    });
    expect(scrollSpy).not.toHaveBeenCalled();

    // Compact viewport: switching filter after a prior select does NOT scroll or steal focus.
    compactViewport = true;
    mockState.catalogue = {
      items: [
        makeAddOn({ _id: addOnId, name: "Celebration set" }),
        makeAddOn({
          _id: archivedAddOnId,
          name: "Floating breakfast",
          status: "archived",
          archivedAt: 1_765_000_000_000,
        }),
      ],
      properties: PROPERTIES,
    };
    await renderView();
    scrollSpy.mockClear();

    const firstRow = [...document.querySelectorAll<HTMLButtonElement>("ul button")].find((b) =>
      b.textContent?.includes("Celebration set"),
    )!;
    await act(async () => {
      firstRow.click();
    });
    expect(scrollSpy).toHaveBeenCalledTimes(1);

    scrollSpy.mockClear();
    const archivedFilterBtn = findButton("Archived 1");
    await act(async () => {
      archivedFilterBtn.focus();
      archivedFilterBtn.click();
    });
    expect(document.querySelector<HTMLHeadingElement>("h3")?.textContent).toBe("Floating breakfast");
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(archivedFilterBtn);
  });

  it("serializes back-to-back saves so the second save uses the revision returned by the first", async () => {
    let resolveFirst!: (value: { updated: true; revision: number }) => void;
    let resolveSecond!: (value: { updated: true; revision: number }) => void;

    const firstPromise = new Promise<{ updated: true; revision: number }>((resolve) => {
      resolveFirst = resolve;
    });
    const secondPromise = new Promise<{ updated: true; revision: number }>((resolve) => {
      resolveSecond = resolve;
    });

    const updateMock = mutationSpy(api.bookings.stayAddOns.updateStayAddOn)
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

    mockState.catalogue = {
      items: [makeAddOn({ _id: addOnId, name: "Celebration set", revision: 1 })],
      properties: PROPERTIES,
    };
    await renderView();

    const nameInput = document.querySelector<HTMLInputElement>('input[id$="-name"]')!;
    const exemptRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="exempt"]')!;

    // Trigger Name blur save (in-flight) and immediately click VAT Exempt before Name resolves.
    await act(async () => {
      nameInput.focus();
      setNativeValue(nameInput, "Celebration set deluxe");
    });
    await act(async () => {
      nameInput.blur();
      exemptRadio.click();
    });

    // Only the first save should be sent while it is in flight.
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenNthCalledWith(1, {
      stayAddOnId: addOnId,
      expectedRevision: 1,
      name: "Celebration set deluxe",
    });

    // Resolving the first save with revision 2 unlocks the second save with expectedRevision: 2.
    await act(async () => {
      resolveFirst({ updated: true, revision: 2 });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(updateMock).toHaveBeenCalledTimes(2);
    expect(updateMock).toHaveBeenNthCalledWith(2, {
      stayAddOnId: addOnId,
      expectedRevision: 2,
      vatProfile: "exempt",
    });

    await act(async () => {
      resolveSecond({ updated: true, revision: 3 });
      await Promise.resolve();
    });
    expect(document.body.textContent).not.toContain("Someone else updated");
  });
});
