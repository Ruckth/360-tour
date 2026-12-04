import { staffDateTime } from "@/lib/staff-time";
import { Disclosure } from "@/components/ui/disclosure";
import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;
type Acceptance = NonNullable<BookingDetail["termsAcceptance"]>;

const VIA: Record<Acceptance["via"], string> = { booking_form: "on the booking form", proposal_link: "on the chat summary page", payment_link: "on the payment page" };

/** The policy that governs a cancellation: what the guest agreed to, else today's, labelled as such. */
export function governingPolicy(booking: Pick<BookingDetail, "termsAcceptance" | "currentCancellationPolicy" | "rangeOffer">) {
  if (booking.rangeOffer) return { label: "Cancellation policy in the saved offer", text: booking.rangeOffer.cancellationPolicy };
  return booking.termsAcceptance
    ? { label: "Cancellation policy the guest agreed to", text: booking.termsAcceptance.cancellationPolicy }
    : { label: "Current cancellation policy (the guest's agreement isn't recorded)", text: booking.currentCancellationPolicy };
}

/**
 * What the guest agreed to online, frozen at that moment. Nothing is claimed for stays staff
 * entered, stays confirmed only in chat, or bookings made before acceptance was recorded.
 */
export function BookingTermsAccepted({ booking }: { booking: Pick<BookingDetail, "termsAcceptance" | "source"> }) {
  const accepted = booking.termsAcceptance;
  if (!accepted) {
    return (
      <span className="text-muted-foreground" data-testid="booking-terms-none">
        {booking.source === "admin"
          ? "Not recorded: entered by staff, so the guest didn't agree online."
          : "Not recorded: confirmed in chat or booked before agreement was recorded."}
      </span>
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
