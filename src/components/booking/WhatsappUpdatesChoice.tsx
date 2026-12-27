import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";

/** "Send my booking updates on WhatsApp", empty at first. Renders nothing until WhatsApp updates are ready. */
export function WhatsappUpdatesChoice({ label, checked, onChange, disabled }: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  if (useQuery(api.notifications.booking.whatsappUpdatesReady, {}) !== true) return null;
  return (
    <label className="flex min-h-11 items-center gap-3 text-sm leading-snug">
      <input
        type="checkbox"
        className="h-5 w-5 shrink-0 accent-gold"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      {label}
    </label>
  );
}
