import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { ChatComposer, emptyContactForm } from "@/components/chat/ChatComposer";
import en from "../../messages/en.json";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * The guest chat's composer on its own, as the chat page docks it, for the layout suite. Its Share
 * contact details form puts the contact-app picker and the handle in one field. Query parameters:
 *   theme=dark   dark app theme
 * With ?layout the email field holds a long address.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const noop = () => {};

function Composer() {
  const [contactForm, setContactForm] = useState({ ...emptyContactForm, email: layoutMode ? LONG.email : "" });
  const [input, setInput] = useState("");
  const chatFooterRef = useRef<HTMLDivElement>(null);
  const contactFormRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  return (
    <ChatComposer
      mode="page"
      hydrated
      overlayComposerDocked={false}
      pageComposerDocked={false}
      hideContactDetails={false}
      hideMainComposer={false}
      chatFooterRef={chatFooterRef}
      contactFormRef={contactFormRef}
      inputRef={inputRef}
      contactForm={contactForm}
      setContactForm={setContactForm}
      contactStatus="idle"
      saveContact={(event) => event.preventDefault()}
      input={input}
      setInput={setInput}
      sendMessage={noop}
      sendError={null}
      contactEmail="stay@auraliscove.co"
      chatInputDisabled={false}
      focusFooterInput={noop}
      clearFooterFocusAfterBlur={noop}
      onComposerPointerDown={noop}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
    <main className="flex min-h-dvh flex-col justify-end bg-background text-foreground">
      <div className="mx-auto w-full max-w-3xl">
        <Composer />
      </div>
    </main>
  </IntlProvider>,
);
