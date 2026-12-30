import { useState, type ReactNode } from "react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { SharedPagesClient } from "@/shared/convex/shared-pages";
import { HeldSessionProvider, useConvexSession } from "./held-session";

/** Configuration errors are fatal: every product view uses the actual backend. */
export function ConvexClientProvider({
  convexUrl,
  children,
}: {
  convexUrl: string;
  children: ReactNode;
}) {
  const [client] = useState(() => new SharedPagesClient(convexUrl));
  return (
    <HeldSessionProvider>
      <ConvexProviderWithClerk client={client} useAuth={useConvexSession}>
        {children}
      </ConvexProviderWithClerk>
    </HeldSessionProvider>
  );
}
