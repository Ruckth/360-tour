/**
 * Staff texts, in English and Thai (drafts for a native reader). No phone, email, health answer, note or amount
 * of money. A chat alert names the guest and the subject, never the guest's own words (helpAlertLine).
 */
import { helpAlertLine } from '../../../shared/guestIntent';

type Line = { service: string; time: string; guest: string };
type Stay = { guest: string; villa: string; from: string; to: string; guests: number; paid: 'paid' | 'part' | 'none' };
type Transfer = { guest: string; villa: string; hours: number };
type Help = { guest?: string; message?: string };

export const STAFF_COPY = {
	en: {
		newStay: (s: Stay) => `New booking: ${s.guest}, ${s.villa}, ${s.from} to ${s.to}. ${s.guests} ${s.guests === 1 ? 'guest' : 'guests'}, ${{ paid: 'paid', part: 'part paid', none: 'not paid' }[s.paid]}.`,
		newAppointment: (s: Line) => `New booking: ${s.service}, ${s.time}, ${s.guest}.`,
		new: (s: Line) => `New for you: ${s.service} with ${s.guest}, ${s.time}.`,
		moved: (s: Line & { from: string }) => `${s.service} with ${s.guest} moved from ${s.from} to ${s.time}.`,
		cancelled: (s: Line) => `Cancelled: ${s.service} with ${s.guest}, ${s.time}.`,
		removed: (s: { service: string; time: string }) => `${s.service}, ${s.time}, is no longer yours.`,
		tomorrow: (lines: string[]) => `Your work tomorrow:\n${lines.join('\n')}`,
		help: (s: Help) => helpAlertLine(s.guest, s.message, 'en'),
		transfer: (s: Transfer) => s.hours ? `Still waiting after ${s.hours} hours: check the bank transfer from ${s.guest}, ${s.villa}. The nights stay closed until someone answers.` : `${s.guest} says a bank transfer is sent for ${s.villa}. Please check the bank.`,
		approval: (s: { who: string }) => `${s.who} asks for an approval at the till. It lasts 5 minutes.`,
		paysent: (month: string) => `Your pay for ${month} was sent.`,
		monthReady: (month: string) => `${month} has ended. Check staff pay, then close the month.`,
		runClosed: (to: string) => `A partner payout run closed, with sales up to ${to}. It’s ready to pay.`,
		minutes: (n: number) => `${n} min`,
		someone: 'A cashier',
		guest: 'a guest',
		subject: { newb: 'New booking', help: 'A guest needs help', transfer: 'Bank transfer to check', approval: 'Approval asked', smoved: 'Your appointment changed', tomorrow: 'Your work tomorrow', monthend: 'Ready for the end of the month', paysent: 'Your pay was sent' },
		open: 'Open in admin',
		openPay: 'Open My pay',
	},
	th: {
		newStay: (s: Stay) => `การจองใหม่: ${s.guest} ${s.villa} ${s.from} ถึง ${s.to} ${s.guests} ท่าน ${{ paid: 'ชำระแล้ว', part: 'ชำระบางส่วน', none: 'ยังไม่ชำระ' }[s.paid]}`,
		newAppointment: (s: Line) => `การจองใหม่: ${s.service} ${s.time} ${s.guest}`,
		new: (s: Line) => `งานใหม่ของคุณ: ${s.service} กับ ${s.guest} ${s.time}`,
		moved: (s: Line & { from: string }) => `${s.service} กับ ${s.guest} เลื่อนจาก ${s.from} เป็น ${s.time}`,
		cancelled: (s: Line) => `ยกเลิกแล้ว: ${s.service} กับ ${s.guest} ${s.time}`,
		removed: (s: { service: string; time: string }) => `${s.service} ${s.time} ไม่ใช่งานของคุณแล้ว`,
		tomorrow: (lines: string[]) => `งานของคุณพรุ่งนี้:\n${lines.join('\n')}`,
		help: (s: Help) => helpAlertLine(s.guest, s.message, 'th'),
		transfer: (s: Transfer) => s.hours ? `รอมาแล้ว ${s.hours} ชั่วโมง: กรุณาตรวจสอบเงินโอนจาก ${s.guest} ${s.villa} วันเข้าพักยังปิดอยู่จนกว่าจะมีคนตอบ` : `${s.guest} แจ้งว่าโอนเงินแล้วสำหรับ ${s.villa} กรุณาตรวจสอบบัญชีธนาคาร`,
		approval: (s: { who: string }) => `${s.who} ขออนุมัติที่จุดชำระเงิน คำขอมีอายุ 5 นาที`,
		paysent: (month: string) => `จ่ายค่าจ้างเดือน${month}ให้คุณแล้ว`,
		monthReady: (month: string) => `เดือน${month}จบแล้ว ตรวจสอบค่าจ้างพนักงานแล้วปิดเดือน`,
		runClosed: (to: string) => `ปิดรอบจ่ายเงินพาร์ตเนอร์แล้ว ยอดขายถึง ${to} พร้อมจ่าย`,
		minutes: (n: number) => `${n} นาที`,
		someone: 'แคชเชียร์',
		guest: 'แขก',
		subject: { newb: 'การจองใหม่', help: 'แขกต้องการความช่วยเหลือ', transfer: 'มีเงินโอนให้ตรวจสอบ', approval: 'มีคำขออนุมัติ', smoved: 'นัดหมายของคุณเปลี่ยนแปลง', tomorrow: 'งานของคุณพรุ่งนี้', monthend: 'พร้อมสำหรับสิ้นเดือน', paysent: 'จ่ายค่าจ้างให้คุณแล้ว' },
		open: 'เปิดในระบบ',
		openPay: 'เปิดหน้าค่าจ้างของฉัน',
	},
};
