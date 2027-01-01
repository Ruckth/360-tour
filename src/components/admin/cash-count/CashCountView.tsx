import { api } from "convex/_generated/api";
import { COUNT_LATE_MS } from "convex/shared/cashCount";
import { isIsoDate } from "convex/shared/dates";
import { resortMidnight } from "convex/shared/time";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useViewInAddress } from "@/platform/view-in-address";
import { staffDate, useResortBusinessDate } from "@/shared/format/dates";
import { SkeletonRows } from "../admin-bulk";
import { adminTillOnly, CASHIER_HOME, worksAtResort } from "../admin-access";
import { useStaffAccess } from "../staff-access";
import { useRead } from "../today/use-read";
import { CountForm } from "./CountForm";
import { CountResult, EarlierCounts, OtherWays } from "./CountResult";

/**
 * The end of the day at the till: count the drawer first, then see what should have been in it. Below, what came in by
 * PromptPay, card and transfer, to compare with the bank and the card machine. A count changes nothing else.
 */
export function CashCountView() {
  const access = useStaffAccess();
  const today = useResortBusinessDate();
  // Until 06:00 the page is about the evening before: that is the drawer somebody closes after midnight.
  const evening = useResortBusinessDate(-COUNT_LATE_MS);
  const [chosen, choose] = useViewInAddress("day", evening, (value) => isIsoDate(value) && value <= today);
  // The day whose count is being typed stays on screen when midnight passes meanwhile.
  const [typing, setTyping] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  // After saving, the result takes the focus the form had.
  const [saved, setSaved] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typing !== null, { search: false });
  const resort = worksAtResort(access), cashier = access.role === "cashier", current = cashier ? evening : chosen;
  const day = typing ?? current;
  const read = useRead(api.pos.cashCounts.day, resort ? { day } : "skip");
  const data = read.data;
  const [latest, ...earlier] = data?.counts ?? [];
  const figures = latest?.figures;
  // A colleague's count stays closed to a cashier until they counted too.
  const counting = again || !figures;
  const late = day < today && (day === evening || day !== current);
  const label = staffDate(resortMidnight(day), { weekday: true });
  const onTyping = (typed: boolean) => {
    setTyping(typed ? day : null);
    // What was typed before midnight and saved after it stays on screen.
    if (!typed && !cashier && day !== chosen) choose(day);
  };
  async function pick(next: string) {
    if (!next || !await confirmDiscard()) return;
    setTyping(null);
    setAgain(false);
    choose(next);
  }

  return (
    <div className="mx-auto grid w-full max-w-xl gap-5 px-4 py-4 sm:px-6">
      <header className="grid gap-1">
        {/* A till-only cashier has no navigation: this is their way back. */}
        {adminTillOnly(access) ? <ButtonLink href={CASHIER_HOME} variant="ghost" className="-ms-4 justify-self-start">Back to the till</ButtonLink> : null}
        <h1 className="text-xl font-semibold">End-of-day count</h1>
        {data?.otherDays ? (
          <DatePicker aria-label={`Day: ${label}. Choose another day`} value={day} max={today} triggerLabel={label} variant="ghost" className="-ms-4 min-h-11 w-auto"
            onValueChange={(next) => void pick(next)} />
        ) : <p className="text-sm text-muted-foreground">{label}</p>}
        {counting && late ? <p role="status" className="text-sm font-medium">It is past midnight. This count is for {label}: leave out cash taken after midnight.</p> : null}
      </header>

      {!resort ? <p className="text-sm">The drawer is counted by people who work at the resort.</p>
        : read.failed && !typing ? (
          <p className="flex flex-wrap items-center gap-x-2 text-sm"><span role="status">Could not read this day.</span><Button variant="ghost" className="min-h-11" onClick={read.again}>Try again</Button></p>
        ) : data === undefined && !typing ? <SkeletonRows label="Loading the day" rows={3} />
        : data === null ? <p role="status" className="text-sm">The day’s money is still being added up. Come back in a few minutes.</p>
        : (
          <>
            {counting ? (
              <CountForm key={day} day={day} start={data?.start ?? null} sums={data?.expected ?? null} colleague={latest && !figures ? latest : null}
                onTyping={onTyping} onSaved={() => { onTyping(false); setAgain(false); setSaved(true); }} onCancel={again ? () => { onTyping(false); setAgain(false); } : undefined} />
            ) : <CountResult key={latest._id} count={latest} figures={figures} focus={saved} onTyping={onTyping} onAgain={() => setAgain(true)} />}
            {data?.expected ? <OtherWays sums={data.expected} /> : null}
            {earlier.some((row) => row.figures) ? <EarlierCounts counts={earlier} /> : null}
          </>
        )}
    </div>
  );
}
