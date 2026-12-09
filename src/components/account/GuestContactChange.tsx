import { useState } from "react";
import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { Button } from "@/components/ui/button";
import { useClerk } from "@clerk/tanstack-react-start";
import { useTranslations } from "use-intl";

export function GuestContactChange({ recovery = false }: { recovery?: boolean }) {
  const t = useTranslations("AccountContacts");
  const clerk = useClerk();
  const pending = useQuery(api.pos.guestContacts.pending, {});
  const start = useMutation(api.pos.guestContacts.start);
  const confirm = useMutation(api.pos.guestContacts.confirm);
  const cancel = useMutation(api.pos.guestContacts.cancel);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await action(); }
    catch { setMessage(t("failed")); }
    finally { setBusy(false); }
  }

  if (pending === undefined || (recovery && !pending)) return null;
  return <div className="grid gap-2">
    {pending ? <>
      <p className="break-words text-sm">{pending.target ? t("review", { target: pending.target }) : t("verify")}</p>
      <div className="flex flex-wrap gap-2">
        {pending.target ? <Button disabled={busy} onClick={() => void run(async () => {
          await confirm({ expectedChangeId: pending.id, expectedTarget: pending.target! });
          setMessage(t("saved"));
        })}>{t("apply")}</Button> : <Button disabled={busy} variant="outline" onClick={() => clerk.openUserProfile()}>{t("manage")}</Button>}
        <Button disabled={busy} variant="outline" onClick={() => void run(async () => { await cancel({ expectedChangeId: pending.id }); })}>{t("cancel")}</Button>
      </div>
    </> : <div className="flex flex-wrap gap-2">
      {(["email", "phone"] as const).map(kind => <Button key={kind} variant="outline" disabled={busy} onClick={() => void run(async () => {
        await start({ kind });
        clerk.openUserProfile();
      })}>{t(kind)}</Button>)}
    </div>}
    {message ? <p role="status" className="text-sm">{message}</p> : null}
  </div>;
}
