import { createElement, createRef, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { expect, it } from "vitest";
import messages from "../../messages/en.json";
import { ChatComposer, emptyContactForm } from "@/components/chat/ChatComposer";

const none = () => {};
const composer = (input: string) => renderToStaticMarkup(createElement(IntlProvider, { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>,
  createElement(ChatComposer, {
    mode: "page", hydrated: false, overlayComposerDocked: false, pageComposerDocked: false, hideContactDetails: false, hideMainComposer: false,
    chatFooterRef: createRef<HTMLDivElement>(), contactFormRef: createRef<HTMLFormElement>(), inputRef: createRef<HTMLTextAreaElement>(),
    contactForm: emptyContactForm, setContactForm: none, contactStatus: "idle", saveContact: none, input, setInput: none, sendMessage: none, sendError: null,
    contactEmail: "desk@example.com", chatInputDisabled: false, focusFooterInput: none, clearFooterFocusAfterBlur: none, onComposerPointerDown: none,
  })));

const sendButton = (html: string) => html.match(/<button[^>]*aria-label="Send"[^>]*>|<button[^>]*type="submit"[^>]*>/g)?.at(-1) ?? "";

it("counts only when the server's limit is near (A04: 277)", () => {
  expect(composer("x".repeat(1799))).not.toMatch(/\d\/2000</);
  const near = composer("x".repeat(1800));
  expect(near).toContain("1800/2000");
  // Read out with the box.
  const id = near.match(/<textarea[^>]*aria-describedby="([^"]+)"/)?.[1];
  expect(near).toContain(`id="${id}"`);
  expect(sendButton(near)).not.toContain("disabled=\"\"");
});

it("keeps every word of a long paste, says how much is over and holds Send (A04: review S4)", () => {
  // A maxLength would cut a paste without a word.
  expect(composer("Hello")).not.toContain("maxLength");
  const pasted = composer("x".repeat(2300));
  expect(pasted).toContain("x".repeat(2300));
  expect(pasted).toContain("Your message is 300 characters too long. Shorten it or send it in two parts.");
  const id = pasted.match(/<textarea[^>]*aria-describedby="([^"]+)"/)?.[1];
  expect(pasted).toContain(`id="${id}"`);
  expect(sendButton(pasted)).toContain("disabled=\"\"");
  // Spaces at the ends are not sent, so they don't count.
  expect(sendButton(composer(`  ${"x".repeat(2000)}  `))).not.toContain("disabled=\"\"");
});
