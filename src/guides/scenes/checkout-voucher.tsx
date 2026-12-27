import type { Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import { voucherCodeMask } from "convex/shared/voucherCode";
import { answer, write } from "../engine/fake-convex";
import { DAY, sampleBranch } from "../sample/resort";
import { checkoutSale, lineId } from "./checkout-sale";
import type { SceneMaker } from "./scene";

/** One voucher on sale at Checkout: it is sold, paid in cash, and its gift slip opens. */
const voucherId = "gvoucher" as Id<"vouchers">, templateId = "gtemplate" as Id<"voucherTemplates">;
const PRICE = 200_000, DAYS = 365, CODE = "GV-7KQM-Q9XD";

export const checkoutVoucher: SceneMaker = () => {
  const now = Date.now(), branchName = sampleBranch().name, expiresAt = now + DAYS * DAY;
  return checkoutSale({
    sells: "vouchers", price: PRICE, vat: 0,
    line: { kind: "voucher", name: "Gift voucher", detail: "Spa gift", voucherSale: { templateId, validityDays: DAYS } },
    issued: [{ lineId, contentKey: "voucher", codeMask: voucherCodeMask(CODE), issuedExpiresAt: expiresAt, editHistory: { targetType: "voucher", targetId: voucherId } }],
    reads: [
      answer(api.commerce.vouchers.forSale)(() => ({ defaultDays: DAYS, products: [{ templateId, name: "Spa gift", amount: PRICE, days: DAYS }] })),
      answer(api.pos.vouchers.onOrder)(() => ({ offered: true, max: 2, block: "sellsVoucherValue", vouchers: [] })),
      answer(api.pos.vouchers.detail)(() => ({
        pausedAt: null,
        voucherId, revision: 0, state: "active", maskedCode: voucherCodeMask(CODE), faceValue: PRICE, paid: PRICE, goodwill: 0, lost: 0, expiresAt, soldAt: now,
        name: null, guest: null, branchName, slip: true, edits: [],
      })),
    ],
    writes: (added) => [
      write(api.pos.vouchers.addToOrder)(added),
      write(api.pos.vouchers.openSlip)(() => ({ businessName: "Auralis Cove Retreat", code: CODE, amount: PRICE, expiresAt, name: null, branchName })),
    ],
  });
};
