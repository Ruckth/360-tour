import { MonitorSmartphone } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { CheckoutDialogContent } from "@/components/checkout/CheckoutLayers";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useNow } from "@/lib/staff-bookings";
import LoadFailed, { lazyPart } from "./customer-visit/load/lazy-part";
import { CloseButton, isOnline, StatusDot } from "./display-status";
import { useDisplayDriver } from "./useDisplayDriver";

/** Status and pairing, with the QR drawing: fetched when someone reaches for the dialog, so Checkout opens without it. */
const PairingPanel = lazyPart(() => import("./DisplayPairing"), "PairingPanel", {
  waiting: () => <LoadingDisplay />,
  failed: (_, failure) => <Frame><LoadFailed {...failure} /></Frame>,
});

/** The dialog with nothing to say yet. */
const Frame = ({ children }: { children: ReactNode }) => (
  <>
    <DialogHeader>
      <DialogTitle>Customer display</DialogTitle>
      <DialogDescription className="sr-only">Loading the display&apos;s status.</DialogDescription>
    </DialogHeader>
    {children}
    <CloseButton />
  </>
);
const LoadingDisplay = () => <Frame><div className="grid min-h-40 place-items-center"><Spinner label="Loading display" className="size-5" /></div></Frame>;

type CustomerDisplayControls = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showTrigger: boolean;
  onCloseAutoFocus?: (event: Event) => void;
};

/** Live display status and pairing for the current checkout. */
export function CustomerDisplayControl({ orderId, controls }: { orderId: string | null | undefined; controls?: CustomerDisplayControls }) {
  const { clientId, displays, driver = "none" } = useDisplayDriver();
  const now = useNow(5_000);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controls?.open ?? localOpen;
  // Opened from the phone's ⋯, the panel comes while the status is still being read.
  useEffect(() => { if (open) PairingPanel.preload(); }, [open]);
  const onOpenChange = controls?.onOpenChange ?? setLocalOpen;
  const showTrigger = controls?.showTrigger ?? true;
  const display = displays?.[0];
  const online = display ? isOnline(display, now) : false;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {showTrigger ? <DialogTrigger asChild>
        <Button variant="ghost" className="max-w-64" onPointerEnter={PairingPanel.preload} onFocus={PairingPanel.preload}>
          {driver === "elsewhere" ? (
            <>
              <MonitorSmartphone aria-hidden className="size-4" />
              <span className="truncate">Display · on another checkout</span>
            </>
          ) : display ? (
            <>
              <StatusDot online={online} />
              <span className="truncate">Display · {display.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{online ? "Online" : "Offline"}</span>
            </>
          ) : (
            <>
              <MonitorSmartphone aria-hidden className="size-4" />
              <span>Connect display</span>
            </>
          )}
        </Button>
      </DialogTrigger> : null}
      {/* The panel draws the dialog's one close control, so paired success can offer Done alone. */}
      <CheckoutDialogContent showCloseButton={false} onCloseAutoFocus={controls?.onCloseAutoFocus} className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
        {open && clientId && displays ? (
          <PairingPanel clientId={clientId} orderId={orderId} displays={displays} driver={driver} now={now} />
        ) : open ? <LoadingDisplay /> : null}
      </CheckoutDialogContent>
    </Dialog>
  );
}
