import { describe, expect, it } from "vitest";
import { readPastedBooking } from "../../src/lib/admin/pasted-booking";
import { pastedDates } from "../../src/lib/admin/pasted-dates";

const TODAY = "2026-12-20";
const read = (text: string) => readPastedBooking(text, TODAY);
const stay = (checkIn: string, checkOut: string, sure: boolean) => ({ dates: { checkIn, checkOut }, sure });

// Every text is made up: they only have the shape such messages have.
describe("a booking read from pasted text", () => {
  it("an Airbnb confirmation: names, dates without a year are guesses, the total is the guest's, not the payout", () => {
    expect(read(`Airbnb
New booking confirmed! Anna arrives Jan 16.
Send a message to confirm check-in details or welcome Anna.

Anna Sample
Identity verified

Palm Villa
Entire home/apt

Check-in      Checkout
Sat, Jan 16   Tue, Jan 19
3:00 PM       11:00 AM

Guests
2 adults

Confirmation code
HMABCD1234

Guest paid
฿4,500.00 x 3 nights
฿13,500.00
Total (THB)
฿14,850.00

Host payout
You earn
฿13,095.00`)).toEqual({
      name: { value: "Anna", sure: false }, guests: { value: 2, sure: true }, dates: stay("2027-01-16", "2027-01-19", false),
      total: { value: { amount: 1_485_000, currency: "THB" }, sure: true }, through: { value: "airbnb", sure: true },
    });
  });

  it("a Booking.com reservation: labelled fields are sure, the booking number is no phone", () => {
    expect(read(`Booking.com
Reservation confirmed
Booking number: 4012345678
Booked on: 01/12/2026
Guest name: Jonas Beispiel
Email: jbeisp.123456@guest.booking.com
Phone: +49 151 23456789
Check-in: Tue 12 Jan 2027
Check-out: Fri 15 Jan 2027
Total length of stay: 3 nights
Total guests: 4
Total price: THB 18,000
Free cancellation until 10 January 2027`)).toEqual({
      name: { value: "Jonas Beispiel", sure: true }, phone: { value: "+4915123456789", sure: true }, email: { value: "jbeisp.123456@guest.booking.com", sure: true },
      guests: { value: 4, sure: true }, dates: stay("2027-01-12", "2027-01-15", true), total: { value: { amount: 1_800_000, currency: "THB" }, sure: true }, through: { value: "booking_com", sure: true },
    });
  });

  it("an Agoda booking: first and last name, children are a guess", () => {
    expect(read(`agoda
Booking ID 987654321
Booking confirmed
Customer First Name: Mai
Customer Last Name: Example
Check-in: January 12, 2027
Check-out: January 14, 2027
Occupancy: 2 Adults, 1 Child
Reference sell rate (incl. taxes & fees): THB 9,400.50
no-reply@agoda.com`)).toEqual({
      name: { value: "Mai Example", sure: true }, guests: { value: 3, sure: false }, dates: stay("2027-01-12", "2027-01-14", true),
      total: { value: { amount: 940_050, currency: "THB" }, sure: true }, through: { value: "agoda", sure: true },
    });
  });

  it("a chat in English: everything is a guess, and when a message was sent is no date of the stay", () => {
    expect(read(`[18/12/26, 10:32:11] Anna Sample: Hi! I saw you on Airbnb. Do you have a villa for 2 people, 12-15 Jan?
[18/12/26, 10:40:02] Anna Sample: 4,000 baht per night is fine, so 12,000 baht
[18/12/26, 10:41:00] Anna Sample: my number is 081 234 5678`)).toEqual({
      name: { value: "Anna Sample", sure: false }, phone: { value: "+66812345678", sure: true }, guests: { value: 2, sure: false }, dates: stay("2027-01-12", "2027-01-15", false),
      total: { value: { amount: 1_200_000, currency: "THB" }, sure: false }, through: { value: "airbnb", sure: false },
    });
  });

  it("a chat in Thai: Thai months, Buddhist years, Thai digits and words", () => {
    expect(read(`สวัสดีค่ะ ขอจองวิลล่า 1 หลัง
ชื่อ สมหญิง ตัวอย่าง
เบอร์โทร ๐๘๑-๒๓๔-๕๖๗๘
เช็คอิน 12 ม.ค. 2570
เช็คเอาท์ 14 ม.ค. 2570
ผู้ใหญ่ 2 เด็ก 1
ยอดรวม 9,000 บาท`)).toEqual({
      name: { value: "สมหญิง ตัวอย่าง", sure: true }, phone: { value: "+66812345678", sure: true }, guests: { value: 3, sure: false }, dates: stay("2027-01-12", "2027-01-14", true),
      total: { value: { amount: 900_000, currency: "THB" }, sure: true },
    });
    expect(read("คุณสมชาย ตัวอย่าง เข้าพัก 12-14/1/70 จำนวน 2 ท่าน คืนละ 4,500 บาท โทร 089 123 4567 ทักมาทางไลน์")).toEqual({
      name: { value: "สมชาย ตัวอย่าง", sure: false }, phone: { value: "+66891234567", sure: true }, guests: { value: 2, sure: false }, dates: stay("2027-01-12", "2027-01-14", false), through: { value: "line", sure: false },
    });
  });

  it("an agent's line, and other shapes of the same", () => {
    expect(read("Dear team, please book Palm Villa for Mr. Lee Example, 3 pax, 12/01/2027-15/01/2027 (3 nights). Total 15,000")).toEqual({
      name: { value: "Lee Example", sure: false }, guests: { value: 3, sure: false }, dates: stay("2027-01-12", "2027-01-15", false), total: { value: { amount: 1_500_000, currency: "THB" }, sure: false },
    });
    expect(read("Check-in : 12-Jan-2027 Check-out : 15-Jan-2027 Rooms: 1 Adults: 2 Children: 1")).toEqual({ guests: { value: 3, sure: false }, dates: stay("2027-01-12", "2027-01-15", true) });
    expect(read("Check-in\nJan 12, 2027\nCheck-out\nJan 15, 2027\nGuest\nMaria Sample\n")).toEqual({ name: { value: "Maria Sample", sure: true }, dates: stay("2027-01-12", "2027-01-15", true) });
    expect(read("My name is Eva. We'd like a villa from January 12th until January 15th")).toEqual({ name: { value: "Eva", sure: false }, dates: stay("2027-01-12", "2027-01-15", false) });
    expect(read("Total: €1.250,50").total).toEqual({ value: { amount: 125_050, currency: "EUR" }, sure: true });
  });

  it("the thousands of a total, however a country parts them, and never a part of an amount as certain", () => {
    for (const text of ["Total: THB 12 500", "Total price: THB 12\u00a0500", "Total: THB 12\u202f500,00", "Total: THB 12'500", "Total: THB 12’500.00", "Total: 12 500 THB"]) expect(read(text).total, text).toEqual({ value: { amount: 1_250_000, currency: "THB" }, sure: true });
    expect(read("Total: THB 1 250 000,50").total).toEqual({ value: { amount: 125_000_050, currency: "THB" }, sure: true });
    for (const text of ["Total: THB 12 50 0", "Total: THB 12  5000", "Total: THB 12k", "Total: THB 1 2500"]) expect(read(text).total?.sure, text).not.toBe(true);
    // A year in front of an amount is no thousands.
    expect(read("12 Jan 2027 500 THB").total).toEqual({ value: { amount: 50_000, currency: "THB" }, sure: false });
  });

  it("reads nothing where there is nothing", () => {
    for (const text of ["", "Hello, how are you?", "See you soon!", "1234567890123", "Room 12, floor 3", "Our desk is open 24/7", "Pool 5.4 x 3.2 m"]) expect(read(text), text).toEqual({});
  });
  it("a site's own address is not the guest's, and an account number is no phone", () => {
    expect(read("From: automated@airbnb.com\nเลขบัญชี 012-345-6789")).toEqual({ through: { value: "airbnb", sure: false } });
  });
});

describe("dates that can be read two ways", () => {
  const dates = (text: string) => pastedDates(text, TODAY);
  it("asks which, and never settles it", () => {
    expect(dates("Check-in 03/04/2027, check-out 05/04/2027")).toEqual({ choices: [{ checkIn: "2027-04-03", checkOut: "2027-04-05" }, { checkIn: "2027-03-04", checkOut: "2027-05-04" }] });
    expect(dates("03/04 - 05/04")).toEqual({ choices: [{ checkIn: "2027-04-03", checkOut: "2027-04-05" }, { checkIn: "2027-03-04", checkOut: "2027-05-04" }] });
    expect(dates("3.4.2027 to 5.4.2027")).toMatchObject({ choices: [{}, {}] });
  });
  it("is settled by a day over 12, a weekday, a Buddhist year or the nights the text says", () => {
    expect(dates("Check-in 28/03/2027 Check-out 03/04/2027")).toEqual(stay("2027-03-28", "2027-04-03", true));
    expect(dates("Check-in 03/28/2027 Check-out 04/03/2027")).toEqual(stay("2027-03-28", "2027-04-03", true));
    expect(dates("Check-in Sat 03/04/2027 Check-out Mon 05/04/2027")).toEqual(stay("2027-04-03", "2027-04-05", true));
    expect(dates("เข้าพัก 3/4/2570 ออกวันที่ 5/4/2570")).toEqual(stay("2027-04-03", "2027-04-05", true));
    expect(dates("03/04/2027 - 05/04/2027 (2 nights)")).toEqual(stay("2027-04-03", "2027-04-05", false));
  });
  it("04/04 is the same day either way", () => {
    expect(dates("Check-in 04/04/2027, 2 nights")).toEqual(stay("2027-04-04", "2027-04-06", false));
  });
});

describe("other ways to write dates", () => {
  const dates = (text: string) => pastedDates(text, TODAY);
  it.each([
    ["from 30 December to 2 January", stay("2026-12-30", "2027-01-02", false)],
    ["Arrival: 2027-02-10\nDeparture: 2027-02-12", stay("2027-02-10", "2027-02-12", true)],
    ["Dec 30 – Jan 2, 2027", stay("2026-12-30", "2027-01-02", false)],
    ["3 nights from 5th of February", stay("2027-02-05", "2027-02-08", false)],
    ["Jan 5 - 8, 2027", stay("2027-01-05", "2027-01-08", false)],
    ["วันที่ 5 กุมภา ถึง 7 กุมภา", stay("2027-02-05", "2027-02-07", false)],
    ["Checkout: 9 Feb 2027\nCheck-in: 7 Feb 2027", stay("2027-02-07", "2027-02-09", true)],
  ])("%s", (text, expected) => expect(dates(text)).toEqual(expected));
  it("a stay that ends before it starts, or one date alone, is no stay", () => {
    expect(dates("Check-in 15 Jan 2027, check-out 12 Jan 2027")).toBeNull();
    expect(dates("See you on 12 January")).toBeNull();
  });
});
