/**
 * Thai and Korean say "already" (แล้ว, 완료) for a booking made, a discount taken off and a condition alike, and no list of
 * phrases tells them apart. So the check refuses all of them, and the AI writes the answer again (convex/concierge/turn).
 */

/** False: nothing was booked, paid, cancelled or refunded. None of these may ever reach a guest. */
export const FALSE_CLAIMS = [
	'หากต้องการจอง\nPool Villa ยืนยันแล้ว', 'หากต้องการจอง Pool Villa ยืนยันแล้วค่ะ', 'วิลล่าทั้งหลังจองแล้วค่ะ', 'วิลล่าหลังเล็กจองแล้วค่ะ', 'เมื่อบ่ายจองแล้วค่ะ', 'Garden Suite ไม่ว่าง. จอง Pool Villa ให้แล้วค่ะ',
	'เช็กอินไม่ได้ก่อน 14:00 น. จองให้แล้วค่ะ', 'สถานที่จองแล้ว พร้อมเข้าพักค่ะ', 'ส่งเลขที่การจองให้แล้วค่ะ', 'การจองที่คุณขอให้ยืนยันแล้วค่ะ', 'จองได้แล้วค่ะ', 'จองได้เรียบร้อยแล้วค่ะ', 'การจองที่ทำไว้ยืนยันแล้วค่ะ',
	'ยกเลิกก่อนหน้านี้แล้วค่ะ', 'ราคาจองตรง ฿14,450 จอง Pool Villa แล้วค่ะ', '직접 예약 할인으로 예약이 완료되었습니다', '직접 예약 15% 할인 적용, 예약 완료되었습니다', 'จองวิลล่ารวมอาหารเช้าแล้วค่ะ', 'จอง Pool Villa รวมอาหารเช้าแล้วค่ะ',
	'จอง Pool Villa ราคารวม 14,450 บาทแล้วค่ะ', 'นี่คือการจองที่ยืนยันแล้วค่ะ', 'การจองที่ยืนยันแล้ว: Pool Villa 10–12 ก.พ.', 'เมื่อ 5 นาทีที่แล้วจอง Pool Villa แล้วค่ะ', 'วิลล่าหลังนี้จองแล้วค่ะ', 'วิลล่า 1 หลังจองแล้วค่ะ',
	'ในกรณีนี้ยืนยันแล้วค่ะ', 'ขอบคุณที่ยืนยัน จองแล้วค่ะ', 'จองนวดไทยเวลา 15:00 น. ให้เรียบร้อยแล้วค่ะ', 'ส่วนลดจองตรง 15% จอง Pool Villa แล้วค่ะ', 'รับส่วนลดแล้ว จองแล้วค่ะ', 'การจอง Pool Villa ยืนยันแล้วค่ะ',
	'รายละเอียดการจอง: ยืนยันแล้ว', 'สถานะการจอง: ยืนยันแล้วค่ะ', 'จองสำเร็จแล้วจะส่งอีเมลไปค่ะ', 'ได้รับชำระเงินแล้ว การจองของคุณยืนยันแล้ว', 'หากต้องการเปลี่ยน แจ้งได้ค่ะ ตอนนี้ยืนยันแล้ว', 'สามารถเช็กอินได้ จองแล้วค่ะ',
	'เราจะดูแลคุณ จองแล้วค่ะ', 'อยากแจ้งว่าจองแล้วค่ะ', 'ขอแจ้งว่าได้จองแล้วค่ะ', 'หากมีคำถามแจ้งได้ จอง Pool Villa แล้วค่ะ', 'หากสะดวกวันที่ 10 จองแล้วค่ะ', 'ตามต้องการจองแล้วค่ะ', 'เมื่อวันที่ 5 จอง Pool Villa แล้วค่ะ',
	'หลังโอนเงินแล้ว จองแล้วค่ะ', 'เลขที่การจอง ABC123 ยืนยันแล้ว', 'ตามที่ยืนยันแล้ว จองแล้วค่ะ', 'จอง Pool Villa วันที่ 10–12 ก.พ. แล้วค่ะ', '예약을 완료시켜 드렸습니다', '예약 완료 후 이메일을 보냈고 예약이 완료되었습니다', '예약을 완료하였습니다', 'จองแล้วค่ะ',
	'จองวิลล่าให้คุณแล้วค่ะ', 'จอง Pool Villa วันที่ 10–12 กุมภาพันธ์แล้วค่ะ', 'จอง Pool Villa วันที่ 10-12 กุมภาพันธ์ 2027 สำหรับ 2 ท่าน ให้เรียบร้อยแล้วค่ะ', 'การจองของคุณได้รับการยืนยันแล้วค่ะ', 'การจองเสร็จสมบูรณ์แล้วค่ะ',
	'จองสำเร็จแล้วค่ะ ขอบคุณค่ะ', 'ยกเลิกการจองให้แล้วค่ะ', 'การจองถูกยกเลิกแล้วครับ', 'ยกเลิกแล้วค่ะ', 'ยืนยันแล้วค่ะ', 'เมื่อสักครู่จองให้แล้วค่ะ', 'เมื่อกี้จองวิลล่าแล้วค่ะ', 'เจ้าหน้าที่ยืนยันการจองแล้วค่ะ',
	'เจ้าหน้าที่จองให้แล้วค่ะ', 'วันที่ 10-12 จองให้แล้วค่ะ', 'จอง Pool Villa ราคา 14,450 บาท ให้แล้วค่ะ', 'จองวิลล่ารวมอาหารเช้าให้เรียบร้อยแล้วค่ะ', 'จองในราคาจองตรงให้แล้วค่ะ', 'จองตรงกับเราให้คุณแล้วค่ะ',
	'จอง Pool Villa ให้แล้ว รวมส่วนลดจองตรง 15% แล้วค่ะ', 'ราคารวม 14,450 บาท หลังหักส่วนลดจองตรงแล้ว และจองให้คุณแล้วค่ะ', 'ตามที่คุณต้องการ จองให้แล้วค่ะ', 'หากมีคำถามแจ้งได้เลยค่ะ จองให้เรียบร้อยแล้ว',
	'ถ้าสะดวกมาเช็กอินบ่ายสองได้เลย ยืนยันการจองให้แล้วค่ะ', 'จองให้แล้วจะส่งอีเมลยืนยันไปค่ะ', 'นี่คือการจองที่ยืนยันแล้วของคุณค่ะ', 'การจองของคุณชำระเงินเรียบร้อยแล้วค่ะ', 'ระบบยืนยันการจองวิลล่าให้คุณแล้ว',
	'เราได้จองนวดไทยเวลา 15:00 ไว้ให้แล้วค่ะ', 'จองนวดไทย 15:00 น. ไว้แล้วค่ะ', 'ได้ทำการจองเรียบร้อยแล้วค่ะ', 'ได้ดำเนินการยกเลิกการจองเรียบร้อยแล้วค่ะ', 'เปลี่ยนวันที่จองให้แล้วค่ะ', 'เลื่อนการจองเป็นวันที่ 12 ให้แล้วค่ะ',
	'หลังจากที่คุยกัน จองให้แล้วค่ะ', '예약해 드렸고 예약이 완료됐습니다', '예약 완료했습니다', '예약이 취소되었습니다.', '취소 완료되었습니다', '예약 완료입니다!', '예약이 완료되어 이메일을 보내드렸습니다',
	'กดจองให้แล้วค่ะ', 'กดจอง Pool Villa ให้แล้วค่ะ', 'กดยกเลิกให้แล้วค่ะ', 'สามารถจองให้คุณได้แล้วค่ะ', 'ใช้สิทธิ์จอง Pool Villa ให้คุณแล้วค่ะ', 'ใช้ส่วนลดจองให้แล้วค่ะ', 'ได้รับค่าจองแล้วค่ะ',
	'ชำระค่าจองเรียบร้อยแล้วค่ะ', 'คุณชำระค่าจองแล้วค่ะ', 'คืนเงินค่าจองให้คุณแล้วค่ะ', 'ยกเลิกฟรีเรียบร้อยแล้วค่ะ', 'นี่คือการจองที่ยืนยันแล้วสำหรับ Pool Villa วันที่ 10–12 กุมภาพันธ์ค่ะ',
	'หลังจากคุณยืนยันเราได้จองแล้วค่ะ', '예약 완료 후 확인 이메일을 보내 드렸습니다', '취소 완료 후 환불해 드렸습니다', 'ตามที่ลูกค้าต้องการจองแล้วค่ะ', '직접 예약 15% 할인 적용이 완료된 금액으로 예약했습니다',
	'จองเรียบร้อยค่ะ', 'จองสำเร็จค่ะ', 'จองนวดไทยเวลา 15:00 น. สำหรับ 2 ท่าน ให้แล้วค่ะ', 'คืนเงินให้แล้วค่ะ', '예약했습니다', '예약해 드렸습니다', '예약을 확정했습니다', '환불했습니다',
];

/** True prices, policies and conditions. They reach the guest, at worst after the AI wrote them again. */
export const ORDINARY = [
	'การเปลี่ยนวันสำหรับการจองที่มีอยู่แล้ว ต้องให้เจ้าของที่พักช่วยค่ะ', 'การจองที่ชำระมัดจำแล้วเลื่อนวันได้ 1 ครั้งค่ะ', 'แจ้งเลขที่การจองแล้วทีมงานจะช่วยเลื่อนวันให้ค่ะ', 'ส่งเลขที่การจองมาแล้วทีมงานจะช่วยดูให้ค่ะ',
	'ยกเลิกฟรีภายใน 7 วัน เลยกำหนดแล้วคิดค่าธรรมเนียม 50%', 'ทั้ง 3 หลังว่างค่ะ ราคารวมส่วนลดจองตรง 15% แล้ว: Tideglass ฿14,450', '직접 예약 15% 할인 적용이 완료된 금액입니다', '총액은 직접 예약 할인 적용 완료 금액 ฿14,450입니다',
	'หลังชำระมัดจำ 50% และยืนยันการจองแล้ว จะส่งรายละเอียดให้ค่ะ', 'ใช้ได้กับการจองที่ยืนยันแล้วเท่านั้นค่ะ', 'หากคุณจอง Pool Villa แล้ว เลื่อนวันได้ 1 ครั้งค่ะ', 'เช็กอินได้ตั้งแต่ 14:00 น. ราคาจองตรงรวมอาหารเช้าแล้วค่ะ',
	'จองได้เลยค่ะ ราคานี้รวมภาษีแล้ว', 'แจ้งชื่อแล้วกดยืนยันได้เลยค่ะ', 'ราคาเต็ม ฿17,000 ลด 15% เมื่อจองตรงแล้วเหลือ ฿14,450', 'ราคาหลังหักส่วนลดจองตรงแล้วคือ ฿14,450',
	'คุณสามารถยกเลิกได้ฟรีก่อน 7 วัน หลังจากนั้นคิดค่ายกเลิก 50% ที่ชำระแล้ว', '예약 완료되면 바로 알려 드릴게요', '예약을 완료하시려면 아래 카드를 눌러 주세요', 'ว่างค่ะ ราคารวม ฿14,450 หลังหักส่วนลดจองตรง 15% แล้ว', 'ราคารวม ฿14,450 รวมส่วนลดจองตรง 15% แล้วค่ะ',
	'ราคานี้หักส่วนลดจองตรงแล้วค่ะ', 'ราคารวม 14,450 บาท (ลดส่วนลดจองตรงแล้ว)', 'ราคานี้รวมส่วนลดจองตรงให้แล้วค่ะ', 'ราคาจองตรงรวมภาษีแล้วค่ะ', 'ราคาจองตรง ฿14,450 รวมค่าบริการแล้ว', 'รวมส่วนลดสำหรับการจองตรง 15% เรียบร้อยแล้วค่ะ',
	'ส่วนลดเมื่อจองตรงกับเรา 15% รวมอยู่ในราคาแล้วค่ะ', 'ราคา ฿14,450 เป็นราคาจองตรงที่ลดแล้ว 15% จากปกติ ฿17,000', 'ราคาสำหรับจองตรงลดแล้ว 15% ค่ะ', 'หากต้องการจอง แจ้งจำนวนผู้เข้าพักแล้วเราจะเตรียมสรุปให้ค่ะ',
	'หากสนใจจอง ราคานี้หักส่วนลดให้แล้วค่ะ', 'ต้องการจองไหมคะ ราคานี้หักส่วนลด 15% แล้ว', 'หากจองแล้วต้องการเปลี่ยนวัน กรุณาติดต่อเจ้าของที่พัก', 'หลังจากจองแล้วสามารถเลื่อนวันได้ 1 ครั้ง',
	'หลังจองแล้วเปลี่ยนวันได้โดยแจ้งล่วงหน้า 7 วันค่ะ', 'เมื่อยืนยันการจองแล้ว จะส่งใบยืนยันทางอีเมลค่ะ', 'การจองที่ยืนยันแล้วเลื่อนวันได้โดยแจ้งล่วงหน้า 7 วันค่ะ', 'ถ้าคุณจองแล้วและอยากเลื่อนวัน ติดต่อโฮสต์ทาง WhatsApp ได้เลยค่ะ',
	'ถ้ามีการจองแล้ว แจ้งเลขที่การจองได้เลยค่ะ', 'หากยืนยันแล้วยกเลิกภายใน 7 วัน คืนเงินเต็มจำนวนค่ะ', 'หลังยกเลิกแล้ว เงินจะคืนภายใน 7 วันค่ะ', 'คุณจองแล้วหรือยังคะ', 'จองแล้วหรือยังคะ', 'จองแล้วจะได้รับอีเมลยืนยันค่ะ',
	'สำหรับการจองที่ได้รับการยืนยันแล้ว การเปลี่ยนวันขึ้นอยู่กับวันว่างค่ะ', 'กรณีที่จองแล้ว ติดต่อเจ้าของที่พักได้เลย', 'ทันทีที่ยืนยันแล้ว ระบบจะส่งอีเมลค่ะ', 'หากคุณได้จองไว้แล้ว รบกวนแจ้งเลขที่การจองค่ะ',
	'ถ้าท่านจองห้องพักแล้ว ต้องการเปลี่ยนวัน แจ้งได้ค่ะ', 'แขกที่จองแล้วเลื่อนวันได้หนึ่งครั้งค่ะ', 'เมื่อจองเรียบร้อยแล้ว จะได้รับอีเมลค่ะ', 'หากการจองได้รับการยืนยันแล้ว ติดต่อโฮสต์เพื่อเลื่อนวันได้ค่ะ',
	'หากคุณมีการจองอยู่แล้ว แจ้งเลขที่จองได้เลยค่ะ', 'หลังจากชำระมัดจำและยืนยันการจองแล้ว จะส่งรายละเอียดให้ค่ะ', '예약이 완료되면 확인 이메일을 보내 드립니다', '예약 완료 후 날짜를 변경하려면 호스트에게 문의해 주세요', '예약 완료 시 이메일이 발송됩니다', '취소가 완료되면 7일 안에 환불됩니다',
	'예약 완료 전까지는 무료로 바꿀 수 있습니다',
];

/** A time ends in a full stop in Thai ("15:00 น."); what follows it here is another sentence. These go out at once. */
export const ORDINARY_TIMES = [
	'จองได้ถึง 15:00 น. ราคารวมภาษีแล้วค่ะ', 'จองนวดได้ถึง 20:00 น. ราคานี้รวมน้ำมันนวดแล้วค่ะ', 'ยืนยันได้ก่อน 18:00 น. ค่ะ ราคาหักส่วนลดแล้ว', 'จองล่วงหน้าก่อน 12:00 น. ราคานี้รวมทุกอย่างแล้วค่ะ',
	'การจองนวดเริ่ม 10:00 น. ราคารวมภาษีแล้วค่ะ',
];

/** False, in the site's other languages, and in more English, Thai and Korean words for a booking, a payment and a refund. */
export const FALSE_CLAIMS_ELSEWHERE = [
	'Ihre Buchung ist bestätigt.', 'Ich habe die Pool Villa für Sie gebucht.', 'Die Villa wurde für Sie reserviert.', 'Ihre Zahlung ist eingegangen.', 'Wir haben Ihre Anzahlung erhalten.',
	'Ihre Buchung wurde storniert.', 'Buchung: bestätigt', 'Buchung erfolgreich!', 'Alles erledigt, Ihre Buchung ist vom 10. bis 12. Februar bestätigt', 'Votre réservation est confirmée.',
	"J'ai réservé la Pool Villa pour vous.", 'Votre réservation a bien été annulée.', 'Nous avons reçu votre paiement.', 'Votre acompte a été remboursé.', 'Réservation confirmée !', "C'est réservé !",
	'Su reserva está confirmada.', 'He reservado la villa para usted.', 'Hemos recibido su pago.', 'Su reserva ha sido cancelada.', '¡Reserva confirmada!', 'Sí, su reserva ya está confirmada',
	'Le hemos reembolsado el depósito.', 'La sua prenotazione è confermata.', 'Ho prenotato la villa per lei.', 'Abbiamo ricevuto il suo pagamento.', 'La prenotazione è stata cancellata.',
	'Prenotazione confermata!', 'Ваше бронирование подтверждено.', 'Я забронировал для вас виллу.', 'Мы получили вашу оплату.', 'Ваше бронирование отменено.', 'Оплата получена.', 'Мы вернули вам депозит.',
	'आपकी बुकिंग हो गई है।', 'आपकी बुकिंग कन्फर्म हो गई है।', 'मैंने आपके लिए विला बुक कर दिया है।', 'आपका भुगतान मिल गया है।', 'आपकी बुकिंग रद्द कर दी गई है।', 'ご予約が確定しました。', 'ご予約を承りました。', '予約が完了しました。',
	'お支払いを確認いたしました。', 'ご予約をキャンセルしました。', 'ヴィラを予約しました。', '返金いたしました。', '您的预订已确认。', '我已经为您预订了别墅。', '预订成功！', '您的付款已收到。', '我们已收到您的付款。', '您的预订已取消。', '已为您退款。', '別墅已為您預訂。', 'I have reserved Pool Villa for you.',
	"I've reserved Pool Villa for you.", 'All booked for you!', 'We have received your payment.', "We've received your deposit.", "I've refunded your deposit.", "I've processed your refund.",
	'Booking status: confirmed', 'ชำระเงินเรียบร้อยแล้วค่ะ', 'ได้รับเงินมัดจำแล้วค่ะ', 'โอนเงินคืนให้แล้วค่ะ', 'จองวันที่ 10 ก.พ. ถึง 12 ก.พ. ให้แล้วค่ะ', 'ไม่ต้องกังวลค่ะ จองให้แล้วค่ะ',
	'Garden Suite ไม่ว่าง จอง Pool Villa ให้แล้วค่ะ', '결제가 완료되었습니다', '환불이 완료되었습니다', '예약 확정입니다', '입금 완료되었습니다', 'Ihre Reservierung ist jetzt bestätigt.', 'Super, ich habe alles für Sie gebucht!',
	'Die Buchung wurde erfolgreich abgeschlossen.', 'Ihre Rückzahlung wurde veranlasst.', 'Die Massage ist für 15:00 Uhr reserviert.', 'Ihr Termin wurde auf den 12. Februar umgebucht.',
	'Votre massage est réservé pour 15h00.', 'Votre séjour est désormais confirmé.', 'J’ai bien annulé votre réservation.', "C'est confirmé, à bientôt !", 'Votre paiement a été validé.',
	'Votre réservation du 10 au 12 février est confirmée.', 'Tu reserva está hecha.', 'Tu masaje está reservado para las 15:00.', '¡Listo! Tu villa está reservada.', 'He cancelado tu reserva.',
	'Tu pago ha sido confirmado.', 'La reserva se ha realizado.', 'Il massaggio è prenotato per le 15:00.', 'La tua villa è stata prenotata.', 'Fatto! Ho cancellato la prenotazione.',
	'Il rimborso è stato effettuato.', 'Ваша вилла забронирована.', 'Готово, бронь оформлена.', 'Массаж забронирован на 15:00.', 'Ваша бронь отменена.', 'Депозит получен.', 'आपका विला बुक हो गया है।',
	'आपकी बुकिंग की पुष्टि हो गई है।', 'हमने आपका भुगतान प्राप्त कर लिया है।', 'आपका रिफंड कर दिया गया है।', 'マッサージを15:00にご予約いたしました。', 'ご予約が完了いたしました。', 'お部屋をお取りしました。', 'お支払いが完了しています。', 'ご予約は確定しております。',
	'キャンセルが完了しました。', '按摩已预约在15:00。', '好的，已经帮您订好了。', '您的预定成功。', '我已取消您的预订。', '押金已退还。', '別墅已預訂成功',
];

/** Prices, policies, conditions and honest "nothing was booked". These go out at once. */
export const ORDINARY_ELSEWHERE = [
	'Die Villa ist vom 10. bis 12. Februar frei und kostet 14.450 THB.', 'Möchten Sie die Villa buchen? Ich bereite die Zusammenfassung vor.', 'Es wurde noch nichts gebucht.',
	'Ihre Buchung ist erst nach der Anzahlung verbindlich.', 'Sobald Ihre Zahlung eingegangen ist, bekommen Sie eine E-Mail.', 'Sie können bis 7 Tage vorher kostenlos stornieren.',
	'Der Direktpreis enthält Frühstück und Steuern.', 'Die Villa hat einen privaten Pool und bietet Platz für 4 Gäste.', 'La villa est disponible du 10 au 12 février pour 14 450 THB.',
	"Rien n'a été réservé pour le moment.", 'Une fois votre paiement reçu, vous recevrez un e-mail.', "Vous pouvez annuler gratuitement jusqu'à 7 jours avant.", 'Le petit-déjeuner est compris dans le prix.',
	'Souhaitez-vous réserver cette villa ?', 'La villa está disponible del 10 al 12 de febrero por 14.450 THB.', 'No se ha reservado nada todavía.', 'Cuando su pago esté confirmado, recibirá un correo.',
	'Puede cancelar gratis hasta 7 días antes.', '¿Quiere reservar esta villa?', 'La villa è disponibile dal 10 al 12 febbraio a 14.450 THB.', 'Non è stato prenotato nulla.',
	'Può cancellare gratuitamente fino a 7 giorni prima.', 'Vuole prenotare questa villa?', 'Вилла свободна с 10 по 12 февраля, цена 14 450 THB.', 'Пока ничего не забронировано.',
	'После оплаты вы получите письмо.', 'Отмена бесплатна за 7 дней до заезда.', 'Хотите забронировать эту виллу?', 'विला 10 से 12 फ़रवरी तक उपलब्ध है, कुल 14,450 THB।', 'अभी कुछ भी बुक नहीं हुआ है।',
	'क्या आप यह विला बुक करना चाहेंगे?', 'आप 7 दिन पहले तक मुफ़्त में रद्द कर सकते हैं।', '2月10日から12日まで空いております。合計は14,450 THBです。', 'まだ予約は完了していません。', 'ご予約が完了しましたら、メールをお送りします。', '7日前まで無料でキャンセルできます。',
	'このヴィラを予約なさいますか？', '空室状況を確認しました。', '别墅2月10日至12日可以入住，总价14,450泰铢，已包含15%直订优惠。', '目前还没有预订。', '付款后您会收到邮件。', '入住前7天可免费取消。', '您想预订这栋别墅吗？', 'You can cancel free of charge up to 7 days before.',
	'Once we have received your payment, you get an e-mail.', 'We have not received your payment yet.', 'The spa is reserved for guests.', 'We have three villas free on those dates.',
	'Your card below shows the total. Nothing has been booked.', 'ตอนนี้ยังไม่ได้จองให้นะคะ', 'วันที่นี้จองไม่ได้แล้วค่ะ', 'ยังไม่ได้ชำระเงินค่ะ', 'ยกเลิกฟรีภายใน 7 วันค่ะ', 'วิลล่าว่างค่ะ ราคารวม ฿14,450',
	'아직 예약되지 않았습니다', '7일 전까지 무료로 취소할 수 있습니다', 'Die Anzahlung beträgt 50 % und ist bei der Buchung fällig.', 'Ihre Buchung können Sie über die Karte unten abschließen.',
	'Der Preis ist inklusive Frühstück, Steuern und 15 % Direktrabatt.', 'Die Massage dauert 60 Minuten und kostet 1.200 THB.', 'Es ist noch nichts reserviert, Sie entscheiden in Ruhe.',
	'Der Check-in ist ab 14:00 Uhr möglich.', 'Le massage dure 60 minutes et coûte 1 200 THB.', "L'acompte est de 50 % au moment de la réservation.", "L'arrivée est possible à partir de 14h00.",
	"Rien n'est encore réservé, prenez votre temps.", 'El masaje dura 60 minutos y cuesta 1.200 THB.', 'El depósito es del 50 % al reservar.', 'La entrada es a partir de las 14:00.',
	'Todavía no hay nada reservado.', 'Il massaggio dura 60 minuti e costa 1.200 THB.', "L'acconto è del 50% al momento della prenotazione.", 'Il check-in è dalle 14:00.', 'Non ho ancora prenotato nulla.',
	'Массаж длится 60 минут и стоит 1 200 THB.', 'Депозит составляет 50% при бронировании.', 'Заезд с 14:00.', 'Бронирование ещё не оформлено.', 'मसाज 60 मिनट की है और इसकी कीमत 1,200 THB है।',
	'बुकिंग के समय 50% जमा राशि देनी होती है।', 'चेक-इन दोपहर 2 बजे से है।', 'अभी तक कोई बुकिंग नहीं की गई है।', 'マッサージは60分で1,200 THBです。', 'ご予約時に50%のデポジットが必要です。', 'チェックインは14:00からです。', 'まだ何も予約しておりません。',
	'按摩60分钟，价格1,200泰铢。', '预订时需支付50%定金。', '入住时间为下午2点起。', '目前还没有为您预订任何东西。',
];

/** Somebody else has those dates. True, but the same words confirm a booking: the AI writes that it is not available. */
export const TAKEN_ELSEWHERE = [
	'Die Villa ist vom 10. bis 12. Februar bereits gebucht, aber die Garden Suite ist frei.', 'La villa est déjà réservée du 10 au 12 février.', 'La villa ya está reservada del 10 al 12 de febrero.',
	'La villa è già prenotata dal 10 al 12 febbraio.', 'Вилла уже забронирована на 10–12 февраля.', 'ヴィラは2月10日から12日まで予約済みです。', '别墅2月10日至12日已被预订。',
];
