/**
 * Print CSS that prints only the element `selector` names, black on white in any theme (dark mode
 * included). Everything else leaves the layout, not just the view, so it can't add blank pages; the
 * element's `[data-screen-only]` parts drop out too. A dialog around it loses the shift that centres it
 * on screen (`translate`, not `transform`), at once and not eased, or the paper would be cut off.
 * `page` is the @page rule's body, `box` more declarations for the element, `extra` more rules inside
 * the print block. Used by the staff receipt (ReceiptView), the gift slip and the guest's receipt
 * (GuestReceipt).
 */
export function printOnlyCss(selector: string, { page, box = "", extra = "" }: { page: string; box?: string; extra?: string }) {
  return `
    @media print {
      @page { ${page} }
      html, body { height: auto !important; min-height: 0 !important; overflow: visible !important; background: #fff !important; }
      body *:not(:has(${selector})):not(${selector}):not(${selector} *) { display: none !important; }
      body *:has(${selector}) { display: block !important; position: static !important; width: auto !important; height: auto !important;
        min-height: 0 !important; max-height: none !important; max-width: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important;
        overflow: visible !important; background: none !important; box-shadow: none !important;
        transform: none !important; translate: none !important; scale: none !important; transition: none !important; }
      ${selector} { ${box} position: static !important; box-shadow: none !important; border-radius: 0 !important; background: #fff !important; color: #000 !important; }
      ${selector} * { color: #000 !important; }
      ${selector} [data-screen-only] { display: none !important; }
      ${extra}
    }
  `;
}
