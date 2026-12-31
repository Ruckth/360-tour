import { describe, expect, it } from "vitest";
import { peopleWords, type Person } from "@/components/admin/notifications/StaffMessages";
import { contactWords, staffApps, staffReasonWords } from "@/components/admin/notifications/words";

const plan = { order: ["line", "email"], use: { line: "turn", email: "turn", whatsapp: "never" } } as const;
const ready = { whatsapp: false, email: true, line: true };
const lineOff = staffApps({ ...plan, order: [...plan.order] }, { whatsapp: false, email: true, line: false }, ready);
const lineOn = staffApps({ ...plan, order: [...plan.order] }, { whatsapp: false, email: true, line: true }, ready);
const both = { line: true, email: true }, lineOnly = { line: true, email: false };
const person = (ref: string, contact: typeof both): Person => ({ ref, refs: [ref], name: "Sample", owner: false, therapist: true, team: false, checkout: false, approve: false, ...contact });

describe("staff contacts while LINE is off", () => {
  it("says why a staff message did not arrive in words that fit staff", () => {
    expect(staffReasonWords("recipient_changed")).toBe("their email or LINE chat changed");
    for (const code of ["not_linked", "person_gone", "not_chosen", "nothing", "nothing_new"]) expect(staffReasonWords(code)).not.toMatch(/guest|did not go out/);
  });

  it("says how a message gets there as things are now", () => {
    expect([contactWords(both, lineOn), contactWords(both, lineOff), contactWords(lineOnly, lineOff)]).toEqual(["LINE linked", "Email, while LINE is off", "Can't be reached while LINE is off"]);
    expect(contactWords({ line: false, email: true }, lineOff)).toBe("Email only");
  });

  it("counts only the people who can be reached now", () => {
    const people = [person("staff:a", both), person("staff:b", lineOnly)];
    const setting = { on: true, people: ["staff:a", "staff:b"] };
    expect([peopleWords("smoved", setting, people, lineOn), peopleWords("smoved", setting, people, lineOff)]).toEqual(["2 people", "1 person"]);
    expect(peopleWords("smoved", { on: true, people: ["staff:b"] }, people, lineOff)).toBe("Nobody can be reached");
  });
});
