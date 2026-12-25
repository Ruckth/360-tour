import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { MESSAGE_LANGUAGE_NAMES, PILLOW_LABELS } from "convex/shared/guestProfileOptions";
import { useId } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";

/**
 * What the guest set in their own account: stay preferences (read-only here, the guest edits them)
 * and their personal-data requests. A deletion request is worked as a follow-up in To chase; its
 * state here follows that task. Staff notes are never part of this card or of the guest's view.
 */
/** `requests`: also the guest's personal-data requests, for those who work the To chase queue. */
export function GuestSelfServiceCard({ customerId, className, id, requests: asks = true }: { customerId: Id<"customers">; className?: string; id?: string; requests?: boolean }) {
  const headingId = useId();
  const read = useQuery(api.pos.guestProfileOptions.forCustomer, { customerId });
  const requests = useQuery(api.pos.guestPrivacy.requestsForCustomer, asks ? { customerId } : "skip");
  const open = requests?.find((request) => request.status === "received");
  return (
    <section id={id} aria-labelledby={headingId} className={cn("grid content-start gap-3", className)} data-testid="guest-self-service-card">
      <h3 id={headingId} className="text-lg font-semibold">Guest-stated preferences</h3>
      <p className="text-xs text-muted-foreground">The guest sees and edits these in their account. Keep private notes in staff notes, never here.</p>
      {read === undefined ? <SkeletonRows label="Loading preferences" rows={3} /> : !read.set ? (
        <p className="text-sm text-muted-foreground">The guest hasn&apos;t set any preferences.</p>
      ) : (
        <div className="grid gap-1">
          <dl className="grid divide-y divide-border text-sm">
            {read.hidden?.includes("dietary") ? null : <Row label="Dietary" value={read.preferences.dietary} />}
            <Row label="Pillow" value={read.preferences.pillow ? PILLOW_LABELS[read.preferences.pillow] : null} />
            <Row label="Occasion" value={read.preferences.occasion} />
            <Row label="Message language" value={read.preferences.messageLanguage ? MESSAGE_LANGUAGE_NAMES[read.preferences.messageLanguage] : null} />
          </dl>
          {read.preferences.updatedAt !== null ? <p className="text-xs text-muted-foreground">Updated {staffDateTime(read.preferences.updatedAt)}{read.byGuest ? " · by the guest" : ""}</p> : null}
        </div>
      )}
      {asks ? <div className="grid gap-2 border-t border-border pt-3">
        <h4 className="text-sm font-semibold">Personal data requests</h4>
        {requests === undefined ? <SkeletonRows label="Loading data requests" rows={1} /> : requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">No requests.</p>
        ) : (
          <ul aria-label="Personal data requests" className="grid divide-y divide-border text-sm">
            {requests.map((request) => (
              <li key={request.requestedAt} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="grid">
                  <span>Deletion request · {staffDate(request.requestedAt)}</span>
                  <span className="text-xs text-muted-foreground">
                    {request.status === "received" ? `Reply by ${staffDate(Date.parse(`${request.respondBy}T00:00:00+07:00`))}` : request.handledAt !== null ? `Handled ${staffDate(request.handledAt)}` : "Handled"}
                  </span>
                </span>
                <Badge variant={request.status === "received" ? "default" : "muted"}>{request.status === "received" ? "Open" : "Handled"}</Badge>
              </li>
            ))}
          </ul>
        )}
        {open ? <p className="text-xs text-muted-foreground">Work it in To chase: mark the follow-up done once you have replied. The guest then sees it as handled. Records the law requires, such as tax receipts, are kept.</p> : null}
      </div> : null}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex justify-between gap-3 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("text-right", value ? "font-medium" : "text-muted-foreground")}>{value ?? "—"}</dd>
    </div>
  );
}
