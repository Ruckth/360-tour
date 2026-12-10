import { staffDateTime } from "@/shared/format/dates";
import { Disclosure } from "@/components/ui/disclosure";
import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;
type Acceptance = NonNullable<BookingDetail["termsAcceptance"]>;

const VIA: Record<Acceptance["via"], string> = { booking_form: "on the booking form", proposal_link: "on the chat summary page", payment_link: "on the payment page" };

/**
 * The policy that governs a cancellation, in the order guests see it (shared/guestPolicy `stayTerms`):
 * the saved offer, what the guest agreed to, the policy saved when booked, and only for stays from
 * before saved policies, today's, labelled as such.
 */
export function governingPolicy(booking: Pick<BookingDetail, "termsAcceptance" | "savedCancellationPolicy" | "currentCancellationPolicy" | "rangeOffer">) {
  if (booking.rangeOffer) return { label: "Cancellation policy in the saved offer", text: booking.rangeOffer.cancellationPolicy };
  if (booking.termsAcceptance) return { label: "Cancellation policy the guest agreed to", text: booking.termsAcceptance.cancellationPolicy };
  if (typeof booking.savedCancellationPolicy === "string") return { label: "Cancellation policy saved when booked (the guest's agreement isn't recorded)", text: booking.savedCancellationPolicy };
  return { label: "Current cancellation policy (booked before policies were saved; the guest's agreement isn't recorded)", text: booking.currentCancellationPolicy };
}

/**
 * What the guest agreed to online, frozen at that moment. Nothing is claimed for stays staff
 * entered, stays confirmed only in chat, or bookings made before acceptance was recorded.
 */
export function BookingTermsAccepted({ booking }: { booking: Pick<BookingDetail, "termsAcceptance" | "savedCancellationPolicy" | "source"> }) {
  const accepted = booking.termsAcceptance;
  if (!accepted) {
    return (
      <div>
        <span className="text-muted-foreground" data-testid="booking-terms-none">
          {booking.source === "admin"
            ? "Not recorded: entered by staff, so the guest didn't agree online."
            : "Not recorded: confirmed in chat or booked before agreement was recorded."}
        </span>
        {typeof booking.savedCancellationPolicy === "string" ? (
          <Disclosure label="Cancellation policy saved when booked" className="mt-1">
            <p className="whitespace-pre-line text-muted-foreground" data-testid="booking-terms-saved">{booking.savedCancellationPolicy || "No cancellation policy was set."}</p>
          </Disclosure>
        ) : null}
      </div>
    );
  }
  return (
    <div data-testid="booking-terms-accepted">
      Agreed {VIA[accepted.via]}, {staffDateTime(accepted.acceptedAt)}
      <span className="block text-muted-foreground">Terms of {accepted.termsVersion} · shown in {accepted.locale}</span>
      <Disclosure label="Cancellation policy agreed to" className="mt-1">
        <p className="break-all text-xs text-muted-foreground">Version {accepted.version}</p>
        <p className="whitespace-pre-line text-muted-foreground">{accepted.cancellationPolicy || "No cancellation policy was set."}</p>
      </Disclosure>
    </div>
  );
}
