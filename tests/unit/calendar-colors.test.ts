import { describe, expect, it } from "vitest";
import { CALENDAR_COLOR_KEYS, MAX_CALENDAR_COLUMNS, isStoredCalendarColor } from "convex/shared/calendarColors";
import { arrangeColumns, automaticColor, colorMap, dropColumn, eventColor, mergeColumnOrder, moveColumn, storedColor } from "@/lib/admin/calendar-colors";
import { historyChanges } from "@/components/admin/RecordHistoryPanel";

const services = new Map([["svc-massage", "var(--calendar-teal)"]]);
const resources = new Map([["staff-nok", "var(--calendar-violet)"]]);
const status = "var(--color-emerald-500)";

describe("event colour by the chosen meaning", () => {
  it("uses the status colour by default", () => {
    expect(eventColor("status", { status, serviceId: "svc-massage", resourceId: "staff-nok", services, resources })).toBe(status);
  });

  it("uses the service colour when colouring by service", () => {
    expect(eventColor("service", { status, serviceId: "svc-massage", resourceId: "staff-nok", services, resources })).toBe("var(--calendar-teal)");
  });

  it("uses the staff or villa colour when colouring by column", () => {
    expect(eventColor("resource", { status, serviceId: "svc-massage", resourceId: "staff-nok", services, resources })).toBe("var(--calendar-violet)");
  });

  it("falls back to the status colour when the service or column has no colour", () => {
    expect(eventColor("service", { status, serviceId: "svc-unknown", services, resources })).toBe(status);
    expect(eventColor("resource", { status, resourceId: "staff-gone", services, resources })).toBe(status);
    expect(eventColor("resource", { status, services, resources })).toBe(status);
  });
});

describe("stored colours", () => {
  it("maps presets to their theme token and keeps legacy hex colours", () => {
    expect(storedColor("amber")).toBe("var(--calendar-amber)");
    expect(storedColor("#D9908A")).toBe("#D9908A");
    expect(storedColor("not-a-colour")).toBeUndefined();
    expect(storedColor(undefined)).toBeUndefined();
    expect(isStoredCalendarColor("#abc")).toBe(true);
    expect(isStoredCalendarColor("url(x)")).toBe(false);
  });

  it("gives unset items an automatic preset by position, wrapping after the last", () => {
    const colors = colorMap([{ id: "a", color: "pink" }, { id: "b" }, { id: "c", color: null }, { id: "d", color: "#123456" }]);
    expect([...colors.values()]).toEqual(["var(--calendar-pink)", automaticColor(1), automaticColor(2), "#123456"]);
    expect(automaticColor(CALENDAR_COLOR_KEYS.length)).toBe(automaticColor(0));
  });
});

describe("column order and visibility", () => {
  const columns = ["nok", "mali", "arun", "kai"].map((id) => ({ id }));

  it("orders columns by preference, keeps new columns after them and drops hidden ones", () => {
    expect(arrangeColumns(columns, ["kai", "gone", "mali"]).map((c) => c.id)).toEqual(["kai", "mali", "nok", "arun"]);
    expect(arrangeColumns(columns, ["kai"], new Set(["nok"])).map((c) => c.id)).toEqual(["kai", "mali", "arun"]);
  });

  it("moves a column one place and stops at either end", () => {
    const ids = columns.map((c) => c.id);
    expect(moveColumn(ids, "arun", -1)).toEqual(["nok", "arun", "mali", "kai"]);
    expect(moveColumn(ids, "nok", -1)).toEqual(ids);
    expect(moveColumn(ids, "kai", 1)).toEqual(ids);
  });

  it("drops a dragged column onto another's place", () => {
    const ids = columns.map((c) => c.id);
    expect(dropColumn(ids, "kai", "nok")).toEqual(["kai", "nok", "mali", "arun"]);
    expect(dropColumn(ids, "nok", "arun")).toEqual(["mali", "arun", "nok", "kai"]);
    expect(dropColumn(ids, "nok", "missing")).toEqual(ids);
  });
});

describe("saving a new column order", () => {
  it("keeps the slot of a saved column that isn't loaded (archived, outside this range)", () => {
    // Saved: archived "gone" sits second. Loaded now: nok, mali, kai; mali is moved to the front.
    expect(mergeColumnOrder(["nok", "gone", "mali", "kai"], ["mali", "nok", "kai"])).toEqual(["mali", "gone", "nok", "kai"]);
  });

  it("reorders every column of a 202-column staff roster (200 active + 2 archived)", () => {
    const roster = Array.from({ length: 202 }, (_, i) => `s${i}`);
    const moved = moveColumn(roster, "s201", -1);
    expect(mergeColumnOrder(roster, moved)).toEqual(moved);
    expect(MAX_CALENDAR_COLUMNS).toBeGreaterThanOrEqual(202);
  });

  it("keeps every loaded column at the limit, dropping the absent ones furthest down first", () => {
    const loaded = Array.from({ length: 5 }, (_, i) => `on-${i}`);
    // Two absent ids sit between loaded ones; the limit leaves room for one.
    const saved = ["on-0", "gone-a", "on-1", "on-2", "gone-b", "on-3", "on-4"];
    const reordered = [...loaded].reverse();
    expect(mergeColumnOrder(saved, reordered, 6)).toEqual(["on-4", "gone-a", "on-3", "on-2", "on-1", "on-0"]);
    // A roster at the server's own limit plus absent ids still fits it.
    const roster = Array.from({ length: MAX_CALENDAR_COLUMNS }, (_, i) => `s${i}`);
    const merged = mergeColumnOrder(["archived-1", ...roster, "archived-2"], [...roster].reverse());
    expect(merged).toHaveLength(MAX_CALENDAR_COLUMNS);
    expect(new Set(merged)).toEqual(new Set(roster));
  });

  it("adds loaded columns that were never saved after the saved ones", () => {
    expect(mergeColumnOrder(["gone", "nok"], ["dao", "nok"])).toEqual(["gone", "dao", "nok"]);
    expect(mergeColumnOrder([], ["b", "a"])).toEqual(["b", "a"]);
  });
});

describe("villa history", () => {
  it("shows a calendar colour change, with no colour read as Automatic", () => {
    expect(historyChanges({ before: { name: "Lagoon" }, after: { name: "Lagoon", calendarColor: "teal" } })).toEqual([
      { field: "calendarColor", label: "Calendar color", before: "Automatic", after: "Teal" },
    ]);
  });
});
