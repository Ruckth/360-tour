import type { Infer } from 'convex/values';
import en from '../../../messages/visit/en.json';
import th from '../../../messages/visit/th.json';
import zhCN from '../../../messages/visit/zh-CN.json';
import ja from '../../../messages/visit/ja.json';
import ko from '../../../messages/visit/ko.json';
import ru from '../../../messages/visit/ru.json';
import de from '../../../messages/visit/de.json';
import fr from '../../../messages/visit/fr.json';
import es from '../../../messages/visit/es.json';
import it from '../../../messages/visit/it.json';
import hi from '../../../messages/visit/hi.json';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { FormQuestion } from '../../shared/visitActivities';
import type { formWording } from '../validators';

/**
 * What a signer read in another language, from the same files and by the same rule as the form on screen
 * (forms/form-copy): a built-in text is translated while it still says what it said when it was built in,
 * anything else is shown as written. Never taken from the browser. English is the form's own words.
 */
const COPIES: Record<Exclude<MessageLanguage, 'en'>, typeof en> = { th, 'zh-CN': zhCN, ja, ko, ru, de, fr, es, it, hi };
const KEY_OF = new Map(Object.entries(en.text).map(([key, value]) => [value, key as keyof typeof en.text]));

export function wordingShown(language: MessageLanguage, name: string, questions: readonly FormQuestion[]): Infer<typeof formWording> | undefined {
  if (language === 'en') return undefined;
  const copy = COPIES[language];
  const t = (source: string) => { const key = KEY_OF.get(source); return key ? copy.text[key] : source; };
  return {
    name: t(name),
    lines: questions.map(question => ({
      key: question.key,
      // The pad has its own heading; the question's label is not on screen.
      text: question.type === 'signature' ? copy.ui.signature : t(question.label),
      ...(question.type === 'yesNo' ? { choices: [{ value: 'no', text: copy.ui.no }, { value: 'yes', text: copy.ui.yes }] }
        : question.type === 'choice' ? { choices: (question.choices ?? []).map(value => ({ value, text: t(value) })) } : {}),
    })),
  };
}
