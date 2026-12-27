import { api } from "convex/_generated/api";
import { MESSAGE_LANGUAGE_NAMES } from "convex/shared/guestProfileOptions";
import { useAction } from "convex/react";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Spinner } from "@/components/ui/spinner";
import { readRefusalMessage } from "@/shared/format/errors";
import { languageWords, needsLook, testWords, textGroups, textTitle, whyWords, type TextGroup, type WhatsappText } from "./whatsappWords";

/** Every text guests can get on WhatsApp, with where each language stands. One opens at a time, to read it and to try it. */
export function WhatsappTexts({ texts }: { texts: readonly WhatsappText[] }) {
  const [open, setOpen] = useState<WhatsappText["id"] | null>(null);
  // Kept while the page is open, so it is typed once for several texts. It is saved nowhere.
  const [phone, setPhone] = useState("");
  return (
    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
      {textGroups(texts).map((group) => {
        const shown = open === group.id;
        return (
          <li key={group.id} className="border-b border-border last:border-b-0">
            <button type="button" aria-expanded={shown} aria-controls={`whatsapp-${group.id}`} onClick={() => setOpen(shown ? null : group.id)}
              className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronRight aria-hidden className={`size-4 shrink-0 text-muted-foreground motion-reduce:transition-none ${shown ? "rotate-90" : ""}`} />
              <span className="grid min-w-0 flex-1 gap-0.5 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] sm:items-center sm:gap-4">
                <span className="break-words font-medium">{textTitle(group.id)}</span>
                <span className="flex flex-wrap gap-x-3 text-[13px] text-muted-foreground sm:justify-end">
                  {languageWords(group.texts).map(({ state, words }) => <span key={state} className={needsLook(state) ? "text-destructive" : undefined}>{words}</span>)}
                </span>
              </span>
            </button>
            {shown ? <OneText group={group} phone={phone} onPhone={setPhone} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function OneText({ group, phone, onPhone }: { group: TextGroup; phone: string; onPhone: (phone: string) => void }) {
  const [language, setLanguage] = useState(() => (group.texts.find((text) => needsLook(text.state)) ?? group.texts[0]).language);
  const text = group.texts.find((item) => item.language === language) ?? group.texts[0];
  const why = whyWords(text), tabs = `whatsapp-${group.id}-language`;
  return (
    <div id={`whatsapp-${group.id}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 pb-5 pt-1 sm:pl-6">
      <SegmentedTabs id={tabs} variant="pill" label={`Language of ${textTitle(group.id)}`} value={language} onValueChange={setLanguage}
        tabs={group.texts.map((item) => ({ value: item.language, label: MESSAGE_LANGUAGE_NAMES[item.language] }))} />
      <div {...tabPanelProps(tabs, language)} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 text-sm">
        {why ? <p className="text-destructive">{why} The next app is used instead.</p> : null}
        <div lang={language} data-testid="whatsapp-text" className="grid max-w-xl gap-2 rounded-lg border border-border bg-muted/40 p-4 [overflow-wrap:anywhere]">
          <p className="whitespace-pre-line">{text.body}</p>
          <p className="text-[13px] text-muted-foreground">{text.footer}</p>
          {text.button ? <p className="justify-self-start rounded-md border border-border bg-card px-3 py-1.5 font-medium">{text.button}</p> : null}
        </div>
        {text.state === "approved" ? <TestToPhone key={text.name + language} text={text} phone={phone} onPhone={onPhone} /> : null}
      </div>
    </div>
  );
}

/** One approved text to a number the owner types. It costs what a guest's message costs, so it asks first. */
function TestToPhone({ text, phone, onPhone }: { text: WhatsappText; phone: string; onPhone: (phone: string) => void }) {
  const send = useAction(api.notifications.whatsapp.sendTest);
  const confirm = useConfirm();
  const [state, setState] = useState({ busy: false, said: "", failed: false });
  const id = `whatsapp-test-${text.name}`, to = phone.trim();
  async function test() {
    if (state.busy) return;
    if (!to) return setState({ busy: false, failed: true, said: "Type a phone number first." });
    setState({ busy: false, said: "", failed: false });
    const yes = await confirm({ title: `Send this text to ${to}?`, description: "With an invented guest's name and dates. Meta may charge for it. The number is not saved.", confirmLabel: "Send test", cancelLabel: "Not now" });
    if (!yes) return;
    setState({ busy: true, said: "", failed: false });
    try {
      const { code } = await send({ phone: to, text: text.name, language: text.language });
      setState({ busy: false, failed: code !== null, said: testWords(code) });
    } catch (error) {
      setState({ busy: false, failed: true, said: readRefusalMessage(error) ?? testWords("no_answer") });
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      <FieldLabel htmlFor={id} className="text-sm font-semibold">Try it on a phone</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        {/* Inside the page's settings form: Enter sends the test, it does not save the settings. */}
        <Input id={id} type="tel" autoComplete="off" placeholder="+66 81 000 0000" value={phone} className="min-h-11 w-full sm:w-60" aria-invalid={state.failed && !to ? true : undefined}
          onChange={(event) => onPhone(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void test(); } }} />
        <Button type="button" variant="outline" className="min-h-11" aria-disabled={state.busy} onClick={() => void test()}>
          {state.busy ? <Spinner label="Sending" /> : null}Send test
        </Button>
      </div>
      <p role={state.failed ? "alert" : "status"} className={state.failed ? "text-destructive" : "text-muted-foreground"}>{state.said}</p>
    </div>
  );
}
