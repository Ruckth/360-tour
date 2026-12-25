import type { Infer, Validator } from 'convex/values';
import { refuse } from './refuse';

/**
 * The body of an endpoint whose arguments and answer are fixed but whose part isn't built yet. Give it
 * the endpoint's `returns:` validator: a client's type follows the handler, so without it callers would
 * see `never`.
 */
export function notBuilt<T extends Validator<unknown, 'required', string>>(returns: T): Infer<T> {
  void returns;
  return refuse('not_built', 'This part of the customer page isn\'t built yet.');
}
