import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useRef } from "react";

export type Terms = FunctionReturnType<typeof api.commerce.settings.getRules>["terms"];
type Switches = FunctionReturnType<typeof api.commerce.settings.getRules>["switches"];
export type SaleKind = keyof Switches;
export type SwitchState = NonNullable<Switches[SaleKind]>;

export const SALE_KINDS = ["products", "vouchers", "sessionPackages", "mixedPackages", "credit", "memberships"] as const satisfies readonly SaleKind[];
export const SWITCH_STATES = ["off", "managers", "everyone"] as const satisfies readonly SwitchState[];
export const switchRank = (state: SwitchState) => SWITCH_STATES.indexOf(state);

/**
 * What the page shows of the rules. Owners and managers read them; only the owner (canEdit) changes
 * the rules and switches, and the server refuses anyone else.
 */
export type RulesView = {
  revision: number;
  terms: Terms;
  switches: Switches;
  canEdit: boolean;
  /** Opens the page's History; null until the first change. */
  settingsId: FunctionReturnType<typeof api.commerce.settings.getRules>["settingsId"];
};

export function useCheckoutRules(enabled: boolean): RulesView | undefined {
  const rules = useQuery(api.commerce.settings.getRules, enabled ? {} : "skip");
  if (!rules) return undefined;
  return { revision: rules.revision, terms: rules.terms, switches: rules.switches, canEdit: rules.canEdit, settingsId: rules.settingsId };
}

/**
 * One request key per intent: a retry of the same edit (after a lost answer) sends the same key, so
 * the server applies it once; a different edit gets a new key.
 */
export function useIntentKey() {
  const current = useRef<{ signature: string; key: string } | null>(null);
  return {
    key(signature: string) {
      if (current.current?.signature !== signature) current.current = { signature, key: crypto.randomUUID() };
      return current.current.key;
    },
    reset() { current.current = null; },
  };
}
