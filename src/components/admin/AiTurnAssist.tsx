"use client";

import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { TONES } from "@/components/admin/status-tones";
import { cn } from "@/lib/utils";
import { errorText } from "@/lib/staff-bookings";

/** Staff-only AI evidence (B5), draft (B6), withheld reply (B7) and on-request email fact drafts. */

export type CurrentAiTurn = FunctionReturnType<typeof api.messaging.aiAssist.currentTurn>;
export type ReplyProvenance = FunctionReturnType<typeof api.messaging.aiAssist.replyProvenance>[number];
type FactEvidence = NonNullable<ReplyProvenance["evidence"]>[number];
type DraftSource = "ai" | "withheld" | "email";
type EmailDraft = FunctionReturnType<typeof api.messaging.aiAssist.emailDraft> & { guestMessageId: Id<"messages"> };

const PROVENANCE_LIMIT = 50;

function timeLabel(at: number) {
  return new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function factLabel(fact: FactEvidence) {
  const scope = fact.scope === "property" ? `${fact.propertySlug ?? "this villa"} only` : "all villas";
  return `“${fact.title}”, ${scope}, rev ${fact.revision}${fact.source ? `, source: ${fact.source}` : ""}`;
}

function EvidenceText({ evidence }: { evidence: FactEvidence[] | null }) {
  if (evidence === null) return <>Evidence not recorded for this reply</>;
  if (!evidence.length) return <>No fact used</>;
  return <>Evidence: {evidence.map(factLabel).join("; ")}</>;
}

/** One line under an accepted automatic reply. */
export function ReplyProvenanceLine({ provenance }: { provenance: ReplyProvenance }) {
  return (
    <p data-testid="reply-provenance" className="mt-1 text-left text-xs leading-5 text-muted-foreground">
      <EvidenceText evidence={provenance.evidence} />
    </p>
  );
}

type ViewProps = {
  turn: CurrentAiTurn | undefined;
  channel: string;
  emailDraft: EmailDraft | null;
  canUseDraft: boolean;
  busy: boolean;
  error: string | null;
  onUse: (text: string, source: DraftSource) => void;
  onDiscard: (source: DraftSource) => void;
  onPrepareEmail?: () => void;
};

function Panel({ tone, title, children, role = "status" }: { tone: "info" | "warning" | "danger"; title: string; children: ReactNode; role?: "status" | "alert" }) {
  return (
    <section role={role} aria-label={title} className={cn("mb-2 grid gap-1.5 rounded-lg border p-3 text-xs", TONES[tone].bg, TONES[tone].border)}>
      <p className="font-semibold text-foreground">{title}</p>
      {children}
    </section>
  );
}

function Quote({ text }: { text: string }) {
  return <blockquote data-sentence-budget="ignore" className="max-h-28 overflow-y-auto whitespace-pre-wrap border-l-2 border-border pl-2 text-foreground">{text}</blockquote>;
}

/** Pure view, so the states are testable without a backend. */
export function AiTurnAssistView({ turn, channel, emailDraft, canUseDraft, busy, error, onUse, onDiscard, onPrepareEmail }: ViewProps) {
  const draft = turn?.draft ?? null;
  const panels: ReactNode[] = [];
  if (turn?.uncertain) {
    panels.push(
      <Panel key="uncertain" tone="danger" role="alert" title="AI reply may have reached the guest">
        <p>{turn.uncertain.reason}</p>
        <Quote text={turn.uncertain.text} />
        <p className="text-muted-foreground">Check the conversation in the provider app before you reply. It will not be sent again automatically.</p>
      </Panel>,
    );
  }
  if (turn?.withheld) {
    panels.push(
      <Panel key="withheld" tone="warning" title="AI reply withheld">
        <p>Staff took over, so this reply was not sent (stopped at {timeLabel(turn.withheld.at)}).</p>
        <Quote text={turn.withheld.text} />
        {canUseDraft && <div><Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onUse(turn.withheld!.text, "withheld")}>Use as draft</Button></div>}
      </Panel>,
    );
  }
  const shownDraft = draft ? { ...draft, source: "ai" as const } : emailDraft ? { ...emailDraft, source: "email" as const } : null;
  if (shownDraft) {
    panels.push(
      <Panel key="draft" tone="info" title={!canUseDraft ? "AI draft · for review" : shownDraft.kind === "checking" ? "AI draft · add the answer before sending" : "AI draft · check before sending"}>
        <p className="text-muted-foreground"><EvidenceText evidence={shownDraft.evidence} /></p>
        <Quote text={shownDraft.text} />
        <p className="text-muted-foreground">{canUseDraft ? "Never sent automatically. Edit it in the reply box, or discard it." : "Use the approved follow-up options below to reply."}</p>
        <div className="flex flex-wrap gap-2">
          {canUseDraft && <Button type="button" size="sm" disabled={busy} onClick={() => onUse(shownDraft.text, shownDraft.source)}>Use draft</Button>}
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onDiscard(shownDraft.source)}>Discard</Button>
        </div>
      </Panel>,
    );
  } else if (canUseDraft && channel === "email" && onPrepareEmail && turn?.guestMessageId) {
    panels.push(
      <div key="email" className="mb-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onPrepareEmail}>Draft from approved facts</Button>
      </div>,
    );
  }
  if (!panels.length && !error) return null;
  return (
    <div data-testid="ai-turn-assist">
      {panels}
      {error ? <p role="alert" className="mb-2 text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

type Composer = { setDraft: (value: string) => void; prepareDiscard: () => Promise<(() => void) | null> };

/** Live staff assist for the open chat: the composer panel and per-message provenance. */
export function useAiTurnAssist({ session, messages, composer, inputIds = [] }: {
  session: { _id: Id<"conversations">; channel: string; assignedAdminEmail?: string } | null;
  messages: Array<{ _id: Id<"messages">; role: string; source?: string }>;
  composer: Composer;
  /** Reply inputs to focus after using a draft; the first visible one wins. */
  inputIds?: string[];
}) {
  const convex = useConvex();
  const resolveDraft = useMutation(api.messaging.aiAssist.resolveDraft);
  const turn = useQuery(api.messaging.aiAssist.currentTurn, session ? { sessionId: session._id } : "skip");
  const automaticIds = messages.filter(message => message.role === "assistant" && message.source !== "admin").slice(-PROVENANCE_LIMIT).map(message => message._id);
  const provenance = useQuery(api.messaging.aiAssist.replyProvenance, session && automaticIds.length ? { sessionId: session._id, messageIds: automaticIds } : "skip");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ sessionId: Id<"conversations">; message: string } | null>(null);
  const [emailDraft, setEmailDraft] = useState<(EmailDraft & { sessionId: Id<"conversations"> }) | null>(null);
  const sessionId = session?._id;
  const guestMessageId = turn?.guestMessageId;
  // A draft prepared for an earlier guest email, or another chat, is never offered.
  const currentEmailDraft = emailDraft && emailDraft.sessionId === sessionId && emailDraft.guestMessageId === guestMessageId ? emailDraft : null;
  const expectedAssignedEmail = session?.assignedAdminEmail ?? null;

  async function run(action: () => Promise<void>) {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (caught) { setError({ sessionId, message: errorText(caught, "Could not update the AI draft.") }); }
    finally { setBusy(false); }
  }

  const onUse = (text: string, source: DraftSource) => void run(async () => {
    const discard = await composer.prepareDiscard();
    if (!discard || !sessionId || !guestMessageId) return;
    if (source === "ai") await resolveDraft({ sessionId, guestMessageId, resolution: "used", expectedAssignedEmail });
    if (source === "email") setEmailDraft(null);
    composer.setDraft(text);
    inputIds.map(id => document.getElementById(id)).find(input => input?.offsetParent)?.focus();
  });
  const onDiscard = (source: DraftSource) => void run(async () => {
    if (source === "email") { setEmailDraft(null); return; }
    if (sessionId && guestMessageId) await resolveDraft({ sessionId, guestMessageId, resolution: "discarded", expectedAssignedEmail });
  });
  const onPrepareEmail = () => void run(async () => {
    if (!sessionId || !guestMessageId) return;
    const draft = await convex.query(api.messaging.aiAssist.emailDraft, { sessionId, guestMessageId, expectedAssignedEmail });
    setEmailDraft({ ...draft, guestMessageId, sessionId });
  });

  const byMessage = new Map((provenance ?? []).map(row => [row.messageId, row]));
  return {
    latestAnsweredMessageId: provenance?.findLast(row => row.outcome === "answered")?.messageId,
    panel: (canUseDraft: boolean) => session ? (
      <AiTurnAssistView turn={turn} channel={session.channel} emailDraft={currentEmailDraft} canUseDraft={canUseDraft} busy={busy}
        error={error && error.sessionId === sessionId ? error.message : null} onUse={onUse} onDiscard={onDiscard}
        onPrepareEmail={session.channel === "email" ? onPrepareEmail : undefined} />
    ) : null,
    provenanceFor: (messageId: Id<"messages">) => {
      const row = byMessage.get(messageId);
      return row ? <ReplyProvenanceLine provenance={row} /> : null;
    },
  };
}
