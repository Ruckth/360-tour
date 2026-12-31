import { expect, it } from "vitest";
import { soldSearch } from "@/components/admin/sold-search";

const today = "2026-12-31";

it("reads the one box as a day, an exact price or part of a name", () => {
  for (const text of ["2026-12-23", "23/12", "23/12/2026", "23/12/2569", "23 Dec", "Dec 23", "23 december 2026"]) expect(soldSearch(text, today)).toEqual({ date: "2026-12-23" });
  // Without a year, the latest such day.
  expect(soldSearch("2 Jan", "2027-01-01")).toEqual({ date: "2026-01-02" });
  expect(soldSearch("฿1,000", today)).toEqual({ amount: 100000 });
  expect(soldSearch("450.50", today)).toEqual({ amount: 45050 });
  expect(soldSearch("Dao", today)).toEqual({ name: "Dao" });
  expect(soldSearch("31/02", today)).toEqual({ name: "31/02" });
  expect(soldSearch(" D ", today)).toEqual({});
});
