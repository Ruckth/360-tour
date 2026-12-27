import type { MessageLanguage } from '../guestProfileOptions';
import type { App } from './types';

/**
 * LINE takes a push and never says whether it arrived, also from someone who blocked us. For a guest's
 * booking message that is like WhatsApp's "sent, not delivered": the next app may repeat it after the wait,
 * and staff see it when nothing else can show that it arrived. Null: as for every other message.
 */
export const unproven = (audience: 'guest' | 'staff', app: App) => audience === 'guest' && app === 'line';

/** What the LINE chat answers. No name, villa, date or sum: whoever typed the code reads it. */
export const LINE_ANSWERS: Record<MessageLanguage, { linked: string; refused: string; stopped: string }> = {
	en: {
		linked: 'Done. Updates about your booking will come to this LINE chat. Send STOP to end them.',
		refused: 'This code doesn’t work. Open your booking page and press “Get updates on LINE” again.',
		stopped: 'Done. You will get no more booking updates from us on LINE. If we have your email address, they go there. You can still write to us here.',
	},
	th: {
		linked: 'เรียบร้อยแล้ว ข่าวสารการจองของคุณจะส่งมาที่แชต LINE นี้ ส่งคำว่า STOP เมื่อไม่ต้องการรับ',
		refused: 'โค้ดนี้ใช้ไม่ได้ กรุณาเปิดหน้าการจองแล้วกด “รับข่าวสารทาง LINE” อีกครั้ง',
		stopped: 'เรียบร้อยแล้ว เราจะไม่ส่งข่าวสารการจองทาง LINE อีก หากเรามีอีเมลของคุณ เราจะส่งไปที่อีเมลแทน คุณยังเขียนถึงเราที่นี่ได้เสมอ',
	},
	'zh-CN': {
		linked: '好的。您的预订通知会发送到此 LINE 聊天。发送 STOP 可停止接收。',
		refused: '此代码无效。请打开您的预订页面，再次点击“在 LINE 上接收通知”。',
		stopped: '好的。我们不会再通过 LINE 向您发送预订通知。如果我们有您的电子邮箱，通知会发到那里。您仍然可以在这里给我们留言。',
	},
	ja: {
		linked: '設定しました。ご予約のお知らせはこのLINEトークに届きます。停止するにはSTOPと送ってください。',
		refused: 'このコードは使えません。ご予約ページを開き、「LINEでお知らせを受け取る」をもう一度押してください。',
		stopped: '承知しました。今後、LINEでのご予約のお知らせはお送りしません。メールアドレスをお預かりしている場合は、メールでお送りします。このトークへのメッセージは引き続き受け付けます。',
	},
	ko: {
		linked: '완료되었습니다. 예약 안내를 이 LINE 채팅으로 보내드립니다. 그만 받으려면 STOP을 보내 주세요.',
		refused: '사용할 수 없는 코드입니다. 예약 페이지를 열고 “LINE으로 안내 받기”를 다시 눌러 주세요.',
		stopped: '처리되었습니다. 앞으로 LINE으로 예약 안내를 보내지 않습니다. 이메일 주소가 있으면 이메일로 보내드립니다. 여기로 언제든 메시지를 보내실 수 있습니다.',
	},
	ru: {
		linked: 'Готово. Сообщения о вашем бронировании будут приходить в этот чат LINE. Чтобы отключить их, отправьте STOP.',
		refused: 'Этот код не работает. Откройте страницу бронирования и ещё раз нажмите «Получать сообщения в LINE».',
		stopped: 'Готово. Мы больше не будем присылать сообщения о бронировании в LINE. Если у нас есть ваш email, мы напишем туда. Вы по-прежнему можете писать нам здесь.',
	},
	de: {
		linked: 'Erledigt. Neuigkeiten zu Ihrer Buchung kommen in diesen LINE-Chat. Senden Sie STOP, um sie zu beenden.',
		refused: 'Dieser Code funktioniert nicht. Öffnen Sie Ihre Buchungsseite und tippen Sie erneut auf „Neuigkeiten auf LINE erhalten“.',
		stopped: 'Erledigt. Sie erhalten auf LINE keine Buchungsnachrichten mehr von uns. Wenn wir Ihre E-Mail-Adresse haben, gehen sie dorthin. Sie können uns hier weiterhin schreiben.',
	},
	fr: {
		linked: 'C’est fait. Les informations sur votre réservation arriveront dans cette discussion LINE. Envoyez STOP pour les arrêter.',
		refused: 'Ce code ne fonctionne pas. Ouvrez la page de votre réservation et appuyez de nouveau sur « Recevoir les infos sur LINE ».',
		stopped: 'C’est fait. Vous ne recevrez plus d’informations de réservation de notre part sur LINE. Si nous avons votre adresse e-mail, elles y seront envoyées. Vous pouvez toujours nous écrire ici.',
	},
	es: {
		linked: 'Listo. Los avisos de su reserva llegarán a este chat de LINE. Envíe STOP para dejar de recibirlos.',
		refused: 'Este código no funciona. Abra la página de su reserva y pulse de nuevo «Recibir avisos en LINE».',
		stopped: 'Listo. No le enviaremos más avisos de reserva por LINE. Si tenemos su correo electrónico, irán allí. Puede seguir escribiéndonos aquí.',
	},
	it: {
		linked: 'Fatto. Gli aggiornamenti sulla prenotazione arriveranno in questa chat LINE. Invii STOP per interromperli.',
		refused: 'Questo codice non funziona. Apra la pagina della prenotazione e tocchi di nuovo «Ricevi aggiornamenti su LINE».',
		stopped: 'Fatto. Non le invieremo più aggiornamenti sulla prenotazione su LINE. Se abbiamo la sua email, arriveranno lì. Può sempre scriverci qui.',
	},
	hi: {
		linked: 'हो गया। आपकी बुकिंग की जानकारी इस LINE चैट में आएगी। बंद करने के लिए STOP भेजें।',
		refused: 'यह कोड काम नहीं करता। अपनी बुकिंग का पेज खोलें और “LINE पर अपडेट पाएँ” फिर से दबाएँ।',
		stopped: 'हो गया। अब आपको LINE पर बुकिंग की जानकारी नहीं भेजी जाएगी। अगर हमारे पास आपका ईमेल है, तो जानकारी वहाँ जाएगी। आप हमें यहाँ लिखते रह सकते हैं।',
	},
};
