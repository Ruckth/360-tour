import type { App } from '../../../shared/notifications/types';
import type { AppAdapter } from './adapter';
import { email } from './email';

export const ADAPTERS: Partial<Record<App, AppAdapter>> = { email };
