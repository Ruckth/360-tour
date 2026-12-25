import { MESSAGE_LANGUAGES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import { useEffect, useState } from "react";
import en from "../../../../../messages/visit/en.json";
import { loadPart } from "../load/load-part";

/**
 * What a customer reads on a form, in all 11 languages (messages/visit; Thai is a draft). Staff read
 * English. A built-in name, question or choice is translated while it still says what it said when it
 * was built in; a text written in Settings is shown as written.
 */
export type FormCopy = typeof en;
/** What is on screen until another language has loaded. */
export const FORM_ENGLISH: FormCopy = en;

const LOADERS: Record<Exclude<MessageLanguage, "en">, () => Promise<{ default: FormCopy }>> = {
  th: () => import("../../../../../messages/visit/th.json"),
  "zh-CN": () => import("../../../../../messages/visit/zh-CN.json"),
  ja: () => import("../../../../../messages/visit/ja.json"),
  ko: () => import("../../../../../messages/visit/ko.json"),
  ru: () => import("../../../../../messages/visit/ru.json"),
  de: () => import("../../../../../messages/visit/de.json"),
  fr: () => import("../../../../../messages/visit/fr.json"),
  es: () => import("../../../../../messages/visit/es.json"),
  it: () => import("../../../../../messages/visit/it.json"),
  hi: () => import("../../../../../messages/visit/hi.json"),
};

export const FORM_LANGUAGES = MESSAGE_LANGUAGES;

const KEY_OF = new Map(Object.entries(en.text).map(([key, value]) => [value, key as keyof FormCopy["text"]]));

export function translateFormText(copy: FormCopy, source: string): string {
  const key = KEY_OF.get(source);
  return key ? copy.text[key] : source;
}

/** English until the chosen language has loaded. `failed`: it couldn't be loaded, so English stays. */
export function useFormCopy(language: MessageLanguage): FormCopy {
  const [loaded, setLoaded] = useState<{ language: MessageLanguage; copy: FormCopy } | null>(null);
  useEffect(() => {
    if (language === "en") return;
    let live = true;
    void loadPart(LOADERS[language]).then(module => { if (live) setLoaded({ language, copy: module.default }); }, () => {});
    return () => { live = false; };
  }, [language]);
  return loaded?.language === language ? loaded.copy : en;
}
