import type { App } from '../../../shared/notifications/types';
import type { AppAdapter } from './adapter';
import { email } from './email';
import { line } from './line';
import { whatsapp } from './whatsapp';

export const ADAPTERS: Partial<Record<App, AppAdapter>> = { whatsapp, email, line };
