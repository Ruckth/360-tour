import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { staffDate } from "@/shared/format/dates";
import PastAnswers from "../forms/PastAnswers";

const day = (date: string) => staffDate(Date.parse(`${date}T12:00:00+07:00`));
const SHOWN = 5;

/** `date`: only the forms of the visit on that day. */
type Props = { customerId: Id<"customers">; permissions: readonly CustomerPermission[]; date?: string };

type Past = FunctionReturnType<typeof api.visits.visit.pastForms>;
type Booking = FunctionReturnType<typeof api.visits.visit.pastBookings>["bookings"][number];
type Entry = Past["forms"][number] | Booking;
const answered = (value: string | number | boolean) => (typeof value === "boolean" ? (value ? "Yes" : "No") : value);

/** Filled-in forms of this customer, and what they answered for a booking, when booking or before the service. One tap opens one. */
export default function PastForms(props: Props) {
  return (
    <section aria-label={props.date ? "Forms of this visit" : "Past forms"} className="grid min-w-0 content-start gap-2 rounded-xl border border-border bg-card p-4">
      <h2 className="text-base font-semibold">{props.date ? "Forms of this visit" : "Past forms"}</h2>
      <InlineErrorBoundary message="Couldn't show past forms." resetKey={props.customerId}>
        <List key={props.customerId} {...props} />
      </InlineErrorBoundary>
    </section>
  );
}

function List({ customerId, permissions, date }: Props) {
  const data = useQuery(api.visits.visit.pastForms, { customerId });
  const bookings = useQuery(api.visits.visit.pastBookings, { customerId });
  const [all, setAll] = useState(false);
  /** Which one is open; what it says always comes from the newest list. */
  const [openId, setOpenId] = useState<Entry["id"] | null>(null);
  if (!data || !bookings) return <SkeletonRows label="Loading past forms" rows={3} />;
  const forms = [...data.forms, ...bookings.bookings].filter((entry) => !date || entry.date === date).sort((a, b) => b.date.localeCompare(a.date));
  const open = forms.find((entry) => entry.id === openId);
  // Gone from the list: closed, and it doesn’t open again by itself.
  if (openId && !open) setOpenId(null);
  if (!forms.length) return <p className="text-sm text-muted-foreground">{data.everyKind ? "No forms yet" : "No forms you can open."}</p>;
  return (
    <>
      <ul className="min-w-0 divide-y divide-border">
        {(all ? forms : forms.slice(0, SHOWN)).map((form) => (
          <li key={form.id}>
            <button type="button" onClick={() => setOpenId(form.id)} className="grid min-h-11 w-full min-w-0 gap-0.5 rounded-md py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="font-medium [overflow-wrap:anywhere]">{"answers" in form ? form.service : form.name}</span>
              <span className="text-xs text-muted-foreground">{[day(form.date), ..."answers" in form ? ["booking questions"] : [form.health && "health form", !form.complete && "some questions not answered"]].filter(Boolean).join(" · ")}</span>
            </button>
          </li>
        ))}
      </ul>
      {!all && forms.length > SHOWN ? <Button type="button" variant="ghost" size="sm" className="min-h-11 justify-self-start" onClick={() => setAll(true)}>Show all</Button> : null}
      {all && data.more ? <p className="text-xs text-muted-foreground">Older forms are not listed.</p> : null}
      {open ? (
        <Sheet open onOpenChange={(next) => { if (!next) setOpenId(null); }}>
          <SheetContent side="right" className="w-full max-w-lg" header={<SheetHeader><SheetTitle>{`${"answers" in open ? open.service : open.name}, ${day(open.date)}`}</SheetTitle></SheetHeader>}>
            {"answers" in open ? (
              <dl className="grid min-w-0 gap-2 text-sm">
                {open.answers.map((answer) => (
                  <div key={answer.key} className="grid min-w-0 gap-0.5 [overflow-wrap:anywhere]">
                    <dt className="text-muted-foreground">{answer.label}</dt>
                    <dd>{answered(answer.value)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <InlineErrorBoundary message="Couldn't open this form.">
                <PastAnswers customerId={customerId} formKey={open.formKey} answerId={open.id} health={open.health && permissions.includes("healthSee")} />
              </InlineErrorBoundary>
            )}
          </SheetContent>
        </Sheet>
      ) : null}
    </>
  );
}
