import type { MessageLanguage } from '../../../shared/guestProfileOptions';

/** The one answer to a STOP on WhatsApp. English is the source; the others are drafts a native reader still has to check. */
export const STOP_REPLY: Record<MessageLanguage, string> = {
	en: 'Done. You will get no more booking updates from us on WhatsApp. If we have your email address, they go there. You can still write to us here.',
	th: 'เรียบร้อยแล้ว เราจะไม่ส่งข่าวสารการจองทาง WhatsApp อีก หากเรามีอีเมลของคุณ เราจะส่งไปที่อีเมลแทน คุณยังเขียนถึงเราที่นี่ได้เสมอ',
	'zh-CN': '好的。我们不会再通过 WhatsApp 向您发送预订通知。如果我们有您的电子邮箱，通知会发到那里。您仍然可以在这里给我们留言。',
	ja: '承知しました。今後、WhatsAppでのご予約に関するお知らせはお送りしません。メールアドレスを登録いただいている場合は、メールでお知らせします。こちらへのご連絡は引き続き可能です。',
	ko: '처리되었습니다. 앞으로 WhatsApp으로 예약 안내를 보내지 않습니다. 이메일 주소가 등록되어 있으면 이메일로 보내 드립니다. 이곳으로는 계속 문의하실 수 있습니다.',
	ru: 'Готово. Мы больше не будем присылать сообщения о бронировании в WhatsApp. Если у нас есть ваш e-mail, они придут туда. Вы по-прежнему можете писать нам здесь.',
	de: 'Erledigt. Sie erhalten von uns keine Buchungsnachrichten mehr auf WhatsApp. Wenn wir Ihre E-Mail-Adresse haben, kommen sie dorthin. Sie können uns hier weiterhin schreiben.',
	fr: 'C’est fait. Vous ne recevrez plus de messages de réservation de notre part sur WhatsApp. Si nous avons votre adresse e-mail, ils y seront envoyés. Vous pouvez toujours nous écrire ici.',
	es: 'Hecho. Ya no recibirá de nosotros avisos de su reserva por WhatsApp. Si tenemos su correo electrónico, los enviaremos allí. Puede seguir escribiéndonos aquí.',
	it: 'Fatto. Non riceverà più da noi aggiornamenti sulla prenotazione su WhatsApp. Se abbiamo il Suo indirizzo e-mail, li invieremo lì. Può sempre scriverci qui.',
	hi: 'हो गया। अब हम आपको WhatsApp पर बुकिंग की जानकारी नहीं भेजेंगे। अगर हमारे पास आपका ईमेल पता है, तो जानकारी वहाँ भेजी जाएगी। आप हमें यहाँ अब भी लिख सकते हैं।',
};
