import { describe, expect, it } from "vitest";
import { crc16, promptPayPayload, qrAmount } from "@/lib/booking/thai-qr";

describe("Thai QR for a guest transfer", () => {
  it("uses the CRC-16/CCITT-FALSE check value", () => {
    expect(crc16("123456789")).toBe("29B1");
    // A published PromptPay payload (phone 0899999999, no amount) and its checksum.
    expect(crc16("00020101021129370016A000000677010111011300668999999995802TH53037646304")).toBe("FE29");
  });

  it("writes the exact satang amount as baht", () => {
    expect(qrAmount(2_167_500)).toBe("21675.00");
    expect(qrAmount(1)).toBe("0.01");
    expect(qrAmount(99_999_999)).toBe("999999.99");
    expect(() => qrAmount(0)).toThrow();
    expect(() => qrAmount(10.5)).toThrow();
  });

  it("builds a tax-ID PromptPay payload with amount, currency, country and checksum", () => {
    const payload = promptPayPayload("0105555123450", 2_167_500);
    expect(payload).toBe(
      "000201" + "010212" + "2937" + "0016A000000677010111" + "02130105555123450" + "5303764" + "540821675.00" + "5802TH" + "6304" + crc16(payload.slice(0, -4)),
    );
    // Fixed value, checked outside this code (Python `binascii.crc_hqx(body, 0xFFFF)`).
    expect(payload).toBe("00020101021229370016A000000677010111021301055551234505303764540821675.005802TH630436DE");
    expect(payload).toHaveLength(86);
    expect(() => promptPayPayload("0812345678", 100)).toThrow("13 digits");
  });
});

describe("Thai QR at the till", () => {
  it.each([[120_000, "54071200.00"], [120_050, "54071200.50"], [40_001, "5406400.01"]])("carries %i satang exactly", (satang, field) => {
    expect(promptPayPayload("0105555123450", satang)).toContain(field);
  });
});
