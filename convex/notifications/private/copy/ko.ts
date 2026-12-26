import type { StayCopy } from './types';

export const ko: StayCopy = {
	next: '도착하시기 전에 다시 연락드리겠습니다.',
	pay: { subject: '{villa} 숙박 요금 결제', title: '도착 전 결제', lead: '{villa} 숙박 요금 중 {amount}이(가) 아직 남아 있습니다.', button: '온라인으로 결제' },
	trip: { subject: '{villa}(으)로 출발하시기 전에', title: '여행 전 안내', lead: '{villa} 숙박은 {date}에 시작됩니다.' },
	arrive: { subject: '{villa} 도착 안내', title: '환영합니다', lead: '{villa}에서 맞이할 준비가 되었습니다.', address: '주소', contact: '연락처' },
	leave: { subject: '{villa} 체크아웃 안내', title: '떠나시기 전에', lead: '체크아웃은 {date} {time}까지입니다.', late: '직접 예약에는 {time}까지 무료 레이트 체크아웃이 포함됩니다.' },
	checkIn: '체크인은 {date} {time}부터 가능합니다.',
	card: { text: '해외에서 오시나요? 태국 디지털 입국 카드(TDAC)를 작성해 주세요. 무료이며, 태국 도착 전 3일 이내에 작성하시면 됩니다.', button: '입국 카드 열기' },
	flight: {
		ride: '공항 차량이 예약되어 있습니다. 기사님께 전달할 수 있도록 항공편 번호와 도착 시간을 이 이메일에 회신해 주세요.',
		pickup: '숙박에 무료 공항 픽업이 포함되어 있습니다. 이용하시겠어요? 항공편 번호와 도착 시간을 회신해 주시면 준비해 드리겠습니다.',
	},
};
