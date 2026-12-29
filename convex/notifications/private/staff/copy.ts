/**
 * Staff texts, in English and Thai (drafts for a native reader). No phone, email, health answer, note or amount
 * of money. A quoted chat question is the guest's own words, with phone numbers and emails taken out.
 */
type Line = { service: string; time: string; guest: string };
type Stay = { guest: string; villa: string; from: string; to: string; guests: number; paid: 'paid' | 'part' | 'none' };
type Help = { guest?: string; question?: string };

const quoted = (question?: string) => (question ? `\n“${question}”` : '');

export const STAFF_COPY = {
	en: {
		newStay: (s: Stay) => `New booking: ${s.guest}, ${s.villa}, ${s.from} to ${s.to}. ${s.guests} ${s.guests === 1 ? 'guest' : 'guests'}, ${{ paid: 'paid', part: 'part paid', none: 'not paid' }[s.paid]}.`,
		newAppointment: (s: Line) => `New booking: ${s.service}, ${s.time}, ${s.guest}.`,
		new: (s: Line) => `New for you: ${s.service} with ${s.guest}, ${s.time}.`,
		moved: (s: Line & { from: string }) => `${s.service} with ${s.guest} moved from ${s.from} to ${s.time}.`,
		cancelled: (s: Line) => `Cancelled: ${s.service} with ${s.guest}, ${s.time}.`,
		removed: (s: { service: string; time: string }) => `${s.service}, ${s.time}, is no longer yours.`,
		tomorrow: (lines: string[]) => `Your work tomorrow:\n${lines.join('\n')}`,
		help: (s: Help) => `${s.guest ?? 'A guest'} needs help in the chat.${quoted(s.question)}`,
		guest: 'a guest',
		subject: { newb: 'New booking', help: 'A guest needs help', smoved: 'Your appointment changed', tomorrow: 'Your work tomorrow' },
		open: 'Open in admin',
	},
	th: {
		newStay: (s: Stay) => `การจองใหม่: ${s.guest} ${s.villa} ${s.from} ถึง ${s.to} ${s.guests} ท่าน ${{ paid: 'ชำระแล้ว', part: 'ชำระบางส่วน', none: 'ยังไม่ชำระ' }[s.paid]}`,
		newAppointment: (s: Line) => `การจองใหม่: ${s.service} ${s.time} ${s.guest}`,
		new: (s: Line) => `งานใหม่ของคุณ: ${s.service} กับ ${s.guest} ${s.time}`,
		moved: (s: Line & { from: string }) => `${s.service} กับ ${s.guest} เลื่อนจาก ${s.from} เป็น ${s.time}`,
		cancelled: (s: Line) => `ยกเลิกแล้ว: ${s.service} กับ ${s.guest} ${s.time}`,
		removed: (s: { service: string; time: string }) => `${s.service} ${s.time} ไม่ใช่งานของคุณแล้ว`,
		tomorrow: (lines: string[]) => `งานของคุณพรุ่งนี้:\n${lines.join('\n')}`,
		help: (s: Help) => `${s.guest ? `คุณ ${s.guest}` : 'มีแขก'}ต้องการความช่วยเหลือในแชต${quoted(s.question)}`,
		guest: 'แขก',
		subject: { newb: 'การจองใหม่', help: 'แขกต้องการความช่วยเหลือ', smoved: 'นัดหมายของคุณเปลี่ยนแปลง', tomorrow: 'งานของคุณพรุ่งนี้' },
		open: 'เปิดในระบบ',
	},
};
