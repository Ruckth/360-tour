/** Staff-only evidence (B5) and AI draft (B6). Neither is ever sent to a guest automatically. */

export type FactEvidence = {
  factId: string;
  title: string;
  scope: 'property' | 'global';
  propertySlug?: string;
  revision: number;
  source: string;
};
export type StaffDraft = { text: string; kind: 'proposal' | 'checking' };

const MARKERS = /\[\[(?:NEEDS_STAFF|AWAITING_GUEST|ANSWERED|UNKNOWN)\]\]/g;
// The same promise-to-check phrasing that forces needs_staff in outcome.ts.
const HOLDING = /\b(?:I['’]ll|we['’]ll|I will|we will|let me|let us)\s+(?:(?:just|first|quickly)\s+)?(?:check|investigate|look into|get back|update you|ask|contact|confirm|connect|put you in touch)\b|(?:ขอ|จะ)(?:ตรวจสอบ|เช็ค|สอบถาม|ประสาน|แจ้ง)|확인(?:해|하)/i;

/** Freeze approved facts exactly as one search_business_facts result returned them. */
export function factEvidenceFromResult(resultJson: string): FactEvidence[] {
  let parsed: unknown;
  try { parsed = JSON.parse(resultJson); } catch { return []; }
  const facts = (parsed as { error?: unknown; facts?: unknown })?.facts;
  if ((parsed as { error?: unknown }).error || !Array.isArray(facts)) return [];
  return facts.flatMap(raw => {
    const fact = raw as Record<string, unknown>;
    if (typeof fact.factId !== 'string' || typeof fact.title !== 'string' || typeof fact.revision !== 'number') return [];
    const propertySlug = typeof fact.propertySlug === 'string' ? fact.propertySlug : undefined;
    return [{ factId: fact.factId, title: fact.title.slice(0, 160), scope: propertySlug ? 'property' as const : 'global' as const,
      ...(propertySlug ? { propertySlug } : {}), revision: fact.revision, source: typeof fact.source === 'string' ? fact.source.slice(0, 500) : '' }];
  });
}

export function addFactEvidence(into: FactEvidence[], more: FactEvidence[]) {
  for (const fact of more) {
    if (into.length >= 12) return;
    if (!into.some(existing => existing.factId === fact.factId && existing.revision === fact.revision)) into.push(fact);
  }
}

function excerpt(text: string) {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 140 ? `${clean.slice(0, 139)}…` : clean;
}

/** An honest skeleton for staff to complete; it states no result the AI did not establish. */
export function checkingDraft(userMessage: string, locale?: string): StaffDraft {
  const question = excerpt(userMessage);
  const text = locale === 'th'
    ? `ขอบคุณที่รอค่ะ ทีมงานได้ตรวจสอบเรื่อง “${question}” แล้ว: `
    : `Thank you for waiting. We checked your question “${question}”: `;
  return { text, kind: 'checking' };
}

/**
 * The model's needs_staff text, minus control markers and promises to check, as an editable proposal.
 * When only a holding sentence remains, staff get a checking draft instead of an invented answer.
 */
export function staffDraftFor(content: string | undefined, userMessage: string, locale?: string): StaffDraft {
  const clean = (content ?? '').replace(MARKERS, '').trim();
  const sentences = clean.split(/(?<=[.!?。！？])\s+|\n+/).map(part => part.trim()).filter(Boolean);
  const proposal = sentences.filter(sentence => !HOLDING.test(sentence)).join(' ').trim();
  if (proposal.replace(/[\p{P}\p{S}\s]/gu, '').length < 12) return checkingDraft(userMessage, locale);
  return { text: proposal.slice(0, 4000), kind: 'proposal' };
}

export type ApprovedFact = { factId: string; title: string; body: string; source: string; revision: number; propertySlug?: string | null };

/**
 * Staff-requested draft for a staff-owned channel (email): approved fact text quoted verbatim, no model.
 * Without a matching fact it is a checking draft, never an invented answer.
 */
export function groundedFactDraft(facts: ApprovedFact[], guestMessage: string, locale?: string): StaffDraft & { evidence: FactEvidence[] } {
  const used = facts.slice(0, 3);
  if (!used.length) return { ...checkingDraft(guestMessage, locale), evidence: [] };
  const evidence = factEvidenceFromResult(JSON.stringify({ facts: used }));
  const body = used.map(fact => `${fact.title}: ${fact.body}`).join('\n\n');
  return { kind: 'proposal', evidence, text: `Thank you for your message.\n\n${body}\n\nPlease let us know if there is anything else we can help with.`.slice(0, 4000) };
}
