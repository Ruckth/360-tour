import { Suspense, lazy, type ComponentProps } from "react";
import { Spinner } from "@/components/ui/spinner";
import { usePayMode } from "./pay-desk-backend";

// The attempt flow and its words load only once a till can take payment.
const PayDeskPanel = lazy(() => import("./PayDeskPanel"));
const TillReload = lazy(() => import("./PayRecovery").then((module) => ({ default: module.TillReload })));

/** Takes the payment: every payment goes through a server attempt (PayDeskPanel), on a till the server admitted. */
export function PayPanel(props: ComponentProps<typeof PayDeskPanel>) {
  const mode = usePayMode();
  const fallback = <div className="grid flex-1 place-items-center"><Spinner /></div>;
  if (mode === "loading") return fallback;
  return (
    <Suspense fallback={fallback}>
      {mode === "ready" ? <PayDeskPanel {...props} /> : <div className="px-4 py-3"><TillReload retired={mode === "retired"} /></div>}
    </Suspense>
  );
}
