import { Suspense, lazy, useState, type ComponentProps } from "react";
import { Spinner } from "@/components/ui/spinner";
import { usePayMode } from "./pay-desk-backend";

// The attempt flow and its words load only once a till can take payment.
type Panel = typeof import("./PayDeskPanel").default;
let loaded: Panel | undefined;
/** Fetched ahead (OrderPanel), it draws with the tap that opens it: behind lazy() React holds even a ready panel back for up to 0.3 s. */
export const loadPayDeskPanel = () => import("./PayDeskPanel").then((module) => { loaded = module.default; return module; });
const LazyPanel = lazy(loadPayDeskPanel);
const TillReload = lazy(() => import("./PayRecovery").then((module) => ({ default: module.TillReload })));

/** Takes the payment: every payment goes through a server attempt (PayDeskPanel), on a till the server admitted. */
export function PayPanel(props: ComponentProps<Panel>) {
  // Kept while this is on screen: changing it would draw the payment anew.
  const [PayDeskPanel] = useState(() => loaded ?? LazyPanel);
  const mode = usePayMode();
  const fallback = <div className="grid flex-1 place-items-center"><Spinner /></div>;
  if (mode === "loading") return fallback;
  return (
    <Suspense fallback={fallback}>
      {mode === "ready" ? <PayDeskPanel {...props} /> : <div className="px-4 py-3"><TillReload retired={mode === "retired"} /></div>}
    </Suspense>
  );
}
