import { describe, expect, test } from "vitest";
import { beside } from "@/components/admin/in-hand/beside";

const box = (left: number, top: number, width = 100, height = 50) => ({ left, top, width, height });

describe("the place beside the one in the hand", () => {
  // The day: three therapists side by side, time goes down.
  const day = [box(0, 200), box(100, 0), box(100, 160), box(100, 400), box(200, 60), box(200, 300)], held = box(100, 80);
  const goes = (arrow: Parameters<typeof beside>[2], time: "x" | "y" = "y") => beside(held, day, arrow, time);
  test("up and down stay with the therapist, left and right go to the closest time of the next one", () => {
    expect([goes("ArrowUp"), goes("ArrowDown"), goes("ArrowLeft"), goes("ArrowRight")]).toEqual([1, 2, 0, 4]);
  });
  test("a therapist without a place is passed, and at the end nothing happens", () => {
    expect(beside(box(300, 0), day, "ArrowLeft", "y")).toBe(4);
    expect(beside(box(0, 0), [box(200, 0), box(200, 300)], "ArrowRight", "y")).toBe(0);
    expect([beside(box(200, 400), day, "ArrowDown", "y"), beside(box(200, 0), day, "ArrowRight", "y"), beside(held, [], "ArrowUp", "y")]).toEqual([-1, -1, -1]);
  });
  test("where time goes to the right, as in a villa's row, it is the other way round", () => {
    const rows = [box(0, 0, 40), box(150, 0, 40), box(300, 0, 40), box(90, 60, 40), box(400, 60, 40), box(150, 120, 40)], here = box(150, 0, 40);
    expect([beside(here, rows, "ArrowRight", "x"), beside(here, rows, "ArrowLeft", "x"), beside(here, rows, "ArrowDown", "x"), beside(here, rows, "ArrowUp", "x")]).toEqual([2, 0, 3, -1]);
  });
  test("what isn't drawn is no place", () => {
    expect(beside(held, [box(100, 160, 100, 0), box(100, 300)], "ArrowDown", "y")).toBe(1);
  });
});
