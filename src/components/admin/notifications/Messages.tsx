import { api } from "convex/_generated/api";
import { configProblem, type NotificationConfig } from "convex/shared/notifications/types";
import { useMutation } from "convex/react";
import { useEffect, useState, type FormEvent } from "react";
import type { SettingsRecord } from "@/components/admin/admin-settings-sections";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Toast } from "@/components/ui/toast";
import { errorText } from "@/shared/format/errors";
import { GeneralRules } from "./GeneralRules";
import { MessagesCard, type Change } from "./MessagesCard";
import { StateCard, type NotificationState } from "./StateCard";
import { touched, useUpcoming } from "./useUpcoming";
import { count, hasSameTimes, savable, type Ready } from "./words";

const stable = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);

/** The messages part of Settings › Notifications: Start and Pause, each message, and the general rules. */
export function Messages({ state, settings, onDirtyChange }: { state: NotificationState; settings: SettingsRecord; onDirtyChange: (dirty: boolean) => void }) {
  const readOnly = !useStaffAccess().capabilities.manageTeam;
  const save = useMutation(api.notifications.settings.save);
  // Only an edit is kept here. `base`: what it started from, to notice a change made elsewhere.
  const [edit, setEdit] = useState<{ config: NotificationConfig; base: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(0);
  const current = stable(state.config);
  const dirty = edit !== null && stable(edit.config) !== edit.base;
  const stale = dirty && edit.base !== current;
  const config = dirty ? edit.config : state.config;
  const ready = Object.fromEntries(state.apps.map((app) => [app.id, app.ready])) as Ready;

  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);

  const change = (apply: Change) => {
    setError("");
    setEdit((old) => {
      const from = old && stable(old.config) !== old.base ? old : { config: state.config, base: current };
      return { config: apply(from.config), base: from.base };
    });
  };
  const discard = () => { setEdit(null); setError(""); };

  const output = savable(config, settings.bookingRules);
  const problem = !dirty ? null
    : Object.values(config.messages).some((message) => hasSameTimes(message.times)) ? "Two times are the same. Change or remove one."
    : configProblem(output);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || readOnly || stale || problem) return;
    setSaving(true);
    setError("");
    try {
      await save({ expectedRevision: state.revision, config: output });
      setEdit(null);
      setSaved((n) => n + 1);
    } catch (err) {
      setError(errorText(err, "Could not save. Try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <StateCard state={state} readOnly={readOnly} unsaved={dirty} />
      <form onSubmit={submit} noValidate aria-label="Guest messages" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        {stale ? (
          <Alert variant="warning" data-testid="stale-notifications">
            <AlertDescription className="grid gap-2">
              <p>Someone else changed these settings. Your changes are not saved.</p>
              <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={discard}>Discard mine and show theirs</Button>
            </AlertDescription>
          </Alert>
        ) : null}
        <MessagesCard config={config} ready={ready} readOnly={readOnly} onChange={change} />
        <GeneralRules config={config} ready={ready} readOnly={readOnly} onChange={change} />
        {dirty && !readOnly ? (
          <StickyActionBar data-testid="notifications-save-bar">
            <div className="mr-auto min-w-0 text-sm">
              <p role={error || problem ? "alert" : "status"} className={error || problem ? "text-destructive" : "text-muted-foreground"}>{error || problem || "Unsaved changes"}</p>
              {!problem && !stale ? <Touched saved={state.config} draft={output} /> : null}
            </div>
            <Button type="button" variant="ghost" className="min-h-11" disabled={saving} onClick={discard}>Discard</Button>
            <Button type="submit" className="min-h-11" disabled={saving || stale || Boolean(problem)}>{saving ? <Spinner label="Saving" className="text-current" /> : null}Save messages</Button>
          </StickyActionBar>
        ) : null}
      </form>
      {saved ? <Toast current={{ id: saved, message: "Saved" }} /> : null}
    </div>
  );
}

/** How many guests an edit touches, before it is saved. Only for what changes who gets what when. */
function Touched({ saved, draft }: { saved: NotificationConfig; draft: ReturnType<typeof savable> }) {
  const whole = { ...draft, messages: { ...saved.messages, ...draft.messages } } as NotificationConfig;
  const timing = (config: NotificationConfig) => stable([config.clock, config.gapHours, config.quiet, Object.entries(config.messages).map(([id, message]) => [id, message.on, message.times])]);
  const moved = timing(saved) !== timing(whole);
  const before = useUpcoming(moved);
  const after = useUpcoming(moved, whole);
  if (!moved) return null;
  if (!before || !after) return <p className="text-muted-foreground">Counting the guests this changes…</p>;
  const guests = touched(before, after);
  return <p className="font-medium" data-testid="touched">{guests ? `Changes what ${count(guests, "guest")} get in the next 7 days.` : "No guest's messages change in the next 7 days."}</p>;
}
