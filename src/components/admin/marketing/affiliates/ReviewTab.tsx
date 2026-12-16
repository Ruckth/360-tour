import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import type { CreditRow } from "convex/shared/marketingAffiliateTypes";
import type { Claimant } from "convex/shared/referralProgram";
import { AlertTriangle, Check } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Label } from "@/components/ui/label";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { Toast, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { usePageSearchParams } from "@/platform/navigation";
import { CreditList, CreditReview } from "../AffiliatesView";
import { Callout } from "../MarketingBits";
import { useMarketingAccess } from "../MarketingAccess";
import { FLAG_LABEL, OVER_LIMIT_CHIPS, SELF_INVITE_CHIPS, plural } from "./programme-copy";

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
  return credit.payee?.kind === "partner" ? credit.payee.affiliateId : credit.payee?.kind === "guest" ? "guest" : null;
}

/**
 * Marketing › Affiliates › Review: the credits that wait for a decision,
 * each a warning row that opens in place, then the ones picked automatically (Change until paid), then
 * every credit behind "All credits". While AFFILIATE_PROGRAMME_ENABLED is off: today's review.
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
  const tracked = useQuery(api.marketing.referralLedger.list, { stage: "tracked" });
  const onHold = useQuery(api.marketing.referralLedger.list, { stage: "on_hold" });
  const payable = useQuery(api.marketing.referralLedger.list, { stage: "payable" });
  const decide = useMutation(api.marketing.commands.reviewCredit.reviewCredit);
  const change = useMutation(api.marketing.commands.changeCreditPick.changeCreditPick);
  const reopen = useMutation(api.marketing.commands.reopenCredit.reopenCredit);
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const order = current?.enabled ? current.settings.attribution.order : DEFAULT_ORDER;
  const waiting = review?.rows ?? [];
  const prepicked = [tracked, onHold, payable].flatMap((list) => list?.rows ?? []).filter((credit) => credit.prepicked);
  const loading = review === undefined;
  const partial = [review, tracked, onHold, payable].some((list) => list?.partial);

  function toggle(id: string) {
    setOpen((was) => (was === id ? null : id));
    setReason("");
    setError(null);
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
      setOpen(null);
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
    const back = options.find((o) => o.value === frozenValue(row) && o.value !== option.value);
    toast.show(`Credited to ${option.name}`, back ? {
      label: "Undo",
      run: () => change({ creditId: row._id, expectedRevision: row.revision + 1, pick: back.pick, reason: "Undo" }),
    } : undefined);
  });

  const refuse = (row: Credit, why: string, message: string) => act(async () => {
    await decide({ creditId: row._id, decision: "rejected", reason: why, expectedRevision: row.revision });
    toast.show(message, reopenUndo(row));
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
    const actions = canReview ? (
      <div className="flex flex-wrap justify-end gap-2">
        {conflict ? (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void refuse(row, "Nobody gets this sale", "No commission on this sale")}>Nobody</Button>
            <Button size="sm" disabled={busy || !pick} onClick={() => pick && void credit(row, options, pick, `Picked ${pick.label}`)}>
              <Check className="size-4" aria-hidden="true" />Credit my pick
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              const why = needReason();
              if (why) void refuse(row, why, payee ? `No credit for ${payee.name}` : "No credit on this sale");
            }}>No credit</Button>
            <Button size="sm" disabled={busy || !payee} onClick={() => {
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
        subtitle={`${row.label} · ${options.map((o) => o.label).join(", ") || "No eligible claimant"}`}
        meta={<StatusBadge tone={self ? "danger" : "warning"} label={self ? "Self-invite?" : conflict ? "Two claim it" : FLAG_LABEL[flags[0] ?? ""] ?? "Check"} />}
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
                {canReview ? reasonField(row, self ? SELF_INVITE_CHIPS : OVER_LIMIT_CHIPS) : null}
              </>
            )}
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

  return (
    <>
      <section className="grid gap-3">
        <PaneHeader
          title="Needs a decision"
          badge={loading ? undefined : waiting.length ? <StatusBadge tone="warning" label={String(waiting.length)} /> : <StatusBadge tone="success" label="Clear" />}
          description="Nothing is paid until you decide."
        />
        {partial ? <Callout tone="warning">Showing the newest credits only. Decide these and the rest appear.</Callout> : null}
        {loading ? <Spinner label="Loading decisions" />
          : waiting.length ? <ul className={LIST}>{waiting.map(decisionRow)}</ul>
          : <p className="py-6 text-center text-sm text-muted-foreground">All clear. Decisions go into each partner&apos;s statement.</p>}
      </section>
      {prepicked.length ? (
        <section className="grid gap-3">
          <PaneHeader
            title="Pre-picked automatically"
            description="Your claim order chose who gets these. Change one until it is paid; a reason is required."
          />
          <ul className={LIST}>{prepicked.map(prepickedRow)}</ul>
        </section>
      ) : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </>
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
