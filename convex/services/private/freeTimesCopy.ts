import type { MessageLanguage } from '../../shared/guestProfileOptions';

/**
 * What staff send a guest who asks for a massage, with times that are free. Nothing is held for them, and the words
 * say so: "free right now". Whole sentences for each language; only names, numbers, prices and times are filled in.
 */
type FreeTimesCopy = {
	/** The massage with its length, where its name doesn't say it. */
	massage: string;
	one: string;
	/** Two or more who start together; `{price}` is for all of them. */
	more: string;
};

export const FREE_TIMES_COPY: Record<MessageLanguage, FreeTimesCopy> = {
	en: { massage: '{name}, {minutes} minutes', one: '{massage}, for one person: {price}.\nFree right now:\n{times}\nTell us what suits you.', more: '{massage}, for {count} people together: {price} in total.\nFree right now:\n{times}\nTell us what suits you.' },
	th: { massage: '{name} {minutes} นาที', one: '{massage} สำหรับ 1 ท่าน ราคา {price}\nเวลาที่ว่างตอนนี้:\n{times}\nสะดวกเวลาไหนแจ้งเราได้เลย', more: '{massage} สำหรับ {count} ท่านพร้อมกัน ราคารวม {price}\nเวลาที่ว่างตอนนี้:\n{times}\nสะดวกเวลาไหนแจ้งเราได้เลย' },
	'zh-CN': { massage: '{name}，{minutes} 分钟', one: '{massage}，1 位：{price}。\n目前有空的时间：\n{times}\n请告诉我们哪个时间方便。', more: '{massage}，{count} 位同时进行：共 {price}。\n目前有空的时间：\n{times}\n请告诉我们哪个时间方便。' },
	ja: { massage: '{name}（{minutes}分）', one: '{massage}、1名様：{price}\n現在空いている時間：\n{times}\nご都合のよい時間をお知らせください。', more: '{massage}、{count}名様同時：合計{price}\n現在空いている時間：\n{times}\nご都合のよい時間をお知らせください。' },
	ko: { massage: '{name} {minutes}분', one: '{massage}, 1명: {price}\n지금 비어 있는 시간:\n{times}\n편하신 시간을 알려 주세요.', more: '{massage}, {count}명 동시 진행: 총 {price}\n지금 비어 있는 시간:\n{times}\n편하신 시간을 알려 주세요.' },
	ru: { massage: '{name}, {minutes} мин', one: '{massage}, для одного человека: {price}.\nСейчас свободно:\n{times}\nНапишите, что вам подходит.', more: '{massage}, для {count} человек одновременно: всего {price}.\nСейчас свободно:\n{times}\nНапишите, что вам подходит.' },
	de: { massage: '{name}, {minutes} Minuten', one: '{massage}, für eine Person: {price}.\nGerade frei:\n{times}\nSchreiben Sie uns, was Ihnen passt.', more: '{massage}, für {count} Personen gleichzeitig: zusammen {price}.\nGerade frei:\n{times}\nSchreiben Sie uns, was Ihnen passt.' },
	fr: { massage: '{name}, {minutes} minutes', one: '{massage}, pour une personne : {price}.\nLibre en ce moment :\n{times}\nDites-nous ce qui vous convient.', more: '{massage}, pour {count} personnes en même temps : {price} au total.\nLibre en ce moment :\n{times}\nDites-nous ce qui vous convient.' },
	es: { massage: '{name}, {minutes} minutos', one: '{massage}, para una persona: {price}.\nLibre ahora mismo:\n{times}\nDinos qué te viene bien.', more: '{massage}, para {count} personas a la vez: {price} en total.\nLibre ahora mismo:\n{times}\nDinos qué te viene bien.' },
	it: { massage: '{name}, {minutes} minuti', one: '{massage}, per una persona: {price}.\nLibero in questo momento:\n{times}\nDicci cosa ti va bene.', more: '{massage}, per {count} persone insieme: {price} in totale.\nLibero in questo momento:\n{times}\nDicci cosa ti va bene.' },
	hi: { massage: '{name}, {minutes} मिनट', one: '{massage}, एक व्यक्ति के लिए: {price}।\nअभी खाली समय:\n{times}\nआपके लिए कौन सा समय ठीक है, हमें बताएँ।', more: '{massage}, {count} लोगों के लिए एक साथ: कुल {price}।\nअभी खाली समय:\n{times}\nआपके लिए कौन सा समय ठीक है, हमें बताएँ।' },
};
