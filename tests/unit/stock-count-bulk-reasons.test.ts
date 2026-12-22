import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { inScope, linesWithoutReason, reasonEntries, reasonGroups, REASON_BATCH, saveReasons, type ReasonEntry } from "@/components/stock/count-bulk-reasons";
import type { CountReviewLine } from "@/components/stock/count-review";

const line = (id: string, diff: number, over: Record<string, unknown> = {}) =>
  ({ _id: id, variantId: `variant_${id}`, label: id, diff, revision: 3, ...over }) as unknown as CountReviewLine;
const ids = (lines: readonly { _id: string }[]) => lines.map((row) => row._id);
const many = (count: number, diff = -1) => Array.from({ length: count }, (_, index) => line(`line_${index}`, diff));

describe("reasonGroups", () => {
  it("offers one row while every line goes the same way", () => {
    expect(reasonGroups([line("a", -1), line("b", -4)])).toEqual([
      { scope: "short", count: 2, reasons: ["damaged", "unrecorded_use", "expired", "entry_error", "other"] },
    ]);
    expect(reasonGroups([line("a", 2)])).toEqual([{ scope: "over", count: 1, reasons: ["found", "entry_error", "other"] }]);
    expect(reasonGroups([])).toEqual([]);
  });

  it("shows each reason once when lines go both ways, the ones that fit every line first", () => {
    expect(reasonGroups([line("a", -1), line("b", -4), line("c", 1)])).toEqual([
      { scope: "all", count: 3, reasons: ["entry_error", "other"] },
      { scope: "short", count: 2, reasons: ["damaged", "unrecorded_use", "expired"] },
      { scope: "over", count: 1, reasons: ["found"] },
    ]);
  });

  it("picks the lines a row stands for", () => {
    const lines = [line("a", -1), line("b", 2)];
    expect(ids(lines.filter(inScope("all")))).toEqual(["a", "b"]);
    expect(ids(lines.filter(inScope("short")))).toEqual(["a"]);
    expect(ids(lines.filter(inScope("over")))).toEqual(["b"]);
  });
});

describe("linesWithoutReason", () => {
  const lots = [line("lot1", -2, { variantId: "serum", lotId: "l1" }), line("lot2", 2, { variantId: "serum", lotId: "l2" })];

  it("leaves out lines with a reason and lots that net to zero", () => {
    expect(ids(linesWithoutReason([line("a", -1), line("b", -1, { reasonCode: "damaged" }), ...lots], true))).toEqual(["a"]);
  });

  it("takes the netting lots too once nothing else is left, for a round with more of them than the server checks", () => {
    expect(ids(linesWithoutReason([line("b", -1, { reasonCode: "damaged" }), ...lots], true))).toEqual(["lot1", "lot2"]);
  });

  it("doesn't call lots netting before every line is known", () => {
    expect(ids(linesWithoutReason(lots, false))).toEqual(["lot1", "lot2"]);
  });
});

describe("reasonEntries", () => {
  it("sends each line's own revision, and a note only when there is one", () => {
    const lines = [line("a", -1, { revision: 4 }), line("b", -1, { revision: 9 })];
    expect(reasonEntries(lines, "damaged")).toEqual([
      { lineId: "a", reasonCode: "damaged", expectedRevision: 4 }, { lineId: "b", reasonCode: "damaged", expectedRevision: 9 },
    ]);
    expect(reasonEntries(lines.slice(0, 1), "other", "Flood")).toEqual([{ lineId: "a", reasonCode: "other", note: "Flood", expectedRevision: 4 }]);
  });
});

describe("saveReasons", () => {
  const refusal = (code: string) => new ConvexError({ code, message: code });
  /** The server: a call goes in whole, or not at all when one of its lines changed. */
  const server = (changed: string[]) => {
    const kept: string[] = [];
    const send = vi.fn(async (entries: ReasonEntry[]) => {
      if (entries.length > REASON_BATCH) throw refusal("INVALID_COUNT_ENTRIES");
      if (entries.some((entry) => changed.includes(entry.lineId))) throw refusal("STALE_COUNT");
      kept.push(...entries.map((entry) => entry.lineId));
    });
    return { send, kept };
  };

  it("sends 120 lines in calls of 50", async () => {
    const { send, kept } = server([]);
    const lines = many(120);
    const done = await saveReasons(reasonEntries(lines, "damaged"), send);
    expect(send.mock.calls.map(([entries]) => entries.length)).toEqual([50, 50, 20]);
    expect(done).toEqual({ saved: ids(lines), refused: [] });
    expect(kept).toEqual(ids(lines));
  });

  it("leaves out only the lines that changed meanwhile, each line saved once", async () => {
    const { send, kept } = server(["line_7", "line_8", "line_60"]);
    const done = await saveReasons(reasonEntries(many(70), "damaged"), send);
    expect(done.refused).toEqual(["line_7", "line_8", "line_60"]);
    expect(done.saved).toHaveLength(67);
    expect(new Set(kept).size).toBe(67);
    expect(kept).toHaveLength(67);
    expect(done.error).toBeUndefined();
  });

  it("stops at a refusal about the round, saying what went in before", async () => {
    const send = vi.fn(async (entries: ReasonEntry[]) => { if (entries[0].lineId === "line_50") throw refusal("COUNT_NOT_IN_REVIEW"); });
    const done = await saveReasons(reasonEntries(many(120), "damaged"), send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(done.saved).toHaveLength(50);
    expect(done.refused).toEqual([]);
    expect(done.error).toMatchObject({ data: { code: "COUNT_NOT_IN_REVIEW" } });
  });

  it("stops when the answer never came (no way to tell which line)", async () => {
    const send = vi.fn(async () => { throw new Error("Connection lost"); });
    const done = await saveReasons(reasonEntries(many(3), "damaged"), send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(done).toMatchObject({ saved: [], refused: [], error: expect.any(Error) });
  });
});
