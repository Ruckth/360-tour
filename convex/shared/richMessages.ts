import { LINE_CARD_GREEN } from './notifications/lineCard';
import { cardText, type ReplyCard, type ReplyCardAction, type ReplyCardItem } from './replyCards';
import { buildLineQuickReplyItems, normalizeQuickAnswerLocale, type LineQuickReplyItem } from './conciergeCopy';

export const INSTAGRAM_TEXT_BYTE_LIMIT = 1000;
export const MESSENGER_TEXT_CHAR_LIMIT = 2000;

const utf8Encoder = new TextEncoder();
type GraphemeSegmenter = { segment(input: string): Iterable<{ segment: string }> };
type IntlWithSegmenter = typeof Intl & {
  Segmenter?: new (locales?: string | string[], options?: { granularity: 'grapheme' }) => GraphemeSegmenter;
};
const graphemeSegmenter: GraphemeSegmenter | null = (() => {
  const SegmenterCtor = (Intl as IntlWithSegmenter).Segmenter;
  return typeof SegmenterCtor === 'function' ? new SegmenterCtor(undefined, { granularity: 'grapheme' }) : null;
})();
const URL_PATTERN = /https?:\/\/[^\s<>()]+/g;

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function graphemesOf(segment: string): string[] {
  if (graphemeSegmenter) {
    const out: string[] = [];
    for (const part of graphemeSegmenter.segment(segment)) out.push(part.segment);
    return out;
  }
  const out: string[] = [];
  for (const cp of Array.from(segment)) {
    const code = cp.codePointAt(0) ?? 0;
    const isExtend = code === 0x200d
      || (code >= 0xfe00 && code <= 0xfe0f)
      || (code >= 0x1f3fb && code <= 0x1f3ff)
      || /\p{M}/u.test(cp);
    const prev = out[out.length - 1];
    if (prev && (isExtend || prev.endsWith('\u200d'))) out[out.length - 1] = prev + cp;
    else out.push(cp);
  }
  return out;
}

type TextAtom = { text: string; size: number; isUrl: boolean };

function tokenizeAtoms(text: string, measure: (part: string) => number, maxSize: number): TextAtom[] {
  const atoms: TextAtom[] = [];
  const pushGraphemes = (segment: string) => {
    for (const grapheme of graphemesOf(segment)) {
      const size = measure(grapheme);
      if (size <= maxSize) {
        atoms.push({ text: grapheme, size, isUrl: false });
      } else {
        for (const char of Array.from(grapheme)) {
          atoms.push({ text: char, size: measure(char), isUrl: false });
        }
      }
    }
  };

  let cursor = 0;
  URL_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    if (start > cursor) pushGraphemes(text.slice(cursor, start));
    const url = match[0];
    const urlSize = measure(url);
    if (urlSize <= maxSize) {
      atoms.push({ text: url, size: urlSize, isUrl: true });
    } else {
      pushGraphemes(url);
    }
    cursor = start + url.length;
  }
  if (cursor < text.length) pushGraphemes(text.slice(cursor));
  return atoms;
}

function boundaryPriority(atoms: TextAtom[], index: number): number {
  const current = atoms[index];
  if (current.isUrl) return 0;
  const ch = current.text;
  if (ch === '\n') {
    return index > 0 && !atoms[index - 1].isUrl && atoms[index - 1].text === '\n' ? 4 : 3;
  }
  if (ch === '。' || ch === '！' || ch === '？') return 2;
  if (ch === ' ' || ch === '\t') {
    const prev = index > 0 && !atoms[index - 1].isUrl ? atoms[index - 1].text : '';
    if (prev === '.' || prev === '!' || prev === '?' || prev === '。' || prev === '！' || prev === '？') return 2;
    return 1;
  }
  return 0;
}

function splitMeasuredText(text: string, maxSize: number, measure: (part: string) => number): string[] {
  if (!text) return [''];
  if (measure(text) <= maxSize) return [text];

  const atoms = tokenizeAtoms(text, measure, maxSize);
  const chunks: string[] = [];
  let start = 0;

  while (start < atoms.length) {
    let end = start;
    let used = 0;
    while (end < atoms.length && used + atoms[end].size <= maxSize) {
      used += atoms[end].size;
      end++;
    }
    if (end === start) {
      // Single atom exceeds maxSize (pathological fallback); emit one atom to guarantee progress.
      chunks.push(atoms[start].text);
      start++;
      continue;
    }
    if (end < atoms.length) {
      const minAcceptableSize = Math.floor(maxSize * 0.4);
      let running = 0;
      let bestEnd = -1;
      let bestPriority = 0;
      for (let i = start; i < end; i++) {
        running += atoms[i].size;
        const priority = boundaryPriority(atoms, i);
        if (priority > 0 && running >= minAcceptableSize && priority >= bestPriority) {
          bestPriority = priority;
          bestEnd = i + 1;
        }
      }
      if (bestEnd > start) end = bestEnd;
    }
    let chunk = '';
    for (let i = start; i < end; i++) chunk += atoms[i].text;
    chunks.push(chunk);
    start = end;
  }

  return chunks;
}

/**
 * Split text into complete UTF-8 chunks at or below `maxBytes` (Instagram limit: 1,000 UTF-8 bytes).
 * Never breaks grapheme clusters (Thai combining marks, emoji ZWJ/variation selectors) or intact URLs,
 * and preserves every character (`parts.join('') === text`).
 */
export function splitUtf8Text(text: string, maxBytes: number = INSTAGRAM_TEXT_BYTE_LIMIT): string[] {
  return splitMeasuredText(text, maxBytes, utf8ByteLength);
}

/**
 * Split text into chunks at or below `maxChars` UTF-16 code units (Messenger limit: 2,000 chars),
 * preserving grapheme clusters, URLs and every character.
 */
export function splitCharText(text: string, maxChars: number = MESSENGER_TEXT_CHAR_LIMIT): string[] {
  return splitMeasuredText(text, maxChars, part => part.length);
}

/** Put capability URLs first so long model prose cannot clip them off a fallback. */
export function richReplyFallback(text: string, card?: ReplyCard): string {
  if (!card) return text;
  const urls = card.items.flatMap(item => item.actions.filter(action => action.type === 'uri').map(action => `${action.label}: ${action.url}`));
  if (card.catalog) urls.push(`${card.catalog.label}: ${card.catalog.url}`);
  const services = card.kind === 'services' ? card.items.filter(item => item.hasDurationChoices).map(itemText) : [];
  return [...urls, ...services, text].join('\n\n');
}

function lineAction(action: ReplyCardAction) {
  return action.type === 'uri'
    ? { type: 'uri', label: cardText(action.label, 20), uri: action.url }
    : { type: 'message', label: cardText(action.label, 20), text: cardText(action.text, 300) };
}

function bubble(item: ReplyCardItem) {
  return {
    type: 'bubble', size: 'mega',
    ...(item.imageUrl ? { hero: { type: 'image', url: item.imageUrl, size: 'full', aspectRatio: '20:13', aspectMode: 'cover' } } : {}),
    body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
      { type: 'text', text: item.title, weight: 'bold', size: 'lg', wrap: true },
      ...item.lines.map(text => ({ type: 'text', text, size: 'sm', color: '#555555', wrap: true })),
    ] },
    ...(item.actions.length ? { footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents:
      item.actions.map((action, index) => ({ type: 'button', style: index === 0 ? 'primary' : 'link', color: LINE_CARD_GREEN, action: lineAction(action) })) } } : {}),
  };
}

function conciseSentenceLead(text: string): string {
  const cleaned = text
    .replace(URL_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const firstSentence = cleaned.split(/(?<=[.!?。！？])\s+|\n/)[0]?.trim() ?? '';
  const candidate = firstSentence.replace(/[:\s]+$/, '');
  return candidate.length <= 100 ? candidate : '';
}

function finishSentence(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'Resort details.';
  return /[.!?。！？]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Build a readable notification sentence for LINE Flex `altText` (max 400 chars). */
export function lineFlexAltText(text: string, items: ReplyCardItem[]): string {
  if (items.length === 0) return cardText(finishSentence(text || 'Resort details'), 400);
  if (items.length === 1) {
    const first = items[0];
    const details = first.lines.slice(0, 2).join(', ');
    if (details) return cardText(finishSentence(`${first.title}: ${details}`), 400);
    const firstAction = first.actions[0]?.label;
    return cardText(finishSentence(firstAction ? `${first.title} — ${firstAction}` : first.title), 400);
  }
  const lead = conciseSentenceLead(text);
  const shown = items.slice(0, 3).map(item => item.title).join(', ');
  const more = items.length > 3 ? ` (+${items.length - 3})` : '';
  const sentence = lead ? `${lead}: ${shown}${more}` : `${shown}${more}`;
  return cardText(finishSentence(sentence), 400);
}

/** One reply-token request; all messages are accepted or rejected together. */
export function lineReplyMessages(text: string, card?: ReplyCard, quickReplyItems: LineQuickReplyItem[] = []): object[] {
  const quickReply = quickReplyItems.length ? { quickReply: { items: quickReplyItems } } : {};
  const hasCard = Boolean(card?.items.length);
  const messages: object[] = [{
    type: 'text',
    text: cardText(text || '…', 5000),
    // LINE displays quick reply buttons only on the last message object in the reply payload.
    ...(hasCard ? {} : quickReply),
  }];
  if (card?.items.length) {
    const items = card.items.slice(0, 10).map(item => card.catalog ? { ...item, actions: [...item.actions.slice(0, card.kind === 'services' ? 6 : 1), { type: 'uri' as const, label: card.catalog.label, url: card.catalog.url }] } : item);
    messages.push({
      type: 'flex',
      altText: lineFlexAltText(text, items),
      contents: items.length === 1 ? bubble(items[0]) : { type: 'carousel', contents: items.map(bubble) },
      ...quickReply,
    });
  }
  return messages;
}

export type MetaQuickReply = {
  content_type: 'text';
  title: string;
  payload: string;
};

export type MetaTemplateButton =
  | { type: 'web_url'; title: string; url: string }
  | { type: 'postback'; title: string; payload: string };

export type MetaGenericElement = {
  title: string;
  subtitle?: string;
  image_url?: string;
  default_action?: { type: 'web_url'; url: string };
  buttons?: MetaTemplateButton[];
};

export type MetaMessagePayload =
  | { text: string; quick_replies?: MetaQuickReply[] }
  | {
      attachment: {
        type: 'template';
        payload: {
          template_type: 'generic';
          elements: MetaGenericElement[];
        };
      };
      quick_replies?: MetaQuickReply[];
    };

/** Text-only quick replies supported on both Messenger and Instagram (max 13 items, 20-char titles). */
export function metaQuickReplies(locale?: string | null): MetaQuickReply[] {
  return buildLineQuickReplyItems(locale).slice(0, 13).map(item => ({
    content_type: 'text',
    title: cardText(item.action.label, 20),
    payload: item.action.data,
  }));
}

function metaButton(action: ReplyCardAction): MetaTemplateButton {
  return action.type === 'uri'
    ? { type: 'web_url', title: cardText(action.label, 20), url: action.url }
    : { type: 'postback', title: cardText(action.label, 20), payload: action.id };
}

/**
 * Project a ReplyCard into a Meta Generic Template (Messenger & Instagram):
 * up to 10 elements, 80-char title/subtitle, up to 3 buttons (`web_url` and `postback` only).
 */
export function metaGenericTemplate(card?: ReplyCard): Extract<MetaMessagePayload, { attachment: unknown }> | undefined {
  if (!card?.items.length) return undefined;
  const elements: MetaGenericElement[] = card.items.slice(0, 10).map(item => {
    const subtitle = item.lines.length ? cardText(item.lines.join(' · '), 80) : undefined;
    const itemButtons = item.actions.slice(0, card.catalog ? 2 : 3).map(metaButton);
    const buttons = card.catalog && itemButtons.length < 3
      ? [...itemButtons, { type: 'web_url' as const, title: cardText(card.catalog.label, 20), url: card.catalog.url }]
      : itemButtons;
    const defaultUri = item.actions.find((action): action is Extract<ReplyCardAction, { type: 'uri' }> => action.type === 'uri')
      ?? (card.catalog ? { type: 'uri' as const, label: card.catalog.label, url: card.catalog.url } : undefined);
    return {
      title: cardText(item.title, 80),
      ...(subtitle ? { subtitle } : {}),
      ...(item.imageUrl ? { image_url: item.imageUrl } : {}),
      ...(defaultUri ? { default_action: { type: 'web_url', url: defaultUri.url } } : {}),
      ...(buttons.length ? { buttons } : {}),
    };
  });
  return {
    attachment: {
      type: 'template',
      payload: {
        template_type: 'generic',
        elements,
      },
    },
  };
}

export function metaTextMessages(
  channel: 'facebook' | 'instagram',
  text: string,
  quickReplies?: MetaQuickReply[],
): Array<Extract<MetaMessagePayload, { text: string }>> {
  const safeText = text || '…';
  const chunks = channel === 'instagram'
    ? splitUtf8Text(safeText, INSTAGRAM_TEXT_BYTE_LIMIT)
    : splitCharText(safeText, MESSENGER_TEXT_CHAR_LIMIT);
  return chunks.map((chunk, index) => ({
    text: chunk,
    ...(quickReplies?.length && index === chunks.length - 1 ? { quick_replies: quickReplies } : {}),
  }));
}

/**
 * Build Messenger or Instagram outbound payloads: generic template first (when a card has items),
 * followed by permanent readable text (always links-first on Instagram so desktop web users who cannot see
 *   generic templates or quick replies still receive every link and detail) with quick replies on
 *   the final text message.
 */
export function metaReplyMessages(
  channel: 'facebook' | 'instagram',
  text: string,
  card?: ReplyCard,
  locale?: string | null,
): MetaMessagePayload[] {
  const fallbackText = richReplyFallback(text, card);
  const quickReplies = metaQuickReplies(locale);
  const template = metaGenericTemplate(card);
  if (!template) {
    return metaTextMessages(channel, fallbackText, quickReplies);
  }
  // Instagram desktop cannot render generic templates or quick replies, so the standalone
  // companion text always carries links-first details. Messenger also preserves overflow choices/links.
  const needsFallbackCompanion = channel === 'instagram'
    || Boolean(card && card.items.length > 10)
    || Boolean(card?.items.some(item => item.hasDurationChoices || item.actions.length > 3))
    || Boolean(card?.catalog && card.items.some(item => item.actions.length >= 3));
  const companionText = needsFallbackCompanion ? fallbackText : text;
  return [template, ...metaTextMessages(channel, companionText, quickReplies)];
}

type ImageHeader = { type: 'image'; image: { link: string } };
type UrlAction = { name: 'cta_url'; parameters: { display_text: string; url: string } };
type Button = { type: 'reply'; reply: { id: string; title: string } };
type CarouselCard = {
  card_index: number; type: 'cta_url'; header: ImageHeader; body: { text: string };
  action: UrlAction | { buttons: Array<{ type: 'quick_reply'; quick_reply: { id: string; title: string } }> };
};
export type WhatsAppContent =
  | { type: 'text'; text: { preview_url: boolean; body: string } }
  | { type: 'interactive'; interactive:
      | { type: 'carousel'; body: { text: string }; action: { cards: CarouselCard[] } }
      | { type: 'cta_url'; header?: ImageHeader; body: { text: string }; action: UrlAction }
      | { type: 'button'; header?: ImageHeader; body: { text: string }; action: { buttons: Button[] } }
      | { type: 'list'; body: { text: string }; action: { button: string; sections: Array<{ rows: Array<{ id: string; title: string; description: string }> }> } }
    };

export function isWhatsAppBsuid(value: string): boolean {
  return /^[A-Z]{2}\.[A-Za-z0-9_-]{1,125}$/.test(value.trim());
}

/**
 * WhatsApp Cloud API addresses a Business-Scoped User ID (BSUID) via `recipient`,
 * and a phone number via `to`. Never send a BSUID in `to`.
 */
export function whatsappAddressFields(recipient: string): { recipient: string } | { to: string } {
  const trimmed = recipient.trim();
  return isWhatsAppBsuid(trimmed) ? { recipient: trimmed } : { to: trimmed };
}

export function whatsappText(text: string): WhatsAppContent {
  return { type: 'text', text: { preview_url: true, body: cardText(text || '…', 4096) } };
}
function itemText(item: ReplyCardItem): string { return [item.title, ...item.lines].join('\n'); }
const WHATSAPP_ROW_ID_LIMIT = 200;
const durationListCopy = {
  en: ['Choose', 'More options'],
  th: ['เลือก', 'ตัวเลือกเพิ่มเติม'],
  ko: ['선택', '더 많은 옵션'],
  'zh-CN': ['选择', '更多选项'],
  ja: ['選択', 'その他の選択肢'],
  fr: ['Choisir', 'Autres options'],
  de: ['Auswählen', 'Weitere Optionen'],
  es: ['Elegir', 'Más opciones'],
  ru: ['Выбрать', 'Другие варианты'],
  it: ['Scegli', 'Altre opzioni'],
  hi: ['चुनें', 'और विकल्प'],
} satisfies Record<ReturnType<typeof normalizeQuickAnswerLocale>, [string, string]>;

function serviceRowDescription(name: string, details?: string): string {
  if (!details) return cardText(name, 72);
  const nameLimit = 72 - details.length - ' · '.length;
  return nameLimit > 0 ? `${cardText(name, nameLimit)} · ${details}` : cardText(details, 72);
}
function header(item: ReplyCardItem): ImageHeader | undefined { return item.imageUrl ? { type: 'image', image: { link: item.imageUrl } } : undefined; }
function urlAction(action: Extract<ReplyCardAction, { type: 'uri' }>): UrlAction {
  return { name: 'cta_url', parameters: { display_text: cardText(action.label, 20), url: action.url } };
}

const WHATSAPP_INTERACTIVE_BODY_LIMIT = 1024;
const WHATSAPP_LIST_BODY_LIMIT = 4096;

function whatsappBodyAndPreceding(
  text: string,
  items: ReplyCardItem[],
  bodyLimit: number,
): { preceding: WhatsAppContent[]; body: { text: string } } {
  const first = items[0];
  const bodyText = items.length > 1 ? text : `${text}\n\n${itemText(first)}`;
  const preceding = bodyText.length > bodyLimit ? [whatsappText(text)] : [];
  const body = {
    text: cardText(
      bodyText.length > bodyLimit
        ? (items.length > 1 ? items.map(item => item.title).join(' · ') : itemText(first))
        : bodyText,
      bodyLimit,
    ),
  };
  return { preceding, body };
}

/** Keep the complete AI reply in a preceding text message if it cannot fit the card body. */
function whatsappCardMessages(text: string, card?: ReplyCard, locale?: string): WhatsAppContent[] {
  if (!card?.items.length) return [whatsappText(text)];
  const items = card.items.slice(0, 10);
  const first = items[0];
  const action = first.actions[0];
  const singleBody = `${text}\n\n${itemText(first)}`;
  if (card.kind === 'services' && items.some(item => item.actions.length > 1)) {
    const { preceding, body } = whatsappBodyAndPreceding(text, items, WHATSAPP_LIST_BODY_LIMIT);
    const choices = items.flatMap(item => item.actions.flatMap((action, index) => action.type === 'message'
      ? [{ id: action.id, title: cardText(action.label, 24), description: serviceRowDescription(item.title, item.lines[index]) }] : []));
    if (choices.some(row => row.id.length > WHATSAPP_ROW_ID_LIMIT)) return [whatsappText(richReplyFallback(text, card))];
    const [choose, moreOptions] = durationListCopy[normalizeQuickAnswerLocale(locale)];
    const button = cardText(card.catalog?.label ?? choose, 20);
    const lists: WhatsAppContent[] = [];
    // A list message permits ten rows, including across sections.
    for (let offset = 0; offset < choices.length; offset += 10) {
      lists.push({ type: 'interactive', interactive: { type: 'list', body: offset === 0 ? body : { text: moreOptions },
        action: { button, sections: [{ rows: choices.slice(offset, offset + 10) }] } } });
    }
    return [...preceding, ...lists];
  }
  if (items.length >= 2 && items.every(item => item.imageUrl && item.actions[0]?.type === action?.type) && action) {
    const { preceding, body } = whatsappBodyAndPreceding(text, items, WHATSAPP_INTERACTIVE_BODY_LIMIT);
    return [...preceding, { type: 'interactive', interactive: { type: 'carousel', body, action: { cards: items.map((item, index) => {
      const primary = item.actions[0];
      return { card_index: index, type: 'cta_url', header: header(item)!,
        body: { text: cardText(`${item.title}\n${item.lines.join(' · ')}`, 160) },
        action: primary.type === 'uri' ? urlAction(primary) : { buttons: [{ type: 'quick_reply', quick_reply: { id: primary.id, title: cardText(primary.label, 20) } }] },
      };
    }) } } }];
  }
  if (items.length > 1) {
    const { preceding, body } = whatsappBodyAndPreceding(text, items, WHATSAPP_LIST_BODY_LIMIT);
    const rows = items.flatMap(item => {
      const primary = item.actions.find(a => a.type === 'message');
      return primary?.type === 'message' ? [{ id: primary.id, title: cardText(item.title, 24), description: cardText(item.lines.join(' · '), 72) }] : [];
    });
    if (rows.length !== items.length || rows.some(row => row.id.length > WHATSAPP_ROW_ID_LIMIT)) {
      if (card.kind === 'services') return [whatsappText(richReplyFallback(text, card))];
      return [whatsappText([...items.map(itemText), text].join('\n\n'))];
    }
    return [...preceding, { type: 'interactive', interactive: { type: 'list', body,
      action: { button: cardText(action?.label ?? first.title, 20), sections: [{ rows }] } } }];
  }
  const { preceding, body } = whatsappBodyAndPreceding(text, items, WHATSAPP_INTERACTIVE_BODY_LIMIT);
  const media = header(first);
  if (action?.type === 'uri') return [...preceding, { type: 'interactive', interactive: {
    type: 'cta_url', body, ...(media ? { header: media } : {}), action: urlAction(action),
  } }];
  if (action?.type === 'message') return [...preceding, { type: 'interactive', interactive: {
    type: 'button', body, ...(media ? { header: media } : {}),
    action: { buttons: first.actions.filter(a => a.type === 'message').slice(0, 3).map(a => ({ type: 'reply', reply: { id: a.id, title: cardText(a.label, 20) } })) },
  } }];
  return [whatsappText(singleBody)];
}

/** A separate catalogue CTA remains visible even when every carousel card uses reply buttons. */
export function whatsappReplyMessages(text: string, card?: ReplyCard, locale?: string): WhatsAppContent[] {
  const messages = whatsappCardMessages(text, card, locale);
  if (card?.catalog) messages.push({ type: 'interactive', interactive: { type: 'cta_url',
    body: { text: card.catalog.label }, action: { name: 'cta_url', parameters: { display_text: cardText(card.catalog.label, 20), url: card.catalog.url } } } });
  return messages;
}
