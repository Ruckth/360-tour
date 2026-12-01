// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { getFunctionName } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StayingGuests } from "@/components/admin/intake/StayingGuests";

const mocks = vi.hoisted(() => ({ open: vi.fn(), confirm: vi.fn() }));
const roster = { canAdd: true, canEdit: true, scannerDocuments: [], guests: [
  { id: "occupantOne", number: 1, status: "registered", revision: 1, maskedDocument: "••••" },
  { id: "occupantTwo", number: 2, status: "pending", revision: 0, maskedDocument: null },
] };

vi.mock("convex/react", () => ({
  useQuery: () => roster,
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref).endsWith(":openForEdit") ? mocks.open : mocks.confirm,
}));

vi.mock("@/components/admin/intake/GuestDocumentScan", () => ({ default: () => null }));

const props = {
  target: { bookingId: "bookingOne" as Id<"bookings">, propertyId: "villaOne" as Id<"properties"> },
  villa: "Pool Villa",
  reference: "VILLA-01",
};

function button(key: string) {
  const result = [...document.querySelectorAll("button")].find(el => el.getAttribute("aria-label") === key || el.textContent === key);
  if (!result) throw new Error("Missing button " + key);
  return result;
}

async function click(key: string) {
  await act(async () => button(key).click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.open.mockReset().mockImplementation(({ occupantId }: { occupantId: string }) => Promise.resolve({
    answers: occupantId === "occupantOne" ? { legalName: "First guest" } : {},
    notice: "For villa registration",
    fields: [{
      key: "legalName", label: "Legal name", type: "text", subject: "occupant", visibility: "restricted",
      stage: "arrival", audience: ["registration"], purpose: "Villa registration", required: true,
    }],
    retentionDays: 30,
    purgeAt: null,
    profileRevision: "profile-1",
    revision: occupantId === "occupantOne" ? 1 : 0,
    scannerDocuments: [],
  }));
  mocks.confirm.mockReset().mockResolvedValue(1);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("drops a cancelled private draft and confirms only the selected occupant", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () => root.render(createElement(StayingGuests, props)));
    expect(mocks.open).not.toHaveBeenCalled();
    await click("Edit Guest 1");
    const firstInput = document.querySelector<HTMLInputElement>("form input");
    expect(firstInput?.value).toBe("First guest");
    await click("Cancel");
    expect(document.querySelector("form input")).toBeNull();
    expect(mocks.confirm).not.toHaveBeenCalled();

    await click("Register Guest 2");
    const secondInput = document.querySelector<HTMLInputElement>("form input");
    expect(secondInput?.value).toBe("");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Pool Villa · VILLA-01 · Guest 2");
    if (!secondInput) throw new Error("Missing second guest draft");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(secondInput, "Second guest");
      secondInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Confirm registration");
    expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ...props.target,
      occupantId: "occupantTwo",
      expectedRevision: 0,
      profileRevision: "profile-1",
      answers: { legalName: "Second guest" },
    }));
  } finally {
    await act(async () => root.unmount());
  }
});

it("ignores a late draft after closing it and retries an unchanged confirmation with the same request", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const late = Promise.withResolvers<{ answers: { legalName: string } }>();
  mocks.open.mockReturnValueOnce(late.promise);
  mocks.confirm.mockRejectedValueOnce(new Error("Temporary error"));
  try {
    await act(async () => root.render(createElement(StayingGuests, props)));
    await click("Edit Guest 1");
    expect(document.body.textContent).toContain("Opening registration");
    await click("Cancel");
    await click("Register Guest 2");
    await act(async () => late.resolve({ answers: { legalName: "Late first guest" } }));
    const input = document.querySelector<HTMLInputElement>("form input");
    expect(input?.value).toBe("");
    if (!input) throw new Error("Missing second guest draft");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Second guest");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Confirm registration");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    expect(input.value).toBe("Second guest");
    await click("Confirm registration");
    const [first, retry] = mocks.confirm.mock.calls;
    expect(first[0]).toEqual(retry[0]);
    expect(first[0]).toMatchObject({ occupantId: "occupantTwo", answers: { legalName: "Second guest" } });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
