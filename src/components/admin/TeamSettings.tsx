import { basisPointsToPercent, percentToBasisPoints } from 'convex/shared/money';

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { roleDesk, type DeskSwitch, type DeskSwitches } from "convex/shared/customerPermissions";
import type { CashierRules } from "convex/shared/staffTypes";
import { Check, RotateCw, UserPlus } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { FieldLabel as Label, Label as RuleLabel } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { errorText, refusalData } from "@/shared/format/errors";
import { staffDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { useConfirm } from "./ConfirmDialog";
import { inviteAccess, InvitePhone } from "./InvitePhone";
import { Disclosure } from "@/components/ui/disclosure";
import { LineLinkPanel } from "./LineLinkPanel";
import { personLabel } from "./person-label";
import { MARKETING_ROLE_LABELS, ROLE_LABELS, useStaffAccess, VISIT_TEAM_LABEL } from "./staff-access";
import { PERMISSIONS_PATH } from "./customer-visit/access/permissions-path";
import { StatusBadge } from "./StatusBadge";
import { TONES } from "./status-tones";
import { NumberField } from "./marketing/MarketingBits";
import { useAdminBranch } from "./branch/branch-context";
import { BranchMultiSelect, type SelectableBranch } from "./branch/BranchMultiSelect";
import { VillaRegisterGrants } from "./intake/VillaRegisterGrants";
import { BranchPill } from "./branch/branch-pills";
import { countPeople, deskRoleReduction, matchesPeopleFilter, type PeopleFilter, type PeopleRole } from "./team-people";

type Person = FunctionReturnType<typeof api.auth.staffAccess.listPeople>[number];
function grantVersion<T extends "staffGrants" | "marketingGrants">(grant: { id: Id<T>; revision: number } | null) {
  return grant ? { id: grant.id, revision: grant.revision } : null;
}

type StaffRole = "manager" | "cashier";
/** What the Desk select offers. "No till" is stored as a cashier whose till is closed. */
type DeskChoice = StaffRole | "noTill";
const NO_TILL: DeskSwitches = { noTill: true, bookings: false, approve: false };
/** The two rights an owner gives one by one. Managers start with both, cashiers with neither. */
const DESK_SWITCHES: { key: DeskSwitch; label: string; hint: string }[] = [
  { key: "bookings", label: "Bookings and check-in", hint: "Stays, check-in and the guest register." },
  { key: "approve", label: "Approve refunds and discounts", hint: "Their own, and what cashiers ask for." },
];
/** Stored Marketing roles. "manager" is shown as Lead; the stored value is unchanged. */
type MarketingRole = "manager" | "marketer" | "finance" | "viewer";
type Permission = CashierRules["voidPaidSale"];
type RuleKey = "refund" | "voidPaidSale" | "customPrice" | "paymentFix";

const RULES: { key: RuleKey; label: string }[] = [
  { key: "refund", label: "Refund" },
  { key: "voidPaidSale", label: "Void" },
  { key: "customPrice", label: "Custom price" },
  { key: "paymentFix", label: "Correct payment" },
];
const DESK_LABELS: Record<DeskChoice, string> = { manager: ROLE_LABELS.manager, cashier: ROLE_LABELS.cashier, noTill: "No till" };
const DESK_OPTIONS = (Object.keys(DESK_LABELS) as DeskChoice[]).map((value) => ({ value, label: DESK_LABELS[value] }));

/** Someone without Checkout; stored as a cashier, never shown as one. */
const withoutTill = (person: Person) => person.desk?.noTill === true;
/** Without Checkout and with their own list for the customer pages. */
const noTillLabel = (person: Person) => person.customerAccess?.length ? VISIT_TEAM_LABEL : DESK_LABELS.noTill;
const deskChoice = (person: Person): DeskChoice | "" => withoutTill(person) ? "noTill" : person.staffGrant && person.staffGrant.role !== "owner" ? person.staffGrant.role : "";
const deskLabel = (person: Person) => withoutTill(person) ? noTillLabel(person) : person.staffGrant ? ROLE_LABELS[person.staffGrant.role] : "";
/** The switches that differ from what the desk role opens, for the row: "with Bookings and check-in". */
const switchLabels = (person: Person) => {
  const role = person.staffGrant?.role, { desk } = person;
  if (!role || !desk || desk.noTill) return [];
  return DESK_SWITCHES.flatMap(({ key, label }) => desk[key] === roleDesk(role)[key] ? [] : [`${desk[key] ? "+" : "without"} ${label}`]);
};
const MARKETING_OPTIONS = (Object.keys(MARKETING_ROLE_LABELS) as MarketingRole[]).map((value) => ({ value, label: MARKETING_ROLE_LABELS[value] }));

function RoleSelect<T extends string>({ id, label, value, disabled, onChange, options, empty }: { id: string; label?: string; value: T | ""; disabled: boolean; onChange: (value: T | "") => void; options: { value: T; label: string }[]; empty: string }) {
  return <Select value={value || "none"} onValueChange={(next) => onChange(next === "none" ? "" : next as T)} disabled={disabled}>
    <SelectTrigger id={id} aria-label={label} className="w-full min-w-0 font-normal sm:min-w-40"><SelectValue /></SelectTrigger>
    <SelectContent>{options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}<SelectItem value="none">{empty}</SelectItem></SelectContent>
  </Select>;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Where an invited person signs in: /admin asks them to sign in, then to activate the invite. */
export function staffSignInLink(origin = window.location.origin) {
  return `${origin}/admin`;
}
/** Marketing invites are activated on the Marketing page. */
export function marketingSignInLink(origin = window.location.origin) {
  return `${origin}/admin/marketing`;
}

async function copyText(text: string) {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function uniqueBranchIds(ids: readonly Id<"branches">[]): Id<"branches">[] {
  return Array.from(new Set(ids));
}

function sameBranchSelection(a: readonly Id<"branches">[], b: readonly Id<"branches">[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * The assignments that still count: branches that exist and aren't archived. Archived ones are
 * never offered, shown or sent back (the server rejects them), so they can't lock a person's edits.
 */
function liveBranchIds(ids: readonly Id<"branches">[] | undefined, branchById: ReadonlyMap<Id<"branches">, SelectableBranch>): Id<"branches">[] {
  return uniqueBranchIds((ids ?? []).filter((id) => {
    const branch = branchById.get(id);
    return branch !== undefined && branch.state !== "archived";
  }));
}

/** Settings › Team: everyone with a Desk or Marketing role, owners & recovery, and cashier rules. */
export function TeamSettings({ onDirtyChange, confirmDiscard, filterMarketing }: { onDirtyChange?: (dirty: boolean) => void; confirmDiscard?: () => Promise<boolean>; filterMarketing?: boolean } = {}) {
  const [inviteDirty, setInviteDirty] = useState(false);
  const [rulesDirty, setRulesDirty] = useState(false);
  useEffect(() => { onDirtyChange?.(inviteDirty || rulesDirty); return () => onDirtyChange?.(false); }, [inviteDirty, rulesDirty, onDirtyChange]);
  // The containing settings page owns navigation; standalone uses keep the same guard.
  const localGuard = useUnsavedGuard(!confirmDiscard && (inviteDirty || rulesDirty));
  const people = useQuery(api.auth.staffAccess.listPeople, {});
  const branchRows = useQuery(api.branches.branches.list, {});
  const { branches: accessBranches } = useStaffAccess();
  const workingBranchId = useAdminBranch().current?.id ?? null;

  const { assignableBranches, branchById, defaultBranchIds } = useMemo(() => {
    const all: SelectableBranch[] = branchRows
      ? branchRows.map((row) => ({ id: row._id, name: row.name, state: row.state }))
      : accessBranches.map((row) => ({ id: row.id, name: row.name, state: row.state }));
    const assignable = all.filter((branch) => branch.state !== "archived");
    // New desk access starts at the branch the owner is working in, else the first one listed.
    const preferred = assignable.find((branch) => branch.id === workingBranchId) ?? assignable[0];
    return {
      assignableBranches: assignable,
      branchById: new Map(all.map((branch) => [branch.id, branch])),
      defaultBranchIds: preferred ? [preferred.id] : [],
    };
  }, [branchRows, accessBranches, workingBranchId]);

  const owners = useMemo(() => people?.filter((person) => person.role === "owner") ?? [], [people]);

  return (
    <div className="grid min-w-0 max-w-4xl grid-cols-[minmax(0,1fr)] gap-4">
      <PeoplePanel
        people={people}
        assignableBranches={assignableBranches}
        branchById={branchById}
        defaultBranchIds={defaultBranchIds}
        filterMarketing={filterMarketing}
        inviteDirty={inviteDirty}
        onDirtyChange={setInviteDirty}
        confirmDiscard={confirmDiscard ?? localGuard.confirmDiscard}
      />
      <CashierRulesPanel onDirtyChange={setRulesDirty} hasCashiers={people === undefined ? undefined : people.some((person) => person.role === "cashier" && !withoutTill(person))} />
      {/* Below the rules, so the discount limit starts on screen on phones and iPads. */}
      <OwnersRecoveryPanel owners={people === undefined ? undefined : owners} />
    </div>
  );
}

function Section({ title, tip, action, children, label }: { title: string; tip?: ReactNode; action?: ReactNode; children: ReactNode; label: string }) {
  return (
    <Card role="region" aria-label={label} className="min-w-0">
      <header className="flex min-w-0 flex-wrap items-center gap-2 px-4 pt-4 sm:px-5 sm:pt-5">
        <h2 className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold text-foreground">
          <span className="min-w-0 break-words">{title}</span>
          {tip ? <InfoTip label={`About ${title.toLowerCase()}`}>{tip}</InfoTip> : null}
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-2">{action}</div>
      </header>
      <div className="min-w-0 p-4 pt-3 sm:p-5">{children}</div>
    </Card>
  );
}

function OwnersRecoveryPanel({ owners }: { owners: Person[] | undefined }) {
  const count = owners?.filter(owner => owner.staffGrant?.claimed).length ?? 0;
  return (
    <Section
      title="Owners & recovery"
      label="Owners and recovery"
      action={owners ? <StatusBadge tone={count >= 2 ? "success" : "warning"} label={`${count} company ${count === 1 ? "owner" : "owners"}`} /> : null}
    >
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <p className="text-sm text-muted-foreground">
          Company owners open every branch, assign access and add branches. Branch managers can’t invite.
        </p>
        {owners === undefined ? (
          <div className="grid place-items-center py-6"><Spinner label="Loading company owners" /></div>
        ) : owners.length === 0 ? (
          <p className="text-sm text-muted-foreground">No company owners found.</p>
        ) : (
          <ul className="min-w-0 divide-y divide-border rounded-lg border border-border" aria-label="Company owners">
            {owners.map((owner) => (
              <li key={owner.email} data-testid="owner-recovery-row" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="min-w-0 break-words text-[15px] font-medium text-foreground [overflow-wrap:anywhere]">{personLabel(owner.email)}</p>
                  <p className="min-w-0 break-words text-[13px] text-muted-foreground">{owner.email} · Managed outside this screen</p>
                </div>
                <StatusBadge tone={owner.staffGrant?.claimed ? "success" : "warning"} label={owner.staffGrant?.claimed ? "Company owner" : "Pending claim"} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

const ROLES_TIP = (
  <span className="grid gap-1 text-left">
    <span><strong>Desk.</strong> Owner: everything. Manager: the desk and approvals. Cashier: Checkout, within the rules below. No till: My services, with first names and no phones. Bookings and approvals can be switched per person.</span>
    <span><strong>Marketing.</strong> Lead: draft, publish, spend and partners. Editor: drafts. Finance: spend and credits. Viewer: read only.</span>
  </span>
);

function PeoplePanel({
  people,
  assignableBranches,
  branchById,
  defaultBranchIds,
  filterMarketing,
  inviteDirty,
  onDirtyChange,
  confirmDiscard,
}: {
  people: Person[] | undefined;
  assignableBranches: readonly SelectableBranch[];
  branchById: ReadonlyMap<Id<"branches">, SelectableBranch>;
  defaultBranchIds: readonly Id<"branches">[];
  filterMarketing?: boolean;
  inviteDirty: boolean;
  onDirtyChange: (dirty: boolean) => void;
  confirmDiscard: () => Promise<boolean>;
}) {
  const saveStaffGrant = useMutation(api.auth.staffAccess.setGrant);
  /** Someone without Checkout only gets it when the owner says so: the server refuses until then. */
  async function setStaffGrant(args: Parameters<typeof saveStaffGrant>[0]) {
    try {
      return await saveStaffGrant(args);
    } catch (err) {
      if (refusalData(err)?.code !== "TILL_CHOICE") throw err;
      const name = personLabel(args.email);
      const give = await confirm({
        title: `Give ${name} Checkout?`,
        description: `${name} has no Checkout. As ${args.role ? ROLE_LABELS[args.role] : "desk staff"} they take payments and see bills. To keep them without it, choose No till.`,
        confirmLabel: "Give Checkout", cancelLabel: "Keep without Checkout",
      });
      if (!give) throw new Error(`Nothing changed. ${name} has no Checkout.`, { cause: err });
      return saveStaffGrant({ ...args, confirmTill: true });
    }
  }
  const resortBranch = useStaffAccess().branches.find(branch => branch.key === RESORT_BRANCH_KEY && branch.state !== "archived");
  const villas = useQuery(api.catalog.properties.adminList, resortBranch ? {} : "skip");
  const updateInvitation = useMutation(api.auth.staffAccess.updateInvitation);
  const setStockGrant = useMutation(api.commerce.stock.setGrant);
  const setMarketingGrant = useMutation(api.marketing.access.setGrant);
  const renewMarketingInvitation = useMutation(api.marketing.access.renewInvitation);
  const confirm = useConfirm();
  const [marketingRetries, setMarketingRetries] = useState<Record<string, MarketingRole | undefined>>({});
  const [inviting, setInviting] = useState(false);
  const peopleList = useRef<HTMLUListElement>(null);
  const inviteButton = useRef<HTMLButtonElement>(null);
  function restoreRoleFocus(email: string) {
    // A removed person's next row (or Invite) remains a useful keyboard destination.
    const index = people?.findIndex((person) => person.email === email) ?? -1;
    const candidates = [email, ...(people?.slice(index + 1).map((person) => person.email) ?? [])];
    requestAnimationFrame(() => {
      const rows = Array.from(peopleList.current?.querySelectorAll<HTMLElement>("[data-person-email]") ?? []);
      const target = candidates.flatMap((candidate) => rows.find((row) => row.dataset.personEmail === candidate)?.querySelector<HTMLButtonElement>("[data-change-role]") ?? [])[0];
      (target ?? inviteButton.current)?.focus();
    });
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean; email: string } | null>(null);
  const filtersId = useId();
  const [filtersOpen, setFiltersOpen] = useState(Boolean(filterMarketing));
  const [peopleSearch, setPeopleSearch] = useState("");
  const [peopleFilter, setPeopleFilter] = useState<PeopleFilter>(filterMarketing ? { kind: "role", role: "marketing" } : { kind: "all" });
  const labelOf = (person: { email: string }) => personLabel(person.email);
  const chips: { key: string; label: string; filter: PeopleFilter }[] = [
    { key: "all", label: "All", filter: { kind: "all" } },
    { key: "pending", label: "Pending invites", filter: { kind: "pending" } },
    ...assignableBranches.map((branch) => ({ key: `branch:${branch.id}`, label: branch.name, filter: { kind: "branch", id: branch.id } as PeopleFilter })),
    ...(["owner", "manager", "cashier", "marketing"] as PeopleRole[]).map((role) => ({
      key: `role:${role}`,
      label: role === "marketing" ? "Marketing" : ROLE_LABELS[role],
      filter: { kind: "role", role } as PeopleFilter,
    })),
  ];
  const filterKey = (filter: PeopleFilter) => filter.kind === "branch" ? `branch:${filter.id}` : filter.kind === "role" ? `role:${filter.role}` : filter.kind;
  const visiblePeople = new Set(people?.filter((person) => matchesPeopleFilter(person, peopleFilter, peopleSearch, labelOf(person))).map((person) => person.email));

  const saveInProgress = useRef(false);
  async function save(email: string, task: () => Promise<unknown>, done: string) {
    if (saveInProgress.current) return false;
    saveInProgress.current = true;
    setBusy(email);
    setMessage(null);
    try {
      await task();
      setMessage({ text: done, email });
      return true;
    } catch (err) {
      setMessage({ text: errorText(err, "Couldn’t save. Try again."), error: true, email });
      return false;
    } finally {
      saveInProgress.current = false;
      setBusy(null);
    }
  }

  function inviteExpirySuffix(person: Person): string {
    const grant = person.staffGrant;
    if (!grant || grant.claimed || grant.expired || !grant.expiresAt) return "";
    return ` The invite still expires ${staffDate(grant.expiresAt)}.`;
  }

  function branchNamesFor(branchIds: readonly Id<"branches">[]): string {
    return branchIds.map((id) => branchById.get(id)?.name).filter((name): name is string => Boolean(name)).join(", ");
  }

  async function setDesk(person: Person, choice: DeskChoice | null, chosenBranchIds?: readonly Id<"branches">[]) {
    const name = personLabel(person.email);
    const existingIds = liveBranchIds(person.branchIds, branchById);
    if (choice === null) {
      const places = branchNamesFor(existingIds);
      const description = `${name} loses desk access${places ? ` at ${places}` : ""} now, on every device. Open sessions lose access within seconds, and unsent work there isn’t submitted. Marketing access, if any, stays.`;
      if (!(await confirm({ title: `Remove ${name} from the desk?`, description, confirmLabel: "Remove", cancelLabel: "Keep access", destructive: true }))) return false;
      return save(person.email, () => setStaffGrant({ expectedGrant: grantVersion(person.staffGrant), email: person.email, role: null, branchIds: [] }), `Removed ${name} from the desk.`);
    }
    const branchIds = uniqueBranchIds(chosenBranchIds ?? (existingIds.length > 0 ? existingIds : defaultBranchIds));
    if (branchIds.length === 0) {
      setMessage({ text: "Select at least one branch.", error: true, email: person.email });
      return false;
    }
    const role = choice === "noTill" ? "cashier" : choice;
    // A change that takes access away waits for an explicit confirmation; the server still decides.
    const current = person.staffGrant?.role, label = DESK_LABELS[choice], tillGoes = choice === "noTill" && !withoutTill(person);
    const lost = current && current !== role ? deskRoleReduction(current, role) : [];
    if (current && (lost.length > 0 || tillGoes)) {
      const loses = [...lost, ...(tillGoes ? ["Checkout, receipts and Stock"] : [])].join(", ");
      const description = `${name} changes from ${deskLabel(person)} to ${label} and loses ${loses} now, on every device. ${choice === "noTill" ? "They open My services: their own work, with first names and no phones." : "Checkout stays."}`;
      if (!(await confirm({ title: choice === "noTill" ? `Take Checkout from ${name}?` : `Make ${name} a ${label}?`, description, confirmLabel: choice === "noTill" ? "Take Checkout" : `Change to ${label}`, cancelLabel: `Keep ${deskLabel(person)}`, destructive: true }))) return false;
    }
    // Only sent when the till opens or closes; any other change leaves the rest to the server.
    const desk = choice === "noTill" ? NO_TILL : choice === "cashier" && withoutTill(person) ? roleDesk("cashier") : undefined;
    const baseDone = person.staffGrant ? `${name} is now ${label}.` : `Invited ${name} to the desk as ${label}.`;
    const done = `${baseDone}${person.staffGrant ? inviteExpirySuffix(person) : ""}`;
    return save(person.email, () => setStaffGrant({ expectedGrant: grantVersion(person.staffGrant), email: person.email, role, branchIds, ...(desk ? { desk } : {}) }), done);
  }

  async function setSwitch(person: Person, key: DeskSwitch, on: boolean) {
    if (!person.staffGrant || person.staffGrant.role === "owner" || !person.desk) return false;
    const { role } = person.staffGrant, name = personLabel(person.email), { label } = DESK_SWITCHES.find((item) => item.key === key)!;
    if (!on && !(await confirm({ title: `Switch off “${label}” for ${name}?`, description: `${name} loses it now, on every device. The rest stays.`, confirmLabel: "Switch off", cancelLabel: "Keep it on", destructive: true }))) return false;
    const desk = { ...person.desk, [key]: on };
    return save(person.email, () => setStaffGrant({ expectedGrant: grantVersion(person.staffGrant), email: person.email, role, branchIds: liveBranchIds(person.branchIds, branchById), desk }), `${name}: “${label}” is ${on ? "on" : "off"}.`);
  }

  /** Their customer page list goes, and with it what it closed. Works while that page is off, when nothing else can change the list. */
  async function giveNormalAccess(person: Person) {
    if (!person.staffGrant || person.staffGrant.role === "owner") return false;
    const { role } = person.staffGrant, name = personLabel(person.email), label = ROLE_LABELS[role].toLowerCase();
    const opens = person.listCloses === "till" ? `Checkout opens for ${name} again, with bills and payments, and ` : "";
    if (!(await confirm({
      title: `Give ${name} the normal ${label} access?`,
      description: `Their own list for the customer page goes. ${opens}${opens ? "they" : name} can do what other ${label}s can. The switches under Change stay as they are.`,
      confirmLabel: `Use the normal ${label} access`, cancelLabel: "Keep the list",
    }))) return false;
    return save(person.email, () => setStaffGrant({ expectedGrant: grantVersion(person.staffGrant), email: person.email, role, branchIds: liveBranchIds(person.branchIds, branchById), dropList: true, confirmTill: true }), `${name} has the normal ${label} access.`);
  }

  async function setBranches(person: Person, branchIds: Id<"branches">[]) {
    if (!person.staffGrant || person.staffGrant.role === "owner") return false;
    const role = person.staffGrant.role;
    const unique = uniqueBranchIds(branchIds);
    if (unique.length === 0) {
      setMessage({ text: "Select at least one branch.", error: true, email: person.email });
      return false;
    }
    const name = personLabel(person.email);
    const removed = liveBranchIds(person.branchIds, branchById).filter((id) => !unique.includes(id));
    if (removed.length > 0) {
      const lostPlaces = branchNamesFor(removed);
      const description = `${name} loses ${deskLabel(person)} access at ${lostPlaces} now, on every device. Other branches stay.`;
      if (!(await confirm({ title: `Remove ${name} from ${lostPlaces}?`, description, confirmLabel: "Remove branch", cancelLabel: "Keep branch", destructive: true }))) return false;
    }
    const places = branchNamesFor(unique);
    const done = `${name}’s branches are now ${places || "updated"}.${inviteExpirySuffix(person)}`;
    return save(person.email, () => setStaffGrant({ expectedGrant: grantVersion(person.staffGrant), email: person.email, role, branchIds: unique }), done);
  }

  async function setMarketing(person: Person, role: MarketingRole | null) {
    const name = person.separateMarketingAccount ? "the separate account" : personLabel(person.email);
    if (role === null) {
      const description = person.separateMarketingAccount
        ? `The separate account’s Marketing access at ${person.email} ends now.`
        : "Their Marketing access ends now. Desk access, if any, stays.";
      if (!(await confirm({ title: `Remove ${name} from Marketing?`, description, confirmLabel: "Remove", cancelLabel: "Keep access", destructive: true }))) return false;
      return save(person.email, () => setMarketingGrant({ expectedGrant: grantVersion(person.marketingGrant), email: person.email, role: null }), `Removed ${name} from Marketing.`);
    }
    const label = MARKETING_ROLE_LABELS[role];
    const done = person.separateMarketingAccount
      ? `The separate account is now Marketing ${label}.`
      : person.marketingGrant ? `${name} is now Marketing ${label}.` : `Invited ${name} to Marketing as ${label}.`;
    return save(person.email, () => setMarketingGrant({ expectedGrant: grantVersion(person.marketingGrant), email: person.email, role }), done);
  }

  return (
    <Section
      title="People"
      label="People"
      tip={ROLES_TIP}
      action={
        <>
          {people ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={filtersOpen}
              aria-controls={filtersId}
              aria-label="Search and filter people"
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              Filters
            </Button>
          ) : null}
          <Button ref={inviteButton} size="sm" disabled={busy !== null} aria-expanded={inviting} onClick={() => { void (async () => { if (!inviting || !inviteDirty || await confirmDiscard()) setInviting(!inviting); })(); }}>
            <UserPlus aria-hidden className="size-4" /> Invite
          </Button>
        </>
      }
    >
      {inviting ? (
        <InviteForm
          busy={busy !== null}
          assignableBranches={assignableBranches}
          defaultBranchIds={defaultBranchIds}
          onDirtyChange={onDirtyChange}
          onCancel={() => { void (async () => { if (!inviteDirty || await confirmDiscard()) setInviting(false); })(); }}
          onInvite={async (email, desk, marketing, branchIds, stockRoles) => {
            const ok = await save(
              email,
              async () => {
                const staffGrantId = desk ? await setStaffGrant({ expectedGrant: null, email, role: desk === "noTill" ? "cashier" : desk, branchIds, ...(desk === "noTill" ? { desk: NO_TILL } : {}) }) : null;
                if (marketing) {
                  try {
                    await setMarketingGrant({ expectedGrant: null, email, role: marketing });
                  } catch (err) {
                    if (!desk) throw err;
                    setMarketingRetries((current) => ({ ...current, [email]: marketing }));
                    setInviting(false);
                    throw new Error(`Desk invitation saved. Review Marketing access in Team. ${errorText(err, "Couldn’t save the Marketing role.")}`);
                  }
                }
                if (staffGrantId && stockRoles.length) {
                  try {
                    const roles = Object.fromEntries(Object.keys(STOCK_ROLE_LABELS).map((role) => [role, stockRoles.includes(role)])) as Record<keyof typeof STOCK_ROLE_LABELS, boolean>;
                    // A new invitation has no stock grant yet: revision 0, as on the stock page.
                    for (const branchId of branchIds) await setStockGrant({ branchId, staffGrantId, roles, expectedRevision: 0 });
                  } catch (err) {
                    setInviting(false);
                    throw new Error(`Invitation saved, but not every Stock role. Check Branch stock access under Stock. ${errorText(err, "Couldn’t save the Stock roles.")}`);
                  }
                }
              },
              `Invited ${personLabel(email)}. They sign in with ${email} to activate it.`,
            );
            if (ok) setInviting(false);
            return ok;
          }}
        />
      ) : null}
      {message && !people?.some((person) => person.email === message.email) ? (
        <p role={message.error ? "alert" : "status"} className={cn("mb-3 min-w-0 break-words text-sm [overflow-wrap:anywhere]", message.error ? "text-destructive" : "text-muted-foreground")}>{message.text}</p>
      ) : null}
      {people === undefined ? (
        <div className="grid place-items-center py-8"><Spinner label="Loading people" /></div>
      ) : (
        <>
        {/* Filters narrow rows already loaded for this owner; they never change anyone's access. */}
        <div id={filtersId} hidden={!filtersOpen} className="mb-3 grid min-w-0 gap-2">
          <Input
            type="search"
            value={peopleSearch}
            onChange={(event) => setPeopleSearch(event.target.value)}
            placeholder="Search people"
            aria-label="Search people"
            className="h-9 max-w-72"
          />
          <div role="group" aria-label="Filter people" className="flex min-w-0 flex-wrap gap-1.5">
            {chips.map((chip) => {
              const count = countPeople(people, chip.filter, peopleSearch, labelOf);
              const active = filterKey(peopleFilter) === chip.key;
              if (chip.key !== "all" && count === 0 && !active) return null;
              return (
                <Button
                  key={chip.key}
                  type="button"
                  size="sm"
                  variant={active ? "default" : "outline"}
                  aria-pressed={active}
                  className="h-8 rounded-full pointer-coarse:min-h-11"
                  onClick={() => setPeopleFilter(chip.filter)}
                >
                  {chip.label} ({count})
                </Button>
              );
            })}
          </div>
        </div>
        {visiblePeople.size === 0 ? (
          <p role="status" className="py-4 text-sm text-muted-foreground">No people match. <Button type="button" variant="link" className="h-auto p-0 underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => { setPeopleSearch(""); setPeopleFilter({ kind: "all" }); }}>Show everyone</Button></p>
        ) : null}
        <ul ref={peopleList} className="min-w-0 divide-y divide-border" aria-label="People with access">
          {people.map((person) => (
            <PersonRow
              key={person.email}
              person={person}
              hidden={!visiblePeople.has(person.email)}
              assignableBranches={assignableBranches}
              branchById={branchById}
              defaultBranchIds={defaultBranchIds}
              busy={busy !== null}
              saving={busy === person.email}
              message={message?.email === person.email ? message : null}
              onDesk={(role, branchIds) => setDesk(person, role, branchIds)}
              onSwitch={(key, on) => setSwitch(person, key, on)}
              onNormalAccess={async () => { if (await giveNormalAccess(person)) restoreRoleFocus(person.email); }}
              onBranches={(branchIds) => setBranches(person, branchIds)}
              registrationVillas={person.desk?.bookings && resortBranch && person.branchIds.includes(resortBranch.id) ? villas : undefined}
              onRegistrationVillas={registrationPropertyIds => save(person.email, () => setStaffGrant({
                expectedGrant: grantVersion(person.staffGrant), email: person.email, role: person.staffGrant?.role === "manager" ? "manager" : "cashier",
                branchIds: person.branchIds, registrationPropertyIds,
              }), "Villa register access updated.")}
              onRoleSaved={() => restoreRoleFocus(person.email)}
              retryMarketing={person.marketingGrant ? undefined : marketingRetries[person.email]}
              onMarketing={async (role) => {
                const ok = await setMarketing(person, role);
                if (ok) setMarketingRetries((current) => ({ ...current, [person.email]: undefined }));
                return ok;
              }}
              onRenew={() => {
                const staff = person.staffGrant && !person.staffGrant.claimed ? person.staffGrant : null;
                const marketing = person.marketingGrant && !person.marketingGrant.claimed ? person.marketingGrant : null;
                void save(
                  person.email,
                  async () => {
                    if (staff) await updateInvitation({ grantId: staff.id, expectedRevision: staff.revision, action: "resend" });
                    if (marketing) {
                      try {
                        await renewMarketingInvitation({ grantId: marketing.id, expectedRevision: marketing.revision });
                      } catch (err) {
                        if (!staff) throw err;
                        throw new Error(`Desk invitation renewed. Review the Marketing invitation in Team. ${errorText(err, "Couldn’t renew the Marketing invitation.")}`);
                      }
                    }
                  },
                  `Invite renewed for ${personLabel(person.email)}.`,
                );
              }}
              onCopyLink={async () => {
                const staffPending = person.staffGrant && !person.staffGrant.claimed && !person.staffGrant.expired;
                const link = staffPending ? staffSignInLink() : marketingSignInLink();
                setMessage(
                  (await copyText(link))
                    ? { email: person.email, text: `Sign-in link copied. ${personLabel(person.email)} signs in there with ${person.email} to activate the invite.` }
                    : { email: person.email, text: `Couldn’t copy. Send ${personLabel(person.email)} this sign-in link: ${link}`, error: true },
                );
              }}
            />
          ))}
        </ul>
        </>
      )}
    </Section>
  );
}

function InviteForm({
  busy,
  assignableBranches,
  defaultBranchIds,
  onInvite,
  onCancel,
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void;
  busy: boolean;
  assignableBranches: readonly SelectableBranch[];
  defaultBranchIds: readonly Id<"branches">[];
  onInvite: (email: string, desk: DeskChoice | null, marketing: MarketingRole | null, branchIds: Id<"branches">[], stockRoles: string[]) => Promise<boolean>;
  onCancel: () => void;
}) {
  const id = useId();
  const visitPage = useStaffAccess().customerSwitches?.visit === true;
  const [email, setEmail] = useState("");
  const [desk, setDesk] = useState<DeskChoice | "">("cashier");
  const [marketing, setMarketing] = useState<MarketingRole | "">("");
  const [selectedBranches, setSelectedBranches] = useState<Id<"branches">[] | null>(null);
  const [stockPicked, setStockPicked] = useState<string[]>([]);
  const [error, setError] = useState("");
  // Stock is desk work: someone without the till holds none of it.
  const stockRoles = desk && desk !== "noTill" ? stockPicked : [];
  const { branches: myBranches } = useStaffAccess();

  const effectiveBranchIds = useMemo(
    () => (selectedBranches === null ? [...defaultBranchIds] : selectedBranches),
    [selectedBranches, defaultBranchIds],
  );
  const branchesChanged = selectedBranches !== null && !sameBranchSelection(selectedBranches, defaultBranchIds);
  const dirty = Boolean(email || desk !== "cashier" || marketing || branchesChanged || stockPicked.length);
  const preview = inviteAccess({
    role: desk === "noTill" ? "cashier" : desk || null, desk: desk === "noTill" ? NO_TILL : undefined, marketing: marketing || null, stockRoles,
    branches: desk ? myBranches.filter((branch) => effectiveBranchIds.includes(branch.id)) : [],
  });
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);

  function toggleBranch(branchId: Id<"branches">) {
    setError("");
    setSelectedBranches((current) => {
      const base = current === null ? [...defaultBranchIds] : current;
      return base.includes(branchId) ? base.filter((entry) => entry !== branchId) : [...base, branchId];
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    if (!EMAIL.test(address)) {
      setError("Enter a valid email.");
      return;
    }
    if (!desk && !marketing) {
      setError("Pick a Desk or Marketing role.");
      return;
    }
    const branchIds = desk ? uniqueBranchIds(effectiveBranchIds) : [];
    if (desk && branchIds.length === 0) {
      setError("Select at least one branch.");
      return;
    }
    setError("");
    if (await onInvite(address, desk || null, marketing || null, branchIds, stockRoles)) {
      setEmail("");
      setStockPicked([]);
      setSelectedBranches(null);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="mb-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end" aria-label="Invite">
      <div className="grid min-w-0 gap-1.5 sm:col-span-3">
        <Label htmlFor={`${id}-email`}>Email</Label>
        <Input id={`${id}-email`} type="email" required maxLength={254} autoFocus value={email} disabled={busy} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-invalid={error ? true : undefined} />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${id}-desk`}>Desk</Label>
        <RoleSelect id={`${id}-desk`} value={desk} disabled={busy} onChange={(next) => { setDesk(next); setError(""); }} options={DESK_OPTIONS} empty="No desk access" />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={`${id}-marketing`}>Marketing</Label>
        <RoleSelect id={`${id}-marketing`} value={marketing} disabled={busy} onChange={(next) => { setMarketing(next); setError(""); }} options={MARKETING_OPTIONS} empty="No Marketing access" />
      </div>
      {desk ? (
        <div className="min-w-0 sm:col-span-3">
          <BranchMultiSelect
            branches={assignableBranches}
            selectedIds={effectiveBranchIds}
            disabled={busy}
            onToggle={toggleBranch}
          />
        </div>
      ) : null}
      {desk && desk !== "noTill" ? (
        <Disclosure label="Stock roles" hint={stockRoles.length ? stockRoles.map((role) => STOCK_ROLE_LABELS[role as keyof typeof STOCK_ROLE_LABELS]).join(", ") : "none"} className="min-w-0 sm:col-span-3">
          <div role="group" aria-label="Stock roles" className="flex flex-wrap gap-x-4">
            {Object.entries(STOCK_ROLE_LABELS).map(([role, label]) => (
              <label key={role} className="inline-flex min-h-11 items-center gap-2">
                <input type="checkbox" className="size-4 accent-primary" checked={stockPicked.includes(role)} disabled={busy}
                  onChange={(event) => setStockPicked((current) => event.target.checked ? [...current, role] : current.filter((one) => one !== role))} />
                {label}
              </label>
            ))}
          </div>
        </Disclosure>
      ) : null}
      <div className="min-w-0 sm:col-span-3"><InvitePhone access={preview} /></div>
      {visitPage ? (
        <p className="min-w-0 break-words text-xs text-muted-foreground sm:col-span-3">
          For a doctor, nurse or therapist who works on the customer page, invite them in <Link href={PERMISSIONS_PATH} className="font-medium text-foreground underline underline-offset-2">Customer settings › Permissions</Link>.
        </p>
      ) : null}
      <p className="min-w-0 break-words text-xs text-muted-foreground sm:col-span-3">
        The app sends no email. Save the invite, then copy the sign-in link from ⋯ beside their name and send it yourself. They have 14 days to sign in with this email; editing their role or branches doesn’t change that.
      </p>
      {error ? <p role="alert" className="min-w-0 break-words text-sm text-destructive sm:col-span-3">{error}</p> : null}
      <div className="flex flex-wrap gap-2 sm:col-span-3 sm:justify-end">
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy || !email.trim()}>Save invite</Button>
      </div>
    </form>
  );
}

type Grant = NonNullable<Person["staffGrant"] | Person["marketingGrant"]>;
function inviteState(grant: Grant | null, prefix = "") {
  if (!grant || grant.claimed) return null;
  if (grant.expired) return `${prefix}Invite expired`;
  return grant.expiresAt ? `${prefix}Invited · expires ${staffDate(grant.expiresAt)}` : `${prefix}Invited`;
}

const STOCK_ROLE_LABELS = { requester: "Requester", approver: "Approver", buyer: "Buyer", receiver: "Receiver", lead: "Lead" } as const;
/** "Cashier · Marketing Viewer · Stock Buyer": a person's roles as one line of text. */
function rolesText(person: Person) {
  const desk = [deskLabel(person), ...switchLabels(person)].filter(Boolean).join(" ") || null;
  const marketing = person.marketingGrant ? `Marketing ${MARKETING_ROLE_LABELS[person.marketingGrant.role]}` : null;
  const stock = person.stockRoles?.length ? `Stock ${person.stockRoles.map((role) => STOCK_ROLE_LABELS[role]).join(", ")}` : null;
  return [desk, marketing, stock].filter(Boolean).join(" · ") || "No access";
}

function PersonRow({
  person,
  hidden,
  assignableBranches,
  branchById,
  defaultBranchIds,
  busy,
  saving,
  message,
  onDesk,
  onSwitch,
  onNormalAccess,
  onBranches,
  registrationVillas,
  onRegistrationVillas,
  onMarketing,
  retryMarketing,
  onRoleSaved,
  onRenew,
  onCopyLink,
}: {
  person: Person;
  hidden: boolean;
  assignableBranches: readonly SelectableBranch[];
  branchById: ReadonlyMap<Id<"branches">, SelectableBranch>;
  defaultBranchIds: readonly Id<"branches">[];
  busy: boolean;
  saving: boolean;
  message: { text: string; error?: boolean } | null;
  onSwitch: (key: DeskSwitch, on: boolean) => Promise<boolean>;
  onNormalAccess: () => Promise<void>;
  onDesk: (role: DeskChoice | null, branchIds?: readonly Id<"branches">[]) => Promise<boolean>;
  onBranches: (branchIds: Id<"branches">[]) => Promise<boolean>;
  registrationVillas?: { _id: Id<"properties">; name: string }[];
  onRegistrationVillas: (ids: Id<"properties">[]) => Promise<boolean>;
  retryMarketing?: MarketingRole;
  onMarketing: (role: MarketingRole | null) => Promise<boolean>;
  onRoleSaved: () => void;
  onRenew: () => void;
  onCopyLink: () => Promise<void>;
}) {
  const id = useId();
  async function changeRole(task: () => Promise<boolean>) {
    if (await task()) {
      setChanging(false);
      onRoleSaved();
    }
  }
  const [recoveringMarketing, setRecoveringMarketing] = useState(false);
  const [changing, setChanging] = useState(false);
  const [branchError, setBranchError] = useState("");
  // A first desk role waits for its branches: the chips show before anything is saved.
  const [newDesk, setNewDesk] = useState<{ role: DeskChoice; branchIds: Id<"branches">[] } | null>(null);
  const grant = person.staffGrant;
  const marketing = person.marketingGrant;
  const owner = person.role === "owner";
  const separateMarketing = person.separateMarketingAccount ? marketing : null;
  const canChangeRoles = !owner || Boolean(separateMarketing);
  const name = personLabel(person.email);
  const pending = (owner ? [] : [grant, marketing]).filter((row): row is Grant => Boolean(row && !row.claimed));
  const states = owner ? (grant?.claimed ? [] : ["Pending claim"]) : [inviteState(grant), inviteState(marketing, "Marketing: ")].filter(Boolean);
  const linkWorks = pending.some((row) => !row.expired);
  const allExpired = pending.length > 0 && !linkWorks;
  const personBranchIds = liveBranchIds(person.branchIds, branchById);

  async function toggleAssignedBranch(branchId: Id<"branches">) {
    setBranchError("");
    const current = personBranchIds;
    const next = current.includes(branchId)
      ? current.filter((entry) => entry !== branchId)
      : [...current, branchId];
    if (next.length === 0) {
      setBranchError("Select at least one branch.");
      return;
    }
    await onBranches(next);
  }

  return (
    <li hidden={hidden} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 py-0.5 first:pt-0 last:pb-0" data-testid="team-person" data-person-email={person.email}>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-center gap-x-3 gap-y-0 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0">
          {/* Who, then where: the branch pills sit on the name's line, so rows keep their height. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 max-w-full break-words text-[15px] font-medium text-foreground [overflow-wrap:anywhere]">{name}</p>
            {/* Owners' badge already reads "Owner · Company". */}
            {!owner && (personBranchIds.length > 0 || marketing) ? (
              <span className="contents" data-testid="person-branch-chips">
                {personBranchIds.flatMap((branchId) => branchById.get(branchId) ?? []).map((branch) => (
                  <BranchPill
                    key={branch.id}
                    name={branch.name}
                    className="min-w-0 max-w-full shrink break-words [overflow-wrap:anywhere] [&>svg]:shrink-0"
                  />
                ))}
                {!grant && marketing ? <BranchPill name="Company" company /> : null}
              </span>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 break-words text-[13px] text-muted-foreground">
              {person.email}
              {owner ? " · Managed outside this screen" : ""}
            </p>
            {states.map((state) => {
              const tone = state?.includes("Invite expired") ? TONES.danger : TONES.warning;
              return <Badge key={state} variant="muted" className={cn("max-w-full shrink whitespace-normal break-words rounded-full text-xs font-medium", tone.bg, tone.text, tone.border)}>{state}</Badge>;
            })}
          </div>
        </div>
        <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-2">
          <Badge variant="muted" className="max-w-full shrink whitespace-normal break-words rounded-full text-xs font-medium" data-testid="team-roles">{owner ? "Owner · Company" : rolesText(person)}</Badge>
          {separateMarketing ? (
            <Badge variant="muted" className="max-w-full shrink whitespace-normal break-words rounded-full text-xs font-medium">Marketing {MARKETING_ROLE_LABELS[separateMarketing.role]} · Separate account</Badge>
          ) : null}
          {grant?.claimed ? <Dialog>
            <DialogTrigger asChild>
              <Button size="sm" variant="ghost" className="min-h-11 font-medium text-muted-foreground hover:text-foreground" aria-label={`Link LINE for ${name}`}>Link LINE</Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-sm [&_[data-slot=dialog-close]]:size-11">
              <DialogHeader>
                <DialogTitle className="break-words">LINE for {name}</DialogTitle>
                <DialogDescription>Work messages from the resort.</DialogDescription>
              </DialogHeader>
              <LineLinkPanel ownerType="staffGrant" ownerId={grant.id} />
            </DialogContent>
          </Dialog> : null}
          {!canChangeRoles ? <span aria-hidden className="hidden h-11 w-32 shrink-0 sm:inline-block" /> : (
            <div className="ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-1 sm:min-w-32">
              <Button size="sm" variant="ghost" data-change-role className="font-medium text-muted-foreground hover:text-foreground" aria-expanded={changing} aria-controls={`${id}-roles`} aria-label={separateMarketing ? `Change Marketing role for the separate account at ${person.email}` : `Change roles for ${name}`} disabled={busy} onClick={() => { setBranchError(""); setNewDesk(null); setChanging(!changing); }}>
                {saving ? <Spinner label="Saving role" className="text-current" /> : null}Change
              </Button>
              {allExpired ? <TooltipProvider><Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon" variant="ghost" className="size-11 shrink-0" aria-label={`Renew invitation for ${name}`} disabled={busy} onClick={onRenew}>
                    <RotateCw aria-hidden className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Renew invitation</TooltipContent>
              </Tooltip></TooltipProvider> : linkWorks ? <MoreMenu
                label={`More for ${name}`}
                disabled={busy}
                items={[
                  { label: "Copy sign-in link", onSelect: () => void onCopyLink(), hidden: !linkWorks },
                  { label: "Renew invite", onSelect: onRenew, hidden: !linkWorks },
                ]}
              /> : <span aria-hidden className="size-11" />}
            </div>
          )}
        </div>

      </div>
      {person.listCloses && grant && grant.role !== "owner" ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px]" data-testid="list-closes">
          <p className="min-w-0 break-words">This list also closes {person.listCloses === "till" ? "the till and bookings" : "bookings"}.</p>
          <Button size="sm" variant="outline" className="min-h-11" aria-label={`Use the normal ${ROLE_LABELS[grant.role].toLowerCase()} access for ${name}`} disabled={busy} onClick={() => void onNormalAccess()}>
            Use the normal {ROLE_LABELS[grant.role].toLowerCase()} access
          </Button>
        </div>
      ) : null}
      {message ? <p role={message.error ? "alert" : "status"} className={cn("min-w-0 break-words text-[13px] [overflow-wrap:anywhere]", message.error ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}
      {retryMarketing && canChangeRoles && !recoveringMarketing && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => {
          setRecoveringMarketing(true);
          setChanging(true);
        }}>Recover Marketing invitation</Button>
      )}
      {changing && canChangeRoles ? (
        <div id={`${id}-roles`} className="flex min-w-0 flex-wrap gap-3 rounded-lg bg-muted/40 p-3">
          <p className="w-full min-w-0 break-words text-[13px] text-muted-foreground">{separateMarketing ? "Changes apply immediately to the separate Marketing account." : "Role and branch changes apply immediately."}</p>
          {!owner ? <div className="grid min-w-0 max-w-full flex-1 basis-40 gap-1 sm:flex-none">
            <Label htmlFor={`${id}-desk`} className="text-xs font-normal text-muted-foreground">Desk</Label>
            <RoleSelect
              id={`${id}-desk`}
              label={`Desk role for ${name}`}
              value={grant ? deskChoice(person) : newDesk?.role ?? ""}
              disabled={busy}
              onChange={(value) => {
                setBranchError("");
                if (!grant) setNewDesk(value ? { role: value, branchIds: newDesk?.branchIds ?? [...defaultBranchIds] } : null);
                else void changeRole(() => onDesk(value || null));
              }}
              options={withoutTill(person) ? DESK_OPTIONS.map((option) => option.value === "noTill" ? { ...option, label: noTillLabel(person) } : option) : DESK_OPTIONS}
              empty="None"
            />
          </div> : null}
          {!owner && newDesk && !grant ? (
            <div className="grid min-w-0 w-full gap-2">
              <BranchMultiSelect
                branches={assignableBranches}
                selectedIds={newDesk.branchIds}
                disabled={busy}
                error={branchError}
                onToggle={(branchId) => {
                  setBranchError("");
                  setNewDesk({ ...newDesk, branchIds: newDesk.branchIds.includes(branchId) ? newDesk.branchIds.filter((entry) => entry !== branchId) : [...newDesk.branchIds, branchId] });
                }}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (newDesk.branchIds.length === 0) {
                      setBranchError("Select at least one branch.");
                      return;
                    }
                    void changeRole(async () => {
                      const ok = await onDesk(newDesk.role, newDesk.branchIds);
                      if (ok) setNewDesk(null);
                      return ok;
                    });
                  }}
                >
                  Add desk access
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setNewDesk(null); setBranchError(""); }}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
          {grant && grant.role !== "owner" ? (
            <BranchMultiSelect
              branches={assignableBranches}
              selectedIds={personBranchIds}
              disabled={busy}
              error={branchError}
              onToggle={(branchId) => void toggleAssignedBranch(branchId)}
            />
          ) : null}
          {person.desk && !person.desk.noTill ? DESK_SWITCHES.map(({ key, label, hint }) => (
            <label key={key} className="flex min-h-11 w-full min-w-0 items-center gap-3 text-sm">
              <Switch checked={person.desk?.[key] === true} disabled={busy} aria-describedby={`${id}-${key}`} aria-label={`${label} for ${name}`} onCheckedChange={(on) => void onSwitch(key, on)} />
              <span className="min-w-0"><span className="block">{label}</span><span id={`${id}-${key}`} className="block text-xs text-muted-foreground">{hint}</span></span>
            </label>
          )) : null}
          {registrationVillas?.length ? (
            <VillaRegisterGrants villas={registrationVillas} selectedIds={person.registrationPropertyIds ?? []}
              disabled={busy} onChange={onRegistrationVillas} />
          ) : null}
          <div className="grid min-w-0 max-w-full flex-1 basis-40 gap-1 sm:flex-none">
            <Label htmlFor={`${id}-marketing`} className="text-xs font-normal text-muted-foreground">Marketing</Label>
            {recoveringMarketing && retryMarketing ? (
              <>
                <p className="text-sm">{MARKETING_ROLE_LABELS[retryMarketing]}</p>
                <Button size="sm" disabled={busy} onClick={() => void changeRole(async () => {
                  const ok = await onMarketing(retryMarketing);
                  if (ok) setRecoveringMarketing(false);
                  return ok;
                })}>Retry Marketing invitation</Button>
                <Button size="sm" variant="ghost" onClick={() => setRecoveringMarketing(false)}>Cancel retry</Button>
              </>
            ) : <RoleSelect id={`${id}-marketing`} label={separateMarketing ? `Marketing role for the separate account at ${person.email}` : `Marketing role for ${name}`} value={(marketing?.role ?? "") as MarketingRole | ""} disabled={busy} onChange={(value) => void changeRole(() => onMarketing(value || null))} options={MARKETING_OPTIONS} empty="None" />}
          </div>
        </div>
      ) : null}
    </li>
  );
}

const LIMIT_PROBLEM = "Use 0–100, up to two decimals.";
function limitProblem(text: string) {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text.trim())) return LIMIT_PROBLEM;
  return Number(text) > 100 ? LIMIT_PROBLEM : null;
}
const isStaleRules = (err: unknown) => {
  const data = err && typeof err === "object" && "data" in err ? (err as { data?: unknown }).data : undefined;
  return Boolean(data && typeof data === "object" && (data as { code?: unknown }).code === "STALE_RULES");
};

type Draft = { limit: string } & Record<RuleKey, Permission>;
const draftOf = (rules: CashierRules): Draft => ({ limit: String(basisPointsToPercent(rules.discountLimitPercent)), refund: rules.refund ?? "manager", voidPaidSale: rules.voidPaidSale, customPrice: rules.customPrice, paymentFix: rules.paymentFix });
const sameDraft = (a: Draft, b: Draft) => Number(a.limit) === Number(b.limit) && a.limit.trim() !== "" && RULES.every(({ key }) => a[key] === b[key]);

function CashierRulesPanel({ hasCashiers, onDirtyChange }: { hasCashiers: boolean | undefined; onDirtyChange?: (dirty: boolean) => void }) {
  const rules = useQuery(api.settings.cashierRules.getCashierRules, {});
  return (
    <Section
      title="Rules for all cashiers"
      label="Rules for all cashiers"
      tip={<>Cashiers can always sell, take payment and apply valid coupons. Anything that needs a manager becomes a request.</>}
      action={hasCashiers === false ? <Badge variant="muted" className="rounded-full">No cashiers</Badge> : <Badge variant="muted" className="rounded-full">Every branch</Badge>}
    >
      {rules === undefined ? <div className="grid place-items-center py-8"><Spinner label="Loading cashier rules" /></div> : <RulesForm rules={rules} onDirtyChange={onDirtyChange} />}
    </Section>
  );
}

function RulesForm({ rules, onDirtyChange }: { rules: CashierRules; onDirtyChange?: (dirty: boolean) => void }) {
  const id = useId();
  const update = useMutation(api.settings.cashierRules.updateCashierRules);
  const [revision, setRevision] = useState(rules.revision);
  const [base, setBase] = useState<Draft>(() => draftOf(rules));
  const [draft, setDraft] = useState<Draft>(() => draftOf(rules));
  const [state, setState] = useState<{ saving: boolean; saved: boolean; error: string }>({ saving: false, saved: false, error: "" });
  const lock = useRef(false);
  const [stale, setStale] = useState(false);
  const load = (next: CashierRules) => {
    setStale(false);
    setRevision(next.revision);
    setBase(draftOf(next));
    setDraft(draftOf(next));
  };
  const problem = limitProblem(draft.limit);
  const dirty = !sameDraft(draft, base);
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const set = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setState((current) => ({ ...current, saved: false }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (lock.current || problem || !dirty || stale || rules.revision > revision) return;
    lock.current = true;
    setState({ saving: true, saved: false, error: "" });
    try {
      const saved = await update({
        expectedRevision: revision,
        discountLimitPercent: percentToBasisPoints(Number(draft.limit)),
        voidPaidSale: draft.voidPaidSale,
        customPrice: draft.customPrice,
        paymentFix: draft.paymentFix,
        refund: draft.refund,
      });
      load(saved);
      setState({ saving: false, saved: true, error: "" });
    } catch (err) {
      if (isStaleRules(err)) {
        // Keep the local draft until the owner explicitly reviews the latest revision.
        setStale(true);
        setState({ saving: false, saved: false, error: "" });
      } else setState({ saving: false, saved: false, error: errorText(err, "Couldn’t save the rules.") });
    } finally {
      lock.current = false;
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)]", dirty && "pb-20")} aria-label="Rules for all cashiers">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-border py-2.5">
        <RuleLabel htmlFor={`${id}-limit`} className="min-w-0 text-sm font-normal text-foreground sm:whitespace-nowrap">Discount without approval</RuleLabel>
        <div className="w-28 shrink-0">
          <NumberField
            id={`${id}-limit`}
            inputMode="decimal"
            suffix="%"
            className={cn("h-10 min-w-0 text-right", problem && "border-destructive")}
            value={draft.limit}
            disabled={state.saving}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-limit-error` : undefined}
            onChange={(e) => set({ limit: e.target.value.replace(/[^\d.]/g, "") })}
          />
        </div>
        {problem ? <p id={`${id}-limit-error`} className="col-span-2 text-right text-xs text-destructive">{problem}</p> : null}
      </div>
      <p className="pt-5 pb-1 text-xs font-medium text-muted-foreground">Who can do this without asking</p>
      {RULES.map(({ key, label }) => (
        <div key={key} className={cn("grid min-w-0 grid-cols-1 items-center gap-2 border-border py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3", key !== RULES.at(-1)?.key && "border-b")}>
          <span id={`${id}-${key}-label`} className="min-w-0 text-sm text-foreground">{label}</span>
          <ToggleGroup id={`${id}-${key}`} variant="segmented" tone="subtle" className="w-full min-w-0 sm:w-64" value={draft[key]} onValueChange={(value: Permission) => set({ [key]: value })} aria-label={`${label} permission`} disabled={state.saving}>
            <ToggleGroupItem value="cashier">Any cashier</ToggleGroupItem><ToggleGroupItem value="manager">Manager only</ToggleGroupItem>
          </ToggleGroup>
        </div>
      ))}
      {state.error ? <p role="alert" className="pt-2 text-sm text-destructive">{state.error}</p> : null}
      {stale || rules.revision > revision || state.saved ? <div role="status" className="pt-3 text-sm text-muted-foreground">
        {stale || rules.revision > revision ? <>Rules changed on another device. Review latest before saving. <Button type="button" variant="outline" size="sm" disabled={state.saving || stale && rules.revision <= revision} onClick={() => { load(rules); setState({ saving: false, saved: false, error: "" }); }}>Reload latest</Button></> : state.saved ? <span className={cn("inline-flex items-center gap-1", TONES.success.text)}><Check aria-hidden className="size-4" /> Saved</span> : ""}
      </div> : null}
      {dirty ? (
        <StickyActionBar className="mt-3 justify-end" data-testid="rules-save-bar">
          <span className="mr-auto text-[13px] text-muted-foreground">Unsaved changes</span>
          <Button type="button" variant="ghost" disabled={state.saving} onClick={() => { setDraft(base); setState({ saving: false, saved: false, error: "" }); }}>Discard</Button>
          <Button type="submit" disabled={state.saving || Boolean(problem) || !dirty || stale || rules.revision > revision}>
            {state.saving ? <Spinner label="Saving" className="text-current" /> : null}
            Save
          </Button>
        </StickyActionBar>
      ) : null}
    </form>
  );
}
