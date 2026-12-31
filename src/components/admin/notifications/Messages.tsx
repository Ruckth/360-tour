import { api } from "convex/_generated/api";
import { configProblem, MESSAGE_KINDS, type MessageId, type NotificationConfig } from "convex/shared/notifications/types";
import { useMutation } from "convex/react";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { GeneralRules } from "./GeneralRules";
import { LineCard } from "./LineCard";
import { MessagesCard, type Change } from "./MessagesCard";
import type { NotificationState } from "./StateCard";
import { touched, useUpcoming } from "./useUpcoming";
import { WhatsappCard } from "./WhatsappCard";
import { hasSameTimes, type Ready } from "./words";

const stable = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);

/** What was changed here, and the settings and revision it started from, to notice a change made elsewhere. */
type Edit = { config: NotificationConfig; from: NotificationConfig; revision: number };

/**
 * The edit over what is saved now: a message not touched here shows as saved, also when its default follows another
 * setting that was just saved.
 */
function merged(edit: Edit | null, saved: NotificationConfig): NotificationConfig {
  if (!edit) return saved;
  const messages = Object.fromEntries(Object.entries(edit.config.messages).map(([id, setting]) => {
    const key = id as keyof NotificationConfig["messages"];
    return [key, stable(setting) === stable(edit.from.messages[key]) ? saved.messages[key] : setting];
  })) as NotificationConfig["messages"];
  return { ...edit.config, messages };
}

/** The unsaved changes to the guest messages. The page's one Save bar saves them. */
export function useMessagesEdit(state: NotificationState | undefined) {
  const save = useMutation(api.notifications.settings.save);
  const [edit, setEdit] = useState<Edit | null>(null);
  // Start, Pause, Resume or Stop pressed here and not answered yet: the revision it was pressed at.
  const [pressed, setPressed] = useState<number | null>(null);
  const saved = state?.config;
  const config = saved && merged(edit, saved);
  const dirty = edit !== null && saved !== undefined && stable(config) !== stable(saved);
  return {
    config,
    dirty,
    stale: dirty && edit.revision !== state?.revision && !(pressed === edit.revision && state?.revision === pressed + 1),
    problem: !dirty || !config ? null
      : Object.values(config.messages).some((message) => hasSameTimes(message.times)) ? "Two times are the same. Change or remove one."
      : configProblem(config),
    change: (apply: Change) => {
      if (!state) return;
      setEdit((old) => old && stable(merged(old, state.config)) !== stable(state.config)
        ? { ...old, config: apply(merged(old, state.config)) }
        : { config: apply(state.config), from: state.config, revision: state.revision });
    },
    discard: () => setEdit(null),
    // The server takes your own press only from the newest revision, and it changes nothing that is edited here: the
    // edit moves along with it.
    own: async (write: () => Promise<unknown>) => {
      const from = state?.revision;
      setPressed(from ?? null);
      try {
        await write();
        setEdit((old) => old && old.revision === from ? { ...old, revision: old.revision + 1 } : old);
      } finally {
        setPressed(null);
      }
    },
    save: async () => {
      if (!dirty || !config) return;
      // A message not touched here is left out: the server keeps it as it is at that moment, also when a setting its
      // default follows was saved just before.
      const messages = Object.fromEntries(Object.entries(edit.config.messages).filter(([id, setting]) => stable(setting) !== stable(edit.from.messages[id as keyof NotificationConfig["messages"]])));
      await save({ expectedRevision: edit.revision, config: { ...config, messages } });
      setEdit(null);
    },
  };
}

/** Each message, the general rules, and how WhatsApp and LINE are set up. */
export function MessagesSection({ state, edit, readOnly }: { state: NotificationState; edit: ReturnType<typeof useMessagesEdit>; readOnly: boolean }) {
  const config = edit.config ?? state.config;
  const ready = Object.fromEntries(state.apps.map((app) => [app.id, app.ready])) as Ready;
  const tells = Object.fromEntries(state.apps.map((app) => [app.id, app.tells])) as Ready;
  return (
    <>
      {edit.stale ? (
        <Alert variant="warning" data-testid="stale-notifications">
          <AlertDescription className="grid gap-2">
            <p>Someone else changed these settings. Your changes are not saved.</p>
            <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={edit.discard}>Discard mine and show theirs</Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <MessagesCard config={config} saved={state.config} ready={ready} tells={tells} readOnly={readOnly} off={!state.on} desk={state.desk} onChange={edit.change} />
      <GeneralRules config={config} ready={ready} tells={tells} readOnly={readOnly} onChange={edit.change} />
      {/* One card of closed rows; a row that needs something is open and first. */}
      <Card className="flex min-w-0 flex-col gap-px overflow-hidden bg-border p-0">
        <WhatsappCard state={state} />
        <LineCard state={state} />
      </Card>
    </>
  );
}

/** How many guests an edit touches, before it is saved. Only for what changes who gets what when. */
export function Touched({ saved, draft }: { saved: NotificationConfig; draft: NotificationConfig }) {
  // A time's id and when it was set say nothing about who gets what.
  const timing = (config: NotificationConfig) => stable([config.clock, config.gapHours, config.quiet,
    Object.entries(config.messages).filter(([id]) => MESSAGE_KINDS[id as MessageId].audience === "guest").map(([id, message]) => [id, message.on, message.times?.map(({ n, unit, at }) => [n, unit, at])]).sort()]);
  const moved = timing(saved) !== timing(draft);
  const before = useUpcoming(moved);
  const after = useUpcoming(moved, draft);
  if (!moved) return null;
  if (!before || !after) return <p className="text-muted-foreground">Counting the guests this changes…</p>;
  const guests = touched(before, after);
  return (
    <p className="font-medium" data-testid="touched">
      {guests ? `Changes what ${guests === 1 ? "1 guest gets" : `${guests} guests get`} in the next 7 days.` : "No guest's messages change in the next 7 days."}
    </p>
  );
}
