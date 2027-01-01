import { api } from "convex/_generated/api";
import { MESSAGE_LANGUAGE_NAMES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { LINE_CARD_GREEN } from "convex/shared/notifications/lineCard";
import type { Plan } from "convex/shared/notifications/rules";
import type { App, MessageId, MessageSetting, NotificationConfig } from "convex/shared/notifications/types";
import { useAction, useQuery } from "convex/react";
import { useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { AppMark } from "./AppOrder";
import { APP_NAMES, LANGUAGES, resultWords, usedApps, whenWords, type Ready } from "./words";

/** Every message but the staff ones can be read and tried. */
type Testable = Exclude<MessageId, "newb" | "help" | "transfer" | "approval" | "smoved" | "tomorrow" | "monthend" | "paysent">;

/** The apps this message goes out on, in that order; while none can send yet, those it is meant for. */
function previewApps(plan: Plan<App>, allowed: NotificationConfig["allowed"], ready: Ready): App[] {
  const { every, turn } = usedApps(plan, allowed, ready), used = [...every, ...turn], meant = plan.order.filter((app) => plan.use[app] !== "never");
  return used.length ? used : meant.length ? meant : plan.order;
}

/** The picture card as LINE draws it. */
function LineBubble({ card }: { card: { photo: string; title: string; facts: { text: string; large?: true }[]; buttons: string[] } }) {
  return (
    <div data-testid="line-card" className="grid gap-2.5 overflow-hidden rounded-2xl rounded-tl-sm bg-card pb-3 shadow-xs">
      {/* eslint-disable-next-line react-app/no-raw-img */}
      <img src={card.photo} alt="" className="aspect-[20/13] w-full bg-muted object-cover" />
      <p className="px-3 font-semibold">{card.title}</p>
      {card.facts.map(({ text, large }, index) => <p key={index} className={large ? "px-3 text-lg font-semibold" : "px-3 text-muted-foreground"}>{text}</p>)}
      {card.buttons.map((label, index) => (
        <p key={index} className="mx-3 rounded-md px-3 py-2 text-center font-medium" style={index === 0 ? { background: LINE_CARD_GREEN, color: "white" } : { color: LINE_CARD_GREEN }}>{label}</p>
      ))}
    </div>
  );
}

/** What the guest reads on each app, in the words and the form the server sends, with the day and time it comes. Nothing in it opens. */
export function MessagePreview({
  id,
  setting,
  plan,
  config,
  ready,
  tells,
  desk,
}: {
  id: MessageId;
  setting: MessageSetting;
  plan: Plan<App>;
  config: NotificationConfig;
  ready: Ready;
  tells: Ready;
  desk: boolean;
}) {
  const [locale, setLocale] = useState<MessageLanguage>("en");
  const shown = config.language === "en" ? "en" : locale;
  const content = useQuery(api.notifications.admin.preview, { message: id as Testable, locale: shown });
  const apps = previewApps(plan, config.allowed, ready);
  const [picked, setPicked] = useState<App | null>(null);
  const app = picked && apps.includes(picked) ? picked : apps[0];

  return (
    <div className="grid min-w-0 content-start gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">What the guest reads</h4>
        {config.language === "en" ? (
          <span className="text-sm text-muted-foreground">Always in English</span>
        ) : (
          <Select value={locale} onValueChange={(next) => setLocale(next as MessageLanguage)}>
            <SelectTrigger aria-label="Preview language" className="min-h-11 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              {LANGUAGES.map(([value, name]) => (
                <SelectItem key={value} value={value} className="pointer-coarse:min-h-11">{name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {apps.length > 1 ? (
        <SegmentedTabs id={`preview-${id}`} variant="pill" label={`${MESSAGE_NAMES[id]} on`} value={app} onValueChange={(next) => setPicked(next as App)} tabs={apps.map((item) => ({ value: item, label: APP_NAMES[item] }))} />
      ) : null}

      <div {...apps.length > 1 ? tabPanelProps(`preview-${id}`, app) : {}} className="grid min-w-0 gap-2">
        <div
          data-testid="message-preview"
          lang={shown === "zh-CN" ? "zh-Hans" : shown}
          className="grid w-full max-w-sm min-w-0 gap-2.5 rounded-[1.5rem] border border-border bg-muted/35 p-3 text-sm [overflow-wrap:anywhere]"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 border-b border-border/70 pb-2 text-xs text-muted-foreground">
            <span lang="en" className="flex items-center gap-1.5 font-medium text-foreground">
              <AppMark app={app} />
              {APP_NAMES[app]}
            </span>
            <span lang="en" data-testid="preview-when" className="tabular-nums">{whenWords(id, setting)}</span>
          </div>

          {content === undefined ? (
            <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Spinner label="Loading" />Loading the message…
            </p>
          ) : content === null ? (
            <p className="py-2 text-sm text-muted-foreground">Add a villa and a service first to see this message.</p>
          ) : app === "whatsapp" ? (
            content.whatsapp ? (
              <div className="grid gap-2 rounded-2xl rounded-tl-sm bg-card p-3 shadow-xs">
                <p className="whitespace-pre-line">{content.whatsapp.body}</p>
                <p className="text-xs text-muted-foreground">{content.whatsapp.footer}</p>
                {content.whatsapp.button ? (
                  <p className="mt-0.5 border-t border-border/70 pt-2 text-center font-medium text-foreground">
                    {content.whatsapp.button}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="py-2 text-sm text-muted-foreground">
                This message has no WhatsApp text in {MESSAGE_LANGUAGE_NAMES[shown]}. The next app is used instead.
              </p>
            )
          ) : app === "line" ? (
            content.lineCard ? <LineBubble card={content.lineCard} /> : <p className="rounded-2xl rounded-tl-sm bg-card p-3 whitespace-pre-line shadow-xs">{content.line}</p>
          ) : (
            <div className="grid gap-2 rounded-xl bg-card p-3 shadow-xs">
              <p className="font-semibold">{content.subject}</p>
              {content.blocks.map((block, index) =>
                block.type === "text" ? (
                  <p key={index} className={block.muted ? "text-xs text-muted-foreground" : undefined}>{block.text}</p>
                ) : block.type === "button" ? (
                  <p key={index} className="justify-self-start rounded-md bg-muted px-3 py-1.5 font-medium">{block.label}</p>
                ) : (
                  <dl key={index} className="grid gap-1">
                    {[...block.rows, ...(block.total ? [block.total] : [])].map(([name, value], row) => (
                      <div key={row} className="flex flex-wrap justify-between gap-x-3">
                        <dt className="text-muted-foreground">{name}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                ),
              )}
            </div>
          )}
        </div>

        <p role="status" className="text-sm text-muted-foreground" data-testid="result-line">
          {setting.on ? resultWords(plan, config, ready, tells) : "This message is off, so it does not go out."}
        </p>
      </div>

      {desk ? <SendTest message={id as Testable} locale={shown} /> : <p className="text-sm text-muted-foreground">You can&apos;t see bookings here.</p>}
    </div>
  );
}

function SendTest({ message, locale }: { message: Testable; locale: MessageLanguage }) {
  const send = useAction(api.notifications.admin.sendTest);
  const { email } = useStaffAccess();
  const [state, setState] = useState<{ busy: boolean; said: string; failed: boolean }>({ busy: false, said: "", failed: false });
  async function test() {
    setState({ busy: true, said: "", failed: false });
    try {
      const result = await send({ message, locale });
      setState({
        busy: false,
        failed: !result.ok,
        said: result.ok
          ? `Sent to ${email}.`
          : result.code === "not_set_up"
            ? "Email is not set up yet, so nothing was sent."
            : "The test was not sent. Try again in a minute.",
      });
    } catch (error) {
      setState({ busy: false, failed: true, said: errorText(error, "The test was not sent. Try again in a minute.") });
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="ghost" className="min-h-11" disabled={state.busy} onClick={() => void test()}>
        {state.busy ? <Spinner label="Sending" /> : null}Send me a test email
      </Button>
      <p role={state.failed ? "alert" : "status"} className={`text-sm break-words ${state.failed ? "text-destructive" : "text-muted-foreground"}`}>{state.said}</p>
    </div>
  );
}
