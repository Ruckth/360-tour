import { createFileRoute } from "@tanstack/react-router";
import { AccountPoints } from "@/components/account/AccountPoints";
import { guestHead } from "../guest/guest-route";

export const Route = createFileRoute("/{-$locale}/account/points")({
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Account?.pointsTitle })),
  component: AccountPoints,
});
