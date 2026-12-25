/** What staff are told about a doctor's rule the moment a customer is linked. `doctor`: without `care`, only that there is one. */
export const RULE_TEXT = {
  hold: "Ask the doctor before treatment.",
  gentle: "Gentle pressure only for this customer.",
  doctor: "This customer has a doctor’s rule. Tell the therapist to look at the visit page.",
} as const;
