import { describe, expect, it } from "vitest";
import { checkValues, readNumber, veryDifferent } from "convex/shared/healthResults";
import { parseScan, tiltDegrees, type Word } from "@/components/admin/customer-visit/health/scan-parse";

/** Invented printout lines, as the reader hands them over. */
const line = (text: string, confidence = 95): Word[] => text.split(" ").map((word, index) => ({ text: word, confidence, bbox: { x0: index, y0: 0, x1: index + 1, y1: 1 } }));
const values = (...lines: Word[][]) => Object.fromEntries(Object.entries(parseScan(lines).found).map(([key, read]) => [key, read.value]));

describe("reading a body scan printout", () => {
  it("takes the one number after each name", () => {
    expect(values(
      line("Weight 72.4 kg (55.0 - 74.0)"), line("Skeletal Muscle Mass 30.1 kg"), line("Body Fat Mass 15.2 kg"), line("Segmental Lean Analysis"),
      line("Percent Body Fat 21.0 %"), line("Visceral Fat Level 7"), line("Right Arm 2.91 kg 102%"), line("| Trunk 23.4kg +0.3 kg"),
    )).toEqual({ weight: 72.4, muscle: 30.1, fat: 21, visc: 7, ra: 2.91, tr: 23.4 });
  });

  it("says what it could not read instead of guessing", () => {
    const read = parseScan([
      line("Weight 72.4 71.0"), // two numbers
      line("Percent Body Fat 21.0", 40), // the reader was unsure
      line("Visceral Fat Level 70"), // outside the box's limits
      line("Segmental Lean Analysis"), line("Trunk 23.4 kg"), line("Trunk 25.4 kg"), // two readings
      line("Left Arm -- kg"),
    ]);
    expect(read.found).toEqual({});
    expect(read.unread).toEqual(expect.arrayContaining(["weight", "fat", "visc", "tr", "la", "muscle"]));
  });

  it("never takes a target, a previous or another kind of weight for the person's", () => {
    for (const text of ["Target Weight 65.0 kg", "Ideal weight 66.0", "Previous Weight 74.0", "Lean weight 55.0", "Dry Lean Mass Weight 41.0"]) {
      expect(values(line(text)), text).toEqual({});
    }
  });
});

describe("typed numbers", () => {
  it("keeps a lab's range as printed and refuses a reversed one or a double row", () => {
    const row = { key: "", label: " Glucose ", value: 95, unit: "mg/dL", low: 70, high: 100 };
    expect(checkValues("lab", [row])).toEqual({ values: [{ key: "glucose|mg/dl", label: "Glucose", value: 95, unit: "mg/dL", low: 70, high: 100 }] });
    expect(checkValues("lab", [{ ...row, low: 101 }])).toHaveProperty("error");
    expect(checkValues("lab", [row, row])).toHaveProperty("error");
  });

  it("asks about a large change only", () => {
    expect(veryDifferent("weight", 90, 72)).toBe(true);
    expect(veryDifferent("weight", 73, 72)).toBe(false);
    expect(veryDifferent("glucose|mg/dl", 200, 95)).toBe(true);
    expect(veryDifferent("glucose|mg/dl", 99, 95)).toBe(false);
  });
});

describe("what the reader leaves out", () => {
  const lean = line("Segmental Lean Analysis");
  it.each([
    ["another unit", ["Weight 159.6 lb"]],
    ["kilograms in the percent box", ["Body Fat 15.2 kg"]],
    ["no unit", ["Weight 72.4"]],
    ["a letter inside a number", ["Weight 6S.2 kg 72.0 kg"]],
    ["a split number", ["Weight 72 .4 kg"]],
    ["a comma for a dot", ["Weight 72,4 kg"]],
    ["a goal", ["Weight Goal 65.0 kg"]],
    ["a target", ["Weight target 65.0 kg"]],
    ["a change", ["Weight change 1.2 kg"]],
  ])("%s", (_, texts) => {
    expect(values(...texts.map(text => line(text)))).toEqual({});
  });

  it("takes a limb for muscle only under a muscle title", () => {
    const arm = line("Right Arm 1.2 kg");
    expect(values(arm)).toEqual({});
    expect(values(line("Segmental Fat Analysis"), arm)).toEqual({});
    expect(values(line("Segmental Lean Analysis Segmental Fat Analysis"), arm)).toEqual({});
    expect(values(lean, arm)).toEqual({ ra: 1.2 });
  });

  it("measures how far a photo is turned", () => {
    const baseline = (degrees: number) => ({ x0: 0, y0: 100, x1: 400, y1: 100 + 400 * Math.tan(degrees * Math.PI / 180) });
    expect(tiltDegrees([baseline(0), baseline(0.2), baseline(-0.1)])).toBeCloseTo(0, 1);
    expect(tiltDegrees([baseline(1.8), baseline(2), baseline(1.9)])).toBeCloseTo(1.9, 1);
    expect(tiltDegrees([baseline(0)])).toBeNull();
  });
});

describe("a comma in a typed number", () => {
  it("is a thousands separator in the right places only", () => {
    expect([readNumber("250,000"), readNumber("1,234.5"), readNumber("-12"), readNumber(" 36.6 ")]).toEqual([250000, 1234.5, -12, 36.6]);
    for (const text of ["36,6", "0,500", "25,0000", "1,23", ",5", "1.234,5"]) expect(readNumber(text), text).toBe("comma");
    for (const text of ["", "abc", "< 5", "12a"]) expect(readNumber(text), text).toBeNull();
  });

  it("is refused on the server too, for a result and for a range", () => {
    expect(checkValues("lab", [{ key: "", label: "Invented test", value: "12,5", unit: "x" }])).toEqual({ error: "Use a dot for decimals." });
    expect(checkValues("lab", [{ key: "", label: "Invented test", value: "250,000", unit: "x" }])).toMatchObject({ values: [{ value: 250000 }] });
  });
});
