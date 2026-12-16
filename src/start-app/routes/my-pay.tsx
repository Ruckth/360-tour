import { createFileRoute } from "@tanstack/react-router";
import { useConvexAuth } from "convex/react";
import { SignInButton } from "@clerk/tanstack-react-start";
import { MyPay } from "@/components/staff-pay/MyPay";
import { myPayAvailable } from "@/components/staff-pay/use-my-pay";
import { Button } from "@/components/ui/button";
import { globalNotFound } from "../not-found";

export const Route = createFileRoute("/my-pay")({
  // No title of its own yet: while My pay isn't available the page is the 404 (staff pay PR9 names it).
  beforeLoad: () => { if (!myPayAvailable()) throw globalNotFound(); },
  head: () => ({ meta: [{ name: "robots", content: "noindex" }] }),
  component: MyPayRoute,
});

/** A staff page outside the guest site, like /service-fulfillment. Until My pay is available it is the site's own 404, as before. */
function MyPayRoute() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  return (
    <main className="mx-auto grid max-w-xl gap-4 px-5 py-12">
      {isLoading ? <p role="status">Loading…</p>
        : !isAuthenticated ? <SignInButton mode="modal"><Button className="justify-self-start">Sign in with your staff account</Button></SignInButton>
          : <MyPay />}
    </main>
  );
}
