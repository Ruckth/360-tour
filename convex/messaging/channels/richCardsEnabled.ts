import type { SocialChannel } from './adapter';

export function richCardsEnabled(channel: SocialChannel): boolean {
  return (process.env.MESSAGING_RICH_CARDS ?? '').split(',').map(value => value.trim()).includes(channel);
}
