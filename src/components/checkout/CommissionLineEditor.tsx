import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { Rate } from "convex/shared/staffPay/programme";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { StaffPicker } from "@/components/admin/StaffPicker";
import { Button } from "@/components/ui/button";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { ReasonField } from "@/components/ui/reason-field";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import type { SellerChoice } from "./SellerSheet";
import type { OrderLine } from "./types";

type BillLine = Extract<FunctionReturnType<typeof api.services.pay.commission.forOrder>, { enabled: true }>["lines"][number];
type Mode = "default" | "none" | "percent" | "fixed";

const RATE_REASONS = ["Staff sale", "Promotion", "Manager decision"] as const;
const SPLIT_REASONS = ["Four-hand treatment", "Took over midway", "Manager decision"] as const;
/** The longest reason pay.commission keeps. */
const REASON_MAX = 300;
/** A line override's bounds (shared rateProblem): 1–50% or ฿10–5,000 per unit. */
const PERCENT_RANGE = { min: 1, max: 50 } as const;
const BAHT_RANGE = { min: 10, max: 5000, step: 10 } as const;
/** The second person's share of a split: 5–95% in steps of 5. */
const SHARE_RANGE = { min: 5, max: 95, step: 5 } as const;

/** "Kanya ฿220 · Ying ฿150", or "Nobody yet". */
function peopleText(people: readonly { name: string; amount: number }[]) {
  return people.length ? people.map((p) => `${p.name.split(" ")[0]} ${formatMoney(p.amount)}`).join(" · ") : "Nobody yet";
}

const sameRate = (a: Rate | null, b: Rate | null) => JSON.stringify(a) === JSON.stringify(b);
const sameShares = (a: readonly { staffId: string; bps: number }[] | null, b: readonly { staffId: string; bps: number }[] | null) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * One line's commission for managers and the owner: a rate for this line only (Default · None · % · ฿)
 * and, on services, a share with another therapist. Both are kept with a reason. On a paid bill the
 * change is counted in the bill's month, or in this month when that one is closed.
 */
export function CommissionLineEditor({ line, bill, team, paid = false, initiallyOpen = false, onDone }: {
  line: OrderLine;
  bill: BillLine;
  /** The active team, for the second therapist; undefined while it loads. */
  team: readonly SellerChoice[] | undefined;
  paid?: boolean;
  /** Open straight away (the receipt opens it from Change). */
  initiallyOpen?: boolean;
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [loads, setLoads] = useState(0);
  const id = useId();
  const close = () => { setOpen(false); onDone?.(); };
  return (
    <div className="grid gap-3">
      {initiallyOpen ? null : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-commission`}
          onClick={() => setOpen(!open)}
          className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-md px-2 text-left text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="text-sm">Commission</span>
          <span className="min-w-0 flex-1 text-right text-[13px] text-muted-foreground">{peopleText(bill.people)}</span>
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition motion-reduce:transition-none", open && "rotate-90")} />
        </button>
      )}
      {open ? <div id={`${id}-commission`}><Editor key={`${bill.sourceKey}:${loads}`} line={line} bill={bill} team={team} paid={paid} onDone={close} onReload={() => setLoads(loads + 1)} /></div> : null}
    </div>
  );
}

function Editor({ line, bill, team, paid, onDone, onReload }: {
  line: OrderLine; bill: BillLine; team: readonly SellerChoice[] | undefined; paid: boolean; onDone: () => void;
  /** Starts over from the bill as it is now. */
  onReload: () => void;
}) {
  const setOverride = useMutation(api.services.pay.commission.setOverride);
  const setShares = useMutation(api.services.pay.commission.setShares);
  const id = useId();
  // The commission this edit started from. Saves carry its revision, so a change someone else makes meanwhile is
  // never overwritten with what was on screen before it.
  const [base, setBase] = useState(bill);
  // Overrides are for sold lines; a visit's commission is set on the visit (its split only).
  const overridable = bill.sourceKey.startsWith("line:");
  const splittable = bill.saleType === "service";
  const current = base.override ?? null;
  const [mode, setMode] = useState<Mode>(current?.kind ?? "default");
  const [percent, setPercent] = useState(current?.kind === "percent" ? current.bps / 100 : 10);
  const [baht, setBaht] = useState(current?.kind === "fixed" ? current.amount / 100 : 100);
  // A visit's therapist is on the visit: the bill's line keeps the person it was sold with after a move.
  const credited = bill.people[0]?.staffId;
  const primary = base.shares?.[0]?.staffId ?? (overridable ? line.staffId ?? credited : credited ?? line.staffId) ?? null;
  const [sharing, setSharing] = useState(Boolean(base.shares?.length));
  const [partner, setPartner] = useState<Id<"staff"> | null>(base.shares?.[1]?.staffId ?? null);
  const [share, setShare] = useState(base.shares?.[1] ? base.shares[1].bps / 100 : 50);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const nextRate: Rate | null = mode === "default" ? null
    : mode === "none" ? { kind: "none" }
      : mode === "percent" ? { kind: "percent", bps: Math.round(percent * 100) }
        : { kind: "fixed", amount: Math.round(baht * 100) };
  const nextShares = sharing && primary && partner && partner !== primary
    ? [{ staffId: primary, bps: 10_000 - Math.round(share * 100) }, { staffId: partner, bps: Math.round(share * 100) }]
    : null;
  const rateChanged = overridable && !sameRate(nextRate, current);
  const sharesChanged = splittable && (sharing ? nextShares !== null && !sameShares(nextShares, base.shares ?? null) : Boolean(base.shares?.length));
  const incomplete = sharing && !nextShares;
  const stale = !saving && bill.revision > base.revision;
  const canSave = (rateChanged || sharesChanged) && !incomplete && reason.trim().length > 0 && !saving && !stale;
  const nameOf = (staffId: Id<"staff">) => team?.find((p) => p._id === staffId)?.name ?? bill.people.find((p) => p.staffId === staffId)?.name ?? "Staff";
  const partnerName = partner ? nameOf(partner).split(" ")[0] : "the second therapist";

  async function save() {
    setSaving(true);
    setError("");
    try {
      let { revision } = base;
      const edit = { sourceKey: base.sourceKey, reason: reason.trim() };
      if (rateChanged) {
        ({ revision } = await setOverride({ ...edit, expectedRevision: revision, override: nextRate }));
        // The rate is in: if the split below fails, saving again only retries the split.
        setBase({ ...base, revision, override: nextRate ?? undefined });
      }
      if (sharesChanged) await setShares({ ...edit, expectedRevision: revision, shares: nextShares });
      onDone();
    } catch (err) {
      setError(errorText(err, "That didn't save. Try again."));
    } finally {
      setSaving(false);
    }
  }

  if (!overridable && !splittable) {
    return <p className="text-xs text-muted-foreground">This visit&apos;s commission follows its therapist. Change the therapist on the appointment.</p>;
  }
  return (
    <div className="grid gap-4" data-testid="commission-editor">
      {overridable ? (
        <div className="grid gap-2">
          <span id={`${id}-rate`} className="text-xs font-medium text-muted-foreground">Rate for this line</span>
          <ToggleGroup aria-labelledby={`${id}-rate`} value={mode} onValueChange={setMode} sizing="fit" tone="subtle" disabled={saving}>
            <ToggleGroupItem value="default">Default</ToggleGroupItem>
            <ToggleGroupItem value="none">None</ToggleGroupItem>
            <ToggleGroupItem value="percent" aria-label="Percent">%</ToggleGroupItem>
            <ToggleGroupItem value="fixed" aria-label="Fixed amount">฿</ToggleGroupItem>
          </ToggleGroup>
          {mode === "percent" ? (
            <QuantityStepper value={percent} min={PERCENT_RANGE.min} max={PERCENT_RANGE.max} onChange={setPercent} formatValue={(v) => `${v}%`}
              decreaseLabel="Lower rate" increaseLabel="Higher rate" limitMessage="At most 50%." disabled={saving} />
          ) : mode === "fixed" ? (
            <QuantityStepper value={baht} min={BAHT_RANGE.min} max={BAHT_RANGE.max} step={BAHT_RANGE.step} onChange={setBaht} formatValue={(v) => `฿${v.toLocaleString("en-US")}`}
              decreaseLabel="Lower amount" increaseLabel="Higher amount" limitMessage="At most ฿5,000 each." disabled={saving} />
          ) : null}
          {mode === "default" ? <p className="text-xs text-muted-foreground">Each person&apos;s own commission group sets the rate.</p> : null}
        </div>
      ) : null}
      {splittable ? (
        <div className="grid gap-2">
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>Share with another therapist</span>
            <Switch checked={sharing} disabled={saving || !primary} onCheckedChange={setSharing} />
          </label>
          {!primary ? <p className="text-xs text-muted-foreground">Choose the therapist first.</p> : null}
          {sharing && primary ? (
            <>
              <span id={`${id}-partner`} className="text-xs font-medium text-muted-foreground">With</span>
              {team ? (
                <StaffPicker
                  labelledBy={`${id}-partner`}
                  value={partner ?? ""}
                  disabled={saving}
                  onValueChange={(value) => setPartner(team.find((p) => p._id === value)?._id ?? null)}
                  options={team.filter((p) => p._id !== primary).map((p) => ({ value: p._id, label: p.name, staff: p }))}
                />
              ) : <Spinner label="Loading the team" />}
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs text-muted-foreground">{partnerName}&apos;s share</span>
                <QuantityStepper value={share} min={SHARE_RANGE.min} max={SHARE_RANGE.max} step={SHARE_RANGE.step} onChange={setShare} formatValue={(v) => `${v}%`}
                  decreaseLabel={`Less for ${partnerName}`} increaseLabel={`More for ${partnerName}`} limitMessage="Each person keeps at least 5%." minLimitMessage="Each person keeps at least 5%." disabled={saving} />
              </div>
              <p className="text-xs text-muted-foreground">{nameOf(primary).split(" ")[0]} {100 - share}% · {partnerName} {share}%. Each earns at their own rate.</p>
            </>
          ) : null}
        </div>
      ) : null}
      <ReasonField compact value={reason} onChange={setReason} chips={sharing || !overridable ? SPLIT_REASONS : RATE_REASONS} maxLength={REASON_MAX} disabled={saving} />
      {paid ? <p className="text-xs text-muted-foreground">Counted in the bill&apos;s month, or in this month if that one is closed.</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!canSave} onClick={() => void save()}>
          {saving ? <Spinner label="Saving" className="text-current" /> : null}
          Save commission
        </Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onDone}>Cancel</Button>
      </div>
      {stale ? (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span>This commission changed while you were editing.</span>
          <Button size="sm" variant="outline" onClick={onReload}>Show the latest</Button>
        </div>
      ) : error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
