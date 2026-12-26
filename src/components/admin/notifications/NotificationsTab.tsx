import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { useCallback, useEffect, useState } from "react";
import { SettingsForm } from "@/components/admin/AdminSettingsForm";
import { Panel, PanelSpinner } from "@/components/admin/AdminSettingsPanel";
import type { SettingsRecord } from "@/components/admin/admin-settings-sections";
import { Messages } from "./Messages";

/** Settings › Notifications: the guest messages, then the sender and addresses of every email. */
export function NotificationsTab({ settings, readOnly, onDirtyChange }: { settings: SettingsRecord; readOnly: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const state = useQuery(api.notifications.settings.get, {});
  const [messagesDirty, setMessagesDirty] = useState(false);
  const [emailDirty, setEmailDirty] = useState(false);
  const messages = useCallback((dirty: boolean) => setMessagesDirty(dirty), []);
  const email = useCallback((dirty: boolean) => setEmailDirty(dirty), []);
  useEffect(() => { onDirtyChange(messagesDirty || emailDirty); return () => onDirtyChange(false); }, [messagesDirty, emailDirty, onDirtyChange]);
  return (
    <>
      <Panel title="Notifications" description="What guests are sent, when, and on which app." grouped>
        {state === undefined ? <PanelSpinner label="Loading guest messages" /> : <Messages state={state} settings={settings} onDirtyChange={messages} />}
      </Panel>
      <SettingsForm section="email" settings={settings} readOnly={readOnly} onDirtyChange={email} todaysEmails={state !== undefined && !state.on} />
    </>
  );
}
