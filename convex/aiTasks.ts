import { bookingsAiTasks } from './bookings/aiTasks';
import { commerceAiTasks } from './commerce/aiTasks';
import { conciergeAiTasks } from './concierge/aiTasks';
import { marketingAiTasks } from './marketing/aiTasks';
import { messagingAiTasks } from './messaging/aiTasks';
import { servicesAiTasks } from './services/aiTasks';

/** Every Ask AI job, from the module it belongs to, in the order the Tasks menu and the AI see them. */
export const AI_TASKS = [
  ...messagingAiTasks, ...marketingAiTasks, ...commerceAiTasks, ...conciergeAiTasks, ...bookingsAiTasks, ...servicesAiTasks,
];
