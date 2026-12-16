import { createFileRoute } from "@tanstack/react-router";
import { useConvexAuth } from "convex/react";
import { SignInButton } from "@clerk/tanstack-react-start";
import { MyPay } from "@/components/staff-pay/MyPay";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/my-pay")({
  head: () => ({ meta: [{ title: "My pay" }, { name: "robots", content: "noindex" }] }),
  component: MyPayRoute,
});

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
