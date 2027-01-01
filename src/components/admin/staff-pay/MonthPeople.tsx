import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { PAY_REASON_MAX, reasonProblem, UNDO_PAID_MS } from "convex/shared/staffPay/month";
import { SALE_TYPES } from "convex/shared/staffPay/programme";
import { firstNameOf } from "convex/shared/staffPay/rules";
import { Circle, CircleCheck, Plus, X } from "lucide-react";
import { useState } from "react";
import { adminStaffPayPath, adminStaffProfilePath } from "@/components/admin/admin-routes";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { Button, ButtonLink } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import { SplitBar } from "@/components/ui/split-bar";
import type { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { AddToSeveral } from "./AddToSeveral";
import { AdjustmentForm } from "./AdjustmentForm";
import { DayPaySuggestion } from "./DayPaySuggestion";
import { LevelMedal } from "./LevelMedal";
import { PAY_PARTS, dayPayMissing, earlierText, monthName, partsText, payParts, payTerms, type MonthPerson, type MonthReport } from "./month-view";
import { LIST, SALE_TYPE_META, baht } from "./staff-pay-copy";
import { useTellPaid } from "./TellPaid";

type Notify = ReturnType<typeof useToast>["show"];
type Line = MonthPerson["lines"][number];

const REMOVE_CHIPS = ["Entered twice", "Wrong amount", "Wrong person"] as const;
const KIND_TEXT = { bonus: "Challenge bonus", top_up: "Top-up", adjustment: "Adjustment" } as const;

/**
 * "By person": one row per person with their month total and what it is made of; opening it shows the breakdown, lines and
 * adjustments. An open month can give several people the same bonus or deduction; a closed one ticks each person as paid.
 */
export function MonthPeople({ report, notify }: { report: MonthReport; notify: Notify }) {
  const [open, setOpen] = useState<Id<"staff"> | null>(null);
  const [several, setSeveral] = useState(false);
  const { state } = report.status;
  const label = monthName(report.month, report.currentMonth);
  const heading = report.month === report.currentMonth ? `By person · ${label} so far` : `By person · ${label}`;
  if (!report.people.length) {
    return (
      <section aria-labelledby="pay-by-person" className="grid gap-2 border-t border-dashed border-border pt-4">
        <h3 id="pay-by-person" className="text-sm font-semibold">No pay plans yet</h3>
        <p className="text-sm text-muted-foreground">
          Add levels and groups, then set each person’s pay plan on their profile.{" "}
          <Link href={adminStaffPayPath("levels")} className="font-medium text-primary underline-offset-2 hover:underline">Levels</Link>
          {" · "}
          <Link href={adminStaffPayPath("groups")} className="font-medium text-primary underline-offset-2 hover:underline">Commission groups</Link>
        </p>
      </section>
    );
  }
  // Ticked before the month was closed or changed elsewhere: only an open month takes a bonus.
  const adding = several && state === "open";
  const used = new Set(report.people.flatMap((person) => payParts(person).map((part) => part.key)));
  return (
    <section aria-labelledby="pay-by-person" className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="pay-by-person" tabIndex={-1} className="text-sm font-semibold outline-none">{adding ? `Bonus or deduction · ${label}` : heading}</h3>
        {state === "open" && !adding && report.people.length > 1 ? (
          <Button size="sm" variant="ghost" className="-me-3" onClick={() => setSeveral(true)}>
            <Plus aria-hidden className="size-4" />
            Bonus for several
          </Button>
        ) : null}
      </div>
      {adding ? (
        <AddToSeveral report={report} onCancel={() => setSeveral(false)} onSaved={(message) => { setSeveral(false); notify(message); }} />
      ) : (
        <>
          <p aria-hidden className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {PAY_PARTS.filter((part) => used.has(part.key)).map((part) => (
              <span key={part.key} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: part.color }} />{part.label}</span>
            ))}
          </p>
          {state === "closed" ? <p className="text-sm text-muted-foreground">Tick each person when paid.</p> : null}
          <ul aria-label="By person" className={LIST}>
            {report.people.map((person) => (
              <Row
                key={person.staffId}
                open={open === person.staffId}
                onClick={() => setOpen((now) => (now === person.staffId ? null : person.staffId))}
                leading={<StaffAvatar staff={{ name: person.name, avatarUrl: person.avatarUrl ?? undefined, color: person.color }} className="size-8" />}
                title={
                  <span className="inline-flex items-center gap-1.5">
                    {person.name}
                    {person.level ? <LevelMedal level={person.level} size="sm" /> : null}
                  </span>
                }
                subtitle={subtitle(person)}
                meta={
                  <span className="grid text-end">
                    <span className="text-sm font-semibold tabular-nums">{baht(person.total)}</span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">{baht(person.commissionTotal)} commission</span>
                  </span>
                }
                trailing={state === "open" ? null : <PaidTick person={person} report={report} notify={notify} />}
                body={<PartsBar person={person} />}
                detail={<PersonDetail person={person} report={report} notify={notify} />}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** What the person's total is made of, as one thin bar; the amounts are its words. */
function PartsBar({ person }: { person: MonthPerson }) {
  const parts = payParts(person);
  return parts.length ? <SplitBar label={`${person.name}, ${baht(person.total)}: ${partsText(parts)}`} parts={parts} /> : null;
}

/**
 * One person's pay ticked as sent, in a closed month: who and when is kept, and Undo follows in the toast. While somebody
 * else still waits, pressing the tick again asks and takes it back; once everybody is paid, only Undo does, for a minute.
 */
function PaidTick({ person, report, notify }: { person: MonthPerson; report: MonthReport; notify: Notify }) {
  const markPaid = useMutation(api.services.pay.months.markPersonPaid);
  const undoPaid = useMutation(api.services.pay.months.undoPersonPaid);
  const confirm = useConfirm();
  const [saving, setSaving] = useState(false);
  const { tell, unreached } = useTellPaid(report);
  const { month, status: { closedAt, state } } = report;
  const { staffId, paid } = person, first = firstNameOf(person.name);
  if (paid && (state === "paid" || paid.at === undefined)) {
    return <span role="img" aria-label={paidText(person, "short")} className="grid size-11 place-items-center text-emerald-700 dark:text-emerald-300"><CircleCheck aria-hidden className="size-5" /></span>;
  }
  if (closedAt === undefined) return null;
  async function tick(closed: number) {
    setSaving(true);
    try {
      const { paidAt, monthPaid } = await markPaid({ month, staffId, closedAt: closed, ...(tell ? { tell } : {}) });
      notify([`${first} marked paid.`, tell && !unreached.includes(staffId) ? "They’ll be told." : "", monthPaid ? `That was everybody: ${monthName(month, report.currentMonth)} is paid.` : ""].filter(Boolean).join(" "),
        { label: "Undo", ...(monthPaid ? { lasts: UNDO_PAID_MS } : {}), run: () => undoPaid({ month, staffId, paidAt }) });
      // The last tick takes the buttons away: the place stays with the list.
      if (monthPaid) document.getElementById("pay-by-person")?.focus({ preventScroll: true });
    } catch (err) {
      notify(errorText(err, "That didn’t save. Try again."));
    } finally {
      setSaving(false);
    }
  }
  async function untick(paidAt: number) {
    if (!await confirm({ title: `Mark ${first} as not paid?`, description: `${paidText(person, "medium")} Only this record changes; no money moves.`, confirmLabel: "Not paid" })) return;
    setSaving(true);
    try {
      await undoPaid({ month, staffId, paidAt });
      notify(`${first} is not marked paid any more.`);
    } catch (err) {
      notify(errorText(err, "That didn’t save. Try again."));
    } finally {
      setSaving(false);
    }
  }
  // One button before and after, and never disabled, so the focus stays on it.
  return (
    <Button variant="ghost" size="icon" className={cn("size-11", paid ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground")} aria-disabled={saving || undefined}
      aria-label={paid ? `${paidText(person, "short")}. Mark ${first} as not paid` : `Mark ${first} paid`}
      onClick={() => { if (!saving) void (paid?.at === undefined ? tick(closedAt) : untick(paid.at)); }}>
      {paid ? <CircleCheck aria-hidden className="size-5" /> : <Circle aria-hidden className="size-5" />}
    </Button>
  );
}

/** "Paid 10 Jan" or "Marked paid 10 Jan 2027 by Ploy". */
function paidText({ paid }: MonthPerson, style: "short" | "medium") {
  const when = paid?.at === undefined ? "" : ` ${formatDate(paid.at, { style })}`;
  return style === "short" ? `Paid${when}` : `Marked paid${when}${paid?.by ? ` by ${paid.by}` : ""}.`;
}

function subtitle(person: MonthPerson) {
  const parts = [person.level?.name, `${person.groupName} group`, payTerms(person)];
  if (!person.onTeam) parts.push("not on the team this month");
  return parts.filter(Boolean).join(" · ");
}

function PersonDetail({ person, report, notify }: { person: MonthPerson; report: MonthReport; notify: Notify }) {
  const [adding, setAdding] = useState(false);
  const editable = report.status.state === "open";
  const label = monthName(report.month, report.currentMonth);
  const earned = SALE_TYPES.filter((type) => person.commission[type] !== 0);
  const first = firstNameOf(person.name);
  const parts = payParts(person), earlier = earlierText(person.earlier, report.currentMonth);
  const ended = report.month < report.currentMonth;
  return (
    <div className="grid gap-3 py-3 text-sm">
      {parts.length ? <p>{partsText(parts)}.</p> : null}
      {earned.length ? (
        <dl aria-label={`${first}’s commission by type`} className="flex flex-wrap gap-x-4 gap-y-1">
          {earned.map((type) => (
            <div key={type} className="flex gap-1.5">
              <dt className="text-muted-foreground">{SALE_TYPE_META[type].short}</dt>
              <dd className="font-medium tabular-nums">{baht(person.commission[type])}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted-foreground">No commission in {label}.</p>
      )}
      {earlier ? <p className="text-muted-foreground">{earlier}</p> : null}
      {editable && ended ? <DayPaySuggestion staffId={person.staffId} month={report.month} name={first} topUp={person.pendingTopUp} onSaved={notify} />
        : dayPayMissing(person) ? (
          <p className="text-xs text-muted-foreground">
            Pay by the day or hour isn’t in this total.{editable ? ` Once ${label} has ended, what the roster comes to is suggested here.` : ""}
          </p>
        ) : null}
      {person.lines.length || person.pendingTopUp || person.pendingBonuses.length ? (
        <ul aria-label={`${first}’s bonuses, top-ups and adjustments`} className="grid gap-1">
          {person.lines.map((line) => <LineItem key={line.lineId} line={line} removable={editable && line.kind === "adjustment"} notify={notify} />)}
          {person.pendingTopUp ? (
            <li className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
              <span className="min-w-0 flex-1">Top-up to guaranteed minimum · when {label} closes</span>
              <span className="tabular-nums">{baht(person.pendingTopUp)}</span>
            </li>
          ) : null}
          {person.pendingBonuses.map((bonus) => (
            <li key={bonus.challengeId} className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
              <span className="min-w-0 flex-1">{bonus.label} · challenge bonus when {label} closes</span>
              <span className="tabular-nums">{baht(bonus.amount)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {editable && adding ? (
        <AdjustmentForm staffId={person.staffId} month={report.month} name={first} onSaved={(message) => { setAdding(false); notify(message); }} />
      ) : null}
      {person.paid ? <p className="text-xs text-muted-foreground">{paidText(person, "medium")}</p> : null}
      <div className="-ms-3 flex flex-wrap gap-2">
        {editable && !adding ? (
          <Button size="sm" variant="ghost" className="h-auto min-h-9 max-w-full whitespace-normal py-1" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            Add bonus or deduction
          </Button>
        ) : null}
        {editable && adding ? <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button> : null}
        <ButtonLink size="sm" variant="ghost" href={adminStaffProfilePath(person.staffId)}>Open profile</ButtonLink>
      </div>
    </div>
  );
}

function LineItem({ line, removable, notify }: { line: Line; removable: boolean; notify: Notify }) {
  const remove = useMutation(api.services.pay.months.removeAdjustment);
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function confirm() {
    const problem = reasonProblem(reason ?? "");
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await remove({ lineId: line.lineId, reason: (reason ?? "").trim() });
      notify(`Removed “${line.label}”.`);
    } catch (err) {
      setError(errorText(err, "Couldn’t remove it. Try again."));
      setSaving(false);
    }
  }
  return (
    <li className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{line.label}</span>
          <span className="text-muted-foreground"> · {line.origin === "roster" ? "From the roster" : KIND_TEXT[line.kind]}{line.reason && line.kind === "adjustment" ? ` · ${line.reason}` : ""}</span>
        </span>
        <span className="font-medium tabular-nums">{baht(line.amount)}</span>
        {removable && reason === null ? (
          <Button variant="ghost" size="icon" className="size-8" aria-label={`Remove ${line.label}`} onClick={() => setReason("")}>
            <X aria-hidden className="size-4" />
          </Button>
        ) : null}
      </div>
      {reason !== null ? (
        <div className="grid gap-2 border-t border-dashed border-border pt-3">
          <p className="text-sm">Remove “{line.label}”?</p>
          <ReasonField value={reason} onChange={setReason} chips={REMOVE_CHIPS} maxLength={PAY_REASON_MAX} disabled={saving} compact />
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={saving} onClick={() => void confirm()}>Remove</Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setReason(null); setError(""); }}>Keep it</Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
