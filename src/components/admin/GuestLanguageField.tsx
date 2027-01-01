import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { MESSAGE_LANGUAGES, MESSAGE_LANGUAGE_NAMES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import { parseGuestPhoneInput } from "convex/shared/phone";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * The language the guest is written to. Without a `value` it reads English, the language today's emails take;
 * or, when the guest was noticed using one, says nobody chose yet, so every pick (also English) counts.
 */
export function GuestLanguageField({ id, value, onChange, noticed, own = false, emails, disabled }: {
  id: string;
  value: MessageLanguage | undefined;
  onChange: (language: MessageLanguage) => void;
  noticed?: MessageLanguage;
  /** The guest was found: while nobody picks one, the save takes the one saved for them. */
  own?: boolean;
  /** Says that emails to the guest use it. Set by the stay forms; appointment messages use it too, once the owner starts them. */
  emails?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{emails ? "Message language" : "Language"}</Label>
      <Select value={value ?? (noticed || own ? "" : "en")} onValueChange={(next) => onChange(next as MessageLanguage)} disabled={disabled}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={noticed ? `Not chosen (guest used ${MESSAGE_LANGUAGE_NAMES[noticed]})` : own ? "Their own, else English" : undefined} />
        </SelectTrigger>
        <SelectContent>
          {MESSAGE_LANGUAGES.map((language) => (
            <SelectItem key={language} value={language}>{MESSAGE_LANGUAGE_NAMES[language]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const WHOLE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * A new record's language: what staff picked, else the stay's or rebooked record's (`start`), else the one
 * saved on the customer this phone or email belongs to. Undefined while none is known: send nothing then.
 * The customer is asked about only once a whole phone number or email is typed.
 */
export function useNewGuestLanguage(contact: { phone?: string; email?: string }, start?: MessageLanguage) {
  const [picked, setPicked] = useState<MessageLanguage>();
  const known = picked ?? start;
  const phone = parseGuestPhoneInput(contact.phone ?? "", "TH").e164;
  const email = WHOLE_EMAIL.test(contact.email?.trim() ?? "") ? contact.email?.trim() : undefined;
  const saved = useQuery(api.pos.guestProfileOptions.savedMessageLanguage, !known && (phone || email) ? { phone, email } : "skip");
  return [known ?? saved ?? undefined, setPicked] as const;
}
