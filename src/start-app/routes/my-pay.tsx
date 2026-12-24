import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useConvexAuth } from "convex/react";
import { SignInButton } from "@clerk/tanstack-react-start";
import { MyPay } from "@/components/staff-pay/MyPay";
import { Button } from "@/components/ui/button";
import { globalNotFound } from "../not-found";

const loadEnabled = createServerFn({ method: "GET" }).handler(async () => (await import("../my-pay.server")).myPayEnabled());

export const Route = createFileRoute("/my-pay")({
  // While staff pay is off this address doesn’t exist, like any other unknown one.
  beforeLoad: async () => {
    if (!await loadEnabled()) throw globalNotFound();
  },
  head: () => ({ meta: [{ title: "My pay" }, { name: "robots", content: "noindex" }] }),
  component: MyPayRoute,
});

/** A staff page outside the guest site, like /service-fulfillment: the signed-in person's own pay, when the owner has turned it on. */
function MyPayRoute() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  return (
    <main className="mx-auto grid w-full max-w-md gap-4 px-4 py-8 sm:py-12">
      {isLoading ? <p role="status">Loading…</p>
        : !isAuthenticated ? (
          <>
            <h1 className="text-xl font-semibold">My pay</h1>
            <SignInButton mode="modal"><Button className="justify-self-start">Sign in with your staff account</Button></SignInButton>
          </>
        ) : <MyPay />}
    </main>
  );
}
