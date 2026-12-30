import { useState, type ReactNode } from "react";
import { ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { HeldSessionProvider, useConvexSession } from "./held-session";

/** Configuration errors are fatal: every product view uses the actual backend. */
export function ConvexClientProvider({
  convexUrl,
  children,
}: {
  convexUrl: string;
  children: ReactNode;
}) {
  const [client] = useState(() => new ConvexReactClient(convexUrl));
  return (
    <HeldSessionProvider>
      <ConvexProviderWithClerk client={client} useAuth={useConvexSession}>
        {children}
      </ConvexProviderWithClerk>
    </HeldSessionProvider>
  );
}
