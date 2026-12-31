// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopyCostsDialog } from "@/components/admin/profitability/CopyCosts";
import { act } from "../support/checkout-act";
import { button, settle, tap, twoPeople } from "../support/two-people";

/* "Copy to other services": what each service has now is on screen, and only the ticked ones change. */

vi.setConfig({ testTimeout: 30_000 });
let root: Root;
let desk: Awaited<ReturnType<typeof twoPeople>>;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desk = await twoPeople();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const from = "2026-11-01";
const { copyCosts, recordCosts } = api.marketing.profitability;

async function dialog() {
  const staffId = await desk.me.mutation(api.services.commands.createStaff.createStaff, { name: "Mali", role: "Therapist", color: "green", workingHours: [], breaks: [] });
  const service = (name: string) => desk.me.mutation(api.services.commands.createService.createService, {
    name, slug: name.toLowerCase(), category: "Spa", description: "", currency: "THB", bufferMin: 0, durationMin: 60, price: 100_000, staffIds: [staffId],
  });
  const thai = await service("Thai");
  const oil = await service("Oil");
  const foot = await service("Foot");
  const cost = (serviceId: typeof thai, staff: number) => desk.me.mutation(recordCosts, { serviceId, from, expected: null, staff, materials: 2_000, tools: 0 });
  const source = await cost(thai, 30_000);
  await cost(oil, 10_000);
  const copied = vi.fn();
  await desk.render(root, createElement(CopyCostsDialog, { source: { serviceId: thai, _id: source, name: "Thai", staff: 30_000, materials: 2_000, tools: 0 }, date: from, onClose: () => {}, onCopied: copied }));
  await settle();
  const tick = (name: string) => act(async () => [...document.querySelectorAll("label")].find((label) => label.textContent?.startsWith(name))!.querySelector("input")!.click());
  const staffCost = async (serviceId: typeof thai) => (await desk.t.run((ctx) => ctx.db.query("serviceCostSchedules").collect())).filter((row) => row.serviceId === serviceId).at(-1)?.staff;
  return { thai, oil, foot, tick, staffCost, copied };
}

describe("copying costs to other services", () => {
  it("shows what each has now and changes only the ticked ones", async () => {
    const { oil, foot, tick, staffCost, copied } = await dialog();
    expect(document.body.textContent).toContain("Oil฿100 · ฿20 · ฿0");
    expect(document.body.textContent).toContain("FootNo costs yet");
    expect(document.body.textContent).not.toContain("Thai฿");
    expect(button("Copy")!.disabled).toBe(true);
    await tick("Foot");
    await tap("Copy to 1 service");
    expect([await staffCost(oil), await staffCost(foot)]).toEqual([10_000, 30_000]);
    expect(copied).toHaveBeenCalledWith("Copied Thai’s costs to 1 service.");
  });

  it("copies nothing over a cost a colleague recorded after I ticked it", async () => {
    const { oil, foot, tick, staffCost, copied } = await dialog();
    await tick("All");
    const now = (await desk.t.run((ctx) => ctx.db.query("serviceCostSchedules").collect())).find((row) => row.serviceId === oil)!;
    await desk.colleagueSaves(recordCosts, { serviceId: oil, from, expected: now._id, reason: "Recount", staff: 15_000, materials: 2_000, tools: 0 });
    await tap("Copy to 2 services");
    expect(document.body.textContent).toContain("Oil: The cost schedule changed.");
    expect([await staffCost(oil), await staffCost(foot)]).toEqual([15_000, undefined]);
    expect(copied).not.toHaveBeenCalled();
    expect(desk.sentTo(copyCosts)).toHaveLength(1);
    expect(button("Copy")!.disabled).toBe(true);
  });
});
