import type { QueryCtx } from '../../_generated/server';
import { readGuestPayments } from '../../settings/model';

export async function readPromptPayAccount(ctx: QueryCtx) {
  const account = (await readGuestPayments(ctx)).transferAccount;
  return account?.promptPayId ? { promptPayId: account.promptPayId, accountName: account.accountName } : null;
}
