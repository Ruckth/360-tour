import type { MessageLanguage } from '../../../shared/guestProfileOptions';
import { de, deAppointments } from './de';
import { en, enAppointments } from './en';
import { es, esAppointments } from './es';
import { fr, frAppointments } from './fr';
import { hi, hiAppointments } from './hi';
import { it, itAppointments } from './it';
import { ja, jaAppointments } from './ja';
import { ko, koAppointments } from './ko';
import { ru, ruAppointments } from './ru';
import { th, thAppointments } from './th';
import type { AppointmentCopy, StayCopy } from './types';
import { zhCN, zhCNAppointments } from './zhCN';

export const STAY_COPY: Record<MessageLanguage, StayCopy> = { en, th, 'zh-CN': zhCN, ja, ko, ru, de, fr, es, it, hi };

export const APPOINTMENT_COPY: Record<MessageLanguage, AppointmentCopy> = {
	en: enAppointments, th: thAppointments, 'zh-CN': zhCNAppointments, ja: jaAppointments, ko: koAppointments, ru: ruAppointments,
	de: deAppointments, fr: frAppointments, es: esAppointments, it: itAppointments, hi: hiAppointments,
};
