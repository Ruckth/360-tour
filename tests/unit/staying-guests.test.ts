// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { getFunctionName } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerRows, StayingGuests } from "@/components/admin/intake/StayingGuests";

const mocks = vi.hoisted(() => ({ open: vi.fn(), confirm: vi.fn(), reveal: vi.fn(), roster: vi.fn() }));
const roster = { canAdd: true, canEdit: true, scannerDocuments: [], guests: [
  { id: "occupantOne", number: 1, status: "registered", revision: 1, maskedDocument: "••••" },
  { id: "occupantTwo", number: 2, status: "pending", revision: 0, maskedDocument: null },
] };

vi.mock("convex/react", () => ({
  useQuery: () => mocks.roster(),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    if (name.endsWith(":openForEdit")) return mocks.open;
    if (name.endsWith(":revealDocumentNumber")) return mocks.reveal;
    return mocks.confirm;
  },
}));

vi.mock("@/components/admin/intake/GuestDocumentScan", () => ({ default: () => "Scan ID or passport" }));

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
  mocks.roster.mockReset().mockReturnValue(roster);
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
  mocks.reveal.mockReset().mockResolvedValue("VISIBLEONLYONREQUEST");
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
    await click("Edit registration for Guest 1");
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
    await click("Edit registration for Guest 1");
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

it("reveals the saved number only for explicit verification and keeps it out of submit values", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const registrationField = {
    purpose: "Villa registration", subject: "occupant", stage: "arrival", audience: ["registration"], visibility: "restricted", required: true,
  };
  mocks.open.mockResolvedValueOnce({
    revision: 1, profileRevision: "profile-1", scannerDocuments: [], hasSavedDocumentNumber: true,
    notice: "Villa registration", retentionDays: 30, purgeAt: null,
    fields: [
      { ...registrationField, key: "documentType", type: "choice", choices: ["passport", "thaiId"], label: "Document type" },
      { ...registrationField, key: "documentNumber", type: "text", label: "Document number" },
    ],
    answers: { documentType: "passport" },
  });
  try {
    await act(async () => root.render(createElement(StayingGuests, props)));
    await click("Edit registration for Guest 1");
    expect(mocks.reveal).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Saved number ••••");
    await click("Reveal to verify original");
    expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith({
      ...props.target, occupantId: "occupantOne", expectedRevision: 1, purpose: "verify_original",
    });
    expect(document.body.textContent).toContain("VISIBLEONLYONREQUEST");
    await click("Hide number");
    expect(document.body.textContent).not.toContain("VISIBLEONLYONREQUEST");
    await click("Confirm registration");
    expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ answers: { documentType: "passport" } }));
  } finally {
    await act(async () => root.unmount());
  }
});


it("offers scanning for new registrations while keeping saved registration corrections manual", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  mocks.roster.mockReturnValue({ ...roster, scannerDocuments: ["passport"] });
  mocks.open.mockImplementation(({ occupantId }: { occupantId: string }) => Promise.resolve({
    answers: {}, notice: "For villa registration", fields: [], retentionDays: 30,
    purgeAt: occupantId === "occupantOne" ? Date.now() + 86_400_000 : null,
    hasSavedDocumentNumber: occupantId === "occupantOne",
    profileRevision: "profile-1", revision: 1, scannerDocuments: ["passport"],
  }));
  try {
    await act(async () => root.render(createElement(StayingGuests, props)));
    await click("Edit registration for Guest 1");
    expect(document.body.textContent).not.toContain("Scan ID or passport");
    await click("Cancel");
    await click("Register Guest 2");
    expect(document.body.textContent).toContain("Scan ID or passport");
    mocks.roster.mockReturnValue({ ...roster, scannerDocuments: ["passport"], guests: roster.guests.map(guest =>
      guest.id === "occupantTwo" ? { ...guest, status: "registered", maskedDocument: "••••" } : guest) });
    await act(async () => root.render(createElement(StayingGuests, props)));
    expect(document.body.textContent).not.toContain("Scan ID or passport");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps an empty row for every guest still missing, numbered as they will be, and none when nobody can be added", () => {
  const guest = (number: number) => ({ id: `g${number}` as Id<"stayingGuests">, number, revision: 0, status: "pending" as const, maskedDocument: null });
  const rows = (numbers: number[], expected: number, canAdd = true) => registerRows({ guests: numbers.map(guest), expected, canAdd }).map(row => row.number + (row.guest ? "" : " empty"));
  expect(rows([], 2)).toEqual(["1 empty", "2 empty"]);
  // Guest 2 was removed: that number is free again.
  expect(rows([1, 3], 4)).toEqual(["1", "2 empty", "3", "4 empty"]);
  expect(rows([1, 2, 3], 2)).toEqual(["1", "2", "3"]);
  expect(rows([1], 4, false)).toEqual(["1"]);
});
