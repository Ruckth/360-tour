import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";
import { useCommerceCopy } from "./commerce-copy";
import { refusalText } from "./commerce-refusals";
import { ScanCodeButton } from "./ScanCodeButton";
import type { CommerceRefusal } from "./types";

/**
 * A gift voucher's code: typed, scanned with the camera, or sent by a scanner that types (it ends with Enter).
 * `onCode` resolves to the refusal to show, or null once the code was taken. The code is money: it is sent to the
 * server and kept nowhere else.
 */
export function VoucherCodeField({ submitLabel, disabled = false, autoFocus = false, onCode, onCancel }: {
  submitLabel: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onCode: (code: string) => Promise<CommerceRefusal | null>;
  onCancel?: () => void;
}) {
  const copy = useCommerceCopy();
  const { t } = copy;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const locked = disabled || checking;

  // The field was disabled while checking; put the cursor back for the next scan or a correction.
  useEffect(() => {
    if (message && !locked) { input.current?.focus(); input.current?.select(); }
  }, [message, locked]);

  async function check(text: string) {
    const typed = text.trim();
    if (!typed || locked) return;
    setChecking(true);
    setMessage("");
    try {
      const refusal = await onCode(typed);
      if (refusal) setMessage(refusalText(refusal, copy));
      else setCode("");
    } catch (error) {
      setMessage(errorText(error, t("edits.failed")));
    } finally {
      setChecking(false);
    }
  }

  return (
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void check(code); }} noValidate autoComplete="off" className="@container grid gap-1.5" data-testid="voucher-code">
      <Label htmlFor={`${id}-code`}>{t("vouchers.codeLabel")}</Label>
      <div className="flex gap-2">
        <Input ref={input} id={`${id}-code`} value={code} disabled={locked} autoFocus={autoFocus} maxLength={40} placeholder="GV-"
          autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go"
          onChange={(event) => { setCode(event.target.value); setMessage(""); }}
          onKeyDown={(event) => { if (event.key === "Escape" && onCancel) { event.preventDefault(); event.stopPropagation(); onCancel(); } }}
          aria-invalid={message ? true : undefined} aria-describedby={`${id}-status`}
          className="h-11 min-w-0 flex-1 font-mono font-semibold tracking-wide uppercase" />
        <ScanCodeButton className="h-11" words={{ title: t("vouchers.scanTitle"), description: t("vouchers.scanHint") }} disabled={locked}
          onScan={(text) => { setCode(text); void check(text); }} onLoadFailed={setMessage} onRestoreFieldFocus={() => input.current?.focus()} />
        <Button type="submit" className="h-11 shrink-0" disabled={locked || !code.trim()}>
          {checking ? <Spinner label={t("vouchers.checking")} className="text-current" /> : null}{submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" size="icon" variant="ghost" className="size-11 shrink-0" disabled={checking} onClick={onCancel} aria-label={t("vouchers.cancel")}><X aria-hidden className="size-4" /></Button>
        ) : null}
      </div>
      <p id={`${id}-status`} aria-live="polite" className={cn("text-xs [overflow-wrap:anywhere]", message ? "text-destructive" : "sr-only")}>{message}</p>
    </form>
  );
}
