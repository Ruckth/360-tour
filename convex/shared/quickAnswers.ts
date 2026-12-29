import type { Doc } from '../_generated/dataModel';
import type { StaticSuggestionKey } from './chatSuggestions';
import { chatMoney, type QuickAnswerLocale } from './conciergeCopy';
import { directLateCheckout, FREE_ARRIVAL_PICKUP_MIN_NIGHTS, guestPolicyFrom, maxDirectDiscount } from './guestPolicy';
import { calculateDirectQuote } from './pricing';
import type { EffectiveSettings } from './siteSettings';
import { satangToBaht } from './money';

/**
 * Answers to the questions a guest can tap instead of type. Each one is put together from the current villa records,
 * Settings and the guest policy, the same facts the concierge reads, so it needs no AI. Never used for typed words,
 * and null whenever a fact is missing or only the concierge can say it well.
 */
type QuickAnswer = { text: string; outcome: 'answered' | 'awaiting_guest' };
type Villa = Pick<Doc<'properties'>, 'slug' | 'name' | 'maxGuests' | 'bedrooms' | 'amenities' | 'pricePerNight' | 'directDiscountPercent' | 'currency' | 'rangedPrice'>;
type Massage = Pick<Doc<'services'>, 'name' | 'currency'> & { options: Array<Pick<NonNullable<Doc<'services'>['options']>[number], 'durationMin' | 'price' | 'rangedPrice'>> };
type Settings = Pick<EffectiveSettings, 'address' | 'businessName' | 'whatsapp' | 'lineId' | 'lineUrl' | 'contactPhone' | 'contactEmail' | 'allInRates' | 'checkInTime' | 'checkOutTime' | 'cancellationPolicy' | 'bookingRules' | 'policyRevision'>;

/** A longer list reads badly in a chat; the concierge picks from it instead. */
const MAX_LISTED = 8;

type Copy = {
  dates: string;
  rates: string; ratesNext: string; allIn: string; perNight: (price: string) => string;
  size: (guests: number, bedrooms: number) => string;
  capacity: string; couple: string; family: string; sendDates: string; groupNext: string;
  direct: string; discount: (percent: string) => string; pickup: (nights: number) => string; lateCheckout: (time: string) => string; basket: string;
  airport: (nights: number) => string;
  tour: string; contact: string; phone: string; email: string;
  massages: string; minutes: string; allServices: string;
  times: (checkIn: string, checkOut: string) => string; address: string; route: string;
};

const COPY: Record<QuickAnswerLocale, Copy> = {
  en: {
    dates: 'Yes. Send me your check-in and check-out dates and how many guests, and I can tell you what is free.',
    rates: 'Our direct rates per night:', ratesNext: 'Send me your dates and the number of guests for the exact total.', allIn: 'VAT and service charge are included.', perNight: price => `${price} per night`,
    size: (guests, bedrooms) => `up to ${guests} guests, ${bedrooms} bedroom${bedrooms === 1 ? '' : 's'}`,
    capacity: 'Each villa sleeps:', couple: 'For two people, our smaller villas fit best:', family: 'For a family or group, our larger villas fit best:', sendDates: 'Which dates are you thinking of?', groupNext: 'How many of you are coming, and on which dates?',
    direct: 'When you book direct with us you get:', discount: percent => `up to ${percent}% off our standard rate`, pickup: nights => `free airport pickup on arrival for stays of ${nights} nights or more`, lateCheckout: time => `free late check-out until ${time}`, basket: 'a welcome basket',
    airport: nights => `Yes. Direct stays of ${nights} nights or more include a free airport pickup on arrival. Other airport rides are our paid transfer service. Would you like its price?`,
    tour: 'Yes. Every villa page has a 360° tour you can look around in.', contact: 'You can reach our team here:', phone: 'Phone', email: 'Email',
    massages: 'Our massages:', minutes: 'min', allServices: 'All services',
    times: (i, o) => `Check-in is from ${i}, and check-out is by ${o}.`,
    address: 'We are at:', route: 'Directions',
  },
  th: {
    dates: 'ได้ครับ ส่งวันเช็กอิน วันเช็กเอาต์ และจำนวนผู้เข้าพักมาได้เลย ผมจะบอกได้ว่าวิลล่าไหนว่างครับ',
    rates: 'ราคาจองตรงต่อคืนครับ:', ratesNext: 'ส่งวันที่เข้าพักและจำนวนผู้เข้าพักมาได้เลยครับ จะได้คิดยอดรวมที่แน่นอนให้', allIn: 'ราคารวม VAT และค่าบริการแล้ว', perNight: price => `คืนละ ${price}`,
    size: (guests, bedrooms) => `พักได้สูงสุด ${guests} คน ${bedrooms} ห้องนอน`,
    capacity: 'แต่ละวิลล่าพักได้ดังนี้ครับ:', couple: 'สำหรับ 2 คน วิลล่าขนาดเล็กเหมาะที่สุดครับ:', family: 'สำหรับครอบครัวหรือกลุ่ม วิลล่าหลังใหญ่เหมาะที่สุดครับ:', sendDates: 'สนใจเข้าพักวันไหนครับ?', groupNext: 'มากันกี่คน และเข้าพักวันไหนครับ?',
    direct: 'เมื่อจองตรงกับเรา คุณจะได้รับ:', discount: percent => `ส่วนลดสูงสุด ${percent}% จากราคาปกติ`, pickup: nights => `รถรับจากสนามบินขามาฟรี เมื่อพัก ${nights} คืนขึ้นไป`, lateCheckout: time => `เช็กเอาต์ช้าฟรีถึง ${time} น.`, basket: 'ตะกร้าต้อนรับ',
    airport: nights => `ได้ครับ จองตรงและพัก ${nights} คืนขึ้นไป มีรถรับจากสนามบินขามาฟรี ส่วนเที่ยวอื่นเป็นบริการรับส่งแบบมีค่าใช้จ่าย ต้องการทราบราคาไหมครับ?`,
    tour: 'ได้ครับ ทุกวิลล่ามีทัวร์ 360° ให้ดูรอบห้องในหน้าของวิลล่านั้น', contact: 'ติดต่อทีมงานได้ทางนี้ครับ:', phone: 'โทร', email: 'อีเมล',
    massages: 'รายการนวดของเราครับ:', minutes: 'นาที', allServices: 'บริการทั้งหมด',
    times: (i, o) => `เช็กอินได้ตั้งแต่ ${i} น. และเช็กเอาต์ภายใน ${o} น. ครับ`,
    address: 'ที่อยู่ของเราครับ:', route: 'เส้นทาง',
  },
  'zh-CN': {
    dates: '可以。请告诉我入住日期、退房日期和入住人数，我就能告诉您哪些别墅有空。',
    rates: '我们的直订每晚价格：', ratesNext: '请告诉我日期和人数，我可以算出准确总价。', allIn: '价格已含增值税和服务费。', perNight: price => `每晚 ${price}`,
    size: (guests, bedrooms) => `最多 ${guests} 人，${bedrooms} 间卧室`,
    capacity: '各别墅可住人数：', couple: '两个人入住，较小的别墅最合适：', family: '家庭或团体入住，较大的别墅最合适：', sendDates: '您想哪几天入住？', groupNext: '你们一共几位？打算哪几天入住？',
    direct: '直接向我们预订可享：', discount: percent => `比标准价最多优惠 ${percent}%`, pickup: nights => `入住 ${nights} 晚及以上，抵达时免费接机`, lateCheckout: time => `免费延迟退房至 ${time}`, basket: '迎宾礼篮',
    airport: nights => `可以。直接预订并入住 ${nights} 晚及以上，抵达时免费接机。其他机场接送为付费服务。需要告诉您价格吗？`,
    tour: '可以。每栋别墅的页面都有 360° 导览，可以环顾各个房间。', contact: '您可以通过以下方式联系我们：', phone: '电话', email: '邮箱',
    massages: '我们的按摩项目：', minutes: '分钟', allServices: '全部服务',
    times: (i, o) => `入住时间为 ${i} 起，退房时间为 ${o} 前。`,
    address: '我们的地址：', route: '路线',
  },
  ja: {
    dates: 'はい。チェックイン日、チェックアウト日、人数をお知らせいただければ、空いているヴィラをご案内できます。',
    rates: '直接予約の1泊料金：', ratesNext: '日程と人数をお知らせいただければ、正確な合計をご案内できます。', allIn: '料金にはVATとサービス料が含まれています。', perNight: price => `1泊 ${price}`,
    size: (guests, bedrooms) => `最大${guests}名、寝室${bedrooms}室`,
    capacity: '各ヴィラの定員：', couple: 'お二人には、小さめのヴィラが最適です：', family: 'ご家族やグループには、大きめのヴィラが最適です：', sendDates: 'ご希望の日程はいつですか？', groupNext: '何名様で、いつのご宿泊ですか？',
    direct: '直接予約の特典：', discount: percent => `通常料金から最大${percent}%割引`, pickup: nights => `${nights}泊以上で到着時の空港お迎え無料`, lateCheckout: time => `${time}まで無料レイトチェックアウト`, basket: 'ウェルカムバスケット',
    airport: nights => `はい。直接予約で${nights}泊以上の場合、到着時の空港お迎えが無料です。それ以外の空港送迎は有料サービスです。料金をご案内しましょうか？`,
    tour: 'はい。各ヴィラのページで360°ツアーをご覧いただけます。', contact: 'こちらからご連絡いただけます：', phone: '電話', email: 'メール',
    massages: 'マッサージメニュー：', minutes: '分', allServices: 'すべてのサービス',
    times: (i, o) => `チェックインは${i}から、チェックアウトは${o}までです。`,
    address: '所在地：', route: '道順',
  },
  ko: {
    dates: '네. 체크인 날짜, 체크아웃 날짜, 인원수를 알려 주시면 예약 가능한 빌라를 안내해 드릴 수 있습니다.',
    rates: '직접 예약 1박 요금입니다:', ratesNext: '날짜와 인원수를 알려 주시면 정확한 총액을 안내해 드릴 수 있습니다.', allIn: 'VAT와 봉사료가 포함된 요금입니다.', perNight: price => `1박 ${price}`,
    size: (guests, bedrooms) => `최대 ${guests}명, 침실 ${bedrooms}개`,
    capacity: '빌라별 최대 인원입니다:', couple: '두 분이라면 작은 빌라가 가장 잘 맞습니다:', family: '가족이나 그룹에는 큰 빌라가 가장 잘 맞습니다:', sendDates: '언제 묵으실 예정인가요?', groupNext: '몇 분이 언제 묵으실 예정인가요?',
    direct: '직접 예약하시면 다음 혜택이 있습니다:', discount: percent => `정상 요금에서 최대 ${percent}% 할인`, pickup: nights => `${nights}박 이상 투숙 시 도착 공항 픽업 무료`, lateCheckout: time => `${time}까지 무료 레이트 체크아웃`, basket: '웰컴 바구니',
    airport: nights => `네. 직접 예약으로 ${nights}박 이상 묵으시면 도착 시 공항 픽업이 무료입니다. 그 외 공항 이동은 유료 서비스입니다. 요금을 알려 드릴까요?`,
    tour: '네. 모든 빌라 페이지에서 360° 투어로 둘러보실 수 있습니다.', contact: '아래로 연락하실 수 있습니다:', phone: '전화', email: '이메일',
    massages: '마사지 메뉴입니다:', minutes: '분', allServices: '전체 서비스',
    times: (i, o) => `체크인은 ${i}부터, 체크아웃은 ${o}까지입니다.`,
    address: '주소입니다:', route: '길찾기',
  },
  fr: {
    dates: 'Oui. Envoyez-moi vos dates d’arrivée et de départ et le nombre de voyageurs, et je pourrai vous dire ce qui est libre.',
    rates: 'Nos tarifs directs par nuit :', ratesNext: 'Envoyez-moi vos dates et le nombre de voyageurs pour le total exact.', allIn: 'TVA et service compris.', perNight: price => `${price} par nuit`,
    size: (guests, bedrooms) => `jusqu’à ${guests} voyageurs, ${bedrooms} chambre${bedrooms === 1 ? '' : 's'}`,
    capacity: 'Capacité de chaque villa :', couple: 'Pour deux personnes, nos plus petites villas conviennent le mieux :', family: 'Pour une famille ou un groupe, nos plus grandes villas conviennent le mieux :', sendDates: 'À quelles dates pensez-vous venir ?', groupNext: 'Combien serez-vous, et à quelles dates ?',
    direct: 'En réservant directement chez nous, vous bénéficiez de :', discount: percent => `jusqu’à ${percent} % de réduction sur notre tarif standard`, pickup: nights => `l’accueil gratuit à l’aéroport à l’arrivée dès ${nights} nuits`, lateCheckout: time => `un départ tardif gratuit jusqu’à ${time}`, basket: 'un panier de bienvenue',
    airport: nights => `Oui. Les séjours réservés en direct de ${nights} nuits ou plus incluent la prise en charge gratuite à l’aéroport à l’arrivée. Les autres trajets sont un service payant. Souhaitez-vous son prix ?`,
    tour: 'Oui. La page de chaque villa propose une visite à 360°.', contact: 'Vous pouvez joindre notre équipe ici :', phone: 'Téléphone', email: 'E-mail',
    massages: 'Nos massages :', minutes: 'min', allServices: 'Tous les services',
    times: (i, o) => `L’arrivée est possible à partir de ${i} et le départ se fait avant ${o}.`,
    address: 'Notre adresse :', route: 'Itinéraire',
  },
  de: {
    dates: 'Ja. Senden Sie mir An- und Abreisedatum und die Anzahl der Gäste, dann kann ich Ihnen sagen, was frei ist.',
    rates: 'Unsere Direktpreise pro Nacht:', ratesNext: 'Senden Sie mir Ihre Daten und die Gästezahl für den genauen Gesamtpreis.', allIn: 'Mehrwertsteuer und Servicegebühr sind enthalten.', perNight: price => `${price} pro Nacht`,
    size: (guests, bedrooms) => `bis zu ${guests} Gäste, ${bedrooms} Schlafzimmer`,
    capacity: 'So viele Gäste passen in jede Villa:', couple: 'Für zwei Personen passen unsere kleineren Villen am besten:', family: 'Für Familien oder Gruppen passen unsere größeren Villen am besten:', sendDates: 'An welche Daten denken Sie?', groupNext: 'Wie viele Personen sind Sie, und wann möchten Sie anreisen?',
    direct: 'Bei Direktbuchung erhalten Sie:', discount: percent => `bis zu ${percent} % Rabatt auf unseren Standardpreis`, pickup: nights => `kostenlose Flughafenabholung bei Ankunft ab ${nights} Nächten`, lateCheckout: time => `kostenlosen späten Check-out bis ${time} Uhr`, basket: 'einen Willkommenskorb',
    airport: nights => `Ja. Direkt gebuchte Aufenthalte ab ${nights} Nächten enthalten eine kostenlose Flughafenabholung bei Ankunft. Andere Flughafenfahrten sind unser kostenpflichtiger Transfer. Möchten Sie den Preis wissen?`,
    tour: 'Ja. Auf jeder Villenseite gibt es eine 360°-Tour.', contact: 'So erreichen Sie unser Team:', phone: 'Telefon', email: 'E-Mail',
    massages: 'Unsere Massagen:', minutes: 'Min.', allServices: 'Alle Angebote',
    times: (i, o) => `Check-in ab ${i} Uhr, Check-out bis ${o} Uhr.`,
    address: 'Unsere Adresse:', route: 'Route',
  },
  es: {
    dates: 'Sí. Envíeme las fechas de entrada y salida y el número de huéspedes, y podré decirle qué está libre.',
    rates: 'Nuestras tarifas directas por noche:', ratesNext: 'Envíeme sus fechas y el número de huéspedes para el total exacto.', allIn: 'IVA y servicio incluidos.', perNight: price => `${price} por noche`,
    size: (guests, bedrooms) => `hasta ${guests} huéspedes, ${bedrooms} dormitorio${bedrooms === 1 ? '' : 's'}`,
    capacity: 'Capacidad de cada villa:', couple: 'Para dos personas, nuestras villas más pequeñas son las más adecuadas:', family: 'Para una familia o grupo, nuestras villas más grandes son las más adecuadas:', sendDates: '¿En qué fechas está pensando?', groupNext: '¿Cuántos son y en qué fechas?',
    direct: 'Al reservar directamente con nosotros obtiene:', discount: percent => `hasta un ${percent} % de descuento sobre nuestra tarifa estándar`, pickup: nights => `recogida gratuita en el aeropuerto a la llegada para estancias de ${nights} noches o más`, lateCheckout: time => `salida tardía gratuita hasta las ${time}`, basket: 'una cesta de bienvenida',
    airport: nights => `Sí. Las estancias directas de ${nights} noches o más incluyen recogida gratuita en el aeropuerto a la llegada. Los demás traslados son un servicio de pago. ¿Quiere saber el precio?`,
    tour: 'Sí. La página de cada villa tiene un tour 360°.', contact: 'Puede contactar con nuestro equipo aquí:', phone: 'Teléfono', email: 'Correo',
    massages: 'Nuestros masajes:', minutes: 'min', allServices: 'Todos los servicios',
    times: (i, o) => `La entrada es a partir de las ${i} y la salida, antes de las ${o}.`,
    address: 'Nuestra dirección:', route: 'Cómo llegar',
  },
  ru: {
    dates: 'Да. Пришлите даты заезда и выезда и число гостей, и я смогу сказать, что свободно.',
    rates: 'Наши прямые цены за ночь:', ratesNext: 'Пришлите даты и число гостей, чтобы узнать точную сумму.', allIn: 'НДС и сервисный сбор включены.', perNight: price => `${price} за ночь`,
    size: (guests, bedrooms) => `гостей: до ${guests}, спален: ${bedrooms}`,
    capacity: 'Вместимость вилл:', couple: 'Для двоих лучше всего подойдут виллы поменьше:', family: 'Для семьи или группы лучше всего подойдут большие виллы:', sendDates: 'На какие даты вы планируете поездку?', groupNext: 'Сколько вас будет и на какие даты?',
    direct: 'При прямом бронировании вы получаете:', discount: percent => `скидку до ${percent}% от стандартной цены`, pickup: nights => `бесплатную встречу в аэропорту по прибытии (ночей: от ${nights})`, lateCheckout: time => `бесплатный поздний выезд до ${time}`, basket: 'приветственную корзину',
    airport: nights => `Да. При прямом бронировании (ночей: от ${nights}) встреча в аэропорту по прибытии бесплатна. Остальные поездки в аэропорт — платный трансфер. Подсказать цену?`,
    tour: 'Да. На странице каждой виллы есть тур 360°.', contact: 'С нашей командой можно связаться здесь:', phone: 'Телефон', email: 'Эл. почта',
    massages: 'Наши массажи:', minutes: 'мин', allServices: 'Все услуги',
    times: (i, o) => `Заезд с ${i}, выезд до ${o}.`,
    address: 'Наш адрес:', route: 'Маршрут',
  },
  it: {
    dates: 'Sì. Mandami le date di check-in e check-out e il numero di ospiti, e potrò dirti cosa è libero.',
    rates: 'Le nostre tariffe dirette per notte:', ratesNext: 'Mandami le date e il numero di ospiti per il totale esatto.', allIn: 'IVA e servizio inclusi.', perNight: price => `${price} a notte`,
    size: (guests, bedrooms) => `fino a ${guests} ospiti, ${bedrooms === 1 ? '1 camera' : `${bedrooms} camere`} da letto`,
    capacity: 'Capienza di ogni villa:', couple: 'Per due persone, le nostre ville più piccole sono le più adatte:', family: 'Per una famiglia o un gruppo, le nostre ville più grandi sono le più adatte:', sendDates: 'A quali date stai pensando?', groupNext: 'In quanti siete e in quali date?',
    direct: 'Prenotando direttamente con noi hai:', discount: percent => `fino al ${percent}% di sconto sulla tariffa standard`, pickup: nights => `trasferimento gratuito dall’aeroporto all’arrivo per soggiorni di ${nights} notti o più`, lateCheckout: time => `check-out posticipato gratuito fino alle ${time}`, basket: 'un cesto di benvenuto',
    airport: nights => `Sì. I soggiorni diretti di ${nights} notti o più includono il trasferimento gratuito dall’aeroporto all’arrivo. Gli altri tragitti sono un servizio a pagamento. Vuoi sapere il prezzo?`,
    tour: 'Sì. La pagina di ogni villa ha un tour a 360°.', contact: 'Puoi contattare il nostro team qui:', phone: 'Telefono', email: 'Email',
    massages: 'I nostri massaggi:', minutes: 'min', allServices: 'Tutti i servizi',
    times: (i, o) => `Il check-in è dalle ${i} e il check-out entro le ${o}.`,
    address: 'Il nostro indirizzo:', route: 'Indicazioni',
  },
  hi: {
    dates: 'हाँ। चेक-इन और चेक-आउट की तारीखें और मेहमानों की संख्या भेजें, फिर मैं बता सकता हूँ कि कौन सा विला खाली है।',
    rates: 'सीधी बुकिंग की प्रति रात दरें:', ratesNext: 'सही कुल राशि के लिए तारीखें और मेहमानों की संख्या भेजें।', allIn: 'VAT और सेवा शुल्क शामिल हैं।', perNight: price => `${price} प्रति रात`,
    size: (guests, bedrooms) => `अधिकतम ${guests} मेहमान, ${bedrooms} बेडरूम`,
    capacity: 'हर विला में इतने लोग रह सकते हैं:', couple: 'दो लोगों के लिए हमारे छोटे विला सबसे अच्छे हैं:', family: 'परिवार या समूह के लिए हमारे बड़े विला सबसे अच्छे हैं:', sendDates: 'आप किन तारीखों के बारे में सोच रहे हैं?', groupNext: 'आप कितने लोग हैं और किन तारीखों पर आएंगे?',
    direct: 'हमसे सीधे बुक करने पर आपको मिलता है:', discount: percent => `हमारी सामान्य दर पर ${percent}% तक की छूट`, pickup: nights => `${nights} या अधिक रातों के लिए आगमन पर मुफ्त एयरपोर्ट पिकअप`, lateCheckout: time => `${time} तक मुफ्त लेट चेक-आउट`, basket: 'स्वागत टोकरी',
    airport: nights => `हाँ। ${nights} या अधिक रातों की सीधी बुकिंग में आगमन पर एयरपोर्ट पिकअप मुफ्त है। बाकी एयरपोर्ट यात्राएँ सशुल्क सेवा हैं। क्या आप कीमत जानना चाहेंगे?`,
    tour: 'हाँ। हर विला के पेज पर 360° टूर है।', contact: 'आप हमारी टीम से यहाँ संपर्क कर सकते हैं:', phone: 'फ़ोन', email: 'ईमेल',
    massages: 'हमारी मालिश सेवाएँ:', minutes: 'मिनट', allServices: 'सभी सेवाएँ',
    times: (i, o) => `चेक-इन ${i} से है और चेक-आउट ${o} तक।`,
    address: 'हमारा पता:', route: 'रास्ता',
  },
};

const lines = (...rows: Array<string | null | undefined>) => rows.filter(Boolean).join('\n');
const bullet = (text: string) => `- ${text}`;

/** What one night costs when booked direct; a range where staff set the final price. */
function nightlyRate(villa: Villa) {
  if (villa.rangedPrice) return `${chatMoney(satangToBaht(villa.rangedPrice.minimum), villa.currency)}–${chatMoney(satangToBaht(villa.rangedPrice.maximum), villa.currency)}`;
  return chatMoney(satangToBaht(calculateDirectQuote(villa, 1).directTotal), villa.currency);
}
function serviceRate(option: Massage['options'][number], currency: string) {
  const price = (satang: number) => chatMoney(satangToBaht(satang), currency);
  return option.rangedPrice ? `${price(option.rangedPrice.minimum)}–${price(option.rangedPrice.maximum)}` : price(option.price);
}
/** A Google Maps search for the resort's name and address. Brackets and quotes are encoded so the whole address stays one link. */
const mapLink = (settings: Settings) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${settings.businessName}, ${settings.address.trim()}`)
  .replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)}`;
const startingPrice = (villa: Villa) => villa.rangedPrice?.minimum ?? calculateDirectQuote(villa, 1).directTotal;

/**
 * Questions with no fixed answer, so no records need reading: written policies and distances are quoted from Settings and
 * approved facts, and amenities are saved in English, which the concierge translates for everyone else.
 */
export const needsConcierge = (question: StaticSuggestionKey, locale: string) =>
  question === 'cancellation' || question === 'location' || (question === 'amenitiesIncluded' && locale !== 'en');

export function quickAnswer(question: StaticSuggestionKey, input: {
  villas: Villa[]; settings: Settings; locale: string;
  /** The villa whose page the guest is on. */
  propertySlug?: string;
  /** Set where the guest has no buttons under the reply and needs a link. */
  siteUrl?: string;
  /** For the massage chip: the massages on sale, and where the services page is. */
  massages?: Massage[];
  pageUrl?: string;
}): QuickAnswer | null {
  const { villas, settings, locale } = input;
  const copy = (COPY as Partial<Record<string, Copy>>)[locale];
  if (!copy || needsConcierge(question, locale)) return null;
  const answered = (text: string): QuickAnswer => ({ text, outcome: 'answered' });
  const asks = (text: string): QuickAnswer => ({ text, outcome: 'awaiting_guest' });
  const here = villas.find(villa => villa.slug === input.propertySlug);
  const suggest = (picked: Villa[], intro: string, next: string) => picked.length
    ? asks(lines(intro, ...picked.map(villa => bullet(`${villa.name}: ${copy.size(villa.maxGuests, villa.bedrooms)}, ${copy.perNight(nightlyRate(villa))}`)), next)) : null;
  switch (question) {
    case 'availability': return asks(copy.dates);
    case 'totalPrice': {
      const priced = here ? [here] : villas;
      if (!priced.length || priced.length > MAX_LISTED) return null;
      return asks(lines(copy.rates, ...priced.map(villa => bullet(`${villa.name}: ${nightlyRate(villa)}`)), settings.allInRates ? copy.allIn : null, copy.ratesNext));
    }
    case 'guests': return villas.length && villas.length <= MAX_LISTED
      ? answered(lines(copy.capacity, ...villas.map(villa => bullet(`${villa.name}: ${copy.size(villa.maxGuests, villa.bedrooms)}`)))) : null;
    case 'couple': return suggest(villas.filter(villa => villa.maxGuests >= 2).sort((a, b) => a.maxGuests - b.maxGuests || startingPrice(a) - startingPrice(b)).slice(0, 2), copy.couple, copy.sendDates);
    case 'family': return suggest(villas.filter(villa => villa.maxGuests > 2).sort((a, b) => b.maxGuests - a.maxGuests || startingPrice(a) - startingPrice(b)).slice(0, 2), copy.family, copy.groupNext);
    case 'direct': {
      const discount = maxDirectDiscount(here ? [here] : villas) / 100;
      const late = directLateCheckout(guestPolicyFrom(settings).checkOutLocal);
      return answered(lines(copy.direct, ...[discount > 0 ? copy.discount(String(discount)) : null, copy.pickup(FREE_ARRIVAL_PICKUP_MIN_NIGHTS), late ? copy.lateCheckout(late) : null, copy.basket]
        .filter(perk => perk !== null).map(bullet), settings.allInRates ? copy.allIn : null));
    }
    case 'airport': return asks(copy.airport(FREE_ARRIVAL_PICKUP_MIN_NIGHTS));
    case 'tour': return villas.length ? answered(lines(copy.tour, input.siteUrl ? `${input.siteUrl.replace(/\/+$/, '')}/${here ? `rooms/${here.slug}` : '#villas'}` : null)) : null;
    case 'contact': {
      const ways = [['WhatsApp', settings.whatsapp], ['LINE', settings.lineUrl || settings.lineId], [copy.phone, settings.contactPhone], [copy.email, settings.contactEmail]].filter(([, value]) => value?.trim());
      return ways.length ? answered(lines(copy.contact, ...ways.map(([label, value]) => bullet(`${label}: ${value}`)))) : null;
    }
    case 'amenitiesIncluded': {
      if (!villas.length) return null;
      const shared = here ? here.amenities : villas[0].amenities.filter(amenity => villas.every(villa => villa.amenities.includes(amenity)));
      return shared.length ? answered(`${here ? `${here.name} includes` : 'Every villa includes'}: ${shared.join(', ')}.`) : null;
    }
    case 'spa': {
      if (!input.massages?.length) return null;
      const page = input.pageUrl && `${input.pageUrl.replace(/\/+$/, '')}${locale === 'en' ? '' : `/${locale}`}/services`;
      return answered(lines(copy.massages, ...input.massages.map(massage => bullet(`${massage.name}: ${massage.options.map(option => `${option.durationMin} ${copy.minutes} ${serviceRate(option, massage.currency)}`).join(' · ')}`)),
        page ? `${copy.allServices}: ${page}` : null));
    }
    case 'times': return answered(copy.times(settings.checkInTime, settings.checkOutTime));
    case 'directions': return settings.address.trim() ? answered(lines(copy.address, settings.address.trim(), `${copy.route}: ${mapLink(settings)}`)) : null;
    case 'cancellation': case 'location': return null;
  }
}
