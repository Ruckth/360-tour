import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";

/** The guest's yes to booking updates on WhatsApp, empty at first. It names who will write to them. Renders nothing until WhatsApp updates are ready. */
export function WhatsappUpdatesChoice({ label, checked, onChange, disabled }: {
  label: (resort: string) => string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const ready = useQuery(api.notifications.booking.whatsappUpdatesReady, {}) === true;
  const resort = useQuery(api.settings.settings.publicProfile, ready ? {} : "skip")?.businessName;
  if (!ready || !resort) return null;
  return (
    <label className="flex min-h-11 items-center gap-3 text-sm leading-snug">
      <input
        type="checkbox"
        className="h-5 w-5 shrink-0 accent-gold"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className="min-w-0 break-words">{label(resort)}</span>
    </label>
  );
}
