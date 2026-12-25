import { describe, expect, it } from "vitest";
import {
  answerRows, apart, comparablePhotos, firstView, mapChanges, markedMost, photoGroups, photoPair, shapesFit, tilt, tiltChange, tiltWords, visitMonths,
} from "@/components/admin/customer-visit/views/compare-rules";
import { series, type HealthResult } from "@/components/admin/customer-visit/health/ui/common";

const DAY = 86_400_000;
const photo = (id: string, angle: "back" | "side" | "front" | null, at: number, marks: unknown[] = []) =>
  ({ id, kind: "photo", contentType: "image/jpeg", area: "massage", originalId: null as string | null, angle: angle === "side" ? "left" as const : angle, takenAt: at * DAY, marks });

describe("photos", () => {
  const files = [photo("b1", "back", 1), photo("b2", "back", 20), photo("b3", "back", 40), photo("f1", "front", 30), photo("none", null, 50)];

  it("keeps only photos with an angle, without drawn-on copies, newest first", () => {
    const drawn = { ...photo("copy", "back", 20, [{}]), originalId: "b2" };
    expect(comparablePhotos([...files, drawn, { ...photo("pdf", "back", 2), contentType: "application/pdf" }]).map((file) => file.id)).toEqual(["b3", "f1", "b2", "b1"]);
    // A drawn photo with no original left is still shown.
    expect(comparablePhotos([drawn]).map((file) => file.id)).toEqual(["copy"]);
    // Opened on the copy, it stands where its original stood.
    expect(comparablePhotos([...files, drawn], ["copy"]).map((file) => file.id)).toEqual(["b3", "f1", "copy", "b1"]);
    // Another photo of the same day and angle is not mistaken for the original.
    expect(comparablePhotos([photo("twin", "back", 20), { ...drawn, originalId: "gone" }]).map((file) => file.id).sort()).toEqual(["copy", "twin"]);
  });

  it("groups by activity and angle, and tells shapes apart", () => {
    const other = { ...photo("h1", "back", 5), area: "health_check" };
    expect(photoGroups(comparablePhotos([...files, other])).map((group) => group.key)).toEqual(["health_check|back", "massage|front", "massage|back"]);
    expect(shapesFit(0.75, 0.76)).toBe(true);
    expect(shapesFit(0.75, 4 / 3)).toBe(false);
  });

  it("counts days apart by the resort's calendar", () => {
    const evening = Date.parse("2026-12-01T23:00:00+07:00");
    expect(apart(evening, Date.parse("2026-12-02T01:00:00+07:00"))).toBe("1 day apart");
    expect(apart(evening, Date.parse("2026-12-01T01:00:00+07:00"))).toBe("Same day");
  });

  it("puts the older one first and needs two", () => {
    const back = comparablePhotos(files).filter((file) => file.angle === "back");
    expect(photoPair(back)!.map((file) => file.id)).toEqual(["b2", "b3"]);
    expect(photoPair(back, ["b1"])!.map((file) => file.id)).toEqual(["b1", "b3"]);
    expect(photoPair(back, ["b3"])!.map((file) => file.id)).toEqual(["b2", "b3"]);
    expect(photoPair(back, ["b3", "b1"])!.map((file) => file.id)).toEqual(["b1", "b3"]);
    expect(photoPair(back, ["b1", "b1"])!.map((file) => file.id)).toEqual(["b1", "b3"]);
    expect(photoPair([back[0]])).toBeNull();
    expect(apart(0, 100 * DAY)).toBe("3 months apart");
    expect(apart(0, DAY)).toBe("1 day apart");
  });

  it("measures a placed line in the picture's own shape and never judges it", () => {
    const level = [{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.3 }] as const;
    const up = [{ x: 0.8, y: 0.28 }, { x: 0.2, y: 0.3 }] as const;
    expect(tiltWords(level, 0.75)).toBe("Level in the picture");
    expect(tilt(up, 1)).toEqual({ degrees: 1.9, higher: "right" });
    expect(tilt(up, 0.5).degrees).toBeGreaterThan(3);
    expect(tiltWords(up, 1)).toBe("1.9° from level, higher on the right of the picture");
    expect(tiltChange({ line: up, ratio: 1 }, { line: level, ratio: 1 })).toBe("1.9° less tilt than before");
    expect(tiltChange({ line: level, ratio: 1 }, { line: level, ratio: 1 })).toBe("The same tilt on both");
    expect(tiltChange({ line: up, ratio: 1 }, { line: [up[1], { x: 0.8, y: 0.32 }], ratio: 1 })).toBe("Now higher on the left, before on the right");
  });
});

describe("answers on two dates", () => {
  const questions = [{ key: "a", label: "Pressure", type: "choice" }, { key: "b", label: "Surgery", type: "yesNo" }, { key: "s", label: "Sign", type: "signature" }];

  it("keeps a closed set in its place and calls a question that was never asked new", () => {
    const older = { questions: [questions[0]], answers: { a: "Firm" }, hidden: [] };
    const newer = { questions, answers: { a: "Firm", b: true }, hidden: [] };
    expect(answerRows(older, newer).map((row) => row.state)).toEqual(["same", "new"]);
    const closed = { questions: [], answers: {}, hidden: [] };
    expect(answerRows(older, closed)).toEqual([{ key: "a", label: "Pressure", before: "Firm", after: "Not shown to you", state: "unknown" }]);
    expect(answerRows(closed, newer).map((row) => row.state)).toEqual(["unknown", "unknown"]);
  });

  it("says a change only where both sides can be read", () => {
    const older = { questions, answers: { a: "Firm" }, hidden: ["b"] };
    const newer = { questions, answers: { a: "Gentle", b: false }, hidden: [] };
    expect(answerRows(older, newer)).toEqual([
      { key: "a", label: "Pressure", before: "Firm", after: "Gentle", state: "changed" },
      { key: "b", label: "Surgery", before: "Not shown", after: "No", state: "unknown" },
    ]);
    expect(answerRows(undefined, newer).map((row) => row.state)).toEqual(["unknown", "unknown"]);
  });
});

describe("visits and body maps", () => {
  const spot = (zone: string, mark: "focus" | "avoid") => ({ side: "back" as const, zone, mark });
  const visits = [
    { date: "2026-12-02", what: "Massage", map: { spots: [spot("sho-L", "focus"), spot("knee-R", "avoid")] } },
    { date: "2026-11-14", what: "Massage", map: { spots: [spot("sho-L", "focus"), spot("sho-L", "focus")] } },
    { date: "2026-11-14", what: "Health check" },
    { date: "2026-10-01", what: "Massage" },
  ];

  it("counts the visits that marked a place, not the taps", () => {
    expect(markedMost(visits, "focus")).toEqual({ of: 2, places: [{ name: "Left shoulder", times: 2 }] });
    expect(markedMost(visits, "avoid").places).toEqual([{ name: "Right back of knee", times: 1 }]);
  });

  it("says what changed on the map without judging it", () => {
    expect(mapChanges([spot("sho-L", "focus"), spot("neck", "avoid")], [spot("low", "focus"), spot("neck", "avoid")]))
      .toEqual(["Focus added: Lower back", "Focus no longer marked: Left shoulder"]);
    expect(mapChanges([spot("neck", "avoid")], [spot("neck", "avoid")])).toEqual([]);
  });

  it("counts days per month and kind", () => {
    expect(visitMonths(visits)).toEqual({
      months: ["2026-10", "2026-11", "2026-12"],
      rows: [{ what: "Massage", counts: [1, 1, 1] }, { what: "Health check", counts: [0, 1, 0] }],
    });
  });
});

describe("numbers over time", () => {
  const result = (date: string, kind: "vitals" | "scan", values: [string, number][]) =>
    ({ date, kind, values: values.map(([key, value]) => ({ key, label: key, value, unit: "" })) }) as unknown as HealthResult;

  it("leaves a gap, never a zero, where a result of the same kind did not measure it", () => {
    // Newest first, as the server answers.
    const results = [result("2026-12-01", "vitals", [["pulse", 70]]), result("2026-11-01", "scan", [["fat", 20]]), result("2026-10-01", "vitals", [["temp", 36]]), result("2026-09-01", "vitals", [["pulse", 80]])];
    expect(series(results, "pulse")).toEqual([{ date: "2026-09-01", value: 80 }, { date: "2026-12-01", value: 70, gap: true }]);
    // A body scan never measures pulse, so it breaks nothing.
    expect(series(results.filter((item) => item.date !== "2026-10-01"), "pulse")).toEqual([{ date: "2026-09-01", value: 80 }, { date: "2026-12-01", value: 70 }]);
  });
});

describe("the first view", () => {
  it("is the last one used here, else the one from Settings, else the usual one", () => {
    const views = ["two", "slide", "all"] as const;
    expect(firstView(views, "all", "slide")).toBe("all");
    expect(firstView(views, "gone", "slide")).toBe("slide");
    expect(firstView(views, null, undefined)).toBe("two");
  });
});
