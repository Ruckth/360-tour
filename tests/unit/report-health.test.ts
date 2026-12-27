import { describe, expect, it } from "vitest";
import { healthNotes, notReadyNote, VISITS } from "@/components/admin/report-health";

const none = { ready: true, updating: 0, late: [], fixes: [] };
const fix = { title: "Order #7", was: 50_000, now: 40_000, at: Date.parse("2026-11-10T05:00:00Z") };

describe("what stands beside the figures", () => {
  it("is nothing when they are complete and right", () => expect(healthNotes(none)).toEqual([]));

  it("puts sales that are missing their last change first, by name when all can be named", () => {
    const notes = healthNotes({ ...none, updating: 1, late: [{ title: "Order #40" }, { title: "Stay ABC" }], fixes: [fix] });
    expect(notes.map((note) => note.key)).toEqual(["late", "updating", "fixes"]);
    expect(notes[0]).toMatchObject({ warning: true, title: "2 sales are not up to date" });
    expect(notes[0]!.text).toContain("Order #40, Stay ABC");
    expect(notes[1]!.text).toContain("1 sale changed");
  });

  it("counts every one when there are too many to name, or no names may be shown", () => {
    const many = healthNotes({ ...none, late: Array.from({ length: 33 }, (_, index) => (index < 20 ? { title: `Order #${index}` } : {})) })[0]!;
    expect(many.title).toBe("33 sales are not up to date");
    expect(many.text).toMatch(/^The last change on these sales isn’t counted here yet/);
    expect(healthNotes({ ...none, late: [{}] })[0]!.text).toMatch(/^The last change on this sale /);
  });

  it("speaks of visits and fees on Profitability, and says what its amounts are", () => {
    const [late, updating, fixes] = healthNotes({ ...none, late: [{}, {}], updating: 1, fixes: [{ was: 1, now: 2, at: fix.at }] }, VISITS);
    expect(late).toMatchObject({ title: "2 visits and fees are not up to date", text: expect.stringContaining("on these visits and fees isn’t counted") as string });
    expect(updating!.text).toBe("1 visit or fee changed a moment ago and is being added now.");
    expect(fixes!.text).toContain("revenue before VAT, less the costs recorded on the visit");
    expect(fixes!.lines![0]).toContain("A visit or fee");
    expect([late!.text, updating!.text, fixes!.text, notReadyNote(VISITS).text].join()).not.toMatch(/sale/i);
    expect(notReadyNote().text).toContain("Every past sale");
  });

  it("lists 20 corrections and says when there are more", () => {
    const [few] = healthNotes({ ...none, fixes: Array.from({ length: 20 }, () => fix) });
    expect(few).toMatchObject({ title: "20 figures were corrected" });
    const [many] = healthNotes({ ...none, fixes: Array.from({ length: 21 }, () => fix) });
    expect(many).toMatchObject({ title: "More than 20 figures were corrected" });
    expect(many!.lines).toHaveLength(20);
  });
});
