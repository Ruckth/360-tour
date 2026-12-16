import { flags } from '../../../lib/env';
import { refuse } from '../../../shared/refuse';

/** Every pay write refuses while STAFF_PAY_ENABLED is off. */
export function requirePayOn() {
  if (!flags.staffPay()) refuse('STAFF_PAY_OFF', 'Staff pay is switched off.');
}
