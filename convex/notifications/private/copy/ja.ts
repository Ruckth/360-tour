import type { StayCopy } from './types';

export const ja: StayCopy = {
	next: 'ご到着前に、改めてご連絡いたします。',
	pay: { subject: '{villa}でのご滞在のお支払い', title: 'ご到着前のお支払い', lead: '{villa}でのご滞在について、{amount}のお支払いが残っています。', button: 'オンラインで支払う' },
	trip: { subject: '{villa}へのご出発の前に', title: 'ご出発の前に', lead: '{villa}でのご滞在は{date}からです。' },
	arrive: { subject: '{villa}へのご到着', title: 'ようこそ', lead: '{villa}でお迎えする準備が整いました。', address: '住所', contact: '連絡先' },
	leave: { subject: '{villa}のチェックアウト', title: 'ご出発の前に', lead: 'チェックアウトは{date}の{time}までです。', late: '直接予約には{time}までの無料レイトチェックアウトが含まれます。' },
	checkIn: 'チェックインは{date}の{time}からです。',
	card: { text: '海外からお越しですか。タイのデジタル入国カード（TDAC）をご登録ください。無料です。タイ到着前の3日以内にご登録ください。', button: '入国カードを開く' },
	flight: {
		ride: '空港からのお車をご予約いただいています。ドライバーに伝えますので、便名と到着時刻をこのメールへの返信でお知らせください。',
		pickup: 'ご滞在には無料の空港お迎えが含まれています。ご希望の場合は、便名と到着時刻をご返信ください。こちらで手配いたします。',
	},
};
