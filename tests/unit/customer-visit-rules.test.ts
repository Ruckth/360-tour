import { describe, expect, it } from "vitest";
import { cleanCustomerAccess, closesDesk, CUSTOMER_PERMISSIONS, customerPermissionsFor } from "convex/shared/customerPermissions";
import { CUSTOMER_PERMISSION_GROUPS } from "@/components/admin/customer-visit/permission-labels";
import { lostStaffCapabilities, staffCapabilities } from "convex/shared/staffTypes";
import { resortDateTime, resortDayRange } from "convex/shared/time";
import {
  activityByKey, activityForService, CARD_IDS, GENERAL_ACTIVITY, morePrivate, PRESET_ACTIVITIES, PRESET_FORMS, presetOpensFor, startsDuringHold, STAY_ACTIVITY, stepsFor, VISIT_CARDS, type ActivityConfig,
} from "convex/shared/visitActivities";
import { parseVisitKey, visitKey } from "convex/shared/visitKey";
import {
  activityForms, currentStep, formDue, isMyTurn, isOwnStep, missingBeforeStart, stepStates, visitClosed, visitStarted, warningActive, type VisitFacts,
} from "convex/shared/visitSteps";
import type { Id } from "convex/_generated/dataModel";

const service = (name: string, id = "s1") => ({ _id: id as Id<"services">, name });
const facts = (more: Partial<VisitFacts> = {}): VisitFacts => ({ status: "booked", paid: false, registered: false, keyGiven: false, ...more });
const massage = activityByKey(PRESET_ACTIVITIES, "massage");
const DATE = "2026-11-10";

describe("customer permissions", () => {
  it("gives the owner everything, and nobody else anything without a list", () => {
    expect(customerPermissionsFor("owner", undefined)).toEqual([...CUSTOMER_PERMISSIONS]);
    expect(customerPermissionsFor("owner", [])).toEqual([...CUSTOMER_PERMISSIONS]);
    for (const role of ["manager", "cashier", null] as const) expect(customerPermissionsFor(role, undefined)).toEqual([]);
    expect(customerPermissionsFor(null, ["care"])).toEqual([]);
  });

  it("gives a list what it says, and a manager always money and refund", () => {
    expect(customerPermissionsFor("cashier", ["note", "care"])).toEqual(["care", "note"]);
    expect(customerPermissionsFor("cashier", [])).toEqual([]);
    expect(customerPermissionsFor("manager", [])).toEqual(["money", "refund"]);
    expect(customerPermissionsFor("manager", ["care"])).toEqual(["care", "money", "refund"]);
    // None of them opens another: seeing is separate from adding.
    expect(customerPermissionsFor("cashier", ["photoAdd", "healthAdd", "openAll"])).toEqual(["healthAdd", "photoAdd", "openAll"]);
  });

  it("closes the desk only for a list without money", () => {
    expect(closesDesk("cashier", [])).toBe(true);
    expect(closesDesk("cashier", ["care", "openAll"])).toBe(true);
    expect(closesDesk("cashier", ["money"])).toBe(false);
    expect(closesDesk("cashier", undefined)).toBe(false);
    expect(closesDesk("manager", [])).toBe(false);
    expect(closesDesk("owner", [])).toBe(false);
    expect(closesDesk(null, [])).toBe(false);
  });

  it("saves each switch once in one order, and Settings shows every switch once", () => {
    expect(cleanCustomerAccess(["note", "care", "note"])).toEqual(["care", "note"]);
    expect(CUSTOMER_PERMISSION_GROUPS.flatMap((group) => group.permissions.map(({ key }) => key)).sort()).toEqual([...CUSTOMER_PERMISSIONS].sort());
  });
});

/** The exact answers of main before the visit page, key order included. */
const BEFORE = {
  owner: '{"checkout":true,"approve":true,"operations":true,"manageTeam":true,"settings":true,"bookings":true,"guestRegistration":true,"services":true,"customers":true,"orders":true,"chats":true,"properties":true,"roster":true,"reports":true}',
  manager: '{"checkout":true,"approve":true,"operations":true,"manageTeam":false,"settings":false,"bookings":true,"guestRegistration":true,"services":true,"customers":true,"orders":true,"chats":true,"properties":true,"roster":true,"reports":true}',
  cashier: '{"checkout":true,"approve":false,"operations":false,"manageTeam":false,"settings":false,"bookings":false,"guestRegistration":false,"services":false,"customers":false,"orders":false,"chats":false,"properties":false,"roster":false,"reports":false}',
  none: '{"checkout":false,"approve":false,"operations":false,"manageTeam":false,"settings":false,"bookings":false,"guestRegistration":false,"services":false,"customers":false,"orders":false,"chats":false,"properties":false,"roster":false,"reports":false}',
};

describe("staff capabilities with a list", () => {
  it("answers byte for byte as before without one, and with money and any customer in it", () => {
    for (const role of ["owner", "manager", "cashier"] as const) {
      expect(JSON.stringify(staffCapabilities(role))).toBe(BEFORE[role]);
      expect(JSON.stringify(staffCapabilities(role, undefined))).toBe(BEFORE[role]);
      expect(JSON.stringify(staffCapabilities(role, ["money", "openAll"]))).toBe(BEFORE[role]);
    }
    expect(JSON.stringify(staffCapabilities(null))).toBe(BEFORE.none);
    expect(JSON.stringify(staffCapabilities(null, []))).toBe(BEFORE.none);
    // A manager never loses the desk, only chats and leads, which are about any customer.
    for (const list of [[], ["money"]] as const) expect(staffCapabilities("manager", list)).toEqual({ ...JSON.parse(BEFORE.manager), chats: false });
    expect(lostStaffCapabilities("manager", "cashier")).not.toContain("checkout");
  });

  it("closes everything but the visit page for a list without money", () => {
    const { customerVisit, ...desk } = staffCapabilities("cashier", ["care", "refund", "openAll"]);
    expect(customerVisit).toBe(true);
    expect(JSON.stringify(desk)).toBe(BEFORE.none);
  });
});

describe("the resort day", () => {
  it("starts and ends at resort midnight, whatever the server's own day is", () => {
    const start = Date.UTC(2026, 10, 9, 17); // 00:00 on the 10th at the resort
    const day = { date: DATE, start, end: start + 86_400_000 };
    expect(resortDayRange(start)).toEqual(day);
    expect(resortDayRange(start + 86_399_999)).toEqual(day);
    expect(resortDayRange(start - 1).date).toBe("2026-11-09");
    expect(resortDayRange(start + 86_400_000).date).toBe("2026-11-11");
    expect(resortDateTime(DATE, "00:00")).toBe(start);
  });
});

describe("a visit's address", () => {
  it("reads back what it writes", () => {
    for (const visit of [{ kind: "appointment", appointmentId: "k17abc" }, { kind: "stay", bookingId: "j9xyz", date: DATE }] as const) {
      expect(parseVisitKey(visitKey(visit))).toEqual(visit);
    }
    expect(visitKey({ kind: "stay", bookingId: "j9xyz", date: DATE })).toBe("b_j9xyz_2026-11-10");
  });
  it("refuses anything else", () => {
    for (const value of ["", "a_", "k17abc", "a_k17/../x", "a_k17 b", "b_j9xyz", "b_j9xyz_2026-02-30", "b_j9xyz_2026-11-10_x", "c_k17", `a_${"x".repeat(300)}`, undefined, null, 5, ["a_k1"]]) {
      expect(parseVisitKey(value), String(value)).toBeNull();
    }
  });
});

describe("built-in activities and forms", () => {
  it("are complete: unique keys, every card once, every form step with its form", () => {
    expect(PRESET_ACTIVITIES.map(({ key }) => key)).toEqual(["massage", "health", STAY_ACTIVITY, GENERAL_ACTIVITY]);
    expect(new Set(PRESET_FORMS.map(({ key }) => key)).size).toBe(PRESET_FORMS.length);
    expect(Object.keys(VISIT_CARDS).sort()).toEqual([...CARD_IDS].sort());
    for (const activity of PRESET_ACTIVITIES) {
      expect(activity.cards.map(({ id }) => id).sort(), activity.key).toEqual([...CARD_IDS].sort());
      expect(new Set(activity.steps.map(({ id }) => id)).size, activity.key).toBe(activity.steps.length);
      expect(activity).toMatchObject({ archived: false, revision: 0, saved: false, gate: true });
      for (const step of activity.steps) expect(step.kind === "form", `${activity.key}.${step.id}`).toBe(step.formKey !== undefined && PRESET_FORMS.some(({ key }) => key === step.formKey));
    }
    for (const form of PRESET_FORMS) {
      expect(new Set(form.questions.map(({ key }) => key)).size, form.key).toBe(form.questions.length);
      for (const key of form.activityKeys) expect(PRESET_ACTIVITIES.some((activity) => activity.key === key), form.key).toBe(true);
      for (const question of form.questions) expect(question.type === "choice", `${form.key}.${question.key}`).toBe(question.choices !== undefined);
      // A Yes that becomes a warning is about health.
      for (const question of form.questions.filter(({ warning }) => warning)) expect(question).toMatchObject({ type: "yesNo", sensitivity: "health" });
    }
  });

  it("open for the right services: a saved list first, then the name, else General", () => {
    expect(activityForService(PRESET_ACTIVITIES, service("Thai Massage")).key).toBe("massage");
    expect(activityForService(PRESET_ACTIVITIES, service("Full HEALTH CHECK")).key).toBe("health");
    expect(activityForService(PRESET_ACTIVITIES, service("Facial")).key).toBe(GENERAL_ACTIVITY);
    expect(activityForService(PRESET_ACTIVITIES, null).key).toBe(GENERAL_ACTIVITY);
    const saved: ActivityConfig = { ...massage, key: "face", name: "Face", saved: true, serviceIds: ["s1" as Id<"services">] };
    expect(activityForService([...PRESET_ACTIVITIES, saved], service("Thai Massage")).key).toBe("face");
    expect(activityForService([...PRESET_ACTIVITIES, { ...saved, archived: true }], service("Thai Massage")).key).toBe("massage");
    // Once saved, its own list decides, not its words.
    const emptied = PRESET_ACTIVITIES.map((activity) => activity.key === "massage" ? { ...activity, saved: true } : activity);
    expect(activityForService(emptied, service("Thai Massage")).key).toBe(GENERAL_ACTIVITY);
    expect(presetOpensFor("general", service("Thai Massage"))).toBe(false);
    expect(activityByKey(PRESET_ACTIVITIES, "gone").key).toBe(GENERAL_ACTIVITY);
  });

  it("leave out steps meant for other services, and steps switched off", () => {
    const health = activityByKey(PRESET_ACTIVITIES, "health");
    expect(stepsFor(health, service("Full health check")).map(({ id }) => id)).toEqual(["questions", "vitals", "scan", "blood", "review", "pay"]);
    expect(stepsFor(health, service("Body scan")).map(({ id }) => id)).toEqual(["questions", "scan", "pay"]);
    const own = { steps: health.steps.map((step) => step.id === "vitals" ? { ...step, onlyServiceIds: ["s2" as Id<"services">] } : { ...step, on: step.id !== "pay" }) };
    expect(stepsFor(own, service("Full health check")).map(({ id }) => id)).toEqual(["questions", "scan", "blood", "review"]);
    expect(stepsFor(own, service("Body scan", "s2")).map(({ id }) => id)).toEqual(["questions", "vitals", "scan"]);
  });

  it("start during a hold only when a saved activity lists the service and allows it", () => {
    const id = "s1" as Id<"services">;
    const health = activityByKey(PRESET_ACTIVITIES, "health"), saved = { ...health, saved: true, serviceIds: [id], allowedDuringHold: true };
    // Off until someone switches it on in Settings.
    expect(PRESET_ACTIVITIES.filter((activity) => activity.allowedDuringHold)).toEqual([]);
    expect(startsDuringHold([saved], "health", id, false)).toBe(true);
    expect(startsDuringHold([saved], "health", id, true)).toBe(false);
    expect(startsDuringHold([{ ...health, serviceIds: [id] }], "health", id, false)).toBe(false);
    expect(startsDuringHold([saved], "health", "s2" as Id<"services">, false)).toBe(false);
    expect(startsDuringHold([{ ...saved, archived: true }], "health", id, false)).toBe(false);
    expect(startsDuringHold([saved, { ...massage, saved: true }], "massage", id, false)).toBe(false);
    expect(startsDuringHold([saved, { ...massage, saved: true, serviceIds: [id] }], "health", id, false)).toBe(false);
  });

  it("only ever become more private", () => {
    expect(morePrivate("plain", "care")).toBe("care");
    expect(morePrivate("health", "plain")).toBe("health");
    expect(morePrivate("care", "care")).toBe("care");
  });
});

describe("the step that is now", () => {
  const steps = stepsFor(massage, service("Thai Massage"));
  const states = (more: Partial<VisitFacts>, recorded: Parameters<typeof stepStates>[2] = []) => stepStates(steps, facts(more), recorded).map(({ state }) => state);

  it("follows the appointment, the page's own steps and the bill", () => {
    expect(currentStep(steps, facts(), [])?.id).toBe("arrive");
    expect(currentStep(steps, facts({ status: "arrived" }), [])?.id).toBe("body");
    expect(currentStep(steps, facts({ status: "arrived" }), [{ id: "body", state: "done" }])?.id).toBe("run");
    expect(currentStep(steps, facts({ status: "in_service" }), [])?.id).toBe("run");
    expect(currentStep(steps, facts({ status: "completed" }), [])?.id).toBe("note");
    expect(currentStep(steps, facts({ status: "completed" }), [{ id: "note", state: "skipped" }])?.id).toBe("pay");
    expect(currentStep(steps, facts({ status: "completed", paid: true }), [{ id: "note", state: "done" }])).toBeNull();
    expect(currentStep(steps, facts({ status: "cancelled" }), [])).toBeNull();
    expect(currentStep(steps, facts({ status: "no_show" }), [])).toBeNull();
  });

  it("never believes a record about a step another record owns", () => {
    expect(states({}, [{ id: "arrive", state: "done" }, { id: "run", state: "done" }, { id: "pay", state: "skipped" }])).toEqual(["open", "open", "open", "open", "open"]);
    expect(steps.filter(isOwnStep).map(({ id }) => id)).toEqual(["body", "note"]);
  });

  it("marks an own step before the treatment as missed once it started", () => {
    expect(states({ status: "in_service" })).toEqual(["done", "missed", "running", "open", "open"]);
    expect(states({ status: "completed", paid: true }, [{ id: "body", state: "done" }])).toEqual(["done", "done", "done", "open", "done"]);
  });

  it("reads a stay's steps from the register, the key and the money", () => {
    const stay = stepsFor(activityByKey(PRESET_ACTIVITIES, STAY_ACTIVITY), null);
    expect(stepStates(stay, facts({ registered: true, keyGiven: true, paid: true }), []).map(({ step, state }) => `${step.id}:${state}`)).toEqual(["car:open", "register:done", "bal:done", "key:done", "note:open"]);
  });

  it("is my turn only with the switch for it, and not to start during a hold", () => {
    const run = steps.find(({ kind }) => kind === "run")!;
    expect(isMyTurn(run, ["treat"])).toBe(true);
    expect(isMyTurn(run, ["book", "note"])).toBe(false);
    expect(isMyTurn(run, ["treat"], true)).toBe(false);
    expect(isMyTurn(steps[0], ["book"], true)).toBe(true);
    expect(isMyTurn(null, ["treat"])).toBe(false);
  });

  it("knows closed and started", () => {
    expect((["booked", "arrived", "in_service", "completed", "cancelled", "no_show"] as const).map((status) => [visitClosed(status), visitStarted(status)]))
      .toEqual([[false, false], [false, false], [false, true], [false, true], [true, false], [true, false]]);
  });
});

describe("what is missing before a start", () => {
  const answered = (formKey: string, date: string, complete = true, thisVisit = date === DATE) => ({ formKey, date, complete, thisVisit });

  it("asks again each visit, each year, once or never", () => {
    const due = (again: "visit" | "year" | "once" | "never", date?: string, complete = true) => formDue({ key: "f", again }, date ? answered("f", date, complete) : undefined, DATE);
    expect([due("visit"), due("year"), due("once"), due("never")]).toEqual([true, true, true, false]);
    expect([due("visit", DATE), due("visit", "2026-11-09")]).toEqual([false, true]);
    expect([due("year", "2025-11-10"), due("year", "2025-11-09")]).toEqual([false, true]);
    expect(due("once", "2020-01-01")).toBe(false);
    expect([due("visit", DATE, false), due("once", DATE, false)]).toEqual([true, true]);
  });

  it("asks an \"every visit\" form again on a second visit the same day", () => {
    expect(formDue({ key: "f", again: "visit" }, answered("f", DATE, true, false), DATE)).toBe(true);
    expect(formDue({ key: "f", again: "year" }, answered("f", DATE, true, false), DATE)).toBe(false);
  });

  it("names the customer's forms, not the ones staff fill in", () => {
    expect(missingBeforeStart(PRESET_FORMS, "massage", [], DATE).map(({ key }) => key)).toEqual(["massageq", "massagec"]);
    expect(missingBeforeStart(PRESET_FORMS, "massage", [answered("massageq", DATE), answered("massagec", "2026-01-05")], DATE)).toEqual([]);
    expect(missingBeforeStart(PRESET_FORMS, "health", [], DATE)).toEqual([]);
    expect(missingBeforeStart(PRESET_FORMS, "general", [], DATE)).toEqual([]);
  });

  it("counts a Must answer form as due each visit even when it is only a step", () => {
    const forms = PRESET_FORMS.map((form) => ({ ...form, mustAnswer: form.key === "healthq" || form.key === "review" }));
    expect(missingBeforeStart(forms, "health", [], DATE)).toEqual([{ key: "healthq", name: "Health questions", mustAnswer: true }]);
    expect(missingBeforeStart(forms, "health", [answered("healthq", DATE)], DATE)).toEqual([]);
  });

  it("leaves out archived forms", () => {
    expect(activityForms(PRESET_FORMS.map((form) => ({ ...form, archived: form.key === "massageq" })), "massage").map(({ key }) => key)).toEqual(["massagec"]);
  });

  it("runs a rule on its days only", () => {
    const rule = { open: true, from: "2026-11-10", until: "2026-11-12" };
    expect(["2026-11-09", "2026-11-10", "2026-11-12", "2026-11-13"].map((date) => warningActive(rule, date))).toEqual([false, true, true, false]);
    expect(warningActive({ ...rule, open: false }, DATE)).toBe(false);
    expect(warningActive({ open: true, from: "2026-01-01" }, DATE)).toBe(true);
  });
});
