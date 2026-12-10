// One backend flag predicate shared by access builders and durable helpers, without a runtime cycle.

import { flags } from './env';

export const maintenancePaused = () => flags.maintenancePaused();
