import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { errorText } from "@/shared/format/errors";
import { tryAgain } from "./NewCustomerForm";
import { lockedWhile } from "../../locked";

/** For a customer without a visit today: their agreement or their results links end. Nothing is shown. */
export default function StopSharingDialog({ onClose }: { onClose: () => void }) {
  const stop = useMutation(api.visits.day.stopSharing);
  const [match, setMatch] = useState("");
  const [what, setWhat] = useState<"consent" | "links">("links");
  const [language, setLanguage] = useState<MessageLanguage>("th");
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // The same key while the same request is retried. Once it is done, only another one is taken.
  const key = useRef("");
  const edited = () => { key.current = ""; setMessage(null); };
  async function submit() {
    setBusy(true);
    setMessage(null);
    key.current ||= crypto.randomUUID();
    try {
      const result = await stop({ match: match.trim(), what, language, operationKey: key.current });
      setMessage(result.kind === "done" ? { text: "If this person has shared results or an agreement, it is stopped now.", failed: false }
        : { text: tryAgain(result.retryAt), failed: true });
    } catch (failure) {
      setMessage({ text: errorText(failure, "Couldn't do that. Check your connection and try again."), failed: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent>
        <DialogTitle>Withdraw consent or stop a link</DialogTitle>
        <DialogDescription>Ask the customer for their whole phone number or email. Nothing about them is shown.</DialogDescription>
        <form {...lockedWhile(busy)} className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <label className="grid gap-1 text-sm font-medium">Whole phone number or email<Input value={match} onChange={(event) => { setMatch(event.target.value); edited(); }} required autoComplete="off" className="h-11" /></label>
          <fieldset className="grid gap-1 text-sm">
            <legend className="mb-1 font-medium">What to end</legend>
            {([["links", "Stop their results links"], ["consent", "Withdraw their health agreement"]] as const).map(([value, label]) => (
              <label key={value} className="flex min-h-11 items-center gap-2"><input type="radio" name="what" checked={what === value} onChange={() => { setWhat(value); edited(); }} />{label}</label>
            ))}
          </fieldset>
          <div className="grid gap-1 text-sm font-medium">Language the customer used
            <SelectField aria-label="Language the customer used" className="min-h-11" value={language} options={[{ value: "th", label: "Thai" }, { value: "en", label: "English" }]}
              onValueChange={(value) => { setLanguage(value as MessageLanguage); edited(); }} />
          </div>
          {message ? <p role={message.failed ? "alert" : "status"} className={message.failed ? "text-sm text-destructive" : "text-sm font-medium"}>{message.text}</p> : null}
          <Button type="submit" className="min-h-11" disabled={busy || !match.trim() || message?.failed === false}>Confirm</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
