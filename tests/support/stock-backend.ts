/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import schema from "../../convex/schema";
import { jobIsOpen, onClock, type StockClock } from "./stock-clock";
import { countDb } from "./count-reads";
import { STOCK_PEOPLE, type StockPerson, type StockScenario } from "./stock-people";
import { seedStock, stockIdentity } from "./stock-seed";

const CONVEX_MODULES = import.meta.glob("../../convex/**/*.ts");

export type StockFixtureOptions = { scenario?: StockScenario; /** This person works the till only: a cashier, with the stock role. */ cashier?: StockPerson };

/**
 * The database behind tests/browser/stock.html: every query and mutation the page calls runs as the app's own
 * registered Convex function, in memory. Permissions, FIFO costs, lots and corrections are therefore the real ones,
 * and so are scheduled jobs (preparing and posting a count).
 */
export async function createFixtureBackend(options: StockFixtureOptions = {}) {
  const clock: StockClock = { now: 0 };
  return onClock(clock, async () => {
    const t = convexTest(schema, CONVEX_MODULES);
    const { branchId, otherBranchId } = await seedStock(t, clock, options.scenario ?? "day");
    const as = (person: StockPerson) => t.withIdentity(stockIdentity(person));
    const { cashier } = options;
    if (cashier) await t.run(async (ctx) => {
      const grant = (await ctx.db.query("staffGrants").collect()).find((row) => row.email === STOCK_PEOPLE[cashier])!;
      await ctx.db.patch(grant._id, { role: "cashier" });
    });

    /** Whether a job is waiting or running. A failed one is reported, never hidden. */
    async function hasOpenJobs() {
      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      const failed = jobs.find((job) => job.state.kind === "failed");
      if (failed) throw new Error(`Scheduled function ${failed.name} failed`);
      return jobs.some(jobIsOpen);
    }

    return {
      branches: () => ({ branchId, otherBranchId }),
      readFixtureQuery: (person: StockPerson, name: string, args: Record<string, unknown>) =>
        onClock(clock, () => as(person).query(makeFunctionReference<"query">(name), args)),
      /** What one read of the query costs, for the speed measurement (scripts/bench/stock). */
      measureFixtureQuery: (person: StockPerson, name: string, args: Record<string, unknown>) => onClock(clock, async () => {
        const [module, exported] = name.split(":");
        const load = CONVEX_MODULES[`../../convex/${module}.ts`];
        const { _handler } = ((await load()) as Record<string, { _handler: (ctx: unknown, args: unknown) => Promise<unknown> }>)[exported];
        return as(person).run(async (ctx) => {
          const { db, stats } = countDb(ctx.db);
          const identity = { ...stockIdentity(person), issuer: "https://test.clerk.dev", subject: STOCK_PEOPLE[person] };
          await _handler({ ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => identity } }, args);
          return stats;
        });
      }),
      /** The function's result, and whether it left jobs for `settle`. */
      runFixtureMutation: (person: StockPerson, name: string, args: Record<string, unknown>) => onClock(clock, async () => {
        const value: unknown = await as(person).mutation(makeFunctionReference<"mutation">(name), args);
        return { value, scheduled: await hasOpenJobs() };
      }),
      /** Waits until the open jobs, and those they start, have run. */
      settle: () => onClock(clock, async () => {
        while (await hasOpenJobs()) {
          await new Promise((resolve) => { setTimeout(resolve, 0); });
          await t.finishInProgressScheduledFunctions();
        }
      }),
    };
  });
}
