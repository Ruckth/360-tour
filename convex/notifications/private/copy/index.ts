import type { MessageLanguage } from '../../../shared/guestProfileOptions';
import { de } from './de';
import { en } from './en';
import { es } from './es';
import { fr } from './fr';
import { hi } from './hi';
import { it } from './it';
import { ja } from './ja';
import { ko } from './ko';
import { ru } from './ru';
import { th } from './th';
import type { StayCopy } from './types';
import { zhCN } from './zhCN';

export const STAY_COPY: Record<MessageLanguage, StayCopy> = { en, th, 'zh-CN': zhCN, ja, ko, ru, de, fr, es, it, hi };
