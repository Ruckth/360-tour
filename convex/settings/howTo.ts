import { v } from "convex/values";
import { authenticatedMutation, staffAccess, staffQuery } from "../auth/model";
import { flags } from "../lib/env";
import { guideById } from "../shared/guides";
import { refuse } from "../shared/refuse";
import { DAY_MS, RESORT_OFFSET_MS } from "../shared/time";
import { howToCounts } from "./validators";

/** Counts are kept for this many days; after that a day's row is used again. */
const WINDOW_DAYS = 30;
const dayNumber = () => Math.floor((Date.now() + RESORT_OFFSET_MS) / DAY_MS);
const dayLabel = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** Somebody closed a guide: one more in the day's totals. Never who it was. */
export const used = authenticatedMutation({
  args: { guide: v.string(), finished: v.boolean(), helped: v.optional(v.boolean()), /** From 0. */ stuckAt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { guide: id, finished, helped, stuckAt }) => {
    if (!flags.howToGuides()) return null;
    if (!(await staffAccess(ctx)).role) refuse("not_authorized", "Not authorized");
    // A tab from before a release may name a guide or a step that is gone.
    const guide = guideById(id);
    if (!guide) return null;
    const today = dayNumber(), day = dayLabel(today), slot = today % WINDOW_DAYS;
    const row = await ctx.db.query("howToUse").withIndex("by_guide_and_slot", (q) => q.eq("guide", id).eq("slot", slot)).unique();
    const now = row?.day === day ? row.counts : { opened: 0, finished: 0, helped: 0, notYet: 0, stuckAt: [] };
    const stuck = stuckAt === undefined ? undefined : guide.steps[stuckAt] && stuckAt;
    const counts = {
      opened: now.opened + 1,
      finished: now.finished + Number(finished),
      helped: now.helped + Number(helped === true),
      notYet: now.notYet + Number(helped === false),
      stuckAt: stuck === undefined ? now.stuckAt : guide.steps.map((_, step) => (now.stuckAt[step] ?? 0) + Number(step === stuck)),
    };
    if (row) await ctx.db.patch("howToUse", row._id, { day, counts });
    else await ctx.db.insert("howToUse", { guide: id, slot, day, counts });
    return null;
  },
});

/** For the owner: how one guide did in the last 30 days. */
export const recent = staffQuery({
  capability: "manageTeam",
  args: { guide: v.string() },
  returns: howToCounts,
  handler: async (ctx, { guide }) => {
    const oldest = dayLabel(dayNumber() - WINDOW_DAYS + 1);
    const rows = await ctx.db.query("howToUse").withIndex("by_guide_and_slot", (q) => q.eq("guide", guide)).take(WINDOW_DAYS);
    return rows.filter(({ day }) => day >= oldest).reduce((sum, { counts }) => ({
      opened: sum.opened + counts.opened,
      finished: sum.finished + counts.finished,
      helped: sum.helped + counts.helped,
      notYet: sum.notYet + counts.notYet,
      stuckAt: Array.from({ length: Math.max(sum.stuckAt.length, counts.stuckAt.length) }, (_, step) => (sum.stuckAt[step] ?? 0) + (counts.stuckAt[step] ?? 0)),
    }), { opened: 0, finished: 0, helped: 0, notYet: 0, stuckAt: [] as number[] });
  },
});

/** For the owner: what people asked Ask AI how to do that has no guide yet, newest first. */
export const missing = staffQuery({
  capability: "manageTeam",
  args: {},
  returns: v.array(v.object({ topic: v.string(), times: v.number(), lastAt: v.number() })),
  handler: async (ctx) => (await ctx.db.query("howToMissing").withIndex("by_lastAt").order("desc").take(10)).map(({ topic, times, lastAt }) => ({ topic, times, lastAt })),
});
