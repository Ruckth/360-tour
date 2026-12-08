import { createFileRoute } from "@tanstack/react-router";
import { AccountBookings } from "@/components/account/AccountBookings";
import { guestHead } from "../guest/guest-route";

export const Route = createFileRoute("/{-$locale}/account/bookings/")({
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Account?.bookingsTitle })),
  component: AccountBookings,
});
