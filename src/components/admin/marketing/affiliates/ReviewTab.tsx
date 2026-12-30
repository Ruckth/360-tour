import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import type { CreditRow } from "convex/shared/marketingAffiliateTypes";
import type { Claimant } from "convex/shared/referralProgram";
import { REVIEW_BATCH_LIMIT, bulkGroup, reviewGroups, type BulkGroup, type ReviewGroup } from "convex/shared/referralReview";
import { AlertTriangle, Check, X } from "lucide-react";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { useMemo, useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { EASE_OUT } from "@/components/ui/expandable";
import { Label } from "@/components/ui/label";
import { MotionFeatures, useMotionReady } from "@/components/ui/lazy-motion";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { Toast, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { usePageSearchParams } from "@/platform/navigation";
import { CreditList, CreditReview } from "../AffiliatesView";
import { Callout } from "../MarketingBits";
import { useMarketingAccess } from "../MarketingAccess";
import { DECISION_CHIPS, FLAG_LABEL, GROUP_CHIPS, GROUP_LABEL, plural } from "./programme-copy";

type Credit = FunctionReturnType<typeof api.marketing.referralLedger.list>["rows"][number];
type Pick = { kind: "partner"; affiliateId: Id<"marketingAffiliates"> } | { kind: "guest" } | { kind: "nobody" };
type Option = { value: string; label: string; name: string; pick: Pick; claimant: Claimant };

const LIST = "divide-y divide-border rounded-lg border border-border";
const STAGE_LABEL: Record<string, string> = { tracked: "Not stayed yet", on_hold: "On hold", payable: "Payable" };
const DEFAULT_ORDER: readonly Claimant[] = ["code", "partner", "invite"];

/** Who can be credited on a sale: its eligible frozen partner candidates and inviting guest, in claim order. */
function claimants(credit: Credit, order: readonly Claimant[]): Option[] {
  const options: Option[] = credit.candidates.filter((c) => c.eligible).map((c) => ({
    value: c.affiliateId,
    label: `${c.name} (${c.origin === "coupon" ? "code" : "link"})`,
    name: c.name,
    pick: { kind: "partner", affiliateId: c.affiliateId },
    claimant: c.origin === "coupon" ? "code" : "partner",
  }));
  const invite = credit.snapshot.invite;
  if (invite?.eligible) options.push({ value: "guest", label: `${invite.firstName} (invite)`, name: invite.firstName, pick: { kind: "guest" }, claimant: "invite" });
  return options.sort((a, b) => order.indexOf(a.claimant) - order.indexOf(b.claimant));
}

/** The option the sale's frozen pick points at, if any. */
function frozenValue(credit: Credit) {
  // A manual credit has no payee yet: the sale's own partner is the pick.
  if (credit.manual) return credit.affiliateId ?? null;
  return credit.payee?.kind === "partner" ? credit.payee.affiliateId : credit.payee?.kind === "guest" ? "guest" : null;
}

/** Every reason a waiting row shows, the first one leading (shared/referralReview). */
const groupsOf = (credit: Credit): ReviewGroup[] =>
  reviewGroups({ flags: credit.flags, candidates: credit.candidates, invite: credit.snapshot.invite, moneyMoved: credit.moneyMoved });
/** The batch a waiting row may join: one reason only, no money moved on it; else it is decided on its own. */
const bulkOf = (credit: Credit): BulkGroup | null =>
  // A manual credit is not in the programme's lifecycle: decided on its own.
  credit.manual ? null : bulkGroup({ flags: credit.flags, candidates: credit.candidates, invite: credit.snapshot.invite, moneyMoved: credit.moneyMoved });

/** "Khun Somchai ×2, Phuket Tours ×1": who a batch approval credits, by each row's frozen pick. */
function picksText(rows: readonly Credit[], order: readonly Claimant[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = claimants(row, order).find((o) => o.value === frozenValue(row))?.name ?? "Nobody";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => `${name} ×${count}`).join(", ");
}

/**
 * Marketing › Affiliates › Review: the credits that wait for a decision, each a warning row that opens in
 * place (a reviewer finds the first one open; rows with the same flag can be ticked and decided together),
 * then, folded, the ones picked automatically (Change until paid) and every credit behind "All credits".
 * While AFFILIATE_PROGRAMME_ENABLED is off: today's review.
 */
export function ReviewTab() {
  const stages = useQuery(api.marketing.referralLedger.stages, {});
  const requestedPartner = usePageSearchParams().get("partner");
  const [allOpen, setAllOpen] = useState(Boolean(requestedPartner));
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-5 px-4 py-4 sm:px-6">
      {stages === undefined ? <Spinner label="Loading referrals" />
        : !stages.enabled ? <AllCredits />
        : (
          <>
            <Decisions />
            <Disclosure
              label="All credits"
              hint={`${plural(stages.stages.reduce((sum, row) => sum + row.count, 0), "credit")}${stages.partial ? " or more" : ""} · with history`}
              open={allOpen}
              onOpenChange={setAllOpen}
              lazy="first-open"
              className="border-t border-border"
              contentClassName="grid gap-5 pt-3"
            >
              <AllCredits />
            </Disclosure>
          </>
        )}
    </div>
  );
}

function Decisions() {
  const { capabilities } = useMarketingAccess();
  const canReview = capabilities.reviewCredits;
  const current = useQuery(api.marketing.program.current, {});
  const review = useQuery(api.marketing.referralLedger.list, { stage: "review" });
  const tracked = useQuery(api.marketing.referralLedger.list, { stage: "tracked", prepicked: true });
  const onHold = useQuery(api.marketing.referralLedger.list, { stage: "on_hold", prepicked: true });
  const payable = useQuery(api.marketing.referralLedger.list, { stage: "payable", prepicked: true });
  const decide = useMutation(api.marketing.commands.reviewCredit.reviewCredit);
  const decideMany = useMutation(api.marketing.commands.decideCredits.decideCredits);
  const undoMany = useMutation(api.marketing.commands.decideCredits.undoDecisions);
  const change = useMutation(api.marketing.commands.changeCreditPick.changeCreditPick);
  const reopen = useMutation(api.marketing.commands.reopenCredit.reopenCredit);
  const toast = useToast();
  // undefined: nobody chose yet, so a reviewer finds the first waiting row open.
  const [chosenOpen, setOpen] = useState<string | null | undefined>(undefined);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Rows ticked to decide together: one flag at a time (owner decision D4).
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkReason, setBulkReason] = useState("");
  const [bulkError, setBulkError] = useState<string | null>(null);

  const order = current?.enabled ? current.settings.attribution.order : DEFAULT_ORDER;
  const waiting = useMemo(() => review?.rows ?? [], [review?.rows]);
  const { bulkById, countByGroup, waitingIds } = useMemo(() => {
    const bulkById = new Map<string, BulkGroup | null>();
    const countByGroup = new Map<BulkGroup, number>();
    const waitingIds = new Set<string>();
    for (const row of waiting) {
      waitingIds.add(row._id);
      const group = bulkOf(row);
      bulkById.set(row._id, group);
      if (group !== null) countByGroup.set(group, (countByGroup.get(group) ?? 0) + 1);
    }
    return { bulkById, countByGroup, waitingIds };
  }, [waiting]);
  const prepicked = [tracked, onHold, payable].flatMap((list) => list?.rows ?? []);
  const loading = review === undefined;
  const partial = [review, tracked, onHold, payable].some((list) => list?.partial);
  // Rows that left the list (decided elsewhere) drop out of the selection.
  const selected = waiting.filter((row) => ticked.has(row._id));
  const selectedGroup = selected[0] ? bulkById.get(selected[0]._id) ?? null : null;
  const sameGroup = (group: BulkGroup) => waiting.filter((row) => bulkById.get(row._id) === group);
  // The bar closing (last row unticked, or decided elsewhere) drops its reason, so the next batch starts empty.
  const [barOpen, setBarOpen] = useState(false);
  if (barOpen !== (selectedGroup !== null)) {
    setBarOpen(selectedGroup !== null);
    if (selectedGroup === null) {
      setBulkReason("");
      setBulkError(null);
    }
  }
  const open = chosenOpen === undefined ? (canReview && !selected.length ? waiting[0]?._id ?? null : null) : chosenOpen;

  function toggle(id: string) {
    setOpen(open === id ? null : id);
    setReason("");
    setError(null);
  }

  function tick(row: Credit) {
    setBulkError(null);
    setTicked((was) => {
      const next = new Set([...was].filter((id) => waitingIds.has(id)));
      if (next.has(row._id)) next.delete(row._id);
      else next.add(row._id);
      return next;
    });
  }
  function clearSelection() {
    setTicked(new Set());
    setBulkReason("");
    setBulkError(null);
  }

  /**
   * The ticked rows decided in one call with one reason: each still runs every check of a single
   * decision on the server, and one that fails (decided by someone else, the sale changed) is named in
   * the Toast while the rest go through. Undo sends the whole batch back to Review.
   */
  async function decideSelected(decision: "approved" | "rejected") {
    if (!selectedGroup || !selected.length) return;
    const why = bulkReason.trim();
    if (!why) {
      setBulkError("Add a reason: it goes into each credit's history.");
      return;
    }
    setBusy(true);
    try {
      const result = await decideMany({
        items: selected.map((row) => ({ creditId: row._id, expectedRevision: row.revision })),
        group: selectedGroup, decision, reason: why,
      });
      clearSelection();
      setOpen(undefined);
      const done = result.done.length;
      const failed = result.failed[0] ? `${result.failed.length} not saved: ${result.failed[0].message}` : null;
      if (!done) {
        toast.fail(failed ?? "Nothing was saved. Try again.");
        return;
      }
      const saved = decision === "approved"
        ? selectedGroup === "two_claim" ? `${plural(done, "sale")} credited to the claim order's pick` : `${plural(done, "credit")} allowed`
        : `No credit on ${plural(done, "sale")}`;
      toast.show([saved, failed].filter(Boolean).join(" · "), {
        label: "Undo",
        run: async () => {
          const back = await undoMany({ items: result.done });
          if (back.failed[0]) throw new Error(`${plural(back.failed.length, "credit")} couldn't go back: ${back.failed[0].message}`);
        },
      });
    } catch (err) {
      toast.fail(errorText(err, "Couldn't save the decisions. Try again."));
    } finally {
      setBusy(false);
    }
  }
  const chosen = (credit: Credit, options: Option[]) =>
    options.find((o) => o.value === picks[credit._id]) ?? options.find((o) => o.value === frozenValue(credit)) ?? options[0];

  /**
   * One decision, one server call. A failure goes to the Toast: the row it came from may have left the
   * list (someone else decided it, or the sale changed).
   */
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      // The next waiting row opens, so decisions run one after another.
      setOpen(undefined);
      setReason("");
    } catch (err) {
      toast.fail(errorText(err, "Couldn't save the decision. Try again."));
    } finally {
      setBusy(false);
    }
  }

  /** Nobody and No credit void the credit; Undo sends it back to Review to decide again (reopenCredit). */
  const reopenUndo = (row: Credit) => ({
    label: "Undo",
    run: () => reopen({ creditId: row._id, expectedRevision: row.revision + 1, reason: "Undo" }),
  });

  /** Approve for `option` in one call: the inviting guest over a frozen partner too (the server moves the money). */
  const credit = (row: Credit, options: Option[], option: Option, why: string) => act(async () => {
    await decide({
      creditId: row._id, decision: "approved", reason: why, expectedRevision: row.revision,
      ...(option.pick.kind === "partner" ? { affiliateId: option.pick.affiliateId } : option.pick.kind === "guest" ? { pick: "guest" as const } : {}),
    });
    // Undo puts the credit back with the frozen pick; a credit approved as picked has nothing to go back to.
    // A manual credit has no way back: the server undoes programme credits only.
    const back = row.manual ? undefined : options.find((o) => o.value === frozenValue(row) && o.value !== option.value);
    toast.show(`Credited to ${option.name}`, back ? {
      label: "Undo",
      run: () => change({ creditId: row._id, expectedRevision: row.revision + 1, pick: back.pick, reason: "Undo" }),
    } : undefined);
  });

  const refuse = (row: Credit, why: string, message: string) => act(async () => {
    await decide({ creditId: row._id, decision: "rejected", reason: why, expectedRevision: row.revision });
    toast.show(message, row.manual ? undefined : reopenUndo(row));
  });

  const moveTo = (row: Credit, options: Option[], option: Option | undefined, why: string) => act(async () => {
    const pick: Pick = option?.pick ?? { kind: "nobody" };
    await change({ creditId: row._id, expectedRevision: row.revision, pick, reason: why });
    const back = options.find((o) => o.value === frozenValue(row));
    toast.show(option ? `Moved to ${option.name}` : "No commission on this sale", !option ? reopenUndo(row) : back ? {
      label: "Undo",
      run: () => change({ creditId: row._id, expectedRevision: row.revision + 1, pick: back.pick, reason: "Undo" }),
    } : undefined);
  });

  const reasonField = (row: Credit, chips: readonly string[]) => (
    <ReasonField
      compact id={`reason-${row._id}`} label="Reason" value={reason} chips={[...chips]} maxLength={1000} error={error}
      onChange={(next) => {
        setReason(next);
        setError(null);
      }}
    />
  );
  const needReason = () => {
    if (reason.trim()) return reason.trim();
    setError("Add a reason: it goes into the credit's history.");
    return null;
  };

  function pickGroup(row: Credit, options: Option[], value: string, withNobody = false) {
    return (
      <ToggleGroup
        variant="segmented" tone="subtle" sizing="fit" value={value} aria-label="Who gets the credit"
        onValueChange={(next) => setPicks((all) => ({ ...all, [row._id]: next }))}
      >
        {options.map((o) => <ToggleGroupItem key={o.value} value={o.value}>{o.label}</ToggleGroupItem>)}
        {withNobody ? <ToggleGroupItem value="nobody">Nobody</ToggleGroupItem> : null}
      </ToggleGroup>
    );
  }

  function decisionRow(row: Credit) {
    const options = claimants(row, order);
    const self = row.flags.includes("self_referral");
    const conflict = !self && options.length > 1;
    const pick = chosen(row, options);
    const payee = options.find((o) => o.value === frozenValue(row)) ?? options[0];
    const flags = row.flags.filter((flag) => FLAG_LABEL[flag]);
    const groups = groupsOf(row);
    const group = groups[0]!;
    // "Over limit" is what a programme credit with no other reason waits for; a manual one has no such reason.
    const badge = row.manual && group === "over_limit" ? "Manual review" : groups.map((item) => GROUP_LABEL[item]).join(" · ");
    // The server approves only a settled sale; say so here for a manual credit that is still unpaid.
    const unsettled = row.manual && !row.eligible;
    const batch = bulkById.get(row._id) ?? null;
    // The frozen pick: who "Allow" and a batch approval credit.
    const frozen = options.find((o) => o.value === frozenValue(row));
    // A row can join a batch when another row has its one reason and no other reason is ticked.
    const joinable = canReview && batch !== null && (countByGroup.get(batch) ?? 0) > 1;
    const isTicked = ticked.has(row._id);
    const actions = canReview ? (
      <div className="flex flex-wrap justify-end gap-2">
        {conflict ? (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void refuse(row, "Nobody gets this sale", "No commission on this sale")}>Nobody</Button>
            <Button size="sm" disabled={busy || !pick || unsettled} onClick={() => pick && void credit(row, options, pick, `Picked ${pick.label}`)}>
              <Check className="size-4" aria-hidden="true" />Credit my pick
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              const why = needReason();
              if (why) void refuse(row, why, payee ? `No credit for ${payee.name}` : "No credit on this sale");
            }}>No credit</Button>
            <Button size="sm" disabled={busy || !payee || unsettled} onClick={() => {
              const why = needReason();
              if (why && payee) void credit(row, options, payee, why);
            }}>
              <Check className="size-4" aria-hidden="true" />Allow credit
            </Button>
          </>
        )}
      </div>
    ) : <p className="text-xs text-muted-foreground">Staff who review credits decide this.</p>;
    return (
      <Row
        key={row._id}
        tone="warning"
        open={open === row._id}
        onClick={() => toggle(row._id)}
        leading={<AlertTriangle className="size-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />}
        title={`${row.ref} · ${formatMoney(row.eligibleNet)}`}
        subtitle={`${row.label} · ${options.map((o) => o.label).join(", ") || "No eligible claimant"}${conflict ? ` → ${frozen?.name ?? "nobody picked"}` : ""}`}
        meta={<StatusBadge tone={self || group === "money_moved" ? "danger" : "warning"} label={badge} />}
        trailing={joinable ? (
          <TickBox
            checked={isTicked}
            disabled={busy || (selectedGroup !== null && selectedGroup !== batch)}
            onChange={() => tick(row)}
            label={`Select ${row.ref}`}
          />
        ) : undefined}
        detail={open === row._id ? (
          <div className="grid gap-3 py-3">
            {conflict ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {payee && frozenValue(row) ? `Your claim order picks ${payee.label}. Change it if you know better.` : "Pick who gets it."}
                </p>
                {canReview && pick ? pickGroup(row, options, pick.value) : null}
              </>
            ) : (
              <>
                {flags.length ? (
                  <div className="flex flex-wrap gap-1.5">{flags.map((flag) => <StatusBadge key={flag} tone="warning" label={FLAG_LABEL[flag]!} />)}</div>
                ) : null}
                {canReview ? reasonField(row, row.manual ? DECISION_CHIPS : GROUP_CHIPS[group]) : null}
              </>
            )}
            {unsettled ? <p className="text-xs text-muted-foreground">Not eligible for approval yet: nothing is collected on this sale.</p> : null}
            {actions}
          </div>
        ) : undefined}
      />
    );
  }

  function prepickedRow(row: Credit) {
    const options = claimants(row, order);
    const now = options.find((o) => o.value === frozenValue(row));
    const value = picks[row._id] ?? frozenValue(row) ?? "nobody";
    const target = options.find((o) => o.value === value);
    const isOpen = canReview && open === row._id;
    return (
      <Row
        key={row._id}
        open={isOpen}
        disabled={!canReview}
        onClick={() => toggle(row._id)}
        title={`${row.ref} · ${formatMoney(row.eligibleNet)}`}
        subtitle={`${row.label} · Picked ${now?.label ?? row.affiliateName ?? "nobody"}`}
        meta={<StatusBadge tone="neutral" label={STAGE_LABEL[row.stage] ?? row.stage} />}
        trailing={canReview && !isOpen ? <span className="text-xs font-medium text-primary">Change</span> : undefined}
        detail={isOpen ? (
          <div className="grid gap-3 py-3">
            {pickGroup(row, options, value, true)}
            {reasonField(row, ["Partner confirmed", "Guest told us", "Fix a mistake"])}
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => toggle(row._id)}>Cancel</Button>
              <Button size="sm" disabled={busy || value === (frozenValue(row) ?? "nobody")} onClick={() => {
                const why = needReason();
                if (why) void moveTo(row, options, target, why);
              }}>Change</Button>
            </div>
          </div>
        ) : undefined}
      />
    );
  }

  const groupRows = selectedGroup ? sameGroup(selectedGroup) : [];
  const nobodyPicked = selected.filter((row) => frozenValue(row) === null);
  const bulkBar = selectedGroup ? (
    <BulkBar
      count={selected.length}
      group={selectedGroup}
      // "Select all" takes every row with this flag, up to one batch.
      onSelectAll={groupRows.length > selected.length ? () => setTicked(new Set(groupRows.slice(0, REVIEW_BATCH_LIMIT).map((row) => row._id))) : undefined}
      allCount={Math.min(groupRows.length, REVIEW_BATCH_LIMIT)}
      reason={bulkReason}
      error={bulkError}
      onReason={(next) => {
        setBulkReason(next);
        setBulkError(null);
      }}
      busy={busy}
      approveBlocked={nobodyPicked[0] ? `Nobody is picked on ${nobodyPicked[0].ref}: decide it on its own.` : null}
      picks={picksText(selected, order)}
      onDecide={(decision) => void decideSelected(decision)}
      onClear={clearSelection}
    />
  ) : null;

  return (
    <>
      <section className="grid gap-3">
        <PaneHeader
          title="Needs a decision"
          badge={loading ? undefined : waiting.length ? <StatusBadge tone="warning" label={String(waiting.length)} /> : <StatusBadge tone="success" label="Clear" />}
          description="Nothing is paid until you decide."
        />
        {partial ? <Callout tone="warning">Showing the newest credits only. Decide these and the rest appear.</Callout> : null}
        <MotionFeatures>
          <AnimatePresence initial={false}>{bulkBar}</AnimatePresence>
        </MotionFeatures>
        {loading ? <Spinner label="Loading decisions" />
          : waiting.length ? <ul className={LIST}>{waiting.map(decisionRow)}</ul>
          : <p className="py-6 text-center text-sm text-muted-foreground">All clear. Decisions go into each partner&apos;s statement.</p>}
      </section>
      {prepicked.length ? (
        <Disclosure
          label="Pre-picked automatically"
          hint={`${plural(prepicked.length, "credit")} · change one until it is paid`}
          className="border-t border-border"
          contentClassName="grid gap-3 pt-3"
          data-testid="prepicked"
        >
          <p className="text-xs text-muted-foreground">Your claim order chose who gets these. A change needs a reason.</p>
          <ul className={LIST}>{prepicked.map(prepickedRow)}</ul>
        </Disclosure>
      ) : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </>
  );
}

/** A row's tick box for deciding rows together; off while another flag is ticked. */
function TickBox({ checked, disabled, label, onChange }: { checked: boolean; disabled: boolean; label: string; onChange: () => void }) {
  return (
    <label className={cn("inline-flex size-11 items-center justify-center rounded focus-within:ring-2 focus-within:ring-ring", disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer")}>
      <input
        type="checkbox"
        className="size-4 accent-foreground pointer-coarse:size-5 enabled:cursor-pointer disabled:cursor-not-allowed"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-label={label}
      />
    </label>
  );
}

/**
 * The bar over ticked rows: how many and their flag, Select all, one reason (preset buttons for that
 * flag) and the two decisions, named by what they do. It slides in when the first row is ticked.
 */
function BulkBar({ count, group, onSelectAll, allCount, reason, error, onReason, busy, approveBlocked, picks, onDecide, onClear }: {
  count: number;
  group: BulkGroup;
  onSelectAll?: () => void;
  allCount: number;
  reason: string;
  error: string | null;
  onReason: (reason: string) => void;
  busy: boolean;
  /** Why the approval can't run for every ticked row (one has nobody picked). */
  approveBlocked: string | null;
  /** Who the approval credits, by frozen pick: "Khun Somchai ×2, Phuket Tours ×1". */
  picks: string;
  onDecide: (decision: "approved" | "rejected") => void;
  onClear: () => void;
}) {
  const reduce = useReducedMotion();
  const ready = useMotionReady();
  const conflict = group === "two_claim";
  const approve = conflict ? `Credit ${plural(count, "pick")}` : `Allow ${plural(count, "credit")}`;
  return (
    <m.div
      key="bulk"
      role="toolbar"
      aria-label="Decide the ticked referrals"
      data-testid="review-bulk-bar"
      className="sticky top-(--strip) z-10 grid gap-3 rounded-lg border border-amber-500/30 bg-background/95 p-3 shadow-sm backdrop-blur"
      initial={ready && !reduce ? { opacity: 0, y: -6 } : false}
      animate={{ opacity: 1, y: 0 }}
      exit={ready && !reduce ? { opacity: 0, y: -6 } : { opacity: 0, transition: { duration: 0 } }}
      transition={{ duration: 0.18, ease: EASE_OUT }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{count} selected</span>
        <StatusBadge tone={group === "self_referral" ? "danger" : "warning"} label={GROUP_LABEL[group]} />
        {onSelectAll ? <Button size="sm" variant="ghost" disabled={busy} onClick={onSelectAll}>Select all {allCount}</Button> : null}
        <Button size="sm" variant="ghost" className="ms-auto" disabled={busy} onClick={onClear}>
          <X className="size-4" aria-hidden="true" />Clear
        </Button>
      </div>
      <ReasonField
        compact id="bulk-reason" label="Reason for all" value={reason} chips={[...GROUP_CHIPS[group]]} maxLength={1000} error={error}
        onChange={onReason}
      />
      {/* Who the approval credits, row by row their frozen pick, before anyone presses it. */}
      <p className="text-xs text-muted-foreground" data-testid="bulk-picks">{approve}: {picks}</p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {approveBlocked ? <span className="me-auto text-xs text-muted-foreground">{approveBlocked}</span> : null}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide("rejected")}>
          {conflict ? `Nobody for ${count}` : `No credit for ${count}`}
        </Button>
        <Button size="sm" disabled={busy || approveBlocked !== null} onClick={() => onDecide("approved")}>
          <Check className="size-4" aria-hidden="true" />
          {approve}
        </Button>
      </div>
    </m.div>
  );
}

/** Every credit with its history, as before the programme; `?partner=` picks the partner. */
function AllCredits() {
  const { capabilities } = useMarketingAccess();
  const requestedPartner = usePageSearchParams().get("partner");
  const [selection, setSelection] = useState<{ requested: string | null; id: string }>();
  const [state, setState] = useState(capabilities.reviewCredits ? "pending" : "all");
  const [opened, setOpened] = useState<CreditRow | null>(null);
  const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
  const selected = selection?.requested === requestedPartner ? selection.id : requestedPartner;
  const partner = partners?.rows.find((row) => row._id === selected)?._id ?? "all";
  const credits = useQuery(api.marketing.affiliates.listCredits, {
    affiliateId: partner === "all" ? undefined : (partner as Id<"marketingAffiliates">),
    state: state === "all" ? undefined : (state as CreditRow["state"]),
  });
  const detail = useQuery(api.marketing.affiliates.getCredit, opened ? { creditId: opened._id } : "skip");
  const review = useMutation(api.marketing.commands.reviewCredit.reviewCredit);
  const refresh = useMutation(api.marketing.commands.refreshCredit.refreshCredit);
  const partnerFilter = (
    <div className="grid gap-1.5">
      <Label htmlFor="affiliate-filter">Referral partner</Label>
      <SelectField
        id="affiliate-filter"
        value={partner}
        onValueChange={(id) => setSelection({ requested: requestedPartner, id })}
        options={[{ value: "all", label: "All partners" }, ...(partners?.rows ?? []).map((p) => ({ value: p._id, label: p.name }))]}
      />
    </div>
  );
  return (
    <>
      <CreditList
        partnerFilter={partnerFilter}
        credits={credits?.rows}
        partial={credits?.partial ?? false}
        partnerName={partners?.rows.find((row) => row._id === partner)?.name ?? "All partners"}
        state={state}
        onState={setState}
        onOpen={setOpened}
      />
      {opened && (
        <CreditReview
          key={opened._id}
          detail={detail}
          canReview={capabilities.reviewCredits}
          onReview={review}
          onRefresh={(creditId) => refresh({ creditId })}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
