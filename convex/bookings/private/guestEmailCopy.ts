import type { MessageLanguage } from '../../shared/guestProfileOptions';

/**
 * Guest email text (shop plan W5a-1) in the 11 site languages, for the outbox's booking emails. English
 * is the fallback for a stay with no saved language. `{name}`, `{villa}` and the amounts are filled in by
 * guestEmailLayout.ts (escaped for the HTML part). Transactional only: nothing here sells anything.
 */
export type GuestEmailCopy = {
	hi: string; myTrip: string; villa: string; checkIn: string; checkOut: string; nights: string; guests: string; total: string; help: string;
	confirmed: { subject: string; title: string; lead: string; next: string };
	/** A confirmed stay with part of its price paid: what came, what is left and where to pay it. */
	partPaid: { title: string; lead: string; pay: string };
	cancelled: { subject: string; title: string; lead: string; refund: string };
	updated: { subject: string; title: string; lead: string; range: string; deposit: string; paid: string; condition: string; balance: string; review: string; reviewFinal: string };
	/** The guest's code took nothing off the final price of a price-range stay; `better`: their direct rate saves them more. */
	codeNotUsed: { any: string; better: string };
	preArrival: { subject: string; title: string; lead: string };
	postStay: { subject: string; title: string; lead: string };
};

export const GUEST_EMAIL_COPY: Record<MessageLanguage, GuestEmailCopy> = {
	en: {
		hi: 'Hi {name},', myTrip: 'Open My trip', villa: 'Villa', checkIn: 'Check-in', checkOut: 'Check-out', nights: 'Nights', guests: 'Guests', total: 'Total',
		help: 'Questions? Reply to this email and we will help.',
		confirmed: { subject: 'Your stay at {villa} is confirmed', title: "You're booked", lead: 'Thank you. Your stay at {villa} is confirmed.', next: 'We will email you again a few days before you arrive.' },
		partPaid: { title: 'Confirmed, part paid', lead: 'Thank you. We received {received} and your stay at {villa} is confirmed. {left} is still to pay.', pay: 'Pay the rest' },
		cancelled: { subject: 'Your booking at {villa} is cancelled', title: 'Booking cancelled', lead: 'Your booking at {villa} has been cancelled.', refund: 'Your dates were unavailable when your deposit arrived, so we returned {amount} to your original payment method.' },
		updated: { subject: 'Your booking at {villa} was updated', title: 'Booking updated', lead: 'Here are the current details of your stay. If anything looks wrong, reply to this email.', range: 'Stay price range', deposit: 'Deposit due now', paid: 'Paid so far', condition: 'Pricing condition', balance: 'Balance due', review: 'Review the updated offer', reviewFinal: 'Review the final price and pay' },
		codeNotUsed: { any: 'Your code {code} could not be used on this price.', better: 'We did not use your code {code}: your direct rate is already better.' },
		preArrival: { subject: 'Your stay at {villa} is coming up', title: 'See you soon', lead: 'We look forward to welcoming you to {villa}.' },
		postStay: { subject: 'Thank you for staying at {villa}', title: 'Thank you for staying with us', lead: 'We hope you enjoyed your stay at {villa}. Reply to this email any time to tell us how it went.' },
	},
	th: {
		hi: 'สวัสดีคุณ {name}', myTrip: 'เปิด ทริปของฉัน', villa: 'วิลล่า', checkIn: 'เช็กอิน', checkOut: 'เช็กเอาต์', nights: 'จำนวนคืน', guests: 'จำนวนผู้เข้าพัก', total: 'ยอดรวม',
		help: 'มีคำถามหรือไม่ ตอบกลับอีเมลนี้ได้เลย เรายินดีช่วยเหลือ',
		confirmed: { subject: 'ยืนยันการเข้าพักที่ {villa} แล้ว', title: 'จองเรียบร้อยแล้ว', lead: 'ขอบคุณ การเข้าพักของคุณที่ {villa} ได้รับการยืนยันแล้ว', next: 'เราจะส่งอีเมลถึงคุณอีกครั้งก่อนวันเข้าพักไม่กี่วัน' },
		partPaid: { title: 'ยืนยันแล้ว ชำระบางส่วน', lead: 'ขอบคุณ เราได้รับเงิน {received} แล้ว และการเข้าพักของคุณที่ {villa} ได้รับการยืนยันแล้ว ยังเหลือยอดที่ต้องชำระอีก {left}', pay: 'ชำระส่วนที่เหลือ' },
		cancelled: { subject: 'การจองที่ {villa} ถูกยกเลิกแล้ว', title: 'ยกเลิกการจองแล้ว', lead: 'การจองของคุณที่ {villa} ถูกยกเลิกแล้ว', refund: 'วันที่คุณเลือกไม่ว่างแล้วเมื่อเราได้รับเงินมัดจำ เราจึงคืนเงิน {amount} ไปยังช่องทางชำระเงินเดิมของคุณ' },
		updated: { subject: 'การจองที่ {villa} มีการเปลี่ยนแปลง', title: 'อัปเดตการจองแล้ว', lead: 'นี่คือรายละเอียดล่าสุดของการเข้าพัก หากมีข้อมูลใดไม่ถูกต้อง โปรดตอบกลับอีเมลนี้', range: 'ช่วงราคาที่พัก', deposit: 'มัดจำที่ต้องชำระตอนนี้', paid: 'ชำระแล้ว', condition: 'เงื่อนไขราคา', balance: 'ยอดคงเหลือที่ต้องชำระ', review: 'ดูข้อเสนอที่อัปเดต', reviewFinal: 'ดูราคาสุดท้ายและชำระเงิน' },
		codeNotUsed: { any: 'โค้ด {code} ของคุณใช้กับราคานี้ไม่ได้', better: 'เราไม่ได้ใช้โค้ด {code} เพราะราคาจองตรงของคุณคุ้มกว่าอยู่แล้ว' },
		preArrival: { subject: 'ใกล้ถึงวันเข้าพักที่ {villa} แล้ว', title: 'แล้วพบกันเร็วๆ นี้', lead: 'เราตั้งตารอต้อนรับคุณที่ {villa}' },
		postStay: { subject: 'ขอบคุณที่เข้าพักที่ {villa}', title: 'ขอบคุณที่เข้าพักกับเรา', lead: 'หวังว่าคุณจะมีความสุขกับการเข้าพักที่ {villa} ตอบกลับอีเมลนี้ได้ทุกเมื่อเพื่อเล่าให้เราฟัง' },
	},
	'zh-CN': {
		hi: '{name}，您好：', myTrip: '打开“我的行程”', villa: '别墅', checkIn: '入住', checkOut: '退房', nights: '晚数', guests: '人数', total: '总计',
		help: '有疑问？直接回复此邮件，我们乐意为您解答。',
		confirmed: { subject: '您在 {villa} 的入住已确认', title: '预订成功', lead: '感谢您！您在 {villa} 的入住已确认。', next: '我们会在您抵达前几天再次给您发邮件。' },
		partPaid: { title: '已确认，已付部分款项', lead: '感谢您！我们已收到 {received}，您在 {villa} 的入住已确认。还需支付 {left}。', pay: '支付余款' },
		cancelled: { subject: '您在 {villa} 的预订已取消', title: '预订已取消', lead: '您在 {villa} 的预订已取消。', refund: '您的定金到账时所选日期已无空房，因此我们已将 {amount} 退回您的原付款方式。' },
		updated: { subject: '您在 {villa} 的预订已更新', title: '预订已更新', lead: '以下是您入住的最新信息。如有任何不对，请回复此邮件。', range: '住宿价格区间', deposit: '现需支付的定金', paid: '已支付', condition: '价格条件', balance: '待付余额', review: '查看更新后的报价', reviewFinal: '查看最终价格并付款' },
		codeNotUsed: { any: '您的优惠码 {code} 无法用于此价格。', better: '我们未使用您的优惠码 {code}：您的直订价格已经更优惠。' },
		preArrival: { subject: '您在 {villa} 的入住即将到来', title: '期待与您见面', lead: '我们期待在 {villa} 迎接您。' },
		postStay: { subject: '感谢您入住 {villa}', title: '感谢您的光临', lead: '希望您在 {villa} 度过了愉快的时光。欢迎随时回复此邮件，告诉我们您的感受。' },
	},
	ja: {
		hi: '{name} 様', myTrip: 'マイトリップを開く', villa: 'ヴィラ', checkIn: 'チェックイン', checkOut: 'チェックアウト', nights: '泊数', guests: '人数', total: '合計',
		help: 'ご不明な点は、このメールにご返信ください。',
		confirmed: { subject: '{villa}のご予約が確定しました', title: 'ご予約が確定しました', lead: 'ありがとうございます。{villa}でのご滞在が確定しました。', next: 'ご到着の数日前に、改めてメールをお送りします。' },
		partPaid: { title: 'ご予約確定・一部お支払い済み', lead: 'ありがとうございます。{received}を受領し、{villa}でのご滞在が確定しました。残りのお支払いは{left}です。', pay: '残額を支払う' },
		cancelled: { subject: '{villa}のご予約はキャンセルされました', title: 'ご予約のキャンセル', lead: '{villa}のご予約はキャンセルされました。', refund: 'デポジットの入金時にご希望の日程が埋まっていたため、{amount}を元のお支払い方法に返金しました。' },
		updated: { subject: '{villa}のご予約内容が変更されました', title: 'ご予約内容の変更', lead: '現在のご予約内容は以下のとおりです。誤りがあれば、このメールにご返信ください。', range: 'ご滞在の料金幅', deposit: '今お支払いいただくデポジット', paid: 'お支払い済み', condition: '料金の条件', balance: '残額', review: '更新されたご提案を見る', reviewFinal: '最終料金を確認して支払う' },
		codeNotUsed: { any: 'コード {code} はこの料金にはご利用いただけませんでした。', better: 'コード {code} は使用していません。直接予約料金のほうがお得です。' },
		preArrival: { subject: '{villa}でのご滞在が近づいています', title: 'まもなくお会いできます', lead: '{villa}でお待ちしております。' },
		postStay: { subject: '{villa}にご滞在いただきありがとうございました', title: 'ご滞在ありがとうございました', lead: '{villa}でのご滞在を楽しんでいただけたなら幸いです。ご感想があれば、いつでもこのメールにご返信ください。' },
	},
	ko: {
		hi: '{name}님, 안녕하세요.', myTrip: '내 여행 열기', villa: '빌라', checkIn: '체크인', checkOut: '체크아웃', nights: '박', guests: '인원', total: '합계',
		help: '궁금한 점이 있으면 이 이메일에 회신해 주세요.',
		confirmed: { subject: '{villa} 숙박이 확정되었습니다', title: '예약이 완료되었습니다', lead: '감사합니다. {villa} 숙박이 확정되었습니다.', next: '도착 며칠 전에 다시 이메일을 보내 드리겠습니다.' },
		partPaid: { title: '예약 확정, 일부 결제됨', lead: '감사합니다. {received}을(를) 받았으며 {villa} 숙박이 확정되었습니다. 아직 {left}을(를) 더 결제하셔야 합니다.', pay: '남은 금액 결제' },
		cancelled: { subject: '{villa} 예약이 취소되었습니다', title: '예약 취소', lead: '{villa} 예약이 취소되었습니다.', refund: '보증금이 도착했을 때 선택하신 날짜가 이미 마감되어, {amount}을(를) 원래 결제 수단으로 환불했습니다.' },
		updated: { subject: '{villa} 예약이 변경되었습니다', title: '예약 변경', lead: '현재 숙박 정보는 다음과 같습니다. 잘못된 내용이 있으면 이 이메일에 회신해 주세요.', range: '숙박 요금 범위', deposit: '지금 결제할 보증금', paid: '결제 완료 금액', condition: '요금 조건', balance: '남은 금액', review: '변경된 제안 보기', reviewFinal: '최종 요금 확인 및 결제' },
		codeNotUsed: { any: '쿠폰 코드 {code}은(는) 이 요금에 사용할 수 없었습니다.', better: '쿠폰 코드 {code}은(는) 사용하지 않았습니다. 직접 예약 요금이 이미 더 유리합니다.' },
		preArrival: { subject: '{villa} 숙박이 곧 시작됩니다', title: '곧 뵙겠습니다', lead: '{villa}에서 뵙기를 기다리고 있습니다.' },
		postStay: { subject: '{villa}에 머물러 주셔서 감사합니다', title: '머물러 주셔서 감사합니다', lead: '{villa}에서 즐거운 시간을 보내셨기를 바랍니다. 소감은 언제든 이 이메일에 회신해 알려 주세요.' },
	},
	ru: {
		hi: 'Здравствуйте, {name}!', myTrip: 'Открыть «Моя поездка»', villa: 'Вилла', checkIn: 'Заезд', checkOut: 'Выезд', nights: 'Ночей', guests: 'Гостей', total: 'Итого',
		help: 'Есть вопросы? Просто ответьте на это письмо, и мы поможем.',
		confirmed: { subject: 'Ваше проживание в {villa} подтверждено', title: 'Бронирование подтверждено', lead: 'Спасибо! Ваше проживание в {villa} подтверждено.', next: 'Мы напишем вам ещё раз за несколько дней до приезда.' },
		partPaid: { title: 'Подтверждено, оплачено частично', lead: 'Спасибо! Мы получили {received}, ваше проживание в {villa} подтверждено. Осталось оплатить {left}.', pay: 'Оплатить остаток' },
		cancelled: { subject: 'Ваше бронирование в {villa} отменено', title: 'Бронирование отменено', lead: 'Ваше бронирование в {villa} отменено.', refund: 'Когда поступил ваш депозит, выбранные даты были уже заняты, поэтому мы вернули {amount} на исходный способ оплаты.' },
		updated: { subject: 'Ваше бронирование в {villa} изменено', title: 'Бронирование изменено', lead: 'Вот актуальные данные вашего проживания. Если что-то не так, ответьте на это письмо.', range: 'Диапазон цены проживания', deposit: 'Депозит к оплате сейчас', paid: 'Уже оплачено', condition: 'Условие цены', balance: 'Остаток к оплате', review: 'Посмотреть обновлённое предложение', reviewFinal: 'Посмотреть итоговую цену и оплатить' },
		codeNotUsed: { any: 'Ваш код {code} нельзя применить к этой цене.', better: 'Мы не применили ваш код {code}: ваш прямой тариф уже выгоднее.' },
		preArrival: { subject: 'Скоро ваше проживание в {villa}', title: 'До скорой встречи', lead: 'Мы с нетерпением ждём вас в {villa}.' },
		postStay: { subject: 'Спасибо, что остановились в {villa}', title: 'Спасибо, что были с нами', lead: 'Надеемся, вам понравилось в {villa}. Ответьте на это письмо в любое время и расскажите, как всё прошло.' },
	},
	de: {
		hi: 'Hallo {name},', myTrip: '„Meine Reise“ öffnen', villa: 'Villa', checkIn: 'Check-in', checkOut: 'Check-out', nights: 'Nächte', guests: 'Gäste', total: 'Gesamt',
		help: 'Fragen? Antworten Sie einfach auf diese E-Mail, wir helfen gern.',
		confirmed: { subject: 'Ihr Aufenthalt in {villa} ist bestätigt', title: 'Ihre Buchung steht', lead: 'Vielen Dank. Ihr Aufenthalt in {villa} ist bestätigt.', next: 'Wir schreiben Ihnen ein paar Tage vor Ihrer Anreise noch einmal.' },
		partPaid: { title: 'Bestätigt, teilweise bezahlt', lead: 'Vielen Dank. Wir haben {received} erhalten und Ihr Aufenthalt in {villa} ist bestätigt. {left} sind noch offen.', pay: 'Rest bezahlen' },
		cancelled: { subject: 'Ihre Buchung in {villa} ist storniert', title: 'Buchung storniert', lead: 'Ihre Buchung in {villa} wurde storniert.', refund: 'Als Ihre Anzahlung einging, waren Ihre Daten nicht mehr frei. Wir haben {amount} an Ihre ursprüngliche Zahlungsart zurückerstattet.' },
		updated: { subject: 'Ihre Buchung in {villa} wurde geändert', title: 'Buchung geändert', lead: 'Hier sind die aktuellen Angaben zu Ihrem Aufenthalt. Falls etwas nicht stimmt, antworten Sie auf diese E-Mail.', range: 'Preisspanne des Aufenthalts', deposit: 'Jetzt fällige Anzahlung', paid: 'Bisher bezahlt', condition: 'Preisbedingung', balance: 'Offener Betrag', review: 'Geändertes Angebot ansehen', reviewFinal: 'Endpreis ansehen und bezahlen' },
		codeNotUsed: { any: 'Ihr Code {code} konnte für diesen Preis nicht genutzt werden.', better: 'Wir haben Ihren Code {code} nicht genutzt: Ihr Direktpreis ist bereits günstiger.' },
		preArrival: { subject: 'Ihr Aufenthalt in {villa} steht bevor', title: 'Bis bald', lead: 'Wir freuen uns darauf, Sie in {villa} willkommen zu heißen.' },
		postStay: { subject: 'Danke für Ihren Aufenthalt in {villa}', title: 'Danke, dass Sie bei uns waren', lead: 'Wir hoffen, Sie hatten eine schöne Zeit in {villa}. Antworten Sie gern jederzeit auf diese E-Mail und erzählen Sie uns, wie es war.' },
	},
	fr: {
		hi: 'Bonjour {name},', myTrip: 'Ouvrir Mon voyage', villa: 'Villa', checkIn: 'Arrivée', checkOut: 'Départ', nights: 'Nuits', guests: 'Voyageurs', total: 'Total',
		help: 'Des questions ? Répondez simplement à cet e-mail, nous vous aiderons.',
		confirmed: { subject: 'Votre séjour à {villa} est confirmé', title: 'C’est réservé', lead: 'Merci. Votre séjour à {villa} est confirmé.', next: 'Nous vous écrirons de nouveau quelques jours avant votre arrivée.' },
		partPaid: { title: 'Confirmé, payé en partie', lead: 'Merci. Nous avons reçu {received} et votre séjour à {villa} est confirmé. Il reste {left} à régler.', pay: 'Régler le reste' },
		cancelled: { subject: 'Votre réservation à {villa} est annulée', title: 'Réservation annulée', lead: 'Votre réservation à {villa} a été annulée.', refund: 'Vos dates n’étaient plus disponibles à la réception de votre acompte. Nous avons remboursé {amount} sur votre moyen de paiement d’origine.' },
		updated: { subject: 'Votre réservation à {villa} a été modifiée', title: 'Réservation modifiée', lead: 'Voici les informations à jour de votre séjour. Si quelque chose ne va pas, répondez à cet e-mail.', range: 'Fourchette de prix du séjour', deposit: 'Acompte à régler maintenant', paid: 'Déjà payé', condition: 'Condition de prix', balance: 'Solde à régler', review: 'Voir l’offre mise à jour', reviewFinal: 'Voir le prix final et payer' },
		codeNotUsed: { any: 'Votre code {code} n’a pas pu être utilisé pour ce prix.', better: 'Nous n’avons pas utilisé votre code {code} : votre tarif direct est déjà meilleur.' },
		preArrival: { subject: 'Votre séjour à {villa} approche', title: 'À très bientôt', lead: 'Nous avons hâte de vous accueillir à {villa}.' },
		postStay: { subject: 'Merci d’avoir séjourné à {villa}', title: 'Merci de votre séjour', lead: 'Nous espérons que vous avez apprécié votre séjour à {villa}. Répondez à cet e-mail quand vous voulez pour nous raconter.' },
	},
	es: {
		hi: 'Hola, {name}:', myTrip: 'Abrir Mi viaje', villa: 'Villa', checkIn: 'Llegada', checkOut: 'Salida', nights: 'Noches', guests: 'Huéspedes', total: 'Total',
		help: '¿Tienes preguntas? Responde a este correo y te ayudamos.',
		confirmed: { subject: 'Tu estancia en {villa} está confirmada', title: 'Reserva confirmada', lead: 'Gracias. Tu estancia en {villa} está confirmada.', next: 'Te escribiremos de nuevo unos días antes de tu llegada.' },
		partPaid: { title: 'Confirmada, pagada en parte', lead: 'Gracias. Hemos recibido {received} y tu estancia en {villa} está confirmada. Quedan {left} por pagar.', pay: 'Pagar el resto' },
		cancelled: { subject: 'Tu reserva en {villa} está cancelada', title: 'Reserva cancelada', lead: 'Tu reserva en {villa} se ha cancelado.', refund: 'Cuando llegó tu depósito, tus fechas ya no estaban disponibles, así que te hemos devuelto {amount} a tu método de pago original.' },
		updated: { subject: 'Tu reserva en {villa} ha cambiado', title: 'Reserva actualizada', lead: 'Estos son los datos actuales de tu estancia. Si algo no está bien, responde a este correo.', range: 'Rango de precio de la estancia', deposit: 'Depósito a pagar ahora', paid: 'Pagado hasta ahora', condition: 'Condición del precio', balance: 'Saldo pendiente', review: 'Ver la oferta actualizada', reviewFinal: 'Ver el precio final y pagar' },
		codeNotUsed: { any: 'Tu código {code} no se pudo usar con este precio.', better: 'No hemos usado tu código {code}: tu tarifa directa ya es mejor.' },
		preArrival: { subject: 'Tu estancia en {villa} se acerca', title: 'Hasta pronto', lead: 'Tenemos muchas ganas de recibirte en {villa}.' },
		postStay: { subject: 'Gracias por alojarte en {villa}', title: 'Gracias por quedarte con nosotros', lead: 'Esperamos que hayas disfrutado de tu estancia en {villa}. Responde a este correo cuando quieras para contarnos qué tal fue.' },
	},
	it: {
		hi: 'Ciao {name},', myTrip: 'Apri Il mio viaggio', villa: 'Villa', checkIn: 'Arrivo', checkOut: 'Partenza', nights: 'Notti', guests: 'Ospiti', total: 'Totale',
		help: 'Domande? Rispondi a questa email e ti aiuteremo.',
		confirmed: { subject: 'Il tuo soggiorno a {villa} è confermato', title: 'Prenotazione confermata', lead: 'Grazie. Il tuo soggiorno a {villa} è confermato.', next: 'Ti scriveremo di nuovo qualche giorno prima del tuo arrivo.' },
		partPaid: { title: 'Confermata, pagata in parte', lead: 'Grazie. Abbiamo ricevuto {received} e il tuo soggiorno a {villa} è confermato. Restano da pagare {left}.', pay: 'Paga il resto' },
		cancelled: { subject: 'La tua prenotazione a {villa} è stata cancellata', title: 'Prenotazione cancellata', lead: 'La tua prenotazione a {villa} è stata cancellata.', refund: 'Quando è arrivato il tuo acconto le date non erano più disponibili, quindi abbiamo rimborsato {amount} sul tuo metodo di pagamento originale.' },
		updated: { subject: 'La tua prenotazione a {villa} è stata modificata', title: 'Prenotazione modificata', lead: 'Ecco i dati aggiornati del tuo soggiorno. Se qualcosa non va, rispondi a questa email.', range: 'Fascia di prezzo del soggiorno', deposit: 'Acconto da pagare ora', paid: 'Già pagato', condition: 'Condizione di prezzo', balance: 'Saldo da pagare', review: 'Vedi l’offerta aggiornata', reviewFinal: 'Vedi il prezzo finale e paga' },
		codeNotUsed: { any: 'Il tuo codice {code} non è utilizzabile per questo prezzo.', better: 'Non abbiamo usato il tuo codice {code}: la tua tariffa diretta è già migliore.' },
		preArrival: { subject: 'Il tuo soggiorno a {villa} si avvicina', title: 'A presto', lead: 'Non vediamo l’ora di accoglierti a {villa}.' },
		postStay: { subject: 'Grazie per aver soggiornato a {villa}', title: 'Grazie per essere stato con noi', lead: 'Speriamo che il soggiorno a {villa} ti sia piaciuto. Rispondi a questa email quando vuoi per raccontarci com’è andata.' },
	},
	hi: {
		hi: 'नमस्ते {name},', myTrip: "'मेरी यात्रा' खोलें", villa: 'विला', checkIn: 'चेक-इन', checkOut: 'चेक-आउट', nights: 'रातें', guests: 'मेहमान', total: 'कुल',
		help: 'कोई सवाल? इस ईमेल का जवाब दें, हम मदद करेंगे।',
		confirmed: { subject: '{villa} में आपका ठहराव पक्का हो गया है', title: 'आपकी बुकिंग हो गई', lead: 'धन्यवाद। {villa} में आपका ठहराव पक्का हो गया है।', next: 'आपके आने से कुछ दिन पहले हम आपको फिर से ईमेल करेंगे।' },
		partPaid: { title: 'पक्का हुआ, आंशिक भुगतान', lead: 'धन्यवाद। हमें {received} मिल गए हैं और {villa} में आपका ठहराव पक्का हो गया है। अभी {left} का भुगतान बाकी है।', pay: 'बाकी भुगतान करें' },
		cancelled: { subject: '{villa} में आपकी बुकिंग रद्द हो गई है', title: 'बुकिंग रद्द', lead: '{villa} में आपकी बुकिंग रद्द कर दी गई है।', refund: 'आपकी जमा राशि आने तक आपकी तारीखें उपलब्ध नहीं रहीं, इसलिए हमने {amount} आपके मूल भुगतान तरीके में लौटा दिए हैं।' },
		updated: { subject: '{villa} में आपकी बुकिंग बदली गई है', title: 'बुकिंग अपडेट हुई', lead: 'आपके ठहराव की मौजूदा जानकारी यह है। अगर कुछ गलत लगे, तो इस ईमेल का जवाब दें।', range: 'ठहराव की कीमत सीमा', deposit: 'अभी देय जमा राशि', paid: 'अब तक भुगतान', condition: 'कीमत की शर्त', balance: 'बकाया राशि', review: 'अपडेट किया गया ऑफ़र देखें', reviewFinal: 'अंतिम कीमत देखें और भुगतान करें' },
		codeNotUsed: { any: 'आपका कोड {code} इस कीमत पर इस्तेमाल नहीं हो सका।', better: 'हमने आपका कोड {code} इस्तेमाल नहीं किया: आपकी डायरेक्ट दर पहले से बेहतर है।' },
		preArrival: { subject: '{villa} में आपका ठहराव जल्द शुरू होगा', title: 'जल्द मिलते हैं', lead: '{villa} में आपका स्वागत करने का हमें इंतज़ार है।' },
		postStay: { subject: '{villa} में ठहरने के लिए धन्यवाद', title: 'हमारे साथ ठहरने के लिए धन्यवाद', lead: 'हमें उम्मीद है कि {villa} में आपका ठहराव अच्छा रहा। कभी भी इस ईमेल का जवाब देकर हमें बताएँ कि कैसा रहा।' },
	},
};
