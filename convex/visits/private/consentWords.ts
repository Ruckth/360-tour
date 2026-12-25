import en from '../../../messages/health/en.json';
import th from '../../../messages/health/th.json';
import zhCN from '../../../messages/health/zh-CN.json';
import ja from '../../../messages/health/ja.json';
import ko from '../../../messages/health/ko.json';
import ru from '../../../messages/health/ru.json';
import de from '../../../messages/health/de.json';
import fr from '../../../messages/health/fr.json';
import es from '../../../messages/health/es.json';
import it from '../../../messages/health/it.json';
import hi from '../../../messages/health/hi.json';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import { consentWords } from '../../shared/healthConsent';

const COPIES: Record<MessageLanguage, typeof en> = { en, th, 'zh-CN': zhCN, ja, ko, ru, de, fr, es, it, hi };

/** The agreement as the customer read it: from the files the sheet shows it from, never from the browser. */
export const consentShown = (language: MessageLanguage) => consentWords(COPIES[language].HealthConsent);
