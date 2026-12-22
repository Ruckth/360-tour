/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import schema from "../../convex/schema";
import { jobIsOpen, onClock, type StockClock } from "./stock-clock";
import type { StockPerson, StockScenario } from "./stock-people";
import { seedStock, stockIdentity } from "./stock-seed";

const CONVEX_MODULES = import.meta.glob("../../convex/**/*.ts");

export type StockFixtureOptions = { scenario?: StockScenario };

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
