import { createFileRoute } from "@tanstack/react-router";
import { AccountWallet } from "@/components/account/AccountWallet";
import { guestHead } from "../guest/guest-route";

export const Route = createFileRoute("/{-$locale}/account/wallet")({
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Account?.walletTitle })),
  component: AccountWallet,
});
