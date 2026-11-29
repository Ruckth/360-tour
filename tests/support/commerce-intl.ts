import { createElement, type ComponentProps, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { IntlProvider } from "@/platform/intl";
import commerceEn from "../../messages/commerce/en.json";

/** Admin screens read the "Commerce" namespace the admin layout provides; render them inside it. */
export function commerceIntl(node: ReactNode) {
  const config = { locale: "en", timeZone: "Asia/Bangkok", messages: commerceEn } as Omit<ComponentProps<typeof IntlProvider>, "children">;
  return createElement(IntlProvider, config as ComponentProps<typeof IntlProvider>, node);
}

/** Makes every `root.render(node)` render inside the English commerce messages. */
export function withCommerceMessages(root: Root) {
  const render = root.render.bind(root);
  root.render = (node) => render(commerceIntl(node));
  return root;
}
