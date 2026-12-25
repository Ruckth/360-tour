import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import LoadFailed, { lazyPart } from "../../load/lazy-part";

function Frame({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Opening camera</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** The camera, fetched when somebody opens it (or ahead, with `preload`), not with the card or tab that offers it. */
export const CameraPanel = lazyPart(() => import("./CameraPanel"), "CameraPanel", {
  waiting: ({ onClose }) => <Frame onClose={onClose}><Spinner label="Opening camera" className="size-6 justify-self-center" /></Frame>,
  failed: ({ onClose }, failure) => <Frame onClose={onClose}><LoadFailed {...failure} close={onClose} /></Frame>,
});
