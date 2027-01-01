import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { COUNT_NOTE_MAX, expectedCash } from "convex/shared/cashCount";
import { satangToBaht } from "convex/shared/money";
import { netOf, type MethodMoney } from "convex/shared/moneyByMethod";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { InputGroup } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/shared/format/errors";
import { formatMoney } from "@/shared/format";
import { staffTime } from "@/shared/format/dates";
import { byMethod, methodName } from "../method-names";
import { personLabel } from "../person-label";
import type { Day } from "./CountForm";

type Count = Day["counts"][number];
type Figures = NonNullable<Count["figures"]>;

/** "฿160 short", in words: the colour never says it alone. */
function difference({ counted, ...figures }: Figures) {
  const off = counted - expectedCash(figures);
  return off === 0 ? "Nothing missing" : off < 0 ? `${formatMoney(-off)} short` : `${formatMoney(off)} over`;
}
const cashOf = (methods: readonly MethodMoney[]) => methods.find((sum) => sum.method === "cash") ?? { in: 0, out: 0 };

/** "Cash ฿300 more in, ฿50 more back": what came after a count, by how it was paid. */
function changeText({ method, in: more, out }: MethodMoney) {
  const part = (amount: number, what: string) => amount === 0 ? [] : [`${formatMoney(Math.abs(amount))} ${amount > 0 ? "more" : "less"} ${what}`];
  return `${methodName(method)}: ${[...part(more, "in"), ...part(out, "given back")].join(", ")}`;
}

function Row({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5">
      <dt className={strong ? "font-medium" : "text-muted-foreground"}>{label}</dt>
      <dd className={strong ? "ms-auto font-semibold tabular-nums" : "ms-auto tabular-nums text-muted-foreground"}>{children}</dd>
    </div>
  );
}

/** What was counted against what should have been there, the changes since, and what whoever counted adds. */
export function CountResult({ count, figures, focus, onTyping, onAgain }: { count: Count; figures: Figures; focus: boolean; onTyping: (typed: boolean) => void; onAgain: () => void }) {
  const cash = cashOf(figures.methods);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focus) heading.current?.focus(); }, [focus]);
  return (
    <section aria-label="Count" className="grid gap-4">
      <div>
        <h2 ref={heading} tabIndex={-1} className="text-2xl font-semibold tabular-nums outline-none">{difference(figures)}</h2>
        <p className="text-sm text-muted-foreground">{personLabel(count.by)} counted at {staffTime(count.at)}</p>
      </div>
      <dl className="text-sm">
        <Row label="Counted" strong>{formatMoney(figures.counted)}</Row>
        <Row label="Expected" strong>{formatMoney(expectedCash(figures))}</Row>
        <Row label="In it at the start">{formatMoney(figures.float)}</Row>
        <Row label="Cash that came in">{formatMoney(cash.in)}</Row>
        {cash.out ? <Row label="Cash given back">{formatMoney(-cash.out)}</Row> : null}
      </dl>
      {figures.salesMissing ? <p className="text-sm">A sale was missing when this was counted, so more may have been expected.</p> : null}
      {figures.changed.length ? (
        <div role="status" className="grid gap-1 text-sm">
          <p className="font-medium">Changed since the count</p>
          <ul className="tabular-nums">{figures.changed.toSorted(byMethod).map((sum) => <li key={sum.method}>{changeText(sum)}</li>)}</ul>
        </div>
      ) : null}
      {count.mine ? <Added count={count} figures={figures} onTyping={onTyping} /> : figures.note || figures.left !== undefined ? <Said figures={figures} /> : null}
      <Button variant="ghost" className="-ms-4 min-h-11 justify-self-start" onClick={onAgain}>Count again</Button>
    </section>
  );
}

function Said({ figures: { note, left } }: { figures: Figures }) {
  return (
    <div className="grid gap-1 text-sm">
      {note ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note}</p> : null}
      {left !== undefined ? <p className="tabular-nums">{formatMoney(left)} left in the drawer for the next day.</p> : null}
    </div>
  );
}

/** A note, and what stays in the drawer when some is taken out: the next day starts with it. */
function Added({ count, figures, onTyping }: { count: Count; figures: Figures; onTyping: (typed: boolean) => void }) {
  const id = useId();
  const save = useMutation(api.pos.cashCounts.describe);
  const saved = { note: figures.note ?? "", left: figures.left === undefined ? "" : String(satangToBaht(figures.left)) };
  const [draft, setDraft] = useState<typeof saved | null>(null);
  const [state, setState] = useState<{ pending?: true; done?: true; error?: string }>({});
  const { note, left } = draft ?? saved;
  const dirty = draft !== null && (note !== saved.note || left !== saved.left);
  const type = (next: Partial<typeof saved>) => {
    const now = { note, left, ...next };
    setDraft(now);
    setState({});
    onTyping(now.note !== saved.note || now.left !== saved.left);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amount = left.trim() ? parseMoneyInput(left) : null;
    if (Number.isNaN(amount)) return setState({ error: "Type the amount in baht, for example 1000." });
    setState({ pending: true });
    try {
      await save({ countId: count._id, note: note.trim() || null, left: amount });
      setDraft(null);
      onTyping(false);
      setState({ done: true });
    } catch (cause) {
      setState({ error: errorText(cause, "Could not save. Try again.") });
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} noValidate aria-label="About this count" className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-note`}>Note</Label>
        <Textarea id={`${id}-note`} value={note} maxLength={COUNT_NOTE_MAX} disabled={state.pending} onChange={(event) => type({ note: event.target.value })} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-left`}>Left in the drawer for the next day</Label>
        <InputGroup prefix="฿">
          <input id={`${id}-left`} inputMode="decimal" autoComplete="off" value={left} maxLength={16} disabled={state.pending} placeholder={String(satangToBaht(figures.counted))}
            onChange={(event) => type({ left: event.target.value })} className="px-3 text-base tabular-nums placeholder:text-muted-foreground" />
        </InputGroup>
        <p className="text-xs text-muted-foreground">Empty means all of it stays.</p>
      </div>
      {state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
      <div className="flex min-h-11 items-center gap-3">
        <Button type="submit" className="min-h-11" disabled={!dirty || state.pending}>{state.pending ? "Saving…" : "Save the note"}</Button>
        <span role="status" className="text-sm text-muted-foreground">{state.done && !dirty ? "Saved" : ""}</span>
      </div>
    </form>
  );
}

/** What the bank and the card machine should show for the day, and what isn't in these sums. */
export function OtherWays({ sums }: { sums: NonNullable<Day["expected"]> }) {
  const rows = sums.methods.filter((sum) => sum.method !== "cash").toSorted(byMethod);
  const said = [
    sums.stillAdding && "Some sales are still being added, so this can change.",
    sums.partial && "Too many sales that day to add them all here.",
    sums.otherCurrency && "Sales in another currency are left out.",
    sums.otherBranches && "What other branches sold is left out.",
  ].filter(Boolean);
  return (
    <section aria-labelledby="count-other" className="grid gap-1">
      <h2 id="count-other" className="text-base font-semibold">Compare with the bank and the card machine</h2>
      {rows.length ? (
        <dl className="divide-y divide-border text-sm">
          {rows.map((sum) => (
            <div key={sum.method} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-1.5">
              <dt>{methodName(sum.method)}</dt>
              <dd className="ms-auto text-end tabular-nums">
                <span className="font-semibold">{formatMoney(netOf(sum))}</span>
                {sum.out ? <span className="block text-xs text-muted-foreground">{formatMoney(sum.in)} in, {formatMoney(sum.out)} given back</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : <p className="text-sm text-muted-foreground">Nothing came in this way.</p>}
      {said.length ? <p className="text-xs text-muted-foreground">{said.join(" ")}</p> : null}
    </section>
  );
}

/** Counts a later one corrected. They stay as they were. */
export function EarlierCounts({ counts }: { counts: readonly Count[] }) {
  return (
    <section aria-labelledby="count-earlier" className="grid gap-1">
      <h2 id="count-earlier" className="text-base font-semibold">Corrected counts</h2>
      <ul className="divide-y divide-border text-sm">
        {counts.map((row) => row.figures ? (
          <li key={row._id} className="grid gap-0.5 py-2">
            <p className="tabular-nums">{formatMoney(row.figures.counted)} counted, {formatMoney(expectedCash(row.figures))} expected: {difference(row.figures).toLowerCase()}</p>
            <p className="text-xs text-muted-foreground">{personLabel(row.by)}, {staffTime(row.at)}</p>
            <Said figures={row.figures} />
          </li>
        ) : null)}
      </ul>
    </section>
  );
}
