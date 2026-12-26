// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { GUIDES } from "./shared/guides";
import { asTestOwner, seedTestBranch } from "./testing/staff.test-support";

const modules = import.meta.glob("./**/*.ts"), guide = "stock.count";
const at = (iso: string) => vi.setSystemTime(new Date(iso));
beforeEach(() => { vi.useFakeTimers(); at("2026-12-26T03:00:00Z"); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = convexTest(schema, modules), owner = await asTestOwner(t, { emailVerified: true, email: "owner@example.com" });
  const cashier = t.withIdentity({ emailVerified: true, email: "cashier@example.com", tokenIdentifier: "issuer|cashier" });
  await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: "cashier@example.com", role: "cashier", branchIds: [await owner.run((ctx) => seedTestBranch(ctx))] });
  await cashier.mutation(api.auth.staffAccess.claimInvite, {});
  const rows = () => t.run((ctx) => ctx.db.query("howToUse").collect());
  return { t, owner, cashier, rows };
}

it("adds up what staff did with a guide, without saying who", async () => {
  const { owner, cashier, rows } = await setup();
  await cashier.mutation(api.settings.howTo.used, { guide, finished: true, helped: true });
  await cashier.mutation(api.settings.howTo.used, { guide, finished: false, helped: false, stuckAt: 2 });
  await owner.mutation(api.settings.howTo.used, { guide, finished: false });
  expect(await owner.query(api.settings.howTo.recent, { guide })).toEqual({ opened: 3, finished: 1, helped: 1, notYet: 1, stuckAt: GUIDES[guide].steps.map((_, step) => Number(step === 2)) });
  const [row, ...more] = await rows();
  expect(more).toEqual([]);
  expect(JSON.stringify(row)).not.toMatch(/cashier|owner|issuer/);
});

it("keeps 30 days: an old day drops out of the total and its row is used again", async () => {
  const { owner, rows } = await setup(), use = () => owner.mutation(api.settings.howTo.used, { guide, finished: true });
  await use();
  // Just before and just after midnight at the resort.
  at("2026-12-26T16:59:00Z"); await use();
  at("2026-12-26T17:01:00Z"); await use();
  expect(await rows()).toHaveLength(2);
  expect(await owner.query(api.settings.howTo.recent, { guide })).toMatchObject({ opened: 3 });
  at("2027-01-25T03:00:00Z");
  expect(await owner.query(api.settings.howTo.recent, { guide })).toMatchObject({ opened: 1 });
  await use();
  expect(await rows()).toHaveLength(2);
  expect(await owner.query(api.settings.howTo.recent, { guide })).toMatchObject({ opened: 2 });
});

it("leaves out a guide or a step that is gone", async () => {
  const { owner, rows } = await setup();
  await owner.mutation(api.settings.howTo.used, { guide: "stock.gone", finished: true });
  expect(await rows()).toEqual([]);
  await owner.mutation(api.settings.howTo.used, { guide, finished: false, helped: false, stuckAt: 99 });
  expect(await owner.query(api.settings.howTo.recent, { guide })).toEqual({ opened: 1, finished: 0, helped: 0, notYet: 1, stuckAt: [] });
});

it("is for people with a role; the totals are for the owner", async () => {
  const { t, cashier, rows } = await setup(), stranger = t.withIdentity({ emailVerified: true, email: "guest@example.com", tokenIdentifier: "issuer|guest" });
  await expect(stranger.mutation(api.settings.howTo.used, { guide, finished: true })).rejects.toThrow();
  await expect(t.mutation(api.settings.howTo.used, { guide, finished: true })).rejects.toThrow();
  await expect(cashier.query(api.settings.howTo.recent, { guide })).rejects.toThrow();
  expect(await rows()).toEqual([]);
});

it("one switch turns guides off for everybody", async () => {
  const { owner, cashier, rows } = await setup();
  expect((await cashier.query(api.auth.staffAccess.myAccess, {})).howTo).toBe(true);
  vi.stubEnv("HOW_TO_GUIDES", "off");
  expect((await owner.query(api.auth.staffAccess.myAccess, {})).howTo).not.toBe(true);
  await cashier.mutation(api.settings.howTo.used, { guide, finished: true });
  expect(await rows()).toEqual([]);
});
