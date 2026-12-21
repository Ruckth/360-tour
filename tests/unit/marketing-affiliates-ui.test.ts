// @vitest-environment happy-dom
import { chooseOption } from "../support/select-field";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import type { CreditRow } from 'convex/shared/marketingAffiliateTypes';
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import type { AffiliateRow } from "convex/shared/marketingAffiliateTypes";
import {
  AffiliatesView,
  CreditList,
  CreditReview,
  type CreditDetail,
} from "@/components/admin/marketing/AffiliatesView";
import { AffiliatesScreen } from "@/components/admin/marketing/AffiliatesScreen";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { MarketingAccessProvider, type MarketingRole } from "@/components/admin/marketing/MarketingAccess";
import { marketingCapabilities } from "convex/shared/marketingAccess";
import { matchesPartner } from "@/components/admin/marketing/affiliates/partner-fields";

// The screen's tabs read Convex and the page URL; the props-driven views above don't.
const backend = vi.hoisted(() => ({
  results: new Map<string, unknown>(),
  queried: [] as { name: string; args: unknown }[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  search: "",
  replace: vi.fn(),
}));
const fnName = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = fnName(ref);
    backend.queried.push({ name, args });
    return backend.results.get(name);
  },
  useMutation: (ref: unknown) => {
    const name = fnName(ref);
    if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
    return backend.mutations.get(name);
  },
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  usePageSearchParams: () => new URLSearchParams(backend.search),
  useSearchParams: () => new URLSearchParams(backend.search),
  useRouter: () => ({ push: vi.fn(), replace: backend.replace, prefetch: vi.fn() }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  backend.results.clear();
  backend.queried = [];
  backend.mutations.clear();
  backend.search = "";
  backend.replace.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});
const id = "credit1" as Id<"affiliateCredits">;
const anna = "anna" as Id<"marketingAffiliates">;
const ben = "ben" as Id<"marketingAffiliates">;
const row: CreditRow = {
  _id: id,
  _creationTime: 0,
  sourceKey: "order:one",
  state: "pending",
  eligible: true,
  eligibleNet: 70000,
  approvedNet: 0,
  revision: 4,
  createdAt: 0,
  updatedAt: 0,
  affiliateId: anna,
  label: "Guest",
  ref: "Order #1",
  affiliateName: "Anna",
  snapshot: {
    capturedAt: 0,
    flags: ["affiliate_conflict"],
    affiliateId: anna,
    candidates: [],
  },
  candidates: [
    {
      affiliateId: anna,
      name: "Anna",
      slug: "anna",
      origin: "link",
      eligible: true,
    },
    {
      affiliateId: ben,
      name: "Ben",
      slug: "ben",
      origin: "coupon",
      eligible: true,
    },
  ],
  flags: ["affiliate_conflict"],
};
const detail: CreditDetail = {
  credit: row,
  history: [
    {
      _id: "history1" as Id<"affiliateCreditChanges">,
      _creationTime: 0,
      creditId: id,
      revision: 4,
      actor: "finance@example.com",
      kind: "amount_changed",
      state: "pending",
      eligibleNet: 70000,
      approvedNet: 0,
      recordedAt: 0,
    },
  ],
  partial: false,
};
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
async function field(selector: string, value: string) {
  const element = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("requires a reason and an explicit partner for conflicts, submitting the displayed revision", async () => {
  const review = vi.fn().mockResolvedValue(null);
  await act(async () =>
    root.render(
      createElement(CreditReview, {
        detail: { ...detail, credit: { ...row, candidates: [
          ...row.candidates, { ...row.candidates[1], origin: "link" }, row.candidates[1],
        ] } },
        canReview: true,
        onReview: review,
        onRefresh: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  expect(button("Approve referral credit").disabled).toBe(true);
  await field("#credit-reason", "Verified source with guest");
  expect(button("Approve referral credit").disabled).toBe(true);
  await chooseOption(document.getElementById("credit-candidate")!, "Ben (coupon, link)");
  expect(button("Approve referral credit").disabled).toBe(false);
  await act(async () => button("Approve referral credit").click());
  expect(review).toHaveBeenCalledWith({
    creditId: id,
    expectedRevision: 4,
    decision: "approved",
    reason: "Verified source with guest",
    affiliateId: ben,
  });
  expect(document.body.textContent).toContain(
    "Revision 4 · amount changed · pending",
  );
});
it("keeps a refused decision open and reports its server message", async () => {
  const review = vi
    .fn()
    .mockRejectedValue(new Error("Credit changed; refresh before reviewing"));
  await act(async () =>
    root.render(
      createElement(CreditReview, {
        detail,
        canReview: true,
        onReview: review,
        onRefresh: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  await field("#credit-reason", "Invalid self referral");
  await act(async () => button("Reject referral credit").click());
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Credit changed; refresh before reviewing",
  );
  expect(
    document.querySelector<HTMLInputElement>("#credit-reason")!.value,
  ).toBe("Invalid self referral");
});
it("shows history without decision controls to viewers, and blocks approval for ineligible sales", async () => {
  await act(async () =>
    root.render(
      createElement(CreditReview, {
        detail,
        canReview: false,
        onReview: vi.fn(),
        onRefresh: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  expect(button("Approve referral credit")).toBeUndefined();
  expect(button("Refresh eligibility")).toBeUndefined();
  expect(document.body.textContent).toContain("finance@example.com");
  await act(async () =>
    root.render(
      createElement(CreditReview, {
        detail: { ...detail!, credit: { ...row, eligible: false } },
        canReview: true,
        onReview: vi.fn(),
        onRefresh: vi.fn(),
        onClose: vi.fn(),
      }),
    ),
  );
  expect(button("Approve referral credit").disabled).toBe(true);
});
it("flags conflicts and incomplete queue results while showing actual collections", async () => {
  const open = vi.fn();
  await act(async () =>
    root.render(
      createElement(CreditList, {
        credits: [row],
        partial: true,
        state: "pending",
        onState: vi.fn(),
        onOpen: open,
      }),
    ),
  );
  expect(host.textContent).toContain("Two claim it");
  expect(host.textContent).toContain("฿700");
  expect(host.textContent).toContain("queue is limited");
  await act(async () => button("Review Order #1").click());
  expect(open).toHaveBeenCalledWith(row);
});


it.each([
  ["referral_claimed_slug", "Link name typed, no visit"],
])("shows %s beside self-referral evidence in credit review", async (flag, label) => {
  await act(async () => root.render(createElement(CreditReview, {
    detail: { ...detail!, credit: { ...row, flags: ["self_referral", flag] } },
    canReview: true, onReview: vi.fn(), onRefresh: vi.fn(), onClose: vi.fn(),
  })));
  expect(document.body.textContent).toContain("Self-invite?");
  expect(document.body.textContent).toContain(label);
});

it("renders hidden decision and history reasons for a read-only credit", async () => {
  await act(async () => root.render(createElement(CreditReview, {
    detail: {
      ...detail!,
      credit: { ...row, reason: null, reasonHidden: true },
      history: detail!.history.map(h => ({ ...h, reason: null, reasonHidden: true })),
    },
    canReview: false,
    onReview: vi.fn(), onRefresh: vi.fn(), onClose: vi.fn(),
  })));
  expect(document.body.textContent).toContain("Last decision: Reason hidden");
  expect(document.body.textContent!.match(/Reason hidden/g)).toHaveLength(2);
  expect(document.body.textContent).not.toMatch(/undefined|null/);
  expect(button("Approve referral credit")).toBeUndefined();
});

// ---------------------------------------------------------------- tabs, invite, editor

const annaRow = {
  _id: anna, _creationTime: 0, name: "Anna", slug: "anna", campaignId: "c1", status: "active",
  createdAt: 0, updatedAt: 0, updatedByEmail: "owner@example.com", canonicalPath: "/r/anna", linkStatus: "active",
  campaignName: "Spring", coupons: [], summary: { pending: 1, approved: 0, rejected: 0, reversed: 0, approvedNet: 0, partial: false },
} as unknown as AffiliateRow;
const campaign = { _id: "c1", name: "Spring", status: "active" };
function screenData(portalEnabled = true) {
  backend.results.set("marketing/affiliates:listAffiliates", { rows: [annaRow], partial: false, portalEnabled });
  backend.results.set("marketing/queries:listCampaignOptions", [campaign]);
  backend.results.set("marketing/queries:listCoupons", []);
  backend.results.set("marketing/queries:catalog", []);
  backend.results.set("marketing/affiliates:listCredits", { rows: [row], partial: false });
  // Review waits for the programme switch; off keeps today's list.
  backend.results.set("marketing/referralLedger:stages", { enabled: false, stages: [], partial: false });
}
const confirmed = (node: ReturnType<typeof createElement>) => createElement(ConfirmProvider, null, node);
const showScreen = () => act(async () => root.render(confirmed(createElement(AffiliatesScreen))));
const tabButton = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === label)!;
const radio = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((item) => item.textContent === label)!;
async function typeInto(selector: string, value: string) {
  const element = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("opens Overview by default and switches sections through ?tab=", async () => {
  screenData();
  await showScreen();
  expect(document.querySelector("h2")?.textContent).toBe("Affiliates");
  expect([...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(["Overview", "Review", "Guests", "Payouts", "Settings"]);
  expect(tabButton("Overview").getAttribute("aria-selected")).toBe("true");
  expect(host.textContent).toContain("Referral partners");
  expect(host.textContent).not.toContain("Order #1");
  expect(backend.queried.some((query) => query.name === "marketing/affiliates:listCredits")).toBe(false);

  await act(async () => tabButton("Review").click());
  expect(backend.replace).toHaveBeenCalledWith("/admin/marketing/affiliates?tab=review", { scroll: false });

  // View referrals on Overview opens Review for that partner, and the list there is today's.
  await act(async () => button("View referrals").click());
  expect(backend.replace).toHaveBeenLastCalledWith("/admin/marketing/affiliates?tab=review&partner=anna", { scroll: false });
  backend.search = "tab=review&partner=anna";
  await showScreen();
  expect(tabButton("Review").getAttribute("aria-selected")).toBe("true");
  expect(host.textContent).toContain("Order #1");
  expect(backend.queried.filter((query) => query.name === "marketing/affiliates:listCredits").at(-1)?.args).toEqual({ affiliateId: anna, state: "pending" });

  // Leaving a tab drops its partner pick.
  await act(async () => tabButton("Overview").click());
  expect(backend.replace).toHaveBeenLastCalledWith("/admin/marketing/affiliates", { scroll: false });

  backend.search = "tab=payouts";
  await showScreen();
  expect(tabButton("Payouts").getAttribute("aria-selected")).toBe("true");
  expect(host.textContent).toContain("Loading payouts…");
  backend.search = "tab=nope";
  await showScreen();
  expect(tabButton("Overview").getAttribute("aria-selected")).toBe("true");
});

it("offers Invite partner only while partner sign-in is switched on", async () => {
  screenData(false);
  await showScreen();
  expect(button("Invite partner")).toBeUndefined();
  screenData(true);
  await showScreen();
  expect(button("Invite partner")).toBeDefined();
});

it("shows Media kit beside Invite partner to partner managers while sign-in is on, and the button opens the sheet", async () => {
  const showAs = (role: MarketingRole) => act(async () => root.render(confirmed(createElement(MarketingAccessProvider, {
    value: { email: "person@example.com", role, capabilities: marketingCapabilities(role), pendingInvitation: null },
  }, createElement(AffiliatesScreen)))));
  screenData(false);
  await showScreen();
  expect(button("Media kit")).toBeUndefined();
  screenData(true);
  await showAs("marketer");
  expect(button("Media kit")).toBeUndefined();
  await showAs("manager");
  expect([...document.querySelectorAll('[data-slot="pane-header-actions"] button')].map((b) => b.textContent)).toEqual(["Media kit", "Invite partner"]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  await act(async () => button("Media kit").click());
  expect(backend.replace).toHaveBeenLastCalledWith("/admin/marketing/affiliates?mediaKit=open", { scroll: false });
  backend.results.set("marketing/partnerKit:list", { enabled: true, max: 24, items: [], photos: [] });
  backend.search = "mediaKit=open";
  await showAs("manager");
  const sheet = document.querySelector('[role="dialog"]')!;
  expect(sheet.textContent).toContain("Media kit");
  expect(sheet.textContent).toContain("Shown to partners");
});

it("invites a partner: saves them, makes a one-use link, and offers Copy and Share on LINE", async () => {
  screenData();
  await showScreen();
  await act(async () => button("Invite partner").click());
  const save = backend.mutations.get("marketing/commands/saveAffiliate:saveAffiliate")!;
  save.mockRejectedValueOnce(new ConvexError("Partner slug is taken")).mockResolvedValueOnce("new1");
  backend.mutations.get("marketing/commands/createPartnerInvite:createPartnerInvite")!
    .mockResolvedValueOnce({ url: "/partners/join/tok123", expiresAt: Date.UTC(2026, 11, 30, 3) });
  await typeInto("#invite-name", "Khun Wichai");
  await typeInto("#invite-contact", "@wichai.van");
  await act(async () => radio("Creator").click());
  await act(async () => radio("English").click());
  await act(async () => button("Make invite link").click());

  const first = save.mock.calls[0]![0];
  expect(first).toMatchObject({ name: "Khun Wichai", campaignId: "c1", partnerType: "creator", locale: "en", lineId: "@wichai.van", slug: "khun-wichai" });
  expect(first.contactPhone).toBeUndefined();
  // "Active now" is on by default: the partner and its link work from today.
  expect(first.active).toBe(true);
  // The link name was taken: the same partner again with a short suffix, never a second save after that.
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]![0].slug).toMatch(/^khun-wichai-[a-z0-9]{4}$/);
  expect(backend.mutations.get("marketing/commands/createPartnerInvite:createPartnerInvite")).toHaveBeenCalledWith({ affiliateId: "new1" });

  const link = `${window.location.origin}/partners/join/tok123`;
  expect(document.querySelector('[data-testid="partner-invite-link"]')?.textContent).toBe(link);
  const share = [...document.querySelectorAll("a")].find((a) => a.textContent === "Share on LINE")!;
  expect(share.getAttribute("href")).toBe(`https://line.me/R/share?text=${encodeURIComponent(`You're invited to be a 360 Tour partner. Open this link to sign in (one use, within 14 days): ${link}`)}`);
  expect(document.querySelector('[aria-label="Copy invite link"]')).not.toBeNull();
  expect(document.body.textContent).toContain("Invite link ready");
  expect(document.body.textContent).not.toContain("paused until");
});

it("sends a phone number to the phone field and keeps a Thai name's link name readable", async () => {
  screenData();
  await showScreen();
  await act(async () => button("Invite partner").click());
  const save = backend.mutations.get("marketing/commands/saveAffiliate:saveAffiliate")!;
  save.mockResolvedValueOnce("new2");
  backend.mutations.get("marketing/commands/createPartnerInvite:createPartnerInvite")!
    .mockResolvedValueOnce({ url: "https://resort.example/partners/join/tok9", expiresAt: 0 });
  await typeInto("#invite-name", "สมชาย");
  await typeInto("#invite-contact", "081 234 5678");
  // Switched off: the partner starts paused, as before, and the sheet says where to activate it.
  const active = document.querySelector<HTMLInputElement>("#invite-active")!;
  expect(active.checked).toBe(true);
  await act(async () => active.click());
  expect(document.body.textContent).toContain("Paused: activate it on Overview later.");
  await act(async () => button("Make invite link").click());
  expect(save.mock.calls[0]![0]).toMatchObject({ contactPhone: "081 234 5678", partnerType: "driver", locale: "th" });
  expect(save.mock.calls[0]![0]).not.toHaveProperty("active");
  expect(save.mock.calls[0]![0].slug).toMatch(/^partner-[a-z0-9]{4}$/);
  expect(document.body.textContent).toContain("The partner is paused until you activate it on Overview.");
  expect(document.querySelector("#invite-active")).toBeNull();
});

it("says plainly when the partner saved but the link didn't, and Retry makes the link only", async () => {
  screenData();
  await showScreen();
  await act(async () => button("Invite partner").click());
  const save = backend.mutations.get("marketing/commands/saveAffiliate:saveAffiliate")!;
  save.mockResolvedValueOnce("new3");
  const invite = backend.mutations.get("marketing/commands/createPartnerInvite:createPartnerInvite")!;
  invite.mockRejectedValueOnce(new ConvexError("Partner sign-in is busy, try again")).mockResolvedValueOnce({ url: "/partners/join/tok7", expiresAt: 0 });
  await typeInto("#invite-name", "Phuket Tours");
  await act(async () => button("Make invite link").click());
  const alert = document.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Phuket Tours is saved, but the invite link wasn’t made");
  expect(alert.textContent).toContain("Partner sign-in is busy, try again");
  // The saved details are fixed now: Retry won't save them again.
  expect(document.querySelector("#invite-name")!.closest("fieldset")!.disabled).toBe(true);
  expect(button("Add without invite")).toBeUndefined();
  await act(async () => button("Retry invite link").click());
  expect(save).toHaveBeenCalledTimes(1);
  expect(invite).toHaveBeenLastCalledWith({ affiliateId: "new3" });
  expect(document.querySelector('[data-testid="partner-invite-link"]')?.textContent).toContain("/partners/join/tok7");
});

it("Add without invite opens the full New partner form on Overview, which closes back to the list", async () => {
  screenData();
  await showScreen();
  await act(async () => button("Invite partner").click());
  await act(async () => button("Add without invite").click());
  expect(backend.replace).toHaveBeenLastCalledWith("/admin/marketing/affiliates?add=partner", { scroll: false });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  backend.search = "add=partner";
  await showScreen();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("New partner");
  expect(dialog.textContent).toContain("Permanent link name");
  await act(async () => button("Cancel").click());
  expect(backend.replace).toHaveBeenLastCalledWith("/admin/marketing/affiliates", { scroll: false });
});

it("has one way to add a partner: Invite partner while sign-in is on, New partner while it is off", async () => {
  screenData(true);
  await showScreen();
  expect(button("Invite partner")).toBeDefined();
  expect(button("New partner")).toBeUndefined();
  screenData(false);
  await showScreen();
  expect(button("Invite partner")).toBeUndefined();
  expect(button("New partner")).toBeDefined();
});

describe("partner search", () => {
  const partner = (id: string, name: string, slug: string, codes: string[] = []) =>
    ({ ...annaRow, _id: id, name, slug, canonicalPath: `/r/${slug}`, coupons: codes.map((code, i) => ({ _id: `${id}-${i}`, code })) }) as unknown as AffiliateRow;
  const partners = [
    partner("anna", "Anna Krüger", "anna", ["ANNA10"]),
    partner("wichai", "Khun Wichai Van", "wichai-van", ["VAN500"]),
    partner("somchai", "สมชาย ทัวร์", "somchai-tour"),
  ];

  it("matches a name, link name or code in any case and accents, every word", () => {
    expect(matchesPartner(partners[0]!, "kruger")).toBe(true);
    expect(matchesPartner(partners[0]!, "anna10")).toBe(true);
    expect(matchesPartner(partners[1]!, "/r/wichai")).toBe(true);
    expect(matchesPartner(partners[1]!, "van wichai")).toBe(true);
    expect(matchesPartner(partners[1]!, "van anna")).toBe(false);
    expect(matchesPartner(partners[2]!, "สมชาย")).toBe(true);
    expect(matchesPartner(partners[2]!, "  ")).toBe(true);
  });

  it("filters the partner list in place and says when nothing matches", async () => {
    await act(async () => root.render(confirmed(
      // eslint-disable-next-line react/no-children-prop -- the view's props type requires children.
      createElement(AffiliatesView, {
        origin: "https://resort.example", partners, partial: false, campaigns: [campaign] as never, coupons: [], properties: [],
        canManage: true, actions: { save: vi.fn(), status: vi.fn(), coupon: vi.fn() }, portalEnabled: false,
        selectedPartner: "all", onSelectPartner: vi.fn(), children: null,
      }),
    )));
    const names = () => [...document.querySelectorAll("li h3")].map((h) => h.textContent);
    expect(names()).toEqual(["Anna Krüger", "Khun Wichai Van", "สมชาย ทัวร์"]);
    await typeInto('input[aria-label="Find a partner"]', "VAN500");
    expect(names()).toEqual(["Khun Wichai Van"]);
    expect([...document.querySelectorAll('[role="status"]')].map((status) => status.textContent)).toContain("1 of 3 partners");
    await typeInto('input[aria-label="Find a partner"]', "nobody");
    expect(names()).toEqual([]);
    expect(document.body.textContent).toContain("No partner matches “nobody”.");
    await typeInto('input[aria-label="Find a partner"]', "");
    expect(names()).toHaveLength(3);
  });
});

describe("partner editor (portal fields)", () => {
  const signedIn = {
    enabled: true, portal: "active", invite: null, account: { linkedVia: "invite", linkedAt: 0 },
    terms: { acceptedVersion: 0, acceptedAt: 0 }, payout: { kind: "bank", bank: "004", accountNo: "···1234", accountName: "Anna" },
    tax: { payee: "individual", legalName: "Anna", taxId: "1-1020-•••••-••-8", taxBranch: null, address: null }, needs: [], changedAt: 0,
  };
  const partner = { ...annaRow, partnerType: "driver", contactPhone: "+66812345678", lineId: "anna.van", locale: "en" } as AffiliateRow;
  type Save = (args: unknown) => Promise<unknown>;
  const view = (save: Save, portalEnabled: boolean) =>
    // eslint-disable-next-line react/no-children-prop -- the view's props type requires children.
    confirmed(createElement(AffiliatesView, {
      origin: "https://resort.example", partners: [partner], partial: false, campaigns: [campaign] as never, coupons: [], properties: [],
      canManage: true, actions: { save, status: vi.fn<Save>(), coupon: vi.fn<Save>() }, portalEnabled,
      selectedPartner: "all", onSelectPartner: vi.fn(), children: null,
    }));

  it("keeps type, phone, LINE ID and language when the partner is saved", async () => {
    const save = vi.fn<Save>().mockResolvedValue(anna);
    await act(async () => root.render(view(save, false)));
    await act(async () => button("Edit Anna").click());
    expect(document.body.textContent).not.toContain("Partner sign-in");
    await act(async () => button("Save").click());
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      id: anna, partnerType: "driver", contactPhone: "+66812345678", lineId: "anna.van", locale: "en",
    }));
  });

  it("shows the portal sign-in masked, and removes it only with a reason", async () => {
    backend.results.set("marketing/partnerProfiles:forOwner", signedIn);
    await act(async () => root.render(view(vi.fn<Save>(), true)));
    await act(async () => button("Edit Anna").click());
    expect(document.body.textContent).toContain("Signed in");
    expect(document.body.textContent).toContain("KBANK ···1234");
    expect(document.body.textContent).toContain("Individual · 1-1020-•••••-••-8");
    await act(async () => button("Remove sign-in").click());
    const remove = [...document.querySelectorAll("button")].filter((b) => b.textContent === "Remove sign-in").at(-1)!;
    expect(remove.disabled).toBe(true);
    await act(async () => button("Partner left").click());
    await act(async () => remove.click());
    expect(backend.mutations.get("marketing/commands/unlinkPartnerAccount:unlinkPartnerAccount")).toHaveBeenCalledWith({ affiliateId: anna, reason: "Partner left" });
  });

  it("makes, resends and cancels an invite for a partner who hasn't signed in", async () => {
    backend.results.set("marketing/partnerProfiles:forOwner", { ...signedIn, portal: "off", account: null, payout: null, tax: null });
    await act(async () => root.render(view(vi.fn<Save>(), true)));
    await act(async () => button("Edit Anna").click());
    expect(document.body.textContent).toContain("Not invited");
    backend.mutations.get("marketing/commands/createPartnerInvite:createPartnerInvite")!
      .mockResolvedValueOnce({ url: "/partners/join/tokA", expiresAt: Date.UTC(2026, 11, 30) });
    await act(async () => button("Make invite link").click());
    expect(backend.mutations.get("marketing/commands/createPartnerInvite:createPartnerInvite")).toHaveBeenCalledWith({ affiliateId: anna });
    expect(document.querySelector('[data-testid="partner-invite-link"]')?.textContent).toContain("/partners/join/tokA");

    backend.results.set("marketing/partnerProfiles:forOwner", { ...signedIn, portal: "invited", account: null, invite: { createdAt: 0, expiresAt: Date.now() + 86_400_000 } });
    await act(async () => root.render(view(vi.fn<Save>(), true)));
    expect(document.body.textContent).toMatch(/Invited · expires/);
    expect(button("Resend link")).toBeDefined();
    await act(async () => button("Cancel invite").click());
    expect(backend.mutations.get("marketing/commands/revokePartnerInvite:revokePartnerInvite")).toHaveBeenCalledWith({ affiliateId: anna });
  });
});
