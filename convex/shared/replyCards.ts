import { chatCouponSummary } from './chatCouponCopy';
import { chatMoney } from './conciergeCopy';
import { allowedImageUrl, PRODUCTION_MEDIA_HOST } from './imageUrls';
import { clipText } from './clipText';
import { stayDate } from './dates';

/** Presentation data comes only from successful tool results, never model prose. */
export type ReplyCardAction =
  | { type: 'uri'; label: string; url: string }
  | { type: 'message'; label: string; id: string; text: string };
export type ReplyCardItem = { title: string; lines: string[]; imageUrl?: string; actions: ReplyCardAction[]; hasDurationChoices?: true };
export type ReplyCard = { kind: 'properties' | 'property' | 'quote' | 'booking' | 'services' | 'service'; items: ReplyCardItem[]; catalog?: { label: string; url: string } };
export type ReplyToolTrace = { name: string; args: Record<string, unknown>; result: string };
/** One thing to pay under a website reply, with the button chat apps get for it. */
export type PayCardItem = { title: string; lines: string[]; label: string; url: string };

/** The items of a booking or service card that have a pay link; the website draws its own cards for browsing. */
export function payCardFor(card: ReplyCard | undefined): PayCardItem[] | undefined {
  if (card?.kind !== 'booking' && card?.kind !== 'service') return;
  const items = card.items.flatMap(({ title, lines, actions }) => {
    const pay = actions.find(action => action.type === 'uri');
    return pay?.type === 'uri' ? [{ title, lines, label: pay.label, url: pay.url }] : [];
  });
  return items.length ? items : undefined;
}

const copy = {
  en: ['Details', 'View villa', 'Check times', 'Confirm & pay', 'Pay now', 'per night', 'guests', 'bedrooms', 'Total', 'Not booked yet', 'Pending payment', 'Paid', 'Confirmed', 'Reply yes to confirm', 'Pay at resort', 'min', 'Deposit'],
  th: ['รายละเอียด', 'ดูวิลล่า', 'เช็คเวลา', 'ยืนยันและชำระเงิน', 'ชำระเงิน', 'ต่อคืน', 'ผู้เข้าพัก', 'ห้องนอน', 'รวม', 'ยังไม่ได้จอง', 'รอชำระเงิน', 'ชำระแล้ว', 'ยืนยันแล้ว', 'ตอบ yes เพื่อยืนยัน', 'ชำระที่รีสอร์ท', 'นาที', 'เงินมัดจำ'],
  ko: ['상세 정보', '빌라 보기', '시간 확인', '확인 및 결제', '결제하기', '1박', '명', '침실', '합계', '예약 전', '결제 대기', '결제 완료', '예약 확정', 'yes로 답해 확정', '리조트에서 결제', '분', '예약금'],
  'zh-CN': ['详情', '查看别墅', '查看时间', '确认并付款', '付款', '每晚', '位客人', '卧室', '总计', '尚未预订', '待付款', '已付款', '已确认', '回复 yes 确认', '到店付款', '分钟', '订金'],
  ja: ['詳細', 'ヴィラを見る', '時間を確認', '確認して支払う', '支払う', '1泊', '名', '寝室', '合計', '未予約', '支払い待ち', '支払い済み', '確定', 'yes と返信して確定', '現地で支払い', '分', '予約金'],
  fr: ['Détails', 'Voir la villa', 'Voir les horaires', 'Confirmer et payer', 'Payer', 'par nuit', 'voyageurs', 'chambres', 'Total', 'Pas encore réservé', 'Paiement en attente', 'Payé', 'Confirmé', 'Répondez yes pour confirmer', 'Paiement sur place', 'min', 'Acompte'],
  de: ['Details', 'Villa ansehen', 'Zeiten prüfen', 'Bestätigen & zahlen', 'Jetzt zahlen', 'pro Nacht', 'Gäste', 'Schlafzimmer', 'Gesamt', 'Noch nicht gebucht', 'Zahlung ausstehend', 'Bezahlt', 'Bestätigt', 'Mit yes bestätigen', 'Zahlung vor Ort', 'Min.', 'Anzahlung'],
  es: ['Detalles', 'Ver villa', 'Ver horarios', 'Confirmar y pagar', 'Pagar', 'por noche', 'huéspedes', 'dormitorios', 'Total', 'Aún sin reservar', 'Pago pendiente', 'Pagado', 'Confirmado', 'Responde yes para confirmar', 'Pago en el resort', 'min', 'Depósito'],
  ru: ['Подробнее', 'Посмотреть виллу', 'Проверить время', 'Подтвердить и платить', 'Оплатить', 'за ночь', 'гостей', 'спален', 'Итого', 'Ещё не забронировано', 'Ожидает оплаты', 'Оплачено', 'Подтверждено', 'Ответьте yes для подтверждения', 'Оплата на месте', 'мин', 'Депозит'],
  it: ['Dettagli', 'Vedi villa', 'Vedi orari', 'Conferma e paga', 'Paga', 'per notte', 'ospiti', 'camere', 'Totale', 'Non ancora prenotato', 'Pagamento in attesa', 'Pagato', 'Confermato', 'Rispondi yes per confermare', 'Pagamento in struttura', 'min', 'Acconto'],
  hi: ['विवरण', 'विला देखें', 'समय देखें', 'पुष्टि और भुगतान', 'भुगतान करें', 'प्रति रात', 'मेहमान', 'बेडरूम', 'कुल', 'अभी बुक नहीं हुआ', 'भुगतान बाकी', 'भुगतान हुआ', 'पुष्टि हुई', 'पुष्टि के लिए yes लिखें', 'रिसॉर्ट में भुगतान', 'मिनट', 'जमा राशि'],
} satisfies Record<string, string[]>;

export function cardText(value: string, max: number): string {
  // Count UTF-16 units conservatively, but never split a surrogate pair.
  if (value.length <= max) return value;
  return clipText(value, max - 1) + '…';
}
function str(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function rows(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value.slice(0, 10).map(record) : []; }
function money(value: unknown, currency: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && /^[A-Z]{3}$/.test(str(currency))
    ? chatMoney(value, str(currency)) : '';
}
function roomRangeLines(value: unknown, currency: unknown, depositLabel: string) {
  const range = record(value);
  const minimum = money(range.minimumTotal, currency);
  const maximum = money(range.maximumTotal, currency);
  const deposit = money(range.dueNow, currency);
  if (!minimum || !maximum || !deposit) return;
  return { price: `${minimum}–${maximum}`, deposit: `${depositLabel}: ${deposit}`, conditions: str(range.conditions) };
}
function secureUrl(value: unknown, siteUrl?: string): string | undefined {
  if (!str(value)) return;
  try {
    const url = new URL(str(value), siteUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2000) return;
    return url.href;
  } catch { return; }
}
function siteLink(value: string, siteUrl?: string): string | undefined {
  const url = secureUrl(value, siteUrl);
  try { return url && new URL(url).origin === new URL(siteUrl ?? '').origin ? url : undefined; } catch { return; }
}
function image(value: unknown, siteUrl?: string, mediaHost: string = PRODUCTION_MEDIA_HOST): string | undefined {
  if (!allowedImageUrl(str(value), mediaHost)) return;
  const url = secureUrl(value, siteUrl);
  if (str(value).startsWith('/')) return url && siteLink(url, siteUrl) ? url : undefined;
  return url && allowedImageUrl(url, mediaHost) ? url : undefined;
}

/** Only read-only browsing intents can be generated or accepted as button callbacks. */
const browseCopy: Record<string, [string, string]> = {
  en: ['Show details for villa', 'I am interested in service'],
  th: ['ขอรายละเอียดวิลล่า', 'สนใจบริการ'],
  ko: ['빌라 정보를 보여 주세요:', '이 서비스에 관심이 있어요:'],
  'zh-CN': ['请介绍别墅：', '我对这项服务感兴趣：'],
  ja: ['ヴィラの詳細を教えてください：', 'このサービスに興味があります：'],
  fr: ['Montrez les détails de la villa', 'Ce service m’intéresse :'],
  de: ['Zeigen Sie Details zur Villa', 'Ich interessiere mich für den Service'],
  es: ['Muéstrame los detalles de la villa', 'Me interesa el servicio'],
  ru: ['Покажите информацию о вилле', 'Меня интересует услуга'],
  it: ['Mostra i dettagli della villa', 'Mi interessa il servizio'],
  hi: ['विला का विवरण दिखाएँ:', 'मुझे इस सेवा में रुचि है:'],
};

const categoryBrowseCopy: Record<string, string> = {
  en: 'Show services in category', th: 'ขอดูบริการในหมวด',
  ko: '다음 카테고리의 서비스를 보여 주세요:', 'zh-CN': '请列出此类别的服务：',
  ja: 'このカテゴリーのサービスを教えてください：', fr: 'Montrez les services de la catégorie',
  de: 'Zeigen Sie die Angebote in der Kategorie', es: 'Muéstrame los servicios de la categoría',
  ru: 'Покажите услуги в категории', it: 'Mostra i servizi della categoria',
  hi: 'इस श्रेणी की सेवाएँ दिखाएँ:',
};

function validServiceDuration(durationMin: unknown): durationMin is number {
  return typeof durationMin === 'number' && durationMin > 0 && durationMin <= 1440 && durationMin % 15 === 0;
}

export function cardBrowseAction(kind: 'property' | 'service' | 'category', slug: string, label: string, locale = 'en', durationMin?: number): ReplyCardAction | undefined {
  if (!slug || slug.length > 100 || /[\u0000-\u001f]/.test(slug) || (kind !== 'category' && !/^[\p{L}\p{N}\p{M}_ -]{1,100}$/u.test(slug))) return;
  if (durationMin !== undefined && (kind !== 'service' || !validServiceDuration(durationMin))) return;
  const language = Object.prototype.hasOwnProperty.call(browseCopy, locale) ? locale : 'en';
  // Service slugs cannot contain colons, so the duration ID can carry the slug without percent encoding.
  const id = durationMin === undefined
    ? `card:v1:${kind}:${encodeURIComponent(slug)}${language === 'en' ? '' : `:${language}`}`
    : `card:v2:s:${slug}:${language}:${durationMin}`;
  if (id.length > 256) return;
  return { type: 'message', id, label, text: cardBrowseMessage(id)! };
}
export function cardBrowseLocale(id: unknown): string | undefined {
  if (typeof id !== 'string' || id.length > 256) return;
  const compact = /^card:v2:(s):([^:]+):([a-zA-Z-]+):([1-9][0-9]{0,3})$/.exec(id);
  const match = compact ?? /^card:v1:(property|service|category):([a-zA-Z0-9_%~.!*'()-]+)(?::([a-zA-Z-]+))?$/.exec(id);
  if (!match || match[0] !== id) return;
  if (!compact && match[3] === 'en') return;
  const locale = match[3] ?? 'en';
  return Object.prototype.hasOwnProperty.call(browseCopy, locale) ? locale : undefined;
}
export function cardBrowseMessage(id: unknown): string | undefined {
  if (typeof id !== 'string') return;
  if (id.length > 256) return;
  const compact = /^card:v2:(s):([^:]+):([a-zA-Z-]+):([1-9][0-9]{0,3})$/.exec(id);
  const match = compact ?? /^card:v1:(property|service|category):([a-zA-Z0-9_%~.!*'()-]+)(?::([a-zA-Z-]+))?$/.exec(id);
  if (!match || match[0] !== id) return;
  if (!compact && match[3] === 'en') return;
  const kind = compact ? 'service' : match[1];
  let slug: string;
  try { slug = compact ? match[2] : decodeURIComponent(match[2]); } catch { return; }
  if (!slug || slug.length > 100 || /[\u0000-\u001f]/.test(slug) || (kind !== 'category' && !/^[\p{L}\p{N}\p{M}_ -]{1,100}$/u.test(slug))) return;
  const locale = match[3] ?? 'en';
  if (!Object.prototype.hasOwnProperty.call(browseCopy, locale)) return;
  const phrases = browseCopy[locale];
  const durationMin = compact ? Number(compact[4]) : undefined;
  if (durationMin !== undefined && !validServiceDuration(durationMin)) return;
  const duration = durationMin === undefined ? '' : ` · ${durationMin} ${(copy[locale as keyof typeof copy] ?? copy.en)[15]}`;
  if (kind === 'category') return `${categoryBrowseCopy[locale]} ${JSON.stringify(slug)}.`;
  return kind === 'property'
    ? `${phrases[0]} ${slug}.`
    : `${phrases[1]} ${slug}${duration}.${locale === 'en' ? ' Ask me which date and time I would like.' : ''}`;
}

export function replyCardFromTool(trace: ReplyToolTrace, options: { siteUrl?: string; locale?: string; mediaHost?: string }): ReplyCard | undefined {
  let result: Record<string, unknown>;
  try { result = record(JSON.parse(trace.result)); } catch { return; }
  if (result.error || result.ok === false) return;
  const labels = copy[options.locale as keyof typeof copy] ?? copy.en;
  const [details, view, times, confirm, pay, night, guests, bedrooms, total, proposal, pending, paid, confirmed, yes, atResort, minutes, depositLabel] = labels;
  const items: ReplyCardItem[] = [];
  const day = (iso: unknown) => stayDate(str(iso), options.locale && options.locale in copy ? options.locale : 'en');
  const stayLine = (from: unknown, to: unknown) => `${day(from)} → ${day(to)}`;
  const add = (title: unknown, lines: string[], actions: Array<ReplyCardAction | undefined>, photo?: unknown, presentation?: Pick<ReplyCardItem, 'hasDurationChoices'>) => {
    if (!str(title)) return;
    const photoUrl = image(photo, options.siteUrl, options.mediaHost);
    items.push({ title: cardText(str(title).replace(/\s+/g, ' '), 80), lines: lines.filter(Boolean).map(line => cardText(line, 200)).slice(0, 6),
      actions: actions.filter((a): a is ReplyCardAction => !!a).slice(0, 6), ...(photoUrl ? { imageUrl: photoUrl } : {}), ...presentation });
  };
  const uri = (label: string, value: string): ReplyCardAction | undefined => {
    const url = siteLink(value, options.siteUrl);
    return url ? { type: 'uri', label, url } : undefined;
  };
  let kind: ReplyCard['kind'];
  let catalog: ReplyCard['catalog'];
  switch (trace.name) {
    case 'list_properties':
    case 'get_property_details': {
      kind = trace.name === 'list_properties' ? 'properties' : 'property';
      for (const p of trace.name === 'list_properties' ? rows(result.properties) : [result]) {
        const currency = p.currency ?? result.currency;
        const range = roomRangeLines(p.range, currency, depositLabel);
        const price = range?.price ?? money(p.directPrice, currency);
        add(p.name, [price ? `${price} / ${night}` : '', range?.deposit ?? '', range?.conditions ?? '', typeof p.maxGuests === 'number' ? `${p.maxGuests} ${guests}` : '', typeof p.bedrooms === 'number' ? `${p.bedrooms} ${bedrooms}` : ''],
          [cardBrowseAction('property', str(p.slug), details, options.locale), uri(view, `/rooms/${encodeURIComponent(str(p.slug))}`)], p.imageUrl);
      }
      break;
    }
    case 'find_available_villas': {
      // Only the free villas are cards; booked and too-small ones stay in the text.
      kind = 'properties';
      for (const p of rows(result.properties)) {
        const range = roomRangeLines(p.range, p.currency, depositLabel);
        const price = range?.price ?? money(p.directTotal, p.currency);
        add(p.name, [stayLine(result.checkIn, result.checkOut), price ? `${total}: ${price}` : '', range?.deposit ?? '', range?.conditions ?? '', typeof p.maxGuests === 'number' ? `${p.maxGuests} ${guests}` : '', typeof p.bedrooms === 'number' ? `${p.bedrooms} ${bedrooms}` : ''],
          [cardBrowseAction('property', str(p.slug), details, options.locale), uri(view, `/rooms/${encodeURIComponent(str(p.slug))}`)], p.imageUrl);
      }
      break;
    }
    case 'list_services': {
      kind = 'services';
      let catalogUrl = siteLink(str(result.catalogUrl), options.siteUrl);
      if (catalogUrl && options.locale && options.locale !== 'en' && options.locale in copy) {
        const localized = new URL(catalogUrl);
        localized.pathname = `/${options.locale}/services`;
        catalogUrl = localized.href;
      }
      const allLabels: Record<string, string> = { en: 'See all services', th: 'ดูบริการทั้งหมด', ko: '모든 서비스 보기', 'zh-CN': '查看全部服务', ja: 'すべてのサービス', fr: 'Tous les services', de: 'Alle Angebote', es: 'Todos los servicios', ru: 'Все услуги', it: 'Tutti i servizi', hi: 'सभी सेवाएँ देखें' };
      if (catalogUrl) catalog = { label: allLabels[options.locale ?? 'en'] ?? allLabels.en, url: catalogUrl };
      if (result.mode === 'categories') {
        for (const category of rows(result.categories)) add(category.name, [], [cardBrowseAction('category', str(category.name), details, options.locale)], category.imageUrl);
        break;
      }
      for (const s of rows(result.services)) {
        const optionMoney = (price: unknown, rangedPrice: unknown) => {
          const range = record(rangedPrice);
          const min = money(range.minimum, s.currency);
          const max = money(range.maximum, s.currency);
          return min && max ? `${min}–${max}` : money(price, s.currency);
        };
        const choices = rows(s.options).flatMap(({ durationMin, price, rangedPrice }) =>
          validServiceDuration(durationMin) ? [{ durationMin, price, rangedPrice, label: `${durationMin} ${minutes}` }] : []);
        if (choices.length > 1) {
          add(s.name, choices.map(choice => `${choice.label} · ${optionMoney(choice.price, choice.rangedPrice)}`),
            choices.map(choice => cardBrowseAction('service', str(s.slug), choice.label, options.locale, choice.durationMin)), s.imageUrl, { hasDurationChoices: true });
        } else {
          const single = choices[0];
          add(s.name, [single ? optionMoney(single.price, single.rangedPrice) : optionMoney(s.price, s.rangedPrice), typeof s.durationMin === 'number' ? `${s.durationMin} ${minutes}` : '', str(s.category)],
            [cardBrowseAction('service', str(s.slug), times, options.locale)], s.imageUrl);
        }
      }
      break;
    }
    case 'prepare_booking':
    case 'confirm_booking': {
      kind = 'booking';
      const preparing = trace.name === 'prepare_booking' || result.needsReview === true;
      const amount = money(result.total, result.currency);
      if (!amount || !str(result.checkIn) || !str(result.checkOut)) return;
      add(result.property, [preparing ? proposal : result.status === 'paid' ? paid : pending,
        stayLine(result.checkIn, result.checkOut), `${result.guests} ${guests}`, `${total}: ${amount}`, chatCouponSummary(result.coupon, result.currency, options.locale), str(result.confirmationCode)],
        [preparing ? uri(confirm, str(result.confirmUrl)) : result.status === 'pending_payment' ? uri(pay, str(result.paymentUrl)) : undefined]);
      break;
    }
    case 'preview_coupon': {
      kind = 'quote';
      add(result.property, [stayLine(result.checkIn, result.checkOut), chatCouponSummary(result.coupon, result.currency, options.locale), `${total}: ${money(result.total, result.currency)}`, proposal], [uri(details, str(result.bookingUrl))]);
      break;
    }
    case 'calculate_price': {
      kind = 'quote';
      const range = roomRangeLines(result.range, result.currency, depositLabel);
      const amount = range?.price ?? money(result.directTotal, result.currency);
      if (!amount) return;
      add(result.property, [`${total}: ${amount}`, range?.deposit ?? '', range?.conditions ?? '', proposal], []);
      break;
    }
    case 'prepare_service_booking':
    case 'confirm_service_booking': {
      kind = 'service';
      const preparing = trace.name === 'prepare_service_booking';
      // A family list shows one card item per service, numbered like the text summary. Cards never carry guest names.
      const list = Array.isArray(result.items);
      for (const item of list ? rows(result.items) : [result]) {
        const min = money(item.minimum, item.currency);
        const max = money(item.maximum, item.currency);
        const deposit = money(item.dueNow ?? item.deposit, item.currency);
        const ranged = Boolean(min && max && deposit);
        const amount = ranged ? `${min}–${max}` : money(item.price, item.currency);
        if (!amount) continue;
        const title = list && typeof item.item === 'number' ? `${item.item}. ${str(item.service)}` : item.service;
        // No generic yes button: an old card must never confirm a newer proposal.
        const duration = validServiceDuration(item.durationMin) ? `${item.durationMin} ${minutes}` : '';
        if (ranged) {
          const paymentAction = !preparing && str(item.paymentUrl) ? uri(pay, str(item.paymentUrl)) : undefined;
          add(
            title,
            [
              preparing ? proposal : item.status === 'deposit_paid' ? paid : pending,
              `${day(item.date)} ${str(item.time)}`,
              duration,
              `${amount} · ${depositLabel}: ${deposit}`,
              str(item.conditions),
              preparing ? yes : str(item.confirmationCode),
            ],
            [paymentAction],
          );
        } else {
          add(title, [preparing ? proposal : confirmed, `${day(item.date)} ${str(item.time)}`, duration, `${total}: ${amount}`, atResort,
            preparing ? yes : str(item.confirmationCode)], []);
        }
      }
      break;
    }
    default: return;
  }
  return items.length ? { kind, items, ...(catalog ? { catalog } : {}) } : undefined;
}

/** A later failed read/write must not leave an earlier success card visible. */
export function isCardTool(name: string): boolean {
  return ['list_properties', 'find_available_villas', 'get_property_details', 'list_services', 'calculate_price', 'check_availability', 'check_service_availability',
    'preview_coupon', 'prepare_booking', 'confirm_booking', 'prepare_service_booking', 'confirm_service_booking', 'cancel_booking', 'get_my_bookings'].includes(name);
}
