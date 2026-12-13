/**
 * Guided demo tour — pure step definitions, no DOM.
 *
 * A 60-second, read-only walkthrough of the Mama Nkechi story for judges:
 * ₦450k credit -> ₦200k payment -> ₦250k balance -> voice promise ->
 * receipt verification. app.js renders it (overlay card, highlight ring,
 * Next/Back/Skip, progress dots, keyboard support). The tour only
 * navigates and captions; it never creates, edits or deletes entries.
 *
 * Each step: { id, view, target, title, caption }
 *   view:   "home" | "customer" | "verify"  (where app.js navigates)
 *   target: CSS selector to highlight + scroll to (may be absent)
 * Captions may contain {receiptCode}, replaced with Mama Nkechi's real
 * payment code at render time.
 */

export const TOUR_CUSTOMER_ID = "c-mama-nkechi";

export const TOUR_STEPS = [
  {
    id: "problem",
    view: "home",
    target: ".hero",
    title: "The paper credit book, replaced",
    caption:
      "Across Nigeria, goods move on credit and the record lives in a paper book and memory. " +
      "This dashboard is one distributor's whole book: who owes what, who is overdue, what was collected.",
  },
  {
    id: "customer",
    view: "home",
    target: '[data-customer="c-mama-nkechi"]',
    title: "Meet Mama Nkechi Stores",
    caption:
      "Every retailer has a running balance and a due-date status. Mama Nkechi owes ₦250,000. " +
      "Tap through — or press Next — to see exactly where that number comes from.",
  },
  {
    id: "credit",
    view: "customer",
    target: ".ledger",
    title: "₦450,000 of goods on credit",
    caption:
      "The ledger is append-only. Credit given, part-payments, adjustments — timestamped, never edited. " +
      "A correction is a new entry both sides can see.",
  },
  {
    id: "payment",
    view: "customer",
    target: ".receipt-code-chip",
    title: "₦200,000 paid — with proof",
    caption:
      "Her part-payment carries a trust-receipt code, {receiptCode}. " +
      "Either side can verify it on the web or by phone call and hear the amount, date and balance read back.",
  },
  {
    id: "balance",
    view: "customer",
    target: ".detail-balance-row",
    title: "Balance: ₦250,000, derived",
    caption:
      "The balance is always the sum of the ledger entries — never a typed-in number that can drift " +
      "or be quietly changed. ₦450,000 minus ₦200,000, provable in one glance.",
  },
  {
    id: "voice",
    view: "home",
    target: "#voiceSection",
    title: "She can also just call",
    caption:
      "Retailers call the OweBook number and ask \"how much I dey owe?\" — in English, Pidgin, Hausa, " +
      "Yoruba or Igbo. A payment promised by phone appears right here, in the same ledger.",
  },
  {
    id: "verify",
    view: "verify",
    target: "#verifyResult",
    title: "Verify the receipt yourself",
    caption:
      "This is {receiptCode} checked live: amount, customer, date, method and balance after — " +
      "the same answer the voice agent gives. That is the whole pitch: proof both sides can check.",
  },
];

export function tourStep(index) {
  return TOUR_STEPS[Math.min(Math.max(index, 0), TOUR_STEPS.length - 1)];
}
