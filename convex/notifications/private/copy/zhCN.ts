import type { StayCopy } from './types';

export const zhCN: StayCopy = {
	next: '我们会在您抵达前再次与您联系。',
	pay: { subject: '您在 {villa} 的住宿付款', title: '抵达前付款', lead: '您在 {villa} 的住宿还有 {amount} 待付。', button: '在线付款' },
	trip: { subject: '前往 {villa} 之前', title: '出行之前', lead: '您在 {villa} 的入住从 {date} 开始。' },
	arrive: { subject: '您即将抵达 {villa}', title: '欢迎', lead: '我们已准备好在 {villa} 迎接您。', address: '地址', contact: '联系方式' },
	leave: { subject: '您在 {villa} 的退房', title: '离开之前', lead: '请在 {date} {time} 之前退房。', late: '您的直接预订可免费延迟退房至 {time}。' },
	checkIn: '{date} {time} 起可以办理入住。',
	card: { text: '从国外过来？请填写泰国数字入境卡（TDAC）。填写免费，请在抵达泰国前 3 天内完成。', button: '打开入境卡' },
	flight: {
		ride: '您的机场接车已预订。请回复此邮件，告诉我们您的航班号和降落时间，以便司机知晓。',
		pickup: '您的住宿包含一次免费机场接机。需要吗？请回复您的航班号和降落时间，我们会为您安排。',
	},
};
