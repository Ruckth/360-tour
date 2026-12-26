import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { MESSAGE_LANGUAGES, MESSAGE_LANGUAGE_NAMES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** The language the guest is written to. */
export function GuestLanguageField({ id, value, onChange, disabled }: {
  id: string;
  value: MessageLanguage;
  onChange: (language: MessageLanguage) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>Language</Label>
      <Select value={value} onValueChange={(next) => onChange(next as MessageLanguage)} disabled={disabled}>
        <SelectTrigger id={id} className="w-full rounded-lg data-[size=default]:h-11" aria-describedby={`${id}-hint`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MESSAGE_LANGUAGES.map((language) => (
            <SelectItem key={language} value={language}>{MESSAGE_LANGUAGE_NAMES[language]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">Emails to the guest use it.</p>
    </div>
  );
}

/**
 * A new record's language: what staff picked, else the one saved on the customer this phone or email
 * belongs to, else English. The shown value is the one to save.
 */
export function useNewGuestLanguage(contact: { phone?: string; email?: string }, start?: MessageLanguage) {
  const [picked, setPicked] = useState<MessageLanguage | undefined>(start);
  const phone = contact.phone?.trim() || undefined;
  const email = contact.email?.trim() || undefined;
  const saved = useQuery(api.pos.guestProfileOptions.savedMessageLanguage, !picked && (phone || email) ? { phone, email } : "skip");
  return [picked ?? saved ?? "en", setPicked] as const;
}
