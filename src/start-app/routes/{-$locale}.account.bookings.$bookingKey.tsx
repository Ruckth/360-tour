import { createFileRoute } from "@tanstack/react-router";
import { AccountBookingDetail } from "@/components/account/AccountBookings";
import { guestHead } from "../guest/guest-route";

export const Route = createFileRoute("/{-$locale}/account/bookings/$bookingKey")({
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Account?.bookingTitle })),
  component: BookingDetailRoute,
});

function BookingDetailRoute() {
  const { bookingKey } = Route.useParams();
  return <AccountBookingDetail bookingKey={bookingKey} />;
}
