import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useStaffAccess } from "@/components/admin/staff-access";
import type { Tone } from "@/components/admin/status-tones";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Row } from "@/components/ui/layout/row";
import { StatStrip } from "@/components/ui/stat";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, formatMoney } from "@/shared/format";
import { InviteShare } from "./InviteShare";
import { errorText } from "@/shared/format/errors";

type Invites = NonNullable<FunctionReturnType<typeof api.marketing.invites.forCustomer>>;
type Friend = Invites["friends"]["friends"][number];

const money = (satang: number) => formatMoney(satang, "THB", { locale: "en" });
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/**
 * A guest's invites on the staff profile. Friends show masked, as on the guest's own
 * page (a first letter, what was booked, how far it is), and invites never move a tier. Staff with
 * the marketing `partners` permission can pause or block the guest's code, with a reason. Any of them
 * can copy the guest's invite link or show it as a QR code, only while that link opens.
 */
export function CustomerInvites({ customerId, name }: { customerId: Id<"customers">; name: string }) {
  const access = useStaffAccess();
  const [openId, setOpenId] = useState<string | null>(null);
  const invites = useQuery(api.marketing.invites.forCustomer, access.capabilities.operations ? { customerId } : "skip");
  if (!invites || (!invites.friends.friends.length && !invites.inviter && !invites.invitedBy)) return null;
  const first = firstName(name);
  const { friends, credit } = invites.friends;
  return (
    <section aria-label={`${first}'s invites`} className="grid gap-3" data-testid="customer-invites">
      {invites.invitedBy ? <p className="text-sm text-muted-foreground">Invited by {invites.invitedBy}</p> : null}
      {friends.length || invites.inviter ? (
        <>
          <StatStrip items={[
            { label: "Invited", value: String(friends.length) },
            {
              label: "Credit", value: money(credit.given), hint: credit.waiting > 0 ? `${money(credit.waiting)} waiting` : undefined,
              info: `Released ${invites.releaseDays} ${invites.releaseDays === 1 ? "day" : "days"} after each friend's stay or treatment.`,
            },
            { label: "Used", value: money(credit.used), hint: `Valid ${credit.validMonths} months` },
          ]} />
          <PaneHeader
            title={`${first}'s invites`}
            description="Friends show masked, as on the guest's own page. Invites never move a tier."
            actions={invites.inviter && invites.canManage ? <InviterStatus inviter={invites.inviter} /> : undefined}
          />
          {invites.inviter?.status === "active" ? (
            invites.linkLive ? <InviteShare code={invites.inviter.code} firstName={first} />
              : <p className="text-sm text-muted-foreground" data-testid="invite-link-off">{first}’s invite link doesn’t open now (invites are off or this profile is archived), so there is nothing to share.</p>
          ) : null}
          {invites.inviter && invites.inviter.status !== "active" ? (
            <p className="text-sm text-muted-foreground">
              Code {invites.inviter.code} is {invites.inviter.status}{invites.inviter.statusReason ? `: ${invites.inviter.statusReason}` : ""}.
            </p>
          ) : null}
          {invites.inviter && invites.inviter.creditOwed > 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="invite-credit-owed">
              Owed from next invite credit: {money(invites.inviter.creditOwed)}
            </p>
          ) : null}
          {friends.length ? (
            <ul className="divide-y divide-border border-y border-border" aria-label={`Friends ${first} invited`}>
              {friends.map((friend) => (
                <Row
                  key={friend.id}
                  leading={<span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-muted text-xs font-bold text-muted-foreground">{friend.initial}</span>}
                  title={friend.what ?? (friend.kind === "stay" ? "Stay" : "Visit")}
                  subtitle={`${friend.initial}***`}
                  meta={<StatusBadge {...friendState(friend)} />}
                  open={openId === friend.id}
                  onClick={() => setOpenId(openId === friend.id ? null : friend.id)}
                  detail={<p className="py-2.5 text-xs text-muted-foreground">{friendDates(friend)}</p>}
                />
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">No friends have booked with this guest’s link yet.</p>}
        </>
      ) : null}
    </section>
  );
}

const day = (at: number) => formatDate(at, { locale: "en", year: false });

/** When the friend booked, stayed and got (or gets) the credit. */
function friendDates(friend: Friend) {
  return [
    `Booked ${day(friend.bookedAt)}`,
    friend.stayedAt !== undefined ? `${friend.kind === "stay" ? "Stayed" : "Visited"} ${day(friend.stayedAt)}` : null,
    friend.creditAt !== undefined ? `Credit added ${day(friend.creditAt)}` : friend.releaseAt !== undefined ? `Credit due ${day(friend.releaseAt)}` : null,
  ].filter(Boolean).join(" · ");
}

function friendState(friend: Friend): { tone: Tone; label: string } {
  if (friend.rewardState === "added") return { tone: "success", label: `Credit ${money(friend.reward)} released` };
  if (friend.rewardState === "capped") return { tone: "muted", label: "Over the yearly cap" };
  if (friend.rewardState === "cancelled") return { tone: "muted", label: "Cancelled" };
  if (friend.step === "booked" && friend.stayOn) return { tone: "info", label: `Stays ${formatDate(friend.stayOn, { locale: "en", year: false })}` };
  if (friend.step === "staying") return { tone: "info", label: friend.kind === "stay" ? "Staying now" : "Visiting" };
  return { tone: "warning", label: friend.reward > 0 ? `Credit ${money(friend.reward)} waiting` : "Credit after payment" };
}

function InviterStatus({ inviter }: { inviter: NonNullable<Invites["inviter"]> }) {
  const setStatus = useMutation(api.marketing.invites.setInviterStatus);
  const [next, setNext] = useState<"paused" | "blocked" | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function save(status: "active" | "paused" | "blocked") {
    setPending(true);
    setError("");
    try {
      await setStatus({ inviterId: inviter._id, status, ...(status === "active" ? {} : { reason }) });
      setNext(null);
      setReason("");
    } catch (failure) {
      setError(errorText(failure, "Couldn't change the code. Try again."));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="flex flex-wrap gap-2">
      {inviter.status === "active" ? (
        <>
          <Button type="button" size="sm" variant="ghost" onClick={() => setNext("paused")}>Pause code</Button>
          <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setNext("blocked")}>Block code</Button>
        </>
      ) : (
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => void save("active")}>Make active again</Button>
      )}
      <Dialog open={next !== null} onOpenChange={(open) => { if (!open) setNext(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{next === "blocked" ? "Block" : "Pause"} invite code {inviter.code}</DialogTitle>
            <DialogDescription>The link stops working at once. Offers already on a booking keep their price.</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1.5 text-sm font-medium">
            Reason
            <Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
          </label>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setNext(null)}>Cancel</Button>
            <Button type="button" size="sm" disabled={pending || !reason.trim()} onClick={() => next && void save(next)}>{next === "blocked" ? "Block code" : "Pause code"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
