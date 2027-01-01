import { TechnicalDetails } from "@/components/admin/TechnicalDetails";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { TONES } from "@/components/admin/status-tones";
import { cn } from "@/lib/utils";

/** Which AI answers each use, and why one is off. Read only: the models and keys are set in Convex. */
export function AiModelsCard({ models }: { models: FunctionReturnType<typeof api.settings.settings.aiModels> | undefined }) {
  return (
    <Card role="region" aria-label="AI models" className="grid min-w-0 gap-3 p-5 lg:p-6">
      <h3 className="text-[15px] font-semibold">AI models</h3>
      {models ? (
        <dl className="min-w-0 divide-y divide-border text-sm">
          {([["Guest chat", models.guest], ["Guest planning questions", models.planning], ["Ask AI", models.staff]] as const).map(([label, use]) => use && (
            <div key={label} className="flex min-w-0 flex-wrap justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 sm:text-right break-words [overflow-wrap:anywhere]">
                <span className="font-medium">{use.model}</span>{use.provider ? ` · ${use.provider}` : null}
                {use.problem ? <>
                  <span className={cn("block text-[13px]", TONES.warning.text)}>Off: not set up</span>
                  <TechnicalDetails>{use.problem}</TechnicalDetails>
                </> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : <Spinner label="Loading AI models" />}
    </Card>
  );
}
