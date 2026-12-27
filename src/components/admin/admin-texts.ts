import type { AbstractIntlMessages } from "use-intl";

let texts: Promise<AbstractIntlMessages> | undefined;

/**
 * The admin's words (English): a file of its own beside the code, fetched once. Only staff pages import
 * this, so no guest page downloads them.
 */
export function loadAdminTexts(): Promise<AbstractIntlMessages> {
  return texts ??= import("../../../messages/commerce/en.json").then((module) => module.default, (error: unknown) => {
    texts = undefined;
    throw error;
  });
}
