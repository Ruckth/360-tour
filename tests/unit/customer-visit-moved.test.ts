// @vitest-environment happy-dom
import { ConvexError } from "convex/values";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";

/** A booking moved to another day while the page is open: nothing is saved as if the person had seen it. */

const server = vi.hoisted(() => ({ page: undefined as unknown, booking: "", sent: [] as { seen: { booking: string } }[], saved: [] as boolean[] }));
vi.mock("@/shared/convex/use-query-status", () => ({ useQueryStatus: () => ({ status: "success", data: server.page, error: undefined }) }));

const { usePageData } = await import("@/components/admin/customer-visit/page/use-page-data");
const { BookingMovedContext } = await import("@/components/admin/customer-visit/page/booking-moved");
const { useVisitWrite } = await import("@/components/admin/customer-visit/massage/pieces/use-visit-write");
const { sendFile } = await import("@/components/admin/customer-visit/files/upload");

const MESSAGE = "This booking was moved to 11 Nov. Check, then save.";
const refused = (booking: string) => new ConvexError({ code: "visit_moved", message: MESSAGE, booking });
const customerId = "c1" as Id<"customers">;
const show = (booking: string, person: string | null = customerId, key = "a_1") => { server.booking = booking; server.page = { customer: null, visits: [], visit: { key, customerId: person, booking, revision: 1 } }; };

let root: Root, host: HTMLElement;
function Body({ visit }: { visit: { key: string; booking: string; revision: number } }) {
  const saving = useVisitWrite(visit, customerId);
  const save = () => saving.write("note", async (head) => {
    server.sent.push(head);
    if (head.seen.booking !== server.booking) throw refused(server.booking);
    return { revision: 2 };
  });
  return createElement("button", { onClick: () => void save().then((saved) => server.saved.push(saved)) }, saving.error);
}
function Page({ id }: { id: Id<"customers"> | null }) {
  const page = usePageData(id, "a_1");
  return createElement(BookingMovedContext.Provider, { value: page.acceptBooking }, page.data?.visit ? createElement(Body, { visit: page.data.visit }) : null);
}
const press = async () => { await act(async () => host.querySelector("button")!.click()); return server.saved.at(-1); };
const draw = () => act(async () => root.render(createElement(Page, { id: customerId })));

beforeEach(() => { server.sent = []; server.saved = []; host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("the page", () => {
  it("sends the day it opened with, says it was moved, and saves on the next try", async () => {
    show("2026-11-10 s1");
    await draw();
    show("2026-11-11 s1");
    await draw();
    expect(await press()).toBe(false);
    expect(host.textContent).toBe(MESSAGE);
    expect(await press()).toBe(true);
    expect(server.sent.map((head) => head.seen.booking)).toEqual(["2026-11-10 s1", "2026-11-11 s1"]);
    // Everything else on the page knows it now too, until it moves again.
    show("2026-11-12 s1");
    await draw();
    expect(await press()).toBe(false);
  });

  it("starts afresh with the next person on the visit", async () => {
    show("2026-11-10 s1", null);
    await draw();
    show("2026-11-10 s2");
    await draw();
    expect(await press()).toBe(true);
  });
});

it("a photo refused for a moved booking is kept, and sent again it goes to the booking as it is now", async () => {
  const begin = vi.fn(async ({ purpose }: { purpose: { booking?: string } }) => { if (purpose.booking !== "new") throw refused("new"); return { ticket: "t" }; });
  vi.stubGlobal("fetch", async () => Response.json({ fileId: "f1" }));
  const job = { customerId, takenAt: 1, prepared: { file: new Blob(["x"]), thumb: null }, purpose: { kind: "photo" as const, area: "massage", visit: "a_1", booking: "old" } };
  const deps = { getToken: async () => "token", begin };
  await expect(sendFile(job, deps)).rejects.toThrow(MESSAGE);
  expect(await sendFile(job, deps)).toBe("f1");
  vi.unstubAllGlobals();
});
