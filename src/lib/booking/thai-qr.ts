/**
 * W1a Thai QR (PromptPay, EMVCo merchant-presented) for a guest bank transfer: our company tax-ID
 * PromptPay with the exact THB amount owed. It carries no booking reference and never expires;
 * staff match the credit by amount and time. Guests' pages show it only while the owner's transfer
 * switch is on; the till shows it for a PromptPay part whenever the number is saved.
 */
import { MAX_THAI_QR } from "convex/shared/money";

const PROMPTPAY_AID = "A000000677010111";

function field(id: string, value: string) {
  if (value.length > 99) throw new Error("Thai QR field too long");
  return `${id}${String(value.length).padStart(2, "0")}${value}`;
}

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF), as Thai QR tag 63 requires. */
export function crc16(text: string) {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** Satang as the baht amount Thai QR and banks show: 2167500 → "21675.00". */
export function qrAmount(amountMinor: number) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > MAX_THAI_QR) throw new Error("Thai QR amount out of range");
  return `${Math.floor(amountMinor / 100)}.${String(amountMinor % 100).padStart(2, "0")}`;
}

/** The QR text for a 13-digit tax-ID PromptPay and an exact amount in satang. */
export function promptPayPayload(taxId: string, amountMinor: number) {
  if (!/^\d{13}$/.test(taxId)) throw new Error("PromptPay tax ID must be 13 digits");
  const body = [
    field("00", "01"),
    field("01", "12"),
    field("29", field("00", PROMPTPAY_AID) + field("02", taxId)),
    field("53", "764"),
    field("54", qrAmount(amountMinor)),
    field("58", "TH"),
  ].join("") + "6304";
  return body + crc16(body);
}
