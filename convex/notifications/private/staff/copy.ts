/** Staff texts, in English and Thai (drafts for a native reader). No phone, email, health answer, note or money. */
type Line = { service: string; time: string; guest: string };

export const STAFF_COPY = {
	en: {
		newStay: (s: { guest: string; villa: string; from: string; to: string }) => `New booking: ${s.guest}, ${s.villa}, ${s.from} to ${s.to}.`,
		newAppointment: (s: Line) => `New booking: ${s.service}, ${s.time}, ${s.guest}.`,
		new: (s: Line) => `New for you: ${s.service} with ${s.guest}, ${s.time}.`,
		moved: (s: Line & { from: string }) => `${s.service} with ${s.guest} moved from ${s.from} to ${s.time}.`,
		cancelled: (s: Line) => `Cancelled: ${s.service} with ${s.guest}, ${s.time}.`,
		removed: (s: { service: string; time: string }) => `${s.service}, ${s.time}, is no longer yours.`,
		tomorrow: (lines: string[]) => `Your work tomorrow:\n${lines.join('\n')}`,
		help: 'A guest needs help in the chat.',
		guest: 'a guest',
		subject: { newb: 'New booking', help: 'A guest needs help', smoved: 'Your appointment changed', tomorrow: 'Your work tomorrow' },
		open: 'Open in admin',
	},
	th: {
		newStay: (s: { guest: string; villa: string; from: string; to: string }) => `การจองใหม่: ${s.guest} ${s.villa} ${s.from} ถึง ${s.to}`,
		newAppointment: (s: Line) => `การจองใหม่: ${s.service} ${s.time} ${s.guest}`,
		new: (s: Line) => `งานใหม่ของคุณ: ${s.service} กับ ${s.guest} ${s.time}`,
		moved: (s: Line & { from: string }) => `${s.service} กับ ${s.guest} เลื่อนจาก ${s.from} เป็น ${s.time}`,
		cancelled: (s: Line) => `ยกเลิกแล้ว: ${s.service} กับ ${s.guest} ${s.time}`,
		removed: (s: { service: string; time: string }) => `${s.service} ${s.time} ไม่ใช่งานของคุณแล้ว`,
		tomorrow: (lines: string[]) => `งานของคุณพรุ่งนี้:\n${lines.join('\n')}`,
		help: 'มีแขกต้องการความช่วยเหลือในแชต',
		guest: 'แขก',
		subject: { newb: 'การจองใหม่', help: 'แขกต้องการความช่วยเหลือ', smoved: 'นัดหมายของคุณเปลี่ยนแปลง', tomorrow: 'งานของคุณพรุ่งนี้' },
		open: 'เปิดในระบบ',
	},
};
