import * as SelectPrimitive from "@radix-ui/react-select";
import { Send } from "lucide-react";
import { WhatsappUpdatesChoice } from "@/components/booking/WhatsappUpdatesChoice";
import { useTranslations } from "use-intl";
import {
  useId,
  type CSSProperties,
  type Dispatch,
  type FormEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { Button } from "@/components/ui/button";
import { ChatInput } from "@/components/ui/chat/chat-input";
import { Input, InputGroup } from "@/components/ui/input";
import { Select, SelectContent, SelectItem } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { MAX_CHAT_MESSAGE_LENGTH } from "convex/shared/chatWriteGuard";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { ServiceAttendanceAccount } from "./useChatSession";

type ContactApp = "whatsapp" | "line";
/** Each app keeps its own draft handle; only the selected app's handle is ever submitted. */
export type ContactForm = {
  email: string;
  allowEmailFollowUp: boolean;
  preferredApp: ContactApp;
  handles: Record<ContactApp, string>;
};
export const emptyContactForm: ContactForm = { email: "", allowEmailFollowUp: false, preferredApp: "whatsapp", handles: { whatsapp: "", line: "" } };
export const selectedContactHandle = (form: ContactForm) => form.handles[form.preferredApp];
const contactApps: ContactApp[] = ["whatsapp", "line"];

function ContactAppIcon({ app }: { app: ContactApp }) {
  return (
    <ContactAppBrandIcon
      app={app}
      className="h-5 w-5"
      data-testid={`contact-app-icon-${app}`}
    />
  );
}

export function ChatComposer({
  mode,
  hydrated,
  overlayComposerDocked,
  pageComposerDocked,
  chatFooterStyle,
  hideContactDetails,
  hideMainComposer,
  chatFooterRef,
  contactFormRef,
  inputRef,
  contactForm,
  setContactForm,
  contactStatus,
  saveContact,
  input,
  setInput,
  sendMessage,
  sendError,
  showServiceAttendance,
  serviceForMe,
  whatsappUpdates,
  setServiceForMe,
  contactEmail,
  chatInputDisabled,
  focusFooterInput,
  clearFooterFocusAfterBlur,
  onComposerPointerDown,
}: {
  mode: "overlay" | "page";
  hydrated: boolean;
  overlayComposerDocked: boolean;
  pageComposerDocked: boolean;
  chatFooterStyle?: CSSProperties;
  hideContactDetails: boolean;
  hideMainComposer: boolean;
  chatFooterRef: RefObject<HTMLDivElement | null>;
  contactFormRef: RefObject<HTMLFormElement | null>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  contactForm: ContactForm;
  setContactForm: Dispatch<SetStateAction<ContactForm>>;
  contactStatus: "idle" | "saving" | "saved" | "error";
  saveContact: (event: FormEvent<HTMLFormElement>) => void;
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  sendMessage: (message: string) => void;
  sendError: string | null;
  showServiceAttendance?: boolean;
  serviceForMe?: ServiceAttendanceAccount;
  /** The WhatsApp tick, while services wait for the guest's yes. */
  whatsappUpdates?: { checked: boolean; onChange: (checked: boolean) => void };
  setServiceForMe?: (account: ServiceAttendanceAccount | undefined) => void;
  contactEmail: string;
  chatInputDisabled: boolean;
  focusFooterInput: (scope: "composer" | "contact") => void;
  clearFooterFocusAfterBlur: () => void;
  onComposerPointerDown: () => void;
}) {
  const t = useTranslations("Chat");
  const sendErrorId = useId();
  const countId = useId();
  // Nothing is cut from what a guest types or pastes: past the limit it says by how much and holds Send.
  const length = input.trim().length;
  const over = Math.max(0, length - MAX_CHAT_MESSAGE_LENGTH);
  // Quiet until the limit is close.
  const count = over ? t("messageTooLong", { over }) : length >= MAX_CHAT_MESSAGE_LENGTH * 0.9 ? `${length}/${MAX_CHAT_MESSAGE_LENGTH}` : null;
  const send = () => {
    if (!over) sendMessage(input);
  };
  return (
    <div
      data-testid="chat-footer"
      ref={chatFooterRef}
      className={cn(
        "shrink-0 space-y-3 border-t border-border bg-card/95 px-4 py-3 backdrop-blur md:px-3 md:py-3",
        mode === "page" && "pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]",
        mode === "overlay" &&
          overlayComposerDocked &&
          "shadow-[0_-18px_40px_rgba(0,0,0,0.22)] md:shadow-none",
        pageComposerDocked &&
          "inset-x-0 mx-auto w-full max-w-3xl shadow-[0_-18px_40px_rgba(0,0,0,0.22)]",
      )}
      style={chatFooterStyle}
    >
      {hydrated ? (
        <details
          className={cn(
            "rounded-xl border border-border bg-background/70 px-3 py-2 text-sm",
            hideContactDetails && "hidden md:block",
          )}
        >
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-[0.16em] text-slate-700 dark:text-slate-300">
            {t("shareContact")}
          </summary>
          <form
            ref={contactFormRef}
            className="mt-3 grid gap-2"
            onFocusCapture={() => focusFooterInput("contact")}
            onBlurCapture={clearFooterFocusAfterBlur}
            onSubmit={saveContact}
          >
            <div className="grid gap-2 md:grid-cols-2">
              <Input
                value={contactForm.email}
                onChange={(event) =>
                  setContactForm((current) => ({
                    ...current,
                    email: event.target.value,
                    allowEmailFollowUp: false,
                  }))
                }
                className="h-9 rounded-lg text-base md:text-sm"
                placeholder={t("email")}
                type="email"
                autoComplete="email"
                aria-label={t("email")}
              />
              <InputGroup data-testid="contact-app-field" size="sm">
                <Select
                  value={contactForm.preferredApp}
                  onValueChange={(value) =>
                    setContactForm((current) => ({
                      ...current,
                      preferredApp: value as ContactApp,
                    }))
                  }
                >
                  <SelectPrimitive.Trigger
                    aria-label={t("preferredApp")}
                    className="inline-flex w-12 shrink-0 items-center justify-center border-0 bg-transparent p-0 text-foreground transition focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
                  >
                    <ContactAppIcon app={contactForm.preferredApp} />
                  </SelectPrimitive.Trigger>
                  <SelectContent>
                    {contactApps.map((app) => (
                      <SelectItem key={app} value={app}>
                        <span
                          data-testid={`contact-app-option-${app}`}
                          className="inline-flex min-w-0 items-center gap-2"
                        >
                          <ContactAppIcon app={app} />
                          <span className="truncate">{t(app)}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="h-5 w-px shrink-0 self-center bg-border" />
                <Input
                  {...(contactForm.preferredApp === "whatsapp" ? { type: "tel", autoComplete: "tel" } : {})}
                  value={selectedContactHandle(contactForm)}
                  onChange={(event) => {
                    const handle = event.target.value;
                    setContactForm((current) => ({
                      ...current,
                      handles: { ...current.handles, [current.preferredApp]: handle },
                    }));
                  }}
                  placeholder={
                    contactForm.preferredApp === "whatsapp"
                      ? t("whatsappPlaceholder")
                      : t("linePlaceholder")
                  }
                  aria-label={t("contactHandle")}
                />
              </InputGroup>
            </div>
            {contactForm.email.trim() && (
              <label className="flex items-start gap-2 py-1 text-xs">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={contactForm.allowEmailFollowUp}
                  onChange={event => setContactForm(current => ({ ...current, allowEmailFollowUp: event.target.checked }))} />
                {t("allowEmailFollowUp")}
              </label>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-700 dark:text-slate-300">
                {contactStatus === "saved"
                  ? t("saved")
                  : contactStatus === "error"
                    ? t("error")
                    : t("optional")}
              </span>
              <Button
                type="submit"
                size="sm"
                disabled={contactStatus === "saving"}
                className="h-8 rounded-lg px-3 text-xs"
              >
                {contactStatus === "saving" ? t("saving") : t("save")}
              </Button>
            </div>
          </form>
        </details>
      ) : null}
      {whatsappUpdates ? (
        <WhatsappUpdatesChoice label={(resort) => t("whatsappUpdates", { resort })} {...whatsappUpdates} disabled={chatInputDisabled} />
      ) : null}
      {showServiceAttendance && setServiceForMe ? (
        <ServiceAttendance selected={serviceForMe} onChange={setServiceForMe} disabled={chatInputDisabled} />
      ) : null}
      <form
        className={cn(
          "flex items-end gap-2",
          hideMainComposer && "hidden md:flex",
        )}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <ChatInput
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
          onPointerDown={() => {
            onComposerPointerDown();
          }}
          onFocus={() => {
            focusFooterInput("composer");
          }}
          onBlur={clearFooterFocusAfterBlur}
          placeholder={t("askPlaceholder")}
          enterKeyHint="send"
          aria-label={t("askPlaceholder")}
          aria-describedby={[sendError ? sendErrorId : "", count ? countId : ""].filter(Boolean).join(" ") || undefined}
          aria-invalid={over > 0 || undefined}
          disabled={chatInputDisabled}
        />
        <Button
          type="submit"
          size="icon"
          disabled={chatInputDisabled || over > 0}
          aria-label={t("send")}
          className="h-12 w-12 shrink-0 rounded-2xl md:h-10 md:w-10 md:rounded-lg"
        >
          <Send className="h-4 w-4" />
        </Button>
      </form>
      {count && !hideMainComposer ? <p id={countId} role={over ? "status" : undefined} className={cn("text-right text-xs", over ? "text-destructive" : "text-muted-foreground")}>{count}</p> : null}
      {sendError ? <div id={sendErrorId} role="alert" className="text-sm text-destructive">
        <p>{sendError}</p>
        <a href={`mailto:${contactEmail.trim()}?body=${encodeURIComponent(input)}`} className="underline underline-offset-2">{t("email")}</a>
      </div> : null}
    </div>
  );
}

function ServiceAttendance({
  selected,
  onChange,
  disabled,
}: {
  selected?: ServiceAttendanceAccount;
  onChange: (account: ServiceAttendanceAccount | undefined) => void;
  disabled: boolean;
}) {
  const { isAuthenticated } = useConvexAuth();
  const account = useQuery(api.pos.guestAccount.account, isAuthenticated ? {} : "skip");
  const t = useTranslations("Chat");
  if (account?.status !== "linked") return null;
  const { email, linkedAt } = account;
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
      <input
        type="checkbox"
        checked={selected?.linkedAt === linkedAt && selected.email === email}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked ? { email, linkedAt } : undefined)}
      />
      {t("serviceForMe")}
    </label>
  );
}
