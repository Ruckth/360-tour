import { QrCode } from "@/components/ui/qr-code";
import { promptPayPayload } from "@/lib/booking/thai-qr";

/** The bank app's QR for exactly this amount, with the name the guest should see there. */
export default function PromptPayQr({ promptPayId, amount, label, name, className }: { promptPayId: string; amount: number; label: string; name: string; className?: string }) {
  return (
    <figure className="grid justify-items-center gap-1">
      <QrCode value={promptPayPayload(promptPayId, amount)} label={label} className={className ?? "size-48"} />
      <figcaption className="text-center text-sm text-muted-foreground [overflow-wrap:anywhere]">{name}</figcaption>
    </figure>
  );
}
