import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { useLinkedRow } from "@/components/admin/use-linked-row";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { errorText } from "@/shared/format/errors";
import { formatMoney } from "@/shared/format";
import { useKeptPaginatedQuery } from "@/shared/convex/kept-queries";

function CaptureReview({ review }: { review: Doc<"stripeCaptureReviews"> }) {
  const resolve = useMutation(api.bookings.payments.stripe.resolveCaptureReview);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const linked = useLinkedRow("stripe", review._id);
  async function close() {
    setError("");
    setPending(true);
    try { await resolve({ id: review._id, resolution: note }); }
    catch (reason) { setError(errorText(reason, "The review could not be closed.")); }
    finally { setPending(false); }
  }
  return <li ref={linked} tabIndex={-1} className="grid gap-2 border-t pt-3">
    <p><strong>{formatMoney(review.amount, review.currency.toUpperCase())}</strong> · {review.reason}</p>
    <p className="break-all text-sm">Booking {review.bookingReference} · Stripe payment {review.paymentIntentId} · Session {review.sessionId}</p>
    <label className="grid gap-1 text-sm">How was this payment reconciled?
      <Input value={note} maxLength={500} disabled={pending} onChange={event => setNote(event.target.value)} />
    </label>
    {error && <p role="alert">{error}</p>}
    <Button className="w-fit" variant="outline" disabled={pending || !note.trim()} onClick={() => void close()}>Mark reconciled</Button>
  </li>;
}

export function StripeCaptureReviews() {
  const { results: reviews, status, loadMore } = useKeptPaginatedQuery(api.bookings.payments.stripe.pendingCaptureReviews, {}, { initialNumItems: 25 });
  if (!reviews.length && status !== "CanLoadMore" && status !== "LoadingMore") return null;
  return <Card className="grid gap-3 p-4">
    <h2 className="font-semibold">Stripe payments needing review</h2>
    <p className="text-sm">Check each payment in Stripe against the booking ledger. Record the outcome here once the funds are accounted for.</p>
    <ul className="grid gap-3">{reviews.map(review => <CaptureReview key={review._id} review={review} />)}</ul>
    {(status === "CanLoadMore" || status === "LoadingMore") && <Button className="w-fit" variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(25)}>Load more reviews</Button>}
  </Card>;
}
