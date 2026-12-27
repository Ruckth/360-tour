import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { useCallback, useState } from "react";
import { SettingsForm } from "@/components/admin/AdminSettingsForm";
import { PanelSpinner } from "@/components/admin/AdminSettingsPanel";
import type { SettingsRecord } from "@/components/admin/admin-settings-sections";
import { useStaffAccess } from "@/components/admin/staff-access";
import { MessagesSection, Touched, useMessagesEdit } from "./Messages";
import { StateCard } from "./StateCard";

/** Settings › Notifications: the guest messages, then the sender and addresses of every email, with one Save for all. */
export function NotificationsTab({ settings, readOnly, onDirtyChange }: { settings: SettingsRecord; readOnly: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const state = useQuery(api.notifications.settings.get, {});
  const messages = useMessagesEdit(state);
  const mayChange = useStaffAccess().capabilities.manageTeam;
  const [unsaved, setUnsaved] = useState(false);
  const dirtyChange = useCallback((dirty: boolean) => { setUnsaved(dirty); onDirtyChange(dirty); }, [onDirtyChange]);
  return (
    <SettingsForm
      section="email" settings={settings} readOnly={readOnly} onDirtyChange={dirtyChange} todaysEmails={state !== undefined && !state.on}
      also={{
        dirty: messages.dirty,
        blocked: messages.stale || Boolean(messages.problem),
        problem: messages.problem,
        note: state && messages.config && messages.dirty && !messages.problem && !messages.stale ? <Touched saved={state.config} draft={messages.config} /> : null,
        save: messages.save,
        discard: messages.discard,
        before: state ? <StateCard state={state} unsaved={unsaved} own={messages.own} /> : <PanelSpinner label="Loading guest messages" />,
        after: state ? <MessagesSection state={state} edit={messages} readOnly={!mayChange} /> : null,
      }}
    />
  );
}
