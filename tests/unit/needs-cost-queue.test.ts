import { expect, it } from "vitest";
import { extendQueue, nextInQueue } from "@/components/stock/needs-cost-queue";

const rows = (...ids: string[]) => ids.map((layerId) => ({ layerId }));

it("goes to the next row in the list's order after the saved row left the list", () => {
  expect(nextInQueue(["a", "b", "c"], rows("b", "c"), "a")).toEqual({ next: { layerId: "b" }, skipped: 0 });
});

it("skips rows someone else priced, and counts them", () => {
  expect(nextInQueue(["a", "b", "c", "d"], rows("d"), "a")).toEqual({ next: { layerId: "d" }, skipped: 2 });
  expect(nextInQueue(["a", "b"], rows("a"), "a")).toEqual({ next: null, skipped: 1 });
});

it("never goes back to a row above the one just saved", () => {
  expect(nextInQueue(["a", "b", "c"], rows("a", "b"), "c")).toEqual({ next: null, skipped: 0 });
});

it("keeps rows that left the list and adds the ones a later page brings", () => {
  const queue = ["a", "b"];
  expect(extendQueue(queue, rows("b"))).toBe(queue);
  expect(extendQueue(queue, rows("b", "c"))).toEqual(["a", "b", "c"]);
});
