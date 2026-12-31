// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  people: [] as unknown[],
  branches: [] as unknown[],
  confirm: vi.fn(),
  mutationError: null as Error | null,
  result: null as unknown,
  working: null as null | { id: string; name: string },
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
      const name = getFunctionName(ref);
      if (name === "auth/staffAccess:listPeople") return mocks.people;
      if (name === "branches/branches:list") return mocks.branches;
      if (name === "settings/cashierRules:getCashierRules") return { discountLimitPercent: 1000, voidPaidSale: "manager", customPrice: "manager", paymentFix: "manager", refund: "manager", revision: 0 };
      return undefined;
    },
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
      const name = getFunctionName(ref);
      return async (args: unknown) => {
        mocks.calls.push([name, args]);
        if (mocks.mutationError) throw mocks.mutationError;
        return mocks.result;
      };
    },
  };
});
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => mocks.confirm }));
vi.mock("@/components/admin/branch/branch-context", () => ({ useAdminBranch: () => ({ current: mocks.working }) }));
import { TeamSettings, marketingSignInLink, staffSignInLink } from "@/components/admin/TeamSettings";

const now = Date.now();
const DAY = 86_400_000;
const samuiId = "branch-samui" as Id<"branches">;
const phuketId = "branch-phuket" as Id<"branches">;
const archivedId = "branch-huahin" as Id<"branches">;
const defaultIssuer = { legalName: "360 Tour Co., Ltd.", taxId: "0105560000000", branchCode: "00000", address: "Bophut, Koh Samui" };
const defaultBranches = [
  { _id: samuiId, _creationTime: now, key: "koh-samui", name: "Koh Samui", slug: "koh-samui", state: "active", issuer: defaultIssuer, stateChangedAt: now, stateChangedByEmail: "narin@auraliscove.co", revision: 1, createdAt: now, updatedAt: now },
  { _id: phuketId, _creationTime: now, key: "phuket", name: "Phuket", slug: "phuket", state: "setup", issuer: { ...defaultIssuer, branchCode: "00001" }, stateChangedAt: now, stateChangedByEmail: "narin@auraliscove.co", revision: 1, createdAt: now, updatedAt: now },
  { _id: archivedId, _creationTime: now, key: "hua-hin", name: "Hua Hin", slug: "hua-hin", state: "archived", issuer: { ...defaultIssuer, branchCode: "00002" }, stateChangedAt: now, stateChangedByEmail: "narin@auraliscove.co", revision: 1, createdAt: now, updatedAt: now },
];

const grant = (id: string, role: string, claimed: boolean, expired = false) => ({ id, revision: 7, role, claimed, expiresAt: claimed ? null : now + (expired ? -DAY : 12 * DAY), expired, updatedAt: now });
const pending = { email: "lek@auraliscove.co", role: "cashier", branchIds: [phuketId], staffGrant: grant("grant-lek", "cashier", false), marketingGrant: null };
const expired = { email: "may@auraliscove.co", role: "cashier", branchIds: [samuiId], staffGrant: grant("grant-may", "cashier", false, true), marketingGrant: null };
const active = { email: "mint@auraliscove.co", role: "cashier", branchIds: [samuiId], staffGrant: grant("grant-mint", "cashier", true), marketingGrant: null };
const dual = { email: "niran@auraliscove.co", role: "manager", branchIds: [samuiId, phuketId], staffGrant: grant("grant-niran", "manager", true), marketingGrant: null };
const marketer = { email: "sun@auraliscove.co", role: null, branchIds: [], staffGrant: null, marketingGrant: grant("mkt-sun", "manager", true) };
const owner = { email: "narin@auraliscove.co", role: "owner", branchIds: [], staffGrant: grant("grant-narin", "owner", true), marketingGrant: null };
const secondOwner = { email: "suda@auraliscove.co", role: "owner", branchIds: [], staffGrant: grant("grant-suda", "owner", true), marketingGrant: null };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.calls = [];
  mocks.mutationError = null;
  mocks.result = null;
  mocks.confirm.mockReset().mockResolvedValue(true);
  mocks.working = null;
  mocks.branches = [...defaultBranches];
  mocks.people = [pending, expired, active, dual, marketer, owner, secondOwner];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const row = (email: string) => [...host.querySelectorAll<HTMLElement>('[data-testid="team-person"]')].find((li) => li.dataset.personEmail === email)!;
const buttonsIn = (el: HTMLElement) => [...el.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim());
const select = (el: HTMLElement, name: string) => el.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label^="${name}"]`)!;
const chipIn = (el: HTMLElement, branchName: string) => [...el.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]')].find((b) => b.textContent?.includes(branchName));
const pick = async (node: HTMLButtonElement, value: string) => {
  await act(async () => { node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  const label = ({ marketer: "Editor", noTill: "No till", cashier: "Cashier", manager: "Manager", viewer: "Viewer", "": "None" } as Record<string, string>)[value];
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent === label || (value === "" && el.textContent?.startsWith("No desk")))!;
  await act(async () => { option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
};
const render = () => act(async () => root.render(createElement(TeamSettings)));
/** Roles show as text; Change opens the person's selects and branch chips. */
const change = (el: HTMLElement) => act(async () => el.querySelector<HTMLButtonElement>('button[aria-label^="Change roles for"]')!.click());

it("gives each person a Desk and a Marketing role, with branch chips and Marketing Manager shown as Lead", async () => {
  await render();
  const sun = row(marketer.email);
  expect(sun.querySelector("select")).toBeNull();
  expect(sun.querySelector('[data-testid="team-roles"]')!.textContent).toBe("Marketing Lead");
  expect(row(active.email).querySelector('[data-testid="team-roles"]')!.textContent).toBe("Cashier");
  expect(row(active.email).querySelector('[data-testid="person-branch-chips"]')!.textContent).toContain("Koh Samui");
  expect(row(dual.email).querySelector('[data-testid="person-branch-chips"]')!.textContent).toContain("Koh Samui");
  expect(row(dual.email).querySelector('[data-testid="person-branch-chips"]')!.textContent).toContain("Phuket");
  await change(sun);
  expect(select(sun, "Desk role").textContent).toBe("None");
  expect(select(sun, "Marketing role").textContent).toBe("Lead");
  expect(sun.querySelectorAll('[role="combobox"]')).toHaveLength(2);
  expect(host.textContent).not.toMatch(/Resend|Expire\b|Revoke|Manage\b/);
});

it("renders owner rows as read-only with deployment-admin copy and an Owners & recovery section", async () => {
  await render();
  const ownerRow = row(owner.email);
  expect(ownerRow.querySelector('[data-testid="team-roles"]')!.textContent).toBe("Owner · Company");
  expect(ownerRow.textContent).toContain("Managed outside this screen");
  // Nothing changes an owner here; linking their LINE is not a role.
  expect(buttonsIn(ownerRow)).toEqual(["Link LINE for Narin"]);
  expect(ownerRow.querySelector("select")).toBeNull();

  const recoverySection = host.querySelector<HTMLElement>('[aria-label="Owners and recovery"]')!;
  expect(recoverySection).not.toBeNull();
  expect(recoverySection.textContent).toContain("2 company owners");
  expect(recoverySection.textContent).toContain(owner.email);
  expect(recoverySection.textContent).toContain(secondOwner.email);
  expect(recoverySection.textContent).not.toContain("command");
  expect(recoverySection.querySelectorAll("button")).toHaveLength(0);
});

it("shows a recovery warning until two owners have claimed access", async () => {
  mocks.people = [owner, { ...secondOwner, staffGrant: grant("grant-suda", "owner", false) }];
  await render();
  const recovery = host.querySelector<HTMLElement>('[aria-label="Owners and recovery"]')!;
  const count = [...recovery.querySelectorAll("span")].find(element => element.textContent === "1 company owner");
  expect(count?.className).toContain("text-amber-800");
});

it("shows a separate Marketing account at an owner email with its own role controls", async () => {
  const separateAccount = { ...owner, separateMarketingAccount: true, marketingGrant: grant("mkt-separate", "viewer", true) };
  mocks.people = [separateAccount];
  await render();
  const ownerRow = row(owner.email);
  expect(ownerRow.querySelector('[data-testid="team-roles"]')!.textContent).toBe("Owner · Company");
  expect(ownerRow.textContent).toContain("Marketing Viewer · Separate account");
  const changeButton = ownerRow.querySelector<HTMLButtonElement>('[data-change-role]')!;
  expect(buttonsIn(ownerRow)).toEqual(["Link LINE for Narin", `Change Marketing role for the separate account at ${owner.email}`]);
  await act(async () => changeButton.click());
  expect(ownerRow.querySelectorAll('[role="combobox"]')).toHaveLength(1);
  expect(ownerRow.querySelector('[role="checkbox"]')).toBeNull();
  await pick(select(ownerRow, "Marketing role"), "marketer");

  mocks.people = [{ ...separateAccount, marketingGrant: { ...separateAccount.marketingGrant, role: "marketer", revision: 8 } }];
  await render();
  await act(async () => changeButton.click());
  await pick(select(ownerRow, "Marketing role"), "");
  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
    title: "Remove the separate account from Marketing?",
    description: `The separate account’s Marketing access at ${owner.email} ends now.`,
    destructive: true,
  }));
  expect(mocks.calls).toEqual([
    ["marketing/access:setGrant", { expectedGrant: { id: "mkt-separate", revision: 7 }, email: owner.email, role: "marketer" }],
    ["marketing/access:setGrant", { expectedGrant: { id: "mkt-separate", revision: 8 }, email: owner.email, role: null }],
  ]);
  mocks.people = [owner];
  await render();
  expect(ownerRow.querySelector('[data-testid="team-roles"]')!.textContent).toBe("Owner · Company");
  expect(buttonsIn(ownerRow)).toEqual(["Link LINE for Narin"]);
});

it("grants Marketing access from the row, through the unchanged Marketing mutation", async () => {
  await render();
  await change(row(active.email));
  await pick(select(row(active.email), "Marketing role"), "marketer");
  expect(mocks.calls).toEqual([["marketing/access:setGrant", { expectedGrant: null, email: active.email, role: "marketer" }]]);
  expect(host.querySelector('[role="status"]')!.textContent).toBe("Invited Mint to Marketing as Editor.");
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it("asks before removing either role with the consequence on every device, and leaves the other alone", async () => {
  await render();
  mocks.confirm.mockResolvedValueOnce(false);
  await change(row(marketer.email));
  await pick(select(row(marketer.email), "Marketing role"), "");
  expect(mocks.calls).toEqual([]);
  await change(row(active.email));
  await pick(select(row(active.email), "Desk role"), "");
  expect(mocks.confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: "Remove Mint from the desk?",
      description: expect.stringContaining("Koh Samui"),
      cancelLabel: "Keep access",
      destructive: true,
    }),
  );
  const lastConfirm = mocks.confirm.mock.calls.at(-1)?.[0] as { description?: string };
  expect(lastConfirm.description).toContain("every device");
  expect(lastConfirm.description).toContain("within seconds");
  expect(mocks.calls).toEqual([["auth/staffAccess:setGrant", { expectedGrant: { id: "grant-mint", revision: 7 }, email: active.email, role: null, branchIds: [] }]]);
});

it("keeps invite actions in ⋯, and shows Renew only when the invite has expired", async () => {
  await render();
  expect(buttonsIn(row(pending.email))).toEqual(["Change roles for Lek", "More for Lek"]);
  expect(buttonsIn(row(expired.email))).toEqual(["Change roles for May", "Renew invitation for May"]);
  expect(buttonsIn(row(active.email))).toEqual(["Link LINE for Mint", "Change roles for Mint"]);
  await act(async () => row(expired.email).querySelector<HTMLButtonElement>('button[aria-label="Renew invitation for May"]')!.click());
  expect(mocks.calls).toEqual([["auth/staffAccess:updateInvitation", { grantId: "grant-may", expectedRevision: 7, action: "resend" }]]);
  expect(host.querySelector('[role="status"]')!.textContent).toBe("Invite renewed for May.");
});

it("copies the Marketing link when the desk invite has expired", async () => {
  mocks.people = [{ ...expired, marketingGrant: grant("mkt-may", "viewer", false) }];
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await render();
  await act(async () => row(expired.email).querySelector<HTMLButtonElement>('button[aria-label="More for May"]')!.click());
  const copy = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "Copy sign-in link")!;
  await act(async () => copy.click());
  expect(writeText).toHaveBeenCalledWith(marketingSignInLink());
});

it("validates branch multi-select in the invite form and excludes archived branches", async () => {
  await render();
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Invite")!.click());
  const form = host.querySelector<HTMLFormElement>('form[aria-label="Invite"]')!;
  const email = form.querySelector<HTMLInputElement>('input[type="email"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(email, "Fon@AuralisCove.co");
    email.dispatchEvent(new Event("input", { bubbles: true }));
  });

  // Archived branch is not selectable; active Koh Samui is preselected.
  expect(chipIn(form, "Hua Hin")).toBeUndefined();
  const samuiChip = chipIn(form, "Koh Samui")!;
  const phuketChip = chipIn(form, "Phuket")!;
  expect(samuiChip.getAttribute("aria-checked")).toBe("true");
  expect(phuketChip.getAttribute("aria-checked")).toBe("false");

  // Unchecking the only branch triggers validation and blocks submission.
  await act(async () => samuiChip.click());
  expect(samuiChip.getAttribute("aria-checked")).toBe("false");
  await act(async () => form.requestSubmit());
  expect(form.querySelector('[role="alert"]')!.textContent).toBe("Select at least one branch.");
  expect(mocks.calls).toEqual([]);

  // Selecting no roles at all shows role validation.
  const [desk, marketing] = form.querySelectorAll<HTMLButtonElement>('[role="combobox"]');
  await pick(desk, "");
  await act(async () => form.requestSubmit());
  expect(form.querySelector('[role="alert"]')!.textContent).toBe("Pick a Desk or Marketing role.");

  // Selecting Manager + Viewer + both non-archived branches submits both branchIds.
  await pick(desk, "manager");
  await pick(marketing, "viewer");
  await act(async () => chipIn(form, "Koh Samui")!.click());
  await act(async () => chipIn(form, "Phuket")!.click());
  await act(async () => form.requestSubmit());
  expect(mocks.calls).toEqual([
    ["auth/staffAccess:setGrant", { expectedGrant: null, email: "fon@auraliscove.co", role: "manager", branchIds: [samuiId, phuketId] }],
    ["marketing/access:setGrant", { expectedGrant: null, email: "fon@auraliscove.co", role: "viewer" }],
  ]);
});

it("renews an expired Marketing invitation against the displayed grant version", async () => {
  mocks.people = [{ ...marketer, marketingGrant: grant("mkt-sun", "viewer", false, true) }];
  await render();
  const renew = row(marketer.email).querySelector<HTMLButtonElement>('button[aria-label^="Renew invitation"]')!;
  await act(async () => renew.click());
  expect(mocks.calls).toEqual([["marketing/access:renewInvitation", { grantId: "mkt-sun", expectedRevision: 7 }]]);
});

it("shows a conflicting branch edit and uses the demoted role on the owner's next change", async () => {
  await render();
  await change(row(dual.email));
  mocks.mutationError = new Error("Desk access changed. Review the current role and branches before trying again.");
  await act(async () => chipIn(row(dual.email), "Koh Samui")!.click());
  expect(row(dual.email).querySelector('[role="alert"]')?.textContent).toContain("Desk access changed");
  expect(mocks.calls).toEqual([["auth/staffAccess:setGrant", {
    email: dual.email, role: "manager", branchIds: [phuketId], expectedGrant: { id: dual.staffGrant.id, revision: 7 },
  }]]);

  mocks.people = [{ ...dual, role: "cashier", staffGrant: { ...dual.staffGrant, role: "cashier", revision: 8 } }];
  mocks.mutationError = null;
  mocks.result = null;
  await render();
  expect(row(dual.email).querySelector('[data-testid="team-roles"]')?.textContent).toBe("Cashier");
  expect(mocks.calls).toHaveLength(1);
  await act(async () => chipIn(row(dual.email), "Phuket")!.click());
  expect(mocks.calls.at(-1)).toEqual(["auth/staffAccess:setGrant", {
    email: dual.email, role: "cashier", branchIds: [samuiId], expectedGrant: { id: dual.staffGrant.id, revision: 8 },
  }]);
});

it("validates branch removal in row edit and keeps existing assignment and invite expiry", async () => {
  await render();
  const lekRow = row(pending.email);
  await change(lekRow);

  // Archived branch isn't offered.
  expect(chipIn(lekRow, "Hua Hin")).toBeUndefined();

  // Removing the last assigned branch shows inline validation and makes no mutation call.
  await act(async () => chipIn(lekRow, "Phuket")!.click());
  expect(lekRow.querySelector('[role="alert"]')!.textContent).toBe("Select at least one branch.");
  expect(mocks.calls).toEqual([]);

  // Adding Koh Samui saves both branches and notes the invite still expires on the existing date.
  await act(async () => chipIn(lekRow, "Koh Samui")!.click());
  expect(mocks.calls).toEqual([
    ["auth/staffAccess:setGrant", { expectedGrant: { id: "grant-lek", revision: 7 }, email: pending.email, role: "cashier", branchIds: [phuketId, samuiId] }],
  ]);
  expect(lekRow.querySelector('[role="status"]')!.textContent).toContain("still expires");

  // Changing role from Cashier to Manager preserves existing branchIds.
  mocks.calls = [];
  await pick(select(lekRow, "Desk role"), "manager");
  expect(mocks.calls).toEqual([
    ["auth/staffAccess:setGrant", { expectedGrant: { id: "grant-lek", revision: 7 }, email: pending.email, role: "manager", branchIds: [phuketId] }],
  ]);
});

it("ignores an archived branch inside a grant: no pill, no raw id, and edits still save", async () => {
  const stuck = { email: "fah@auraliscove.co", role: "cashier", branchIds: [archivedId, phuketId], staffGrant: grant("grant-fah", "cashier", true), marketingGrant: null };
  mocks.people = [stuck];
  await render();
  const fah = row(stuck.email);
  const chips = fah.querySelector('[data-testid="person-branch-chips"]')!;
  expect(chips.textContent).toBe("Phuket");
  expect(fah.textContent).not.toContain(archivedId);
  expect(fah.textContent).not.toContain("Hua Hin");

  await change(fah);
  expect(chipIn(fah, "Hua Hin")).toBeUndefined();
  expect(chipIn(fah, "Phuket")!.getAttribute("aria-checked")).toBe("true");
  // Adding a branch sends only live ids, so the server accepts it.
  await act(async () => chipIn(fah, "Koh Samui")!.click());
  expect(mocks.calls).toEqual([["auth/staffAccess:setGrant", { expectedGrant: { id: "grant-fah", revision: 7 }, email: stuck.email, role: "cashier", branchIds: [phuketId, samuiId] }]]);
});

it("counts a grant left with only archived branches as having none", async () => {
  const stuck = { email: "fah@auraliscove.co", role: "cashier", branchIds: [archivedId, phuketId], staffGrant: grant("grant-fah", "cashier", true), marketingGrant: null };
  mocks.people = [stuck];
  await render();
  const fah = row(stuck.email);
  await change(fah);
  await act(async () => chipIn(fah, "Phuket")!.click());
  expect(fah.querySelector('[role="alert"]')!.textContent).toBe("Select at least one branch.");
  expect(mocks.calls).toEqual([]);
});

it("never flashes raw branch ids while the branch list loads", async () => {
  mocks.branches = undefined as unknown as unknown[];
  await render();
  expect(row(dual.email).textContent).not.toContain(samuiId);
  expect(row(dual.email).textContent).not.toContain(phuketId);
});

it("shows the branch chips before a marketing-only person's first desk save", async () => {
  await render();
  const sun = row(marketer.email);
  await change(sun);
  await pick(select(sun, "Desk role"), "manager");
  // Nothing is saved yet: the chips show with the default branch, ready to change.
  expect(mocks.calls).toEqual([]);
  expect(chipIn(sun, "Koh Samui")!.getAttribute("aria-checked")).toBe("true");
  await act(async () => chipIn(sun, "Koh Samui")!.click());
  await act(async () => [...sun.querySelectorAll("button")].find((b) => b.textContent === "Add desk access")!.click());
  expect(sun.querySelector('[role="alert"]')!.textContent).toBe("Select at least one branch.");
  expect(mocks.calls).toEqual([]);
  await act(async () => chipIn(sun, "Phuket")!.click());
  await act(async () => [...sun.querySelectorAll("button")].find((b) => b.textContent === "Add desk access")!.click());
  expect(mocks.calls).toEqual([["auth/staffAccess:setGrant", { expectedGrant: null, email: marketer.email, role: "manager", branchIds: [phuketId] }]]);
});

it("starts an invite at the branch the owner is working in", async () => {
  mocks.working = { id: phuketId, name: "Phuket" };
  await render();
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Invite")!.click());
  const form = host.querySelector<HTMLFormElement>('form[aria-label="Invite"]')!;
  expect(chipIn(form, "Phuket")!.getAttribute("aria-checked")).toBe("true");
  expect(chipIn(form, "Koh Samui")!.getAttribute("aria-checked")).toBe("false");
});

it("signs desk invites in at /admin and Marketing-only invites at /admin/marketing", () => {
  expect(staffSignInLink("https://desk.example")).toBe("https://desk.example/admin");
  expect(marketingSignInLink("https://desk.example")).toBe("https://desk.example/admin/marketing");
});

it("asks before a desk role change that reduces access, and Cancel keeps Manager (D26)", async () => {
  await render();
  const niran = row(dual.email);
  await change(niran);
  mocks.confirm.mockResolvedValueOnce(false);
  const cashierPick = async () => {
    await act(async () => { select(niran, "Desk role").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent === "Cashier")!;
    await act(async () => { option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  };
  await cashierPick();
  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
    title: "Make Niran a Cashier?",
    confirmLabel: "Change to Cashier",
    cancelLabel: "Keep Manager",
  }));
  expect(mocks.confirm.mock.calls[0][0].description).toContain("loses approving cashier requests, Hotel, Spa, Chats, Leads and Business facts now");
  expect(mocks.calls.filter(([name]) => name === "auth/staffAccess:setGrant")).toEqual([]);
  expect(select(niran, "Desk role").textContent).toBe("Manager");
  await cashierPick();
  expect(mocks.calls.at(-1)).toEqual(["auth/staffAccess:setGrant", { expectedGrant: { id: "grant-niran", revision: 7 }, email: dual.email, role: "cashier", branchIds: [samuiId, phuketId] }]);
});

it("promotes a cashier to Manager without a reduction prompt (D26)", async () => {
  await render();
  const mint = row(active.email);
  await change(mint);
  await pick(select(mint, "Desk role"), "manager");
  expect(mocks.confirm).not.toHaveBeenCalled();
  expect(mocks.calls.at(-1)?.[1]).toMatchObject({ role: "manager" });
});

it("names the person and branch before removing one, and Cancel changes nothing (D27)", async () => {
  await render();
  const niran = row(dual.email);
  await change(niran);
  mocks.confirm.mockResolvedValueOnce(false);
  await act(async () => chipIn(niran, "Phuket")!.click());
  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Remove Niran from Phuket?", confirmLabel: "Remove branch" }));
  expect(mocks.calls).toEqual([]);
  await act(async () => chipIn(niran, "Phuket")!.click());
  expect(mocks.calls.at(-1)).toEqual(["auth/staffAccess:setGrant", { expectedGrant: { id: "grant-niran", revision: 7 }, email: dual.email, role: "manager", branchIds: [samuiId] }]);
});

it("filters people by pending invite, branch, role and search, with counts (D28)", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Search and filter people"]')!.click());
  const chipLabels = () => [...host.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filter people"] button')].map((button) => button.textContent);
  expect(chipLabels()).toEqual(["All (7)", "Pending invites (2)", "Koh Samui (3)", "Phuket (2)", "Owner (2)", "Manager (1)", "Cashier (3)", "Marketing (1)"]);
  const chip = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filter people"] button')].find((button) => button.textContent?.startsWith(label))!;
  await act(async () => chip("Pending invites").click());
  expect([...host.querySelectorAll<HTMLElement>('[data-testid="team-person"]:not([hidden])')].map((li) => li.dataset.personEmail)).toEqual([pending.email, expired.email]);
  expect(chip("Pending invites").getAttribute("aria-pressed")).toBe("true");
  await act(async () => chip("Phuket").click());
  expect([...host.querySelectorAll<HTMLElement>('[data-testid="team-person"]:not([hidden])')].map((li) => li.dataset.personEmail)).toEqual([pending.email, dual.email]);
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search people"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "niran");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect([...host.querySelectorAll<HTMLElement>('[data-testid="team-person"]:not([hidden])')].map((li) => li.dataset.personEmail)).toEqual([dual.email]);
  expect(chip("All").textContent).toBe("All (1)");
});

it("shows the invitee's real menu as the choices change, and saves ticked Stock roles as the stock page does (294)", async () => {
  await render();
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Invite")!.click());
  const form = host.querySelector<HTMLFormElement>('form[aria-label="Invite"]')!;
  const menu = () => [...form.querySelectorAll('figure[aria-label="What they will see"] li')].map((item) => item.textContent);
  const phone = () => form.querySelector('figure[aria-label="What they will see"]')!.textContent;
  const [desk] = form.querySelectorAll<HTMLButtonElement>('[role="combobox"]');
  expect(phone()).toContain("Checkout only. The till is all they get.");
  await pick(desk, "manager");
  expect(menu()).toContain("Checkout");
  expect(menu()).not.toContain("Stock");
  await act(async () => [...form.querySelectorAll("label")].find((label) => label.textContent === "Buyer")!.querySelector("input")!.click());
  expect(menu()).toContain("Stock");
  await pick(desk, "noTill");
  expect(phone()).toContain("My services only");
  await pick(desk, "manager");

  const email = form.querySelector<HTMLInputElement>('input[type="email"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(email, "fon@auraliscove.co");
    email.dispatchEvent(new Event("input", { bubbles: true }));
  });
  mocks.result = "grant-fon";
  await act(async () => form.requestSubmit());
  expect(mocks.calls).toEqual([
    ["auth/staffAccess:setGrant", { expectedGrant: null, email: "fon@auraliscove.co", role: "manager", branchIds: [samuiId] }],
    ["commerce/stock:setGrant", { branchId: samuiId, staffGrantId: "grant-fon", expectedRevision: 0, roles: { requester: false, approver: false, buyer: true, receiver: false, lead: false } }],
  ]);
});
