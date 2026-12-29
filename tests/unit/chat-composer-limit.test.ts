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

it("stops at the server's message limit and counts only when it is near (A04: 277)", () => {
  expect(composer("Hello")).toContain('maxLength="2000"');
  expect(composer("x".repeat(1799))).not.toMatch(/\d\/2000</);
  const near = composer("x".repeat(1800));
  expect(near).toContain("1800/2000");
  // Read out with the box.
  const id = near.match(/<textarea[^>]*aria-describedby="([^"]+)"/)?.[1];
  expect(near).toContain(`id="${id}"`);
});
