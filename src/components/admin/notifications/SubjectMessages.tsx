import { api } from "convex/_generated/api";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { useQuery } from "convex/react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { staffDateTime } from "@/shared/format/dates";
import { comingWords, endWords, reasonWords, tryWords } from "./words";

/** The guest emails of today's kind, as staff know them. */
const EMAIL_KINDS = {
  stay_confirmed: "Booking confirmation",
  booking_update: "Booking update",
  stay_cancelled: "Cancellation",
  pre_arrival: "Before arrival",
  post_stay: "After the stay",
} as const;
const EMAIL_STATES = { queued: "waiting to send", sending: "sending", sent: "sent", failed: "did not go out", skipped: "not sent" } as const;

const STATES = { due: "Waiting to send", trying: "Sending", sent: "Sent", unsure: "Sent, not sure it arrived", failed: "Did not arrive", skipped: "Not sent", held: "Waiting: sending is paused" } as const;

/** On a booking or appointment: what went out, on which app, whether it arrived, and what is next. */
export function SubjectMessages({ subjectType, subjectId }: { subjectType: "stay" | "appointment"; subjectId: string }) {
  const view = useQuery(api.notifications.admin.forSubject, useForReach({ subjectType, subjectId }));
  if (view === undefined) return <Card role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground shadow-none"><Spinner label="Loading" />Loading messages…</Card>;
  if (view === null) return null;
  const { messages, emails, coming, on, paused, messagesOff, lineEnded } = view;
  // Before sending starts there is nothing to tell but today's emails.
  if (!on && !messages.length && !emails.length) return null;
  const next = [...coming ?? []].sort((a, b) => (a.at ?? a.planned ?? 0) - (b.at ?? b.planned ?? 0));
  return (
    <Card role="region" aria-label="Messages" className="grid min-w-0 gap-2 p-4 text-sm shadow-none">
      <h3 className="text-[15px] font-semibold">Messages</h3>
      {messagesOff ? <p className="text-muted-foreground">Messages are off for this booking.</p> : null}
      {lineEnded === "contact_changed" ? <p className="text-muted-foreground">LINE updates ended: the contact changed.</p> : null}
      {coming === null ? <p className="text-muted-foreground">What comes next can&apos;t be worked out. Check this booking.</p> : null}
      {on && coming && !messages.length && !emails.length && !next.length ? <p className="text-muted-foreground">No messages yet.</p> : null}
      {messages.length || emails.length ? (
        <ul className="grid gap-2">
          {emails.map((email, index) => (
            <li key={`email-${index}`} className="min-w-0">
              <p className="font-medium">{email.kind in EMAIL_KINDS ? EMAIL_KINDS[email.kind as keyof typeof EMAIL_KINDS] : "Email"}</p>
              <p className="break-words text-muted-foreground">Email {EMAIL_STATES[email.state as keyof typeof EMAIL_STATES] ?? email.state} · {staffDateTime(email.at)}</p>
            </li>
          ))}
          {messages.map((job) => {
            // Once it has ended on an app, the line of that try says it all.
            const told = job.tries.length > 0 && (job.state === "sent" || job.state === "unsure" || job.state === "failed");
            const tone = job.state === "failed" ? "text-destructive" : "text-muted-foreground";
            return (
              <li key={job.id} className="min-w-0">
                <p className="font-medium">{MESSAGE_NAMES[job.message]}</p>
                {told ? null : (
                  <p className={`break-words ${tone}`}>
                    {endWords(job) || STATES[job.state]}
                    {!endWords(job) && (job.state === "skipped" || job.state === "failed") && job.reason ? `: ${reasonWords(job.reason)}` : ""}
                    {job.state === "due" || job.state === "held" ? ` · due ${staffDateTime(job.at)}` : ""}
                  </p>
                )}
                {job.tries.map((item, index) => <p key={index} className={`break-words ${told ? tone : "text-muted-foreground"}`}>{tryWords(item)}</p>)}
                {job.contacted ? <p className="text-muted-foreground">Guest contacted {staffDateTime(job.contacted.at)}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {next.length ? (
        <>
          <h4 className="font-semibold">Next</h4>
          <ul className="grid gap-1">
            {next.map((item, index) => (
              <li key={index} className="flex flex-wrap justify-between gap-x-4">
                <span>{MESSAGE_NAMES[item.message]}</span>
                <span className="text-muted-foreground">{item.at === null ? comingWords(item.note) : paused ? `${staffDateTime(item.at)} · waits until you resume` : staffDateTime(item.at)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Card>
  );
}
