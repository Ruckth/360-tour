// @vitest-environment happy-dom

import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StayAddOnsCatalogueView } from "@/components/admin/StayAddOnsCatalogueView";

const poolId = "prop_pool" as Id<"properties">;
const gardenId = "prop_garden" as Id<"properties">;
const addOnId = "addon_1" as Id<"stayAddOns">;
const archivedAddOnId = "addon_2" as Id<"stayAddOns">;

const mockState = vi.hoisted(() => ({
  catalogue: undefined as
    | {
        items: Doc<"stayAddOns">[];
        properties: Array<{ _id: Id<"properties">; name: string; slug: string; status: "active" | "draft" | "archived" }>;
      }
    | undefined,
  history: [] as Doc<"recordChanges">[],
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
    if (!mockState.mutations.has(name)) mockState.mutations.set(name, vi.fn().mockResolvedValue({ updated: true, revision: 2 }));
    return mockState.mutations.get(name)!;
  },
  useAction: () => vi.fn(),
}));

const mutationSpy = (ref: FunctionReference<"mutation">) => {
  const name = getFunctionName(ref);
  if (!mockState.mutations.has(name)) mockState.mutations.set(name, vi.fn());
  return mockState.mutations.get(name)!;
};

function makeAddOn(overrides: Partial<Doc<"stayAddOns">> = {}): Doc<"stayAddOns"> {
  return {
    _id: addOnId,
    _creationTime: 1_765_000_000_000,
    name: "Celebration set",
    description: "Flowers, balloons and a small cake.",
    price: 250_000,
    currency: "THB",
    chargeUnit: "per_stay",
    vatProfile: "standard",
    noticeHours: 48,
    maxScope: "per_stay",
    maxPerStay: 1,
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

const PROPERTIES = [
  { _id: poolId, name: "Pool Villa", slug: "pool-villa", status: "active" as const },
  { _id: gardenId, name: "Garden Villa", slug: "garden-villa", status: "active" as const },
];

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  it("shows empty state and D1 note when no stay add-ons exist, and creates a new add-on", async () => {
    const createMock = mutationSpy(api.bookings.stayAddOns.createStayAddOn).mockResolvedValue(addOnId);
    await renderView();

    expect(document.body.textContent).toContain("No stay add-ons yet");
    expect(document.body.textContent).toContain("Airport pickup and late check-out aren't add-ons.");

    await act(async () => {
      findButton("New add-on").click();
    });

    const nameInput = document.querySelector<HTMLInputElement>('input[name="name"]')!;
    const descInput = document.querySelector<HTMLTextAreaElement>('textarea[name="description"]')!;
    const priceInput = document.querySelector<HTMLInputElement>('input[name="price"]')!;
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

    // Enable Menu preference question and set to Required.
    const menuLabel = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Menu preference"))!;
    const menuCheckbox = menuLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => {
      menuCheckbox.click();
    });
    await chooseSelectOption("Menu preference requirement", "Required");

    await act(async () => {
      findButton("Create add-on").click();
    });

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Breakfast in your villa",
        description: "Fresh breakfast served in your villa.",
        price: 45_000,
        currency: "THB",
        chargeUnit: "per_guest_per_morning",
        vatProfile: "exempt",
        noticeHours: 24,
        maxScope: "none",
        propertyScope: "all",
        propertyIds: [],
        requiresConfirmation: true,
        questionPreferences: { menu: "required" },
      }),
    );
  });

  it("auto-saves edits with SaveStatus + Undo, toggles VAT/notice/questions, and supports archive, restore, and history", async () => {
    const updateMock = mutationSpy(api.bookings.stayAddOns.updateStayAddOn).mockResolvedValue({ updated: true, revision: 2 });
    const archiveMock = mutationSpy(api.bookings.stayAddOns.archiveStayAddOn).mockResolvedValue({ archived: true, revision: 3 });
    const restoreMock = mutationSpy(api.bookings.stayAddOns.restoreStayAddOn).mockResolvedValue({ restored: true, revision: 4 });

    mockState.catalogue = {
      items: [
        makeAddOn(),
        makeAddOn({
          _id: archivedAddOnId,
          name: "Floating breakfast",
          price: 120_000,
          status: "archived",
          archivedAt: 1_765_000_000_000,
        }),
      ],
      properties: PROPERTIES,
    };
    mockState.history = [
      {
        _id: "rc_1" as Id<"recordChanges">,
        _creationTime: 1_765_000_000_000,
        entityType: "stayAddOn",
        entityId: addOnId,
        recordedAt: 1_765_000_000_000,
        effectiveAt: 1_765_000_000_000,
        actor: "owner@example.com",
        kind: "created",
        after: { name: "Celebration set", price: 250_000, vatProfile: "standard" },
      },
    ];

    await renderView();

    expect(document.body.textContent).toContain("Celebration set");
    expect(document.body.textContent).toContain("Guests see: ฿2,500 per stay");

    // Change VAT to exempt -> auto-saves and offers Undo.
    const vatExemptRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="exempt"]')!;
    await act(async () => {
      vatExemptRadio.click();
    });
    expect(updateMock).toHaveBeenCalledWith({ stayAddOnId: addOnId, vatProfile: "exempt" });

    const undoButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Undo",
    )!;
    expect(undoButton).toBeTruthy();

    await act(async () => {
      undoButton.click();
    });
    expect(updateMock).toHaveBeenLastCalledWith({ stayAddOnId: addOnId, vatProfile: "standard" });

    // Change notice hours -> auto-saves.
    await chooseSelectOption("Notice", "72 hours");
    expect(updateMock).toHaveBeenLastCalledWith({ stayAddOnId: addOnId, noticeHours: 72 });

    // Toggle Diner count question -> auto-saves.
    const dinersLabel = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Diner count"))!;
    const dinersCheckbox = dinersLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => {
      dinersCheckbox.click();
    });
    expect(updateMock).toHaveBeenLastCalledWith({
      stayAddOnId: addOnId,
      questionPreferences: { menu: "required", diners: "optional" },
    });

    // Open History disclosure (<details>/<summary>) and verify history entry renders.
    const historyDetails = [...document.querySelectorAll<HTMLDetailsElement>("details")].find((d) =>
      d.textContent?.includes("History"),
    )!;
    await act(async () => {
      historyDetails.open = true;
      historyDetails.dispatchEvent(new Event("toggle"));
    });
    expect(document.body.textContent).toContain("Celebration set history");
    expect(document.body.textContent).toContain("Created");

    // Archive flow with confirmation.
    await act(async () => {
      findButton("Archive").click();
    });
    expect(document.body.textContent).toContain("Archive Celebration set?");
    const confirmArchiveButtons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent?.trim() === "Archive",
    );
    await act(async () => {
      confirmArchiveButtons[confirmArchiveButtons.length - 1].click();
    });
    expect(archiveMock).toHaveBeenCalledWith({ stayAddOnId: addOnId });

    // Switch to Archived filter and click Restore.
    await act(async () => {
      findButton("Archived 1").click();
    });
    expect(document.body.textContent).toContain("Floating breakfast");
    await act(async () => {
      findButton("Restore").click();
    });
    expect(restoreMock).toHaveBeenCalledWith({ stayAddOnId: archivedAddOnId });
  });
});
