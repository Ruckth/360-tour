import { useEffect, useRef, useState } from "react";
import { PhoneCall } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { callbackRequestLabel } from "convex/shared/handoffCopy";
import { useLocale, useTranslations } from "@/platform/intl";
import { Button } from "@/components/ui/button";
import type { GuestCredentials } from "./session/useGuestSession";

export function GuestCallbackButton({
  ensureSession,
  sessionId,
}: {
  ensureSession: () => Promise<GuestCredentials | null>;
  sessionId?: string;
}) {
  const locale = useLocale();
  const t = useTranslations("Chat");
  const request = useMutation(api.messaging.chat.requestCallback);
  const [state, setState] = useState<"idle" | "sending" | "failed" | "sent">(
    "idle",
  );
  const active = useRef(false);
  const lastAttempt = useRef<{ sessionId: string; id: string } | null>(null);
  const previousSessionId = useRef<string | undefined>(sessionId);

  useEffect(() => {
    const prev = previousSessionId.current;
    previousSessionId.current = sessionId;
    // Reset only when switching away from an established session (e.g. Restart chat),
    // not when a brand-new chat transitions from undefined -> first sessionId mid-submit.
    if (prev && prev !== sessionId) {
      lastAttempt.current = null;
      setState("idle");
    }
  }, [sessionId]);

  async function submit() {
    if (active.current) return;
    active.current = true;
    setState("sending");
    try {
      const credentials = await ensureSession();
      if (!credentials) throw new Error("Missing chat session");
      if (lastAttempt.current?.sessionId !== credentials.sessionId)
        lastAttempt.current = {
          sessionId: credentials.sessionId,
          id: crypto.randomUUID(),
        };
      await request({
        ...credentials,
        requestId: lastAttempt.current.id,
        locale,
      });
      setState("sent");
    } catch {
      setState("failed");
    } finally {
      active.current = false;
    }
  }

  return (
    <div className="shrink-0 px-3">
      {state === "failed" && (
        <p role="alert" className="text-xs text-destructive">
          {t("callbackFailed")}
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="min-h-11 gap-2"
        onClick={() => void submit()}
        disabled={state === "sending" || state === "sent"}
        aria-busy={state === "sending"}
      >
        <PhoneCall aria-hidden="true" className="size-4" />
        {callbackRequestLabel(locale)}
      </Button>
    </div>
  );
}
