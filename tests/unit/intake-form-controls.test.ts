// @vitest-environment happy-dom
import { chooseOption, openSelect } from "../support/select-field";
import { act, createElement, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppointmentDefaultsEditor } from "@/components/admin/IntakeProfileEditor";
import { SelectField } from "@/components/ui/select-field";

const mockConvex = vi.hoisted(() => ({
  query: vi.fn<() => unknown>(),
  mutation: vi.fn<(args: unknown) => Promise<unknown>>(),
}));
vi.mock("convex/react", () => ({
  useQuery: mockConvex.query,
  useMutation: () => (args: unknown) => mockConvex.mutation(args),
}));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockConvex.query.mockReset().mockReturnValue(undefined);
  mockConvex.mutation.mockReset().mockResolvedValue({});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("SelectField", () => {
  it("keeps defaults, required validation, reset and FormData in sync with menu choices", async () => {
    const ref = createRef<HTMLButtonElement>();
    function Harness() {
      const [options, setOptions] = useState([
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ]);
      const [disabled, setDisabled] = useState(false);
      return createElement(
        "div",
        null,
        createElement(
          "form",
          { id: "choice-form" },
          createElement(
            SelectField,
            { ref, name: "choice", defaultValue: "", required: true, disabled, "aria-label": "Choice",
              options: [{ value: "", label: "Pick one" }, ...options] },
          ),
        ),
        createElement(
          "button",
          { type: "button", onClick: () => setOptions([{ value: "b", label: "Beta" }, { value: "c", label: "Gamma" }]) },
          "Swap options",
        ),
        createElement(
          "button",
          { type: "button", onClick: () => setDisabled(true) },
          "Disable",
        ),
      );
    }

    await act(async () => root.render(createElement(Harness)));
    const form = document.querySelector<HTMLFormElement>("#choice-form")!;
    const trigger = ref.current!;
    expect(trigger).toBeInstanceOf(HTMLButtonElement);
    expect(trigger.getAttribute("role")).toBe("combobox");
    expect(trigger.textContent).toBe("Pick one");
    expect(form.checkValidity()).toBe(false);

    await chooseOption(trigger, "Beta");
    expect(form.checkValidity()).toBe(true);
    expect(new FormData(form).get("choice")).toBe("b");

    const swapBtn = [...document.querySelectorAll("button")].find(b => b.textContent === "Swap options")!;
    await act(async () => swapBtn.click());
    expect(trigger.textContent).toBe("Beta");
    const options = await openSelect(trigger);
    expect(options.map(option => option.textContent)).toEqual(["Pick one", "Beta", "Gamma"]);
    await act(async () => options[0].click());
    expect(form.checkValidity()).toBe(false);
    expect(new FormData(form).get("choice")).toBe("");
    await chooseOption(trigger, "Gamma");
    await act(async () => form.reset());
    expect(trigger.textContent).toBe("Pick one");

    const disableBtn = [...document.querySelectorAll("button")].find((b) => b.textContent === "Disable")!;
    await act(async () => disableBtn.click());
    expect(trigger.disabled).toBe(true);
    expect(form.checkValidity()).toBe(true);
    expect(new FormData(form).has("choice")).toBe(false);
  });
});

describe("Intake profile choices", () => {
  it("is one row that opens, saying how many questions guests are asked, and marks a change not saved", async () => {
    mockConvex.query.mockReturnValue({
      revision: "rev-1", services: [], moreServices: false, preferences: {},
      catalog: [{ key: "allergies", label: "Allergies", purpose: "Safety note", type: "text", stage: "booking", audience: ["guest"], required: false }],
      baseline: { allergies: "off" },
    });
    await act(async () => root.render(createElement(AppointmentDefaultsEditor, { onDirtyChange: vi.fn() })));
    const row = document.querySelector<HTMLDetailsElement>('details[data-testid="guest-details"]')!;
    expect(row.open).toBe(false);
    expect(row.querySelector("summary")!.textContent).toBe("Guest details: no extra questions");
    await chooseOption(document.querySelector<HTMLButtonElement>('[aria-label="Allergies requirement"]')!, "Required");
    expect(row.querySelector("summary")!.textContent).toBe("Guest details: no extra questions · not saved");
  });

  it("renders accessible combobox triggers, maps inherited/default values explicitly, and disables when stale", async () => {
    const profile = {
      revision: "rev-1",
      catalog: [
        {
          key: "allergies",
          label: "Allergies",
          purpose: "Safety note",
          type: "text",
          stage: "booking",
          audience: ["guest"],
          required: false,
        },
      ],
      baseline: { allergies: "optional" as const },
      preferences: {},
      baselinePlacements: { allergies: "booking" as const },
      placements: {},
      services: [],
      moreServices: false,
    };
    mockConvex.query.mockReturnValue(profile);

    await act(async () => root.render(createElement(AppointmentDefaultsEditor, { onDirtyChange: vi.fn() })));

    expect(document.querySelectorAll("select")).toHaveLength(0);
    const reqTrigger = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Allergies requirement"]')!;
    expect(reqTrigger).not.toBeNull();
    expect(reqTrigger.textContent).toContain("Default (optional)");

    const placementLabel = [...document.querySelectorAll<HTMLLabelElement>("label")].find((l) =>
      l.textContent?.includes("When to ask for Allergies"),
    )!;
    const placementTrigger = document.getElementById(placementLabel.htmlFor) as HTMLButtonElement;
    expect(placementTrigger.getAttribute("role")).toBe("combobox");
    expect(placementTrigger.textContent).toContain("Default (At booking · desk, chat and guest)");

    async function chooseRequirement(label: string) {
      await act(async () => {
        reqTrigger.focus();
        reqTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (item) => item.textContent?.trim() === label,
      );
      expect(option).toBeDefined();
      await act(async () => option!.click());
    }
    await chooseRequirement("Required");
    expect(reqTrigger.textContent).toContain("Required");

    // Save publishes the explicit override
    const saveBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Save guest details"),
    )!;
    await act(async () => saveBtn.click());
    expect(mockConvex.mutation).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: "rev-1",
        preferences: { allergies: "required" },
        placements: {},
      }),
    );

    // Selecting "Default (optional)" maps back to omitting the key from preferences
    mockConvex.query.mockReturnValue({ ...profile, revision: "rev-2", preferences: { allergies: "required" as const } });
    await act(async () => root.render(createElement(AppointmentDefaultsEditor, { onDirtyChange: vi.fn() })));
    await chooseRequirement("Default (optional)");
    expect(reqTrigger.textContent).toContain("Default (optional)");
    await act(async () => saveBtn.click());
    expect(mockConvex.mutation.mock.lastCall?.[0]).toMatchObject({ expectedRevision: "rev-2" });
    expect(mockConvex.mutation.mock.lastCall?.[0]).toHaveProperty("preferences", {});

    // Another editor publishes while there is an unsaved draft.
    await chooseRequirement("Optional");
    mockConvex.query.mockReturnValue({ ...profile, revision: "rev-3", preferences: { allergies: "required" as const } });
    await act(async () => root.render(createElement(AppointmentDefaultsEditor, { onDirtyChange: vi.fn() })));
    expect(reqTrigger.disabled).toBe(true);
    expect(placementTrigger.disabled).toBe(true);
  });
});
