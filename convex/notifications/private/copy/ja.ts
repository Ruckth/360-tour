import type { AppointmentCopy, StayCopy } from './types';

export const ja: StayCopy = {
	next: 'ご到着前に、改めてご連絡いたします。',
	pay: { subject: '{villa}でのご滞在のお支払い', title: 'ご到着前のお支払い', lead: '{villa}でのご滞在について、{amount}のお支払いが残っています。', button: 'オンラインで支払う' },
	trip: { subject: '{villa}へのご出発の前に', title: 'ご出発の前に', lead: '{villa}でのご滞在は{date}からです。' },
	arrive: { subject: '{villa}へのご到着', title: 'ようこそ', lead: '{villa}でお迎えする準備が整いました。', address: '住所', contact: '連絡先' },
	leave: { subject: '{villa}のチェックアウト', title: 'ご出発の前に', lead: 'チェックアウトは{date}の{time}までです。', late: '直接予約には{time}までの無料レイトチェックアウトが含まれます。' },
	receipt: { subject: '{villa}のお支払い', title: 'お支払い', lead: '{villa}のご滞在の現在のお支払い状況です。' },
	money: { paid: 'お支払い済み', left: '残りのお支払い', refunded: '返金済み', kept: '返金対象外' },
	checkIn: 'チェックインは{date}の{time}からです。',
	card: { text: '海外からお越しですか。タイのデジタル入国カード（TDAC）をご登録ください。無料です。タイ到着前の3日以内にご登録ください。', button: '入国カードを開く' },
	flight: {
		ride: '空港からのお車をご予約いただいています。ドライバーに伝えますので、便名と到着時刻をこのメールへの返信でお知らせください。',
		pickup: 'ご滞在には無料の空港お迎えが含まれています。ご希望の場合は、便名と到着時刻をご返信ください。こちらで手配いたします。',
	},
	changed: { dates: '新しい日程：{checkIn} – {checkOut}（変更前 {wasIn} – {wasOut}）', villa: '新しいヴィラ：{villa}（変更前 {was}）', total: '合計 {total}（変更前 {was}）', time: '新しい時間：{now}（変更前 {was}）', therapist: '新しい担当者：{now}（変更前：{was}）' },
	reference: '予約番号',
	directions: '道順を見る',
	chat: { afterStay: 'ご滞在はいかがでしたか。気になる点も含めて、このチャットでお聞かせください。', afterVisit: '本日のお加減はいかがですか。気になる点も含めて、このチャットでお聞かせください。', help: 'ご質問はこのチャットでお送りください。' },
	chatFlight: {
		ride: '空港からのお車をご予約いただいています。ドライバーに伝えますので、便名と到着時刻をこのトークに送ってください。',
		pickup: 'ご滞在には無料の空港お迎えが含まれています。ご希望の場合は、便名と到着時刻をこのトークに送ってください。こちらで手配いたします。',
		ask: '便名と到着時刻を教えてください。ドライバーに伝えますので、このトークに送ってください。',
	},
};

export const jaAppointments: AppointmentCopy = {
	one: {
		booked: { subject: '{date}のご予約を承りました', title: 'ご予約の確認', lead: '以下の内容でご予約を承りました。' },
		remind: { subject: '{date}のご予約のお知らせ', title: 'ご予約の確認', lead: 'ご予約の日が近づいています。変更をご希望の場合は、このメールにご返信ください。' },
		thanks: { subject: 'ご来店ありがとうございました', title: 'ありがとうございました', lead: 'ご来店ありがとうございました。本日のご気分はいかがですか。' },
		moved: { subject: 'ご予約内容が変更されました', title: 'ご予約の変更', lead: '新しい内容は以下のとおりです。' },
		dropped: { subject: '{date}のご予約はキャンセルされました', title: 'ご予約のキャンセル', lead: 'こちらのご予約はキャンセルされました。別の時間をご希望の場合は、このメールにご返信ください。' },
	},
	many: {
		booked: { subject: '{date}のご予約を承りました', title: 'ご予約の確認', lead: '以下の内容でご予約を承りました。' },
		remind: { subject: '{date}のご予約のお知らせ', title: 'ご予約の確認', lead: 'ご予約の日が近づいています。変更をご希望の場合は、このメールにご返信ください。' },
		thanks: { subject: 'ご来店ありがとうございました', title: 'ありがとうございました', lead: 'ご来店ありがとうございました。本日のご気分はいかがですか。' },
		moved: { subject: 'ご予約内容が変更されました', title: 'ご予約の変更', lead: '新しい内容は以下のとおりです。' },
		dropped: { subject: '{date}のご予約はキャンセルされました', title: 'ご予約のキャンセル', lead: '以下のご予約はキャンセルされました。別の時間をご希望の場合は、このメールにご返信ください。' },
	},
	ride: {
		booked: { subject: '{date}のお迎えを承りました', title: 'お迎えのご予約', lead: 'お迎えのご予約を承りました。' },
		remind: { subject: '{date}のお迎えのお知らせ', title: 'お迎えの確認', lead: 'お迎えの日が近づいています。変更をご希望の場合は、このメールにご返信ください。' },
		moved: { subject: 'お迎えの内容が変更されました', title: 'お迎えの変更', lead: '新しいお迎えの内容は以下のとおりです。' },
		dropped: { subject: '{date}のお迎えはキャンセルされました', title: 'お迎えのキャンセル', lead: 'こちらのお迎えはキャンセルされました。別の時間をご希望の場合は、このメールにご返信ください。' },
	},
	words: {
		service: '内容',
		pickup: 'お迎え',
		day: '日付',
		time: '時間',
		clock: '{time}',
		soonHour: '本日{time}、あと1時間',
		soonHours: '本日{time}、あと{n}時間',
		resortTime: '{time}（サムイ島時間）',
		length: '所要時間',
		minutes: '{n}分',
		extras: '追加オプション',
		therapist: '担当',
		price: '料金',
		where: '場所',
		flight: '便名',
		askFlight: '便名と到着時刻を教えてください。ドライバーに伝えますので、このメールにご返信ください。',
	},
};
