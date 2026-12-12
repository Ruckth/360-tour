/*
 * Long values for the layout suite's fixtures (test-only). Each one is realistic and stresses one
 * thing: unbreakable Latin tokens, long multi-word names, Thai (which breaks only at dictionary
 * word boundaries) and long titles. The layout reports must never contain any of them.
 */
export const LONG = {
  name: "Alexandria Konstantopoulos-Vandenberghe",
  thaiName: "สมศรี ศรีสุวรรณวงศ์ไพบูลย์",
  email: "nav-qa-9115e4f8bc0f40bd941a82dbb5bebc82+clerk_test@example-resort-hospitality.com",
  // The longest address there can be (254 characters), with no hyphen to break at.
  maxEmail: "alexandria.konstantopoulos.vandenberghe+auraliscove.winters.2026@guestrelationsandreservationsdepartmentsamui.auraliscoveretreatandwellnesssanctuary.kohsamuiandphuketprivatevillacollection.internationalhospitalitygroupholdingsltd.exampleshq.booking.co.th",
  property: "Grand Panoramic Cliffside Infinity Oceanfront Sanctuary Penthouse",
  thaiMessage: "สวัสดีค่ะ ขอสอบถามเรื่องการรับส่งจากสนามบินสุวรรณภูมิไปยังวิลล่าสำหรับครอบครัวหกคนพร้อมกระเป๋าเดินทางขนาดใหญ่ค่ะ",
  title: "High-Season European Luxury Oceanfront Escape & Wellness Retreat 2026",
  brand: "Auralis Cove Retreat & Wellness Sanctuary",
  token: "BOOKING-REF-2026-AURALIS-COVE-RETREAT-0000123456789",
} as const;

export const LONG_VALUES: readonly string[] = Object.values(LONG);
