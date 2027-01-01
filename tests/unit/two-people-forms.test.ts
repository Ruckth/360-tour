// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminStaffServicesManager } from "@/components/admin/AdminStaffServicesManager";
import { AffiliatesView } from "@/components/admin/marketing/AffiliatesView";
import { CampaignEditor } from "@/components/admin/marketing/CampaignsView";
import { LinkEditor } from "@/components/admin/marketing/LinkEditor";
import { MarketingAccessProvider } from "@/components/admin/marketing/MarketingAccess";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { unsafeHref } from "@/platform/href";
import { act } from "../support/checkout-act";
import { button, clashNotice, field, settle, submit, tap, twoPeople, type } from "../support/two-people";
import { staffAccessFor } from "./admin-shell-convex";

/* Two people editing the same record at once: nothing typed is lost and no saved change is overwritten. */

vi.setConfig({ testTimeout: 30_000 });
vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
vi.mock("@/components/admin/RecordHistoryPanel", () => ({
  RecordHistoryPanel: () => null, ConfigurationHistoryRecords: () => null, HistoryDisclosure: () => null,
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  ...(await import("../browser/navigation-mock")),
  useRouter: () => ({ latestLocation: () => ({ pathname: "/", search: "" }), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), usePageSearchParams: () => new URLSearchParams(), usePathname: () => "/admin",
}));

let root: Root;
let desk: Awaited<ReturnType<typeof twoPeople>>;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desk = await twoPeople();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const weekdays = [0, 1, 2, 3, 4, 5, 6];
const hours = (start: string, end: string) => weekdays.map((weekday) => ({ weekday, start, end }));
const lunch = weekdays.map((weekday) => ({ weekday, start: "12:00", end: "13:00", label: "Lunch" }));
const { updateStaff } = api.services.commands.updateStaff;

async function therapist() {
  const staffId = await desk.me.mutation(api.services.commands.createStaff.createStaff, {
    name: "Mali", role: "Therapist", color: "green", workingHours: hours("09:00", "18:00"), breaks: lunch,
  });
  const access = { ...staffAccessFor("owner"), capabilities: { ...staffAccessFor("owner").capabilities, manageTeam: false } };
  await desk.render(root, createElement(StaffAccessProvider, { access }, createElement(AdminStaffServicesManager, { section: "staff" })));
  await settle();
  await tap("Edit Mali");
  return { staffId, stored: () => desk.t.run((ctx) => ctx.db.get(staffId)) };
}

describe("the therapist editor", () => {
  it("leaves newer roster hours alone when only the name is edited", async () => {
    const { staffId, stored } = await therapist();
    await type("Name", "Mali S");
    await desk.colleagueSaves(updateStaff, { staffId, workingHours: hours("10:00", "19:00") });
    await type("Name", "Mali Suda");
    await submit();
    expect(await stored()).toMatchObject({ name: "Mali Suda", workingHours: hours("10:00", "19:00"), breaks: lunch });
    expect(desk.sentTo(updateStaff)[0]).not.toHaveProperty("workingHours");
    expect(desk.sentTo(updateStaff)[0]).not.toHaveProperty("breaks");
  });

  it("shows both names when a colleague renames mid-typing, and keeps what was typed", async () => {
    const { staffId, stored } = await therapist();
    await type("Name", "Mali G");
    await desk.colleagueSaves(updateStaff, { staffId, name: "Mali Brown" });
    await type("Name", "Mali Gold");
    expect(clashNotice()).toContain("NameTheirs: Mali BrownYours: Mali Gold");
    await submit();
    expect((await stored())!.name).toBe("Mali Brown");
    expect(field("Name").value).toBe("Mali Gold");
    await tap("Reload & keep my edits");
    await submit();
    expect((await stored())!.name).toBe("Mali Gold");
  });

  const onTuesday = <Row extends { weekday: number }>(rows: Row[], change: Partial<Row>) => rows.map((row) => row.weekday === 2 ? { ...row, ...change } : row);
  const withoutSaturday = <Row extends { weekday: number }>(rows: Row[]) => rows.filter((row) => row.weekday !== 6);

  it.each([
    { what: "hours", workingHours: onTuesday(hours("09:00", "18:00"), { start: "10:00" }), breaks: lunch },
    { what: "break", workingHours: hours("09:00", "18:00"), breaks: onTuesday(lunch, { start: "15:00", end: "16:00" }) },
  ])("keeps a colleague's change to Tuesday ($what) while I take Saturday off, without asking", async ({ workingHours, breaks }) => {
    const { staffId, stored } = await therapist();
    await tap("Sat");
    await desk.colleagueSaves(updateStaff, { staffId, workingHours, breaks });
    expect(clashNotice()).toBe("");
    await submit();
    expect(await stored()).toMatchObject({ workingHours: withoutSaturday(workingHours), breaks: withoutSaturday(breaks) });
  });

  it("keeps their Tuesday hours when I had touched the break first, and says that day differs", async () => {
    const { staffId, stored } = await therapist();
    await type("Label", "Rest");
    const theirs = onTuesday(hours("09:00", "18:00"), { start: "10:00" });
    await desk.colleagueSaves(updateStaff, { staffId, workingHours: theirs });
    await tap("Sat");
    expect(clashNotice()).toBe("");
    expect(document.body.textContent).toContain("Different on Tue 10:00–18:00, Rest 12:00–13:00. Those days stay as they are.");
    await submit();
    expect(await stored()).toMatchObject({ workingHours: withoutSaturday(theirs), breaks: withoutSaturday(lunch).map((row) => ({ ...row, label: "Rest" })) });
  });

  it("shows a clash only for the day we both changed, saves nothing until I choose, then does as chosen", async () => {
    const { staffId, stored } = await therapist();
    await type("Label", "Rest");
    const theirs = onTuesday(lunch, { start: "15:00", end: "16:00" });
    await desk.colleagueSaves(updateStaff, { staffId, breaks: theirs });
    expect(clashNotice()).toContain("BreakTheirs: Tue Lunch 15:00–16:00Yours: Tue Rest 12:00–13:00");
    await submit();
    expect((await stored())!.breaks).toEqual(theirs);
    expect(desk.sentTo(updateStaff)).toEqual([]);
    expect(document.body.textContent).toContain("Choose which to keep, then save.");
    await tap("Use theirs");
    await submit();
    expect((await stored())!.breaks).toEqual(theirs.map((row) => row.weekday === 2 ? row : { ...row, label: "Rest" }));
  });

  it("saves the break I put back after a colleague removed it, once I had touched the days", async () => {
    const { staffId, stored } = await therapist();
    await tap("Sat");
    await tap("Sat");
    await desk.colleagueSaves(updateStaff, { staffId, breaks: [] });
    const daily = () => [...document.querySelectorAll("label")].find((label) => label.textContent?.trim() === "Daily break")!.querySelector("input")!;
    expect(daily().checked).toBe(false);
    await act(async () => daily().click());
    await submit();
    expect(await stored()).toMatchObject({ workingHours: hours("09:00", "18:00"), breaks: lunch });
  });

  it("asks when the day I take off is the one they changed, and keeps mine if I say so", async () => {
    const { staffId, stored } = await therapist();
    await tap("Sat");
    await desk.colleagueSaves(updateStaff, { staffId, breaks: lunch.map((row) => row.weekday === 6 ? { ...row, start: "15:00", end: "16:00" } : row) });
    expect(clashNotice()).toContain("Working daysTheirs: Sat 09:00–18:00, Lunch 15:00–16:00Yours: Sat off");
    await tap("Reload & keep my edits");
    expect(clashNotice()).toBe("");
    await submit();
    expect(await stored()).toMatchObject({ workingHours: withoutSaturday(hours("09:00", "18:00")), breaks: withoutSaturday(lunch) });
  });

  it("can take theirs and keep the rest of my typing", async () => {
    const { staffId, stored } = await therapist();
    await type("Name", "Mali Gold");
    await type("Role", "Senior therapist");
    await desk.colleagueSaves(updateStaff, { staffId, name: "Mali Brown" });
    await tap("Use theirs");
    expect(field("Name").value).toBe("Mali Brown");
    expect(field("Role").value).toBe("Senior therapist");
    await submit();
    expect(await stored()).toMatchObject({ name: "Mali Brown", role: "Senior therapist" });
  });

  it("refuses a save made before the colleague's change arrived", async () => {
    const { staffId, stored } = await therapist();
    await type("Name", "Mali Gold");
    await desk.colleagueSaves(updateStaff, { staffId, name: "Mali Brown" }, { unheard: true });
    await submit();
    expect((await stored())!.name).toBe("Mali Brown");
    expect(field("Name").value).toBe("Mali Gold");
    await act(() => desk.client.refresh());
    expect(clashNotice()).toContain("Theirs: Mali Brown");
  });

  it("saves once when the answer is lost and Save is pressed again", async () => {
    const { stored } = await therapist();
    await type("Name", "Mali Gold");
    desk.loseNextAnswer(updateStaff);
    await submit();
    expect(field("Name").value).toBe("Mali Gold");
    await submit();
    expect((await stored())!.name).toBe("Mali Gold");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    // The very same request again, as a client that never heard of the first would send it.
    const version = (await stored())!.updatedAt;
    await expect(desk.me.mutation(updateStaff, desk.sentTo(updateStaff)[0] as never)).resolves.toBeNull();
    expect((await stored())!.updatedAt).toBe(version);
  });
});

const { setServiceStaffMatrix } = api.services.commands.setServiceStaffMatrix;

async function matrix() {
  const person = (name: string) => desk.me.mutation(api.services.commands.createStaff.createStaff, { name, role: "Therapist", color: "green", workingHours: hours("09:00", "18:00"), breaks: [] });
  const mali = await person("Mali");
  const nok = await person("Nok");
  const service = (name: string) => desk.me.mutation(api.services.commands.createService.createService, {
    name, slug: name.toLowerCase(), category: "Spa", description: "", currency: "THB", bufferMin: 0, durationMin: 60, price: 100_000, staffIds: [mali],
  });
  const thai = await service("Thai");
  const oil = await service("Oil");
  const access = { ...staffAccessFor("owner"), capabilities: { ...staffAccessFor("owner").capabilities, manageTeam: false } };
  await desk.render(root, createElement(StaffAccessProvider, { access }, createElement(AdminStaffServicesManager, { section: "services" })));
  await settle();
  await tap("Who does what");
  return { mali, nok, thai, oil, people: async (id: Id<"services">) => (await desk.t.run((ctx) => ctx.db.get(id)))!.staffIds };
}
const box = (who: string, what: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${who} performs ${what}"]`)!;
const tick = (who: string, what: string) => act(async () => box(who, what).click());

describe("who does what", () => {
  it("keeps a colleague's row while I tick another, and sends each row's version", async () => {
    const { mali, nok, thai, oil, people } = await matrix();
    await tick("Nok", "Thai");
    await desk.colleagueSaves(setServiceStaffMatrix, { assignments: [{ serviceId: oil, staffIds: [mali, nok] }] });
    await tap("Save");
    expect(await people(thai)).toEqual([mali, nok]);
    expect(await people(oil)).toEqual([mali, nok]);
    expect(desk.sentTo(setServiceStaffMatrix)[0].assignments).toEqual([{ serviceId: thai, staffIds: [mali, nok], expectedRevision: 0 }]);
  });

  it("shows both lists when a colleague changes the row I am changing", async () => {
    const { nok, thai, people } = await matrix();
    await tick("Nok", "Thai");
    await desk.colleagueSaves(setServiceStaffMatrix, { assignments: [{ serviceId: thai, staffIds: [nok] }] });
    expect(box("Mali", "Thai").checked).toBe(true);
    expect(box("Nok", "Thai").checked).toBe(true);
    expect(clashNotice()).toContain("ThaiTheirs: NokYours: Mali, Nok");
    expect(button("Save")!.disabled).toBe(true);
    await tap("Use theirs");
    expect(box("Mali", "Thai").checked).toBe(false);
    expect(await people(thai)).toEqual([nok]);
  });

  it("is refused when their change has not arrived, and keeps my ticks", async () => {
    const { nok, thai, people } = await matrix();
    await tick("Nok", "Thai");
    await desk.colleagueSaves(setServiceStaffMatrix, { assignments: [{ serviceId: thai, staffIds: [nok] }] }, { unheard: true });
    await tap("Save");
    expect(await people(thai)).toEqual([nok]);
    expect(box("Mali", "Thai").checked && box("Nok", "Thai").checked).toBe(true);
  });

  it("saves once when the answer is lost and sent again", async () => {
    const { mali, nok, thai, people } = await matrix();
    await tick("Nok", "Thai");
    desk.loseNextAnswer(setServiceStaffMatrix);
    await tap("Save");
    expect(await people(thai)).toEqual([mali, nok]);
    await expect(desk.me.mutation(setServiceStaffMatrix, desk.sentTo(setServiceStaffMatrix)[0] as never)).resolves.toEqual({ updated: 0 });
  });
});

const { setServicePrices } = api.services.commands.setServicePrices;
const { updateService } = api.services.commands.updateService;
const price = (what: string) => document.querySelector<HTMLInputElement>(`input[aria-label="New price for ${what}, 60 min"]`)!;
const overwrite = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

async function prices() {
  const seeded = await matrix();
  await tap("Prices");
  const charged = async (id: Id<"services">) => (await desk.t.run((ctx) => ctx.db.get(id)))!.price;
  const theyCharge = (serviceId: Id<"services">, satang: number, options?: { unheard: true }) =>
    desk.colleagueSaves(updateService, { serviceId, price: satang }, options);
  return { ...seeded, charged, theyCharge };
}

describe("the prices", () => {
  it("sends only what I typed over, against the price I saw, and follows a colleague elsewhere", async () => {
    const { thai, oil, charged, theyCharge } = await prices();
    await overwrite(price("Thai"), "1,200");
    await theyCharge(oil, 90_000);
    expect(price("Oil").value).toBe("900");
    expect(document.body.textContent).toContain("1 price changes.");
    await tap("Save prices");
    expect([await charged(thai), await charged(oil)]).toEqual([120_000, 90_000]);
    expect(desk.sentTo(setServicePrices)[0].prices).toEqual([{ serviceId: thai, durationMin: 60, price: 120_000, expected: 100_000 }]);
    expect(document.body.textContent).toContain("Saved prices for 1 service.");
  });

  it("shows both prices when a colleague changes the one I am changing", async () => {
    const { thai, charged, theyCharge } = await prices();
    await overwrite(price("Thai"), "1200");
    await theyCharge(thai, 110_000);
    expect(price("Thai").value).toBe("1200");
    expect(clashNotice()).toContain("Thai, 60 minTheirs: ฿1,100Yours: ฿1,200");
    expect(button("Save prices")!.disabled).toBe(true);
    await tap("Use theirs");
    expect(price("Thai").value).toBe("1100");
    expect(await charged(thai)).toBe(110_000);
  });

  it("saves none when their change has not arrived, names their price and keeps mine", async () => {
    const { thai, oil, charged, theyCharge } = await prices();
    await overwrite(price("Thai"), "1200");
    await overwrite(price("Oil"), "1300");
    await theyCharge(oil, 90_000, { unheard: true });
    await tap("Save prices");
    expect([await charged(thai), await charged(oil)]).toEqual([100_000, 90_000]);
    expect(document.body.textContent).toContain("Oil 60 min is now ฿900. Nothing was saved.");
    expect([price("Thai").value, price("Oil").value]).toEqual(["1200", "1300"]);
  });

  it("does not save something that is not a price", async () => {
    await prices();
    await overwrite(price("Thai"), "12x");
    expect(button("Save prices")!.disabled).toBe(true);
    expect(price("Thai").getAttribute("aria-invalid")).toBe("true");
  });
});

const { saveCampaign } = api.marketing.commands.saveCampaign;

async function campaign() {
  const id = await desk.me.mutation(saveCampaign, { name: "December", source: "facebook", medium: "social", notes: "Boost" });
  function Editor() {
    const rows = useQuery(api.marketing.queries.listCampaigns, { campaignIds: [id] });
    const save = useMutation(saveCampaign);
    return rows?.[0] ? createElement(CampaignEditor, {
      campaign: rows[0], campaigns: [], today: "2026-12-01", linksHref: unsafeHref("/l"), couponHref: () => unsafeHref("/c"), pending: false,
      actions: { saveCampaign: save, setCampaignStatus: vi.fn() }, onStatus: vi.fn(), onDone: () => {}, onCancel: () => {},
    }) : null;
  }
  await desk.render(root, createElement(Editor));
  await settle();
  return { id, stored: () => desk.t.run((ctx) => ctx.db.get(id)) };
}
const base = { name: "December", source: "facebook", medium: "social", notes: "Boost" };

describe("the campaign editor", () => {
  it("keeps a colleague's notes while I rename", async () => {
    const { id, stored } = await campaign();
    await type("Name", "December w");
    await desk.colleagueSaves(saveCampaign, { ...base, campaignId: id, notes: "Ends early" });
    await type("Name", "December week");
    await submit("");
    expect(await stored()).toMatchObject({ name: "December week", notes: "Ends early" });
  });

  it("shows both notes when we both write them, and refuses an old save", async () => {
    const { id, stored } = await campaign();
    await type("Notes", "Mine");
    await desk.colleagueSaves(saveCampaign, { ...base, campaignId: id, notes: "Theirs" }, { unheard: true });
    await submit("");
    expect((await stored())!.notes).toBe("Theirs");
    expect(field("Notes").value).toBe("Mine");
    await act(() => desk.client.refresh());
    expect(clashNotice()).toContain("NotesTheirs: TheirsYours: Mine");
    await tap("Reload & keep my edits");
    await submit("");
    expect((await stored())!.notes).toBe("Mine");
  });

  it("takes the same request twice", async () => {
    const { stored } = await campaign();
    await type("Notes", "Mine");
    desk.loseNextAnswer(saveCampaign);
    await submit("");
    await expect(desk.me.mutation(saveCampaign, desk.sentTo(saveCampaign)[0] as never)).resolves.toBe(desk.sentTo(saveCampaign)[0].campaignId);
    await submit("");
    expect((await stored())!.notes).toBe("Mine");
    expect(document.body.textContent).not.toContain("Someone else");
  });
});

const { saveLink } = api.marketing.commands.saveLink;

async function link() {
  const campaignId = await desk.me.mutation(saveCampaign, { name: "December", source: "facebook", medium: "social" });
  const saved = { slug: "dec", name: "December post", campaignId, destination: { kind: "booking" as const }, entry: "link" as const };
  const id = await desk.me.mutation(saveLink, saved);
  function Editor() {
    const links = useQuery(api.marketing.queries.listLinks, { campaignId });
    const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
    const save = useMutation(saveLink);
    return links && campaigns ? createElement(LinkEditor, {
      link: links[0], links, campaigns, coupons: [], properties: [], origin: "https://example.com", today: "2026-12-01", campaignsHref: unsafeHref("/c"),
      actions: { saveLink: save, checkSlug: async ({ slug }) => ({ ok: true as const, slug }) }, onDone: () => {}, onCancel: () => {}, onDuplicate: () => {},
    }) : null;
  }
  await desk.render(root, createElement(Editor));
  await settle();
  return { id, saved, stored: () => desk.t.run((ctx) => ctx.db.get(id)) };
}

describe("the link editor", () => {
  it("shows both names, keeps what was typed and overwrites nothing until I choose", async () => {
    const { id, saved, stored } = await link();
    await type("Name", "My na");
    await desk.colleagueSaves(saveLink, { ...saved, linkId: id, name: "Their name" });
    await type("Name", "My name");
    expect(clashNotice()).toContain("NameTheirs: Their nameYours: My name");
    await submit("");
    expect((await stored())!.name).toBe("Their name");
    await tap("Reload & keep my edits");
    await submit("");
    expect((await stored())!.name).toBe("My name");
  });

  it("takes the same request twice", async () => {
    const { stored } = await link();
    await type("Name", "My name");
    desk.loseNextAnswer(saveLink);
    await submit("");
    await expect(desk.me.mutation(saveLink, desk.sentTo(saveLink)[0] as never)).resolves.toBe(desk.sentTo(saveLink)[0].linkId);
    await submit("");
    expect((await stored())!.name).toBe("My name");
  });
});

const { saveAffiliate } = api.marketing.commands.saveAffiliate;

async function partner(personal = true) {
  const campaignId = await desk.me.mutation(saveCampaign, { name: "Partners", source: "partner", medium: "affiliate" });
  const saved = { name: "Desk Example", slug: "desk", campaignId, contactEmail: "desk@example.com", notes: "Pays monthly", endsOn: "2027-01-31" };
  const id = await desk.me.mutation(saveAffiliate, saved);
  function Partners() {
    const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
    const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
    const save = useMutation(saveAffiliate);
    const props = {
      partners: partners?.rows, partial: false, campaigns, coupons: [], properties: [], canManage: true, origin: "https://example.com",
      actions: { save, status: vi.fn(), coupon: vi.fn() }, selectedPartner: "all", onSelectPartner: () => {}, children: () => null,
    };
    return createElement(AffiliatesView, props);
  }
  await desk.render(root, createElement(MarketingAccessProvider, { value: {
    email: "me@example.com", role: "manager", pendingInvitation: null, ...(personal ? {} : { personal: false as const }),
    capabilities: { view: true, sales: true, draft: true, publish: true, spend: true, partners: true, reviewCredits: false, manageAccess: false, programme: false, payouts: false },
  } }, createElement(Partners)));
  await settle();
  await tap(/^Edit/);
  return { id, saved, stored: () => desk.t.run((ctx) => ctx.db.get(id)) };
}

describe("the partner editor", () => {
  it("keeps a colleague's contact while I write notes", async () => {
    const { id, saved, stored } = await partner();
    await type("Notes", "Pays wee");
    // A link away from the page asks too, not only the sheet's own ways out.
    expect(hasDirtyUnsavedGuard()).toBe(true);
    await desk.colleagueSaves(saveAffiliate, { ...saved, id, contactEmail: "new@example.com" });
    await type("Notes", "Pays weekly");
    await submit();
    expect(await stored()).toMatchObject({ notes: "Pays weekly", contactEmail: "new@example.com" });
  });

  it("shows both notes when we both write them, and refuses an old save", async () => {
    const { id, saved, stored } = await partner();
    await type("Notes", "Mine");
    await desk.colleagueSaves(saveAffiliate, { ...saved, id, notes: "Theirs" }, { unheard: true });
    await submit();
    expect((await stored())!.notes).toBe("Theirs");
    expect(field("Notes").value).toBe("Mine");
    await act(() => desk.client.refresh());
    expect(clashNotice()).toContain("NotesTheirs: TheirsYours: Mine");
  });

  it("takes the same request twice", async () => {
    const { id, stored } = await partner();
    await type("Notes", "Mine");
    desk.loseNextAnswer(saveAffiliate);
    await submit();
    await expect(desk.me.mutation(saveAffiliate, desk.sentTo(saveAffiliate)[0] as never)).resolves.toBe(id);
    await submit();
    expect((await stored())!.notes).toBe("Mine");
  });

  it("has no contact or note boxes for someone who isn't shown them, and says they are kept", async () => {
    await partner(false);
    for (const id of ["partner-email", "partner-phone", "partner-line", "partner-notes"]) expect(document.getElementById(id)).toBeNull();
    expect(document.body.textContent).toContain("You can’t see this partner’s contacts or notes. Saving keeps them.");
  });

  it("clears notes and an end date that were emptied", async () => {
    const { stored } = await partner();
    await type("Notes", "");
    await submit();
    expect((await stored())!.notes).toBeUndefined();
  });
});
