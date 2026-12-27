import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { staffDateTime } from "@/shared/format/dates";
import { FailedEmailRow, ResendButton, type FailedEmail } from "./FailedEmail";
import { APP_NAMES, reasonWords, tryWords } from "./words";

type Problem = FunctionReturnType<typeof api.notifications.admin.problems>["failed" | "unsure"][number];

/** This many guests an app did not reach says the app has a problem, not the guests. */
const MANY = 3;

function failingApps(rows: readonly Problem[]) {
  const guests = new Map<keyof typeof APP_NAMES, Set<string>>();
  for (const row of rows) for (const item of row.tries) {
    if (item.state === "failed") guests.set(item.app, (guests.get(item.app) ?? new Set()).add(row.person));
  }
  return [...guests].filter(([, people]) => people.size >= MANY).map(([app, people]) => ({ app, count: people.size }));
}

const sameMessage = (email: FailedEmail, row: Problem) => email.kind === "notification" && email.message === row.message
  && email.sourceId === ("appointmentId" in row && row.appointmentId ? row.appointmentId : row.bookingId);

/**
 * For the bookings desk: guests no app reached, guests nobody can tell about, both to contact by hand, and emails
 * that can be sent again. Nothing shows until there is something to show.
 */
export function DidNotArrive() {
  const problems = useQuery(api.notifications.admin.problems, useForReach({}));
  const emails = useQuery(api.bookings.guestEmailDelivery.failed, useForReach({}));
  // Stuck ones are still tried, but the guest has not heard yet either.
  const contacts = [...(problems?.failed ?? []), ...(problems?.stuck ?? [])];
  const unsure = problems?.unsure ?? [];
  const stuck = problems?.stuck.length ?? 0;
  // An email that is on a contact row is sent again from there, not listed twice.
  const rest = (emails ?? []).filter((email) => ![...contacts, ...unsure].some((row) => sameMessage(email, row)));
  const heading = useRef<HTMLHeadingElement>(null);
  const missing = contacts.length + rest.length;
  if (!missing && !unsure.length) return null;
  const emptied = () => heading.current?.focus();
  return (
    <Card className="space-y-3 p-4">
      <h2 ref={heading} tabIndex={-1} className="text-base font-semibold">{missing ? "Messages that did not arrive" : UNSURE}</h2>
      {failingApps(contacts).map(({ app, count }) => (
        <Alert key={app} variant="warning"><AlertDescription>{APP_NAMES[app]} is not getting through: {count} guests in this list. Check that it still works.</AlertDescription></Alert>
      ))}
      <Contacts title="Contact these guests" rows={contacts} emails={emails} more={Boolean(problems?.more.failed || problems?.more.stuck)} onEmptied={emptied}
        note={stuck ? `${stuck === 1 ? "1 message is" : `${stuck} messages are`} stuck and still being tried. Call the guest, then press I contacted them.` : ""} />
      <Contacts title={UNSURE} hideTitle={!missing} rows={unsure} emails={emails} more={Boolean(problems?.more.unsure)} onEmptied={emptied}
        note="No answer came back, so we don't send it again. Ask the guest if they got it, then press I contacted them." />
      {rest.length ? (
        <section aria-label="Emails that can be sent again" className="space-y-2">
          {contacts.length || unsure.length ? <h3 className="text-sm font-semibold">Other emails</h3> : null}
          <ul className="space-y-2">{rest.map((row) => <FailedEmailRow key={row.id} row={row} />)}</ul>
        </section>
      ) : null}
    </Card>
  );
}

const UNSURE = "We can't tell if this arrived";

function Contacts({ title, hideTitle = false, note, rows, emails, more, onEmptied }: {
  title: string; hideTitle?: boolean; note: string; rows: readonly Problem[]; emails: readonly FailedEmail[] | undefined; more: boolean;
  /** The last row is gone: the keyboard goes further up. */
  onEmptied: () => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  // The row that was just marked: its place gets the keyboard once it is gone.
  const marked = useRef<{ place: number; rows: number } | null>(null);
  useEffect(() => {
    const was = marked.current;
    if (!was || rows.length >= was.rows) return;
    marked.current = null;
    const button = list.current?.children[Math.min(was.place, rows.length - 1)]?.querySelector("button");
    if (button) button.focus();
    else onEmptied();
  });
  if (!rows.length) return null;
  return (
    <section aria-label={title} className="space-y-2">
      {hideTitle ? null : <h3 className="text-sm font-semibold">{title}</h3>}
      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      <ul ref={list} className="space-y-2">
        {rows.map((row, place) => <ContactRow key={row.id} row={row} email={emails?.find((email) => sameMessage(email, row))} onMarked={() => { marked.current = { place, rows: rows.length }; }} />)}
      </ul>
      {more ? <p className="text-sm text-muted-foreground">There are more than these. They show as you clear this list.</p> : null}
    </section>
  );
}

function ContactRow({ row, email, onMarked }: { row: Problem; email?: FailedEmail; onMarked: () => void }) {
  const contacted = useMutation(api.notifications.admin.contacted);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function done() {
    setBusy(true);
    setError("");
    onMarked();
    try {
      await contacted({ id: row.id });
    } catch (err) {
      setError(errorText(err, "Could not mark this one. Try again."));
      setBusy(false);
    }
  }
  const lastTry = [...row.tries].reverse().find((item) => item.state !== "skipped") ?? row.tries.at(-1);
  return (
    <li className="space-y-1 rounded-md border border-border p-3 text-sm">
      <p className="flex flex-wrap items-center justify-between gap-x-4">
        <span className="min-w-0 break-words font-medium">{row.guestName}</span>
        <span className="font-semibold">{row.contactAt ? `Contact by ${staffDateTime(row.contactAt)}` : "Still not sent"}</span>
      </p>
      <p className="text-muted-foreground">{MESSAGE_NAMES[row.message]}</p>
      {"appointments" in row && row.appointments ? <p className="break-words text-muted-foreground">{row.appointments.map((item) => `${item.service}, ${staffDateTime(item.start)}`).join(" · ")}</p> : null}
      <p className="break-words text-muted-foreground">{lastTry ? tryWords(lastTry) : reasonWords(row.reason) || "No app could be used"}</p>
      {row.phone || row.email ? (
        <p className="flex flex-wrap gap-x-4">
          {row.phone ? <a className="inline-flex min-h-11 items-center break-all font-medium underline" href={`tel:${row.phone}`}>{row.phone}</a> : null}
          {row.email ? <a className="inline-flex min-h-11 items-center break-all font-medium underline" href={`mailto:${row.email}`}>{row.email}</a> : null}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} aria-label={`I contacted ${row.guestName}`} onClick={() => void done()}>
          {busy ? <Spinner label="Saving" /> : null}I contacted them
        </Button>
        {email ? <ResendButton row={email} /> : null}
      </div>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </li>
  );
}
