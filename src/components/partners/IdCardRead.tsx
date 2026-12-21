import { api } from "convex/_generated/api";
import { useMutation } from "convex/react";
import { maskThaiId, thaiIdDigits } from "convex/shared/thaiId";
import { Camera, LoaderCircle } from "lucide-react";
import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { readPhoto } from "@/lib/intake/capture-document";
import { errorText } from "@/shared/format/errors";
import type { PartnerMe } from "./PartnerSetupForms";
import { SPIN_CLASSES } from "@/components/ui/spinner";

type Step = { step: "idle" } | { step: "reading" } | { step: "failed" } | { step: "found"; taxId: string };

/**
 * A photo of the partner's Thai ID card fills in the tax ID. The camera photo is read on
 * this device by the guest-intake reader (`thaiFields` finds the 13-digit number with a valid check
 * digit); only the number and the name the partner confirms are saved. The number shows masked.
 */
export function IdCardRead({ current, onDone, onType }: { current: PartnerMe["tax"]; onDone: () => void; onType: () => void }) {
  const t = useTranslations("Partners.settings");
  const setup = useTranslations("Partners.shell.setup");
  const save = useMutation(api.marketing.partnerProfiles.setTax);
  const nameId = useId();
  const input = useRef<HTMLInputElement>(null);
  const attempt = useRef<AbortController | null>(null);
  const [state, setState] = useState<Step>({ step: "idle" });
  const [legalName, setLegalName] = useState(current?.legalName ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);

  async function read(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    setState({ step: "reading" });
    try {
      const image = await readPhoto(file, "thaiId", controller.signal);
      const { readGuestDocument } = await import("@/lib/intake/document-reader");
      const result = await readGuestDocument(image, "thaiId", ["documentNumber", "legalName"], controller.signal);
      if (controller.signal.aborted) return;
      const taxId = thaiIdDigits(result.values.documentNumber ?? "");
      if (!taxId) {
        setState({ step: "failed" });
        return;
      }
      if (result.values.legalName && !legalName.trim()) setLegalName(result.values.legalName);
      setState({ step: "found", taxId });
    } catch {
      if (!controller.signal.aborted) setState({ step: "failed" });
    }
  }

  async function confirm(taxId: string) {
    setPending(true);
    setError(null);
    try {
      // Only the number changes: a company or non-resident payee keeps its type and branch.
      await save({
        payee: current?.payee ?? "individual", legalName, taxId,
        ...(current?.taxBranch && current.payee !== "individual" ? { taxBranch: current.taxBranch } : {}),
        ...(current?.address ? { address: current.address } : {}),
      });
      onDone();
    } catch (err) {
      setError(errorText(err, t("scanFailed")));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid gap-3 pb-2" data-testid="partner-id-read">
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true"
        onChange={(event) => void read(event)} />
      {state.step === "found" ? (
        <>
          <div className="grid gap-0.5">
            <span className="text-xs text-muted-foreground">{t("scanFound")}</span>
            <span className="font-mono text-base font-semibold tracking-wide" data-testid="partner-id-masked">{maskThaiId(state.taxId)}</span>
          </div>
          <div className="grid gap-1.5">
            <FieldLabel htmlFor={nameId}>{setup("legalName")}</FieldLabel>
            <Input id={nameId} value={legalName} autoComplete="name" onChange={(event) => setLegalName(event.target.value)} />
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending || !legalName.trim()} onClick={() => void confirm(state.taxId)}>
              {pending ? setup("saving") : setup("save")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => input.current?.click()}>{t("scanTake")}</Button>
          </div>
        </>
      ) : (
        <>
          <Button size="sm" className="justify-self-start" disabled={state.step === "reading"} onClick={() => input.current?.click()}>
            {state.step === "reading"
              ? <LoaderCircle className={`size-4 ${SPIN_CLASSES}`} aria-hidden="true" />
              : <Camera className="size-4" aria-hidden="true" />}
            {state.step === "reading" ? t("scanReading") : t("scanTake")}
          </Button>
          {state.step === "failed" ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-destructive">{t("scanFailed")}</p>
              <Button size="sm" variant="outline" onClick={onType}>{t("type")}</Button>
            </div>
          ) : null}
        </>
      )}
      <p className="text-xs text-muted-foreground">{t("scanPrivacy")}</p>
    </div>
  );
}
