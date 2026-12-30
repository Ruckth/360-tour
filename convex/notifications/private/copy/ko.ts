import type { AppointmentCopy, StayCopy } from './types';

export const ko: StayCopy = {
	next: '도착하시기 전에 다시 연락드리겠습니다.',
	pay: { subject: '{villa} 숙박 요금 결제', title: '도착 전 결제', lead: '{villa} 숙박 요금 중 {amount}이(가) 아직 남아 있습니다.', button: '온라인으로 결제' },
	trip: { subject: '{villa}(으)로 출발하시기 전에', title: '여행 전 안내', lead: '{villa} 숙박은 {date}에 시작됩니다.' },
	arrive: { subject: '{villa} 도착 안내', title: '환영합니다', lead: '{villa}에서 맞이할 준비가 되었습니다.', address: '주소', contact: '연락처' },
	leave: { subject: '{villa} 체크아웃 안내', title: '떠나시기 전에', lead: '체크아웃은 {date} {time}까지입니다.', late: '직접 예약에는 {time}까지 무료 레이트 체크아웃이 포함됩니다.' },
	receipt: { subject: '{villa} 결제 안내', title: '결제 내역', lead: '{villa} 숙박의 현재 결제 현황입니다.' },
	money: { paid: '결제 완료', left: '남은 금액', refunded: '환불 완료', kept: '환불되지 않는 금액' },
	checkIn: '체크인은 {date} {time}부터 가능합니다.',
	card: { text: '해외에서 오시나요? 태국 디지털 입국 카드(TDAC)를 작성해 주세요. 무료이며, 태국 도착 전 3일 이내에 작성하시면 됩니다.', button: '입국 카드 열기' },
	flight: {
		ride: '공항 차량이 예약되어 있습니다. 기사님께 전달할 수 있도록 항공편 번호와 도착 시간을 이 이메일에 회신해 주세요.',
		pickup: '숙박에 무료 공항 픽업이 포함되어 있습니다. 이용하시겠어요? 항공편 번호와 도착 시간을 회신해 주시면 준비해 드리겠습니다.',
	},
	changed: { dates: '새 일정: {checkIn} – {checkOut} (기존 {wasIn} – {wasOut})', villa: '새 빌라: {villa} (기존 {was})', total: '총액 {total}, 기존 {was}', time: '새 시간: {now} (기존 {was})', therapist: '새 담당 테라피스트: {now} (기존: {was})' },
	reference: '예약 번호',
	directions: '길찾기',
	chat: { afterStay: '머무시는 동안 어떠셨나요? 불편했던 점까지 이 채팅으로 알려 주세요.', afterVisit: '오늘 몸은 어떠신가요? 불편했던 점까지 이 채팅으로 알려 주세요.', help: '궁금한 점은 이 채팅으로 보내 주세요.' },
	chatFlight: {
		ride: '공항 차량이 예약되어 있습니다. 기사님께 전달할 수 있도록 항공편 번호와 도착 시간을 이 채팅에 보내 주세요.',
		pickup: '숙박에 무료 공항 픽업이 포함되어 있습니다. 이용하시겠어요? 항공편 번호와 도착 시간을 이 채팅에 보내 주시면 준비해 드리겠습니다.',
		ask: '항공편 번호와 도착 시간을 알려 주세요. 기사에게 전달할 수 있도록 이 채팅에 보내 주세요.',
	},
};

export const koAppointments: AppointmentCopy = {
	one: {
		booked: { subject: '{date} 예약이 완료되었습니다', title: '예약 완료', lead: '다음과 같이 예약해 드렸습니다.' },
		remind: { subject: '알림: {date} 예약', title: '예약 알림', lead: '예약을 다시 알려 드립니다. 변경하시려면 이 이메일에 회신해 주세요.' },
		thanks: { subject: '방문해 주셔서 감사합니다', title: '감사합니다', lead: '방문해 주셔서 감사합니다. 오늘 컨디션은 어떠신가요?' },
		moved: { subject: '예약이 변경되었습니다', title: '예약 변경', lead: '변경된 내용은 다음과 같습니다.' },
		dropped: { subject: '{date} 예약이 취소되었습니다', title: '예약 취소', lead: '이 예약은 취소되었습니다. 다른 시간을 원하시면 이 이메일에 회신해 주세요.' },
	},
	many: {
		booked: { subject: '{date} 예약이 완료되었습니다', title: '예약 완료', lead: '다음과 같이 예약해 드렸습니다.' },
		remind: { subject: '알림: {date} 예약', title: '예약 알림', lead: '예약을 다시 알려 드립니다. 변경하시려면 이 이메일에 회신해 주세요.' },
		thanks: { subject: '방문해 주셔서 감사합니다', title: '감사합니다', lead: '방문해 주셔서 감사합니다. 오늘 컨디션은 어떠신가요?' },
		moved: { subject: '예약이 변경되었습니다', title: '예약 변경', lead: '변경된 내용은 다음과 같습니다.' },
		dropped: { subject: '{date} 예약이 취소되었습니다', title: '예약 취소', lead: '다음 예약은 취소되었습니다. 다른 시간을 원하시면 이 이메일에 회신해 주세요.' },
	},
	ride: {
		booked: { subject: '{date} 픽업 예약이 완료되었습니다', title: '픽업 예약 완료', lead: '픽업을 예약해 드렸습니다.' },
		remind: { subject: '알림: {date} 픽업', title: '픽업 알림', lead: '픽업 일정을 다시 알려 드립니다. 변경하시려면 이 이메일에 회신해 주세요.' },
		moved: { subject: '픽업 일정이 변경되었습니다', title: '픽업 변경', lead: '변경된 픽업 내용은 다음과 같습니다.' },
		dropped: { subject: '{date} 픽업이 취소되었습니다', title: '픽업 취소', lead: '이 픽업은 취소되었습니다. 다른 시간을 원하시면 이 이메일에 회신해 주세요.' },
	},
	words: {
		service: '서비스',
		pickup: '픽업',
		day: '날짜',
		time: '시간',
		clock: '{time}',
		soonHour: '오늘 {time}, 1시간 후',
		soonHours: '오늘 {time}, {n}시간 후',
		resortTime: '{time} (코사무이 시간)',
		length: '소요 시간',
		minutes: '{n}분',
		extras: '추가 선택',
		therapist: '담당',
		price: '요금',
		where: '장소',
		flight: '항공편',
		askFlight: '항공편 번호와 도착 시간을 알려 주세요. 기사에게 전달할 수 있도록 이 이메일에 회신해 주세요.',
	},
};
