import { Mail } from "lucide-react";
import { useEffect } from "react";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import type { TaskFormProps } from "./task-forms";

/**
 * Resume waiting email has nothing to fill in: it restarts the inbound emails that waited through maintenance.
 * The card it prepares shows how many are waiting and whether the server will let it run.
 */
export function ResumeEmailForm({ onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  useEffect(() => {
    onChange({});
  }, [onChange]);
  return (
    <Callout tone="info">
      <span className="flex items-start gap-2">
        <Mail aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{t("forms.resumeEmail.intro")}</span>
      </span>
    </Callout>
  );
}
