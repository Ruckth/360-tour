import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { thaiBank, type PartnerLocale } from "convex/shared/partnerPayout";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ReasonField } from "@/components/ui/reason-field";
import { useNow } from "@/lib/staff-bookings";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { StatusBadge } from "../../StatusBadge";
import { InviteLink } from "./InvitePartnerSheet";

const LINKED_VIA = { invite: "invite link", email: "email", phone: "phone" } as const;
const PAYEE = { individual: "Individual", company: "Company", nonresident: "Non-resident" } as const;
const REMOVE_REASONS = ["Partner left", "Wrong person signed in", "Lost phone"] as const;

/**
 * The partner's portal sign-in in the partner editor. Not invited / Invited · expires /
 * Signed in, with Resend link, Cancel invite and Remove sign-in (a reason is kept in history). Payout
 * and tax details show masked only.
 */
export function PartnerPortalSection({ affiliateId, locale, canManage }: {
  affiliateId: Id<"marketingAffiliates">;
  locale: PartnerLocale;
  canManage: boolean;
}) {
  const info = useQuery(api.marketing.partnerProfiles.forOwner, { affiliateId });
  const invite = useMutation(api.marketing.commands.createPartnerInvite.createPartnerInvite);
  const revoke = useMutation(api.marketing.commands.revokePartnerInvite.revokePartnerInvite);
  const unlink = useMutation(api.marketing.commands.unlinkPartnerAccount.unlinkPartnerAccount);
  const now = useNow();
  const [link, setLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (info === undefined) return <p role="status" className="text-sm text-muted-foreground">Loading partner sign-in…</p>;
  if (info === null) return null;
  const invited = info.invite && !info.account;
  const expired = invited && info.invite!.expiresAt <= now;
  const badge = info.account ? { tone: "success" as const, label: "Signed in" }
    : expired ? { tone: "warning" as const, label: "Invite expired" }
    : invited ? { tone: "info" as const, label: `Invited · expires ${staffDate(info.invite!.expiresAt)}` }
    : { tone: "muted" as const, label: "Not invited" };
  const payout = info.payout?.kind === "promptpay" ? `PromptPay ${info.payout.id}`
    : info.payout?.kind === "bank" ? `${thaiBank(info.payout.bank)?.short ?? info.payout.bank} ${info.payout.accountNo}`
    : info.payout?.kind === "wise" ? `Wise ${info.payout.email}` : "Not added";
  const tax = info.tax ? [PAYEE[info.tax.payee], info.tax.taxId].filter(Boolean).join(" · ") : "Not added";

  return (
    <section aria-labelledby="partner-portal-title" className="grid gap-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="partner-portal-title" className="text-sm font-semibold">Partner sign-in</h3>
        <StatusBadge tone={badge.tone} label={badge.label} />
      </div>
      {info.account ? (
        <p className="text-xs text-muted-foreground">
          Linked by {LINKED_VIA[info.account.linkedVia]} on {staffDateTime(info.account.linkedAt)}.
          {info.terms.acceptedAt ? ` Terms accepted ${staffDate(info.terms.acceptedAt)}.` : " Terms not accepted yet."}
        </p>
      ) : null}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Payout</dt>
        <dd className="min-w-0 [overflow-wrap:anywhere]">{payout}</dd>
        <dt className="text-muted-foreground">Tax</dt>
        <dd className="min-w-0 [overflow-wrap:anywhere]">{tax}</dd>
      </dl>
      {link ? <InviteLink url={link.url} expiresAt={link.expiresAt} locale={locale} /> : null}
      {canManage && info.enabled ? (
        <div className="flex flex-wrap gap-2">
          {!info.account ? (
            <Button type="button" size="sm" variant="outline" disabled={busy}
              onClick={() => void run(async () => setLink(await invite({ affiliateId })), "Couldn’t make an invite link.")}>
              {invited ? "Resend link" : "Make invite link"}
            </Button>
          ) : null}
          {invited ? (
            <Button type="button" size="sm" variant="ghost" disabled={busy}
              onClick={() => void run(async () => { await revoke({ affiliateId }); setLink(null); }, "Couldn’t cancel the invite.")}>
              Cancel invite
            </Button>
          ) : null}
          {info.account && !removing ? (
            <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setRemoving(true)}>
              Remove sign-in
            </Button>
          ) : null}
        </div>
      ) : null}
      {removing && info.account ? (
        <div className="grid gap-2 rounded-md bg-muted/40 p-2">
          <ReasonField label="Why remove this sign-in?" value={reason} onChange={setReason} chips={REMOVE_REASONS} maxLength={500} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="destructive" disabled={busy || !reason.trim()}
              onClick={() => void run(async () => {
                await unlink({ affiliateId, reason: reason.trim() });
                setRemoving(false);
                setReason("");
              }, "Couldn’t remove the sign-in.")}>
              Remove sign-in
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setRemoving(false); setReason(""); }}>Keep</Button>
          </div>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
