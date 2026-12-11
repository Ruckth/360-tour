import { detectReplyLocale, parseLineLocaleFromPostback } from './conciergeCopy';
import { cardBrowseLocale } from './replyCards';

export function eventReplyLocale({ locale, postbackData, messageText }: { locale?: string; postbackData?: string; messageText?: string }) {
  return locale ?? parseLineLocaleFromPostback(postbackData) ?? cardBrowseLocale(postbackData) ?? detectReplyLocale(messageText);
}
