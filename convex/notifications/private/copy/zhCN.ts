import type { AppointmentCopy, StayCopy } from './types';

export const zhCN: StayCopy = {
	next: '我们会在您抵达前再次与您联系。',
	pay: { subject: '您在 {villa} 的住宿付款', title: '抵达前付款', lead: '您在 {villa} 的住宿还有 {amount} 待付。', button: '在线付款' },
	trip: { subject: '前往 {villa} 之前', title: '出行之前', lead: '您在 {villa} 的入住从 {date} 开始。' },
	arrive: { subject: '您即将抵达 {villa}', title: '欢迎', lead: '我们已准备好在 {villa} 迎接您。', address: '地址', contact: '联系方式' },
	leave: { subject: '您在 {villa} 的退房', title: '离开之前', lead: '请在 {date} {time} 之前退房。', late: '您的直接预订可免费延迟退房至 {time}。' },
	receipt: { subject: '您在 {villa} 的付款', title: '您的付款', lead: '这是您在 {villa} 住宿目前的款项情况。' },
	money: { paid: '已支付', left: '待支付', refunded: '已退款', kept: '不予退还' },
	checkIn: '{date} {time} 起可以办理入住。',
	card: { text: '从国外过来？请填写泰国数字入境卡（TDAC）。填写免费，请在抵达泰国前 3 天内完成。', button: '打开入境卡' },
	flight: {
		ride: '您的机场接车已预订。请回复此邮件，告诉我们您的航班号和降落时间，以便司机知晓。',
		pickup: '您的住宿包含一次免费机场接机。需要吗？请回复您的航班号和降落时间，我们会为您安排。',
	},
	changed: { dates: '新日期：{checkIn} – {checkOut}（原为 {wasIn} – {wasOut}）。', villa: '新别墅：{villa}（原为 {was}）。', total: '总价 {total}，原为 {was}。', time: '新时间：{now}（原为 {was}）。', therapist: '新技师：{now}（原为 {was}）' },
	reference: '预订编号',
	directions: '查看路线',
	chat: { afterStay: '这次住得怎么样？请在此聊天中告诉我们，有不满意的地方也请直说。', afterVisit: '今天感觉如何？请在此聊天中告诉我们，有不满意的地方也请直说。', help: '如有疑问，请直接在此聊天中发给我们。' },
	chatFlight: {
		ride: '您的机场接车已预订。请在本聊天中发送您的航班号和降落时间，以便司机知晓。',
		pickup: '您的住宿包含一次免费机场接机。需要吗？请在本聊天中发送您的航班号和降落时间，我们会为您安排。',
		ask: '请问您的航班号和落地时间是什么？请在本聊天中告诉我们，方便司机安排。',
	},
};

export const zhCNAppointments: AppointmentCopy = {
	one: {
		booked: { subject: '您 {date} 的预约已订好', title: '预约成功', lead: '我们已为您订好以下项目。' },
		remind: { subject: '提醒：您 {date} 的预约', title: '预约提醒', lead: '提醒您即将到来的预约。如需更改，直接回复此邮件即可。' },
		thanks: { subject: '感谢您的光临', title: '感谢您', lead: '感谢您的光临。您今天感觉如何？' },
		moved: { subject: '您的预约有变更', title: '预约已变更', lead: '以下是最新信息。' },
		dropped: { subject: '您 {date} 的预约已取消', title: '预约已取消', lead: '此预约已取消。如需另约时间，请回复此邮件。' },
	},
	many: {
		booked: { subject: '您 {date} 的预约已订好', title: '预约成功', lead: '我们已为您订好以下项目。' },
		remind: { subject: '提醒：您 {date} 的预约', title: '预约提醒', lead: '提醒您即将到来的预约。如需更改某一项，直接回复此邮件即可。' },
		thanks: { subject: '感谢您的光临', title: '感谢您', lead: '感谢您的光临。您今天感觉如何？' },
		moved: { subject: '您的预约有变更', title: '预约已变更', lead: '以下是最新信息。' },
		dropped: { subject: '您 {date} 的预约已取消', title: '预约已取消', lead: '以下预约已取消。如需另约时间，请回复此邮件。' },
	},
	ride: {
		booked: { subject: '您 {date} 的接车已订好', title: '接车预订成功', lead: '我们已为您订好接车。' },
		remind: { subject: '提醒：您 {date} 的接车', title: '接车提醒', lead: '提醒您即将到来的接车。如需更改，直接回复此邮件即可。' },
		moved: { subject: '您的接车安排有变更', title: '接车已变更', lead: '以下是最新的接车信息。' },
		dropped: { subject: '您 {date} 的接车已取消', title: '接车已取消', lead: '此次接车已取消。如需另约时间，请回复此邮件。' },
	},
	words: {
		service: '项目',
		pickup: '接车',
		day: '日期',
		time: '时间',
		clock: '{time}',
		soonHour: '今天 {time}，还有 1 小时',
		soonHours: '今天 {time}，还有 {n} 小时',
		resortTime: '{time}（苏梅岛时间）',
		length: '时长',
		minutes: '{n} 分钟',
		extras: '附加项目',
		therapist: '服务人员',
		price: '价格',
		where: '地点',
		flight: '航班',
		askFlight: '请问您的航班号和落地时间是什么？回复此邮件告诉我们，方便司机安排。',
	},
};
