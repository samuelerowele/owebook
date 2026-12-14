/**
 * OweBook conversation agent — one state machine, three front doors:
 * the browser voice demo, the Conversation Relay handler, and (via the
 * same NLP + ledger modules) the Twilio phone webhook.
 *
 * Pure and synchronous: no DOM, no network, no LLM. The caller owns
 * persistence through the appendEntry callback; balances are always
 * derived from the shared ledger core, never stored.
 */

import {
  balanceOf,
  entriesFor,
  formatDate,
  isoDate,
  nextDueDate,
  overdueOf,
} from "./ledger.js";
import {
  analyzeUtterance,
  detectFrustration,
  isAffirmative,
  isNegative,
  parseIntent,
  parsePromiseDay,
  parseSpokenAmount,
  speakNaira,
} from "./nlp.js";
import { findReceipt, normalizeReceiptCode, speakReceiptCode } from "./receipt.js";
import { stringsFor } from "./i18n.js";

const INTENT_LABELS = {
  balance: "hear your balance",
  promise: "make a payment promise",
  statement: "hear your last three transactions",
  verify: "verify a receipt code",
};

function describeEntry(entry) {
  const when = formatDate(entry.createdAt);
  switch (entry.type) {
    case "credit":
      return `On ${when}, goods on credit, ${speakNaira(entry.amount)}${entry.dueDate ? `, due ${formatDate(entry.dueDate)}` : ""}.`;
    case "payment":
      return `On ${when}, payment received, ${speakNaira(entry.amount)}, by ${entry.method || "cash"}.`;
    case "adjustment":
      return `On ${when}, adjustment of ${speakNaira(entry.amount)}${entry.note ? `, ${entry.note}` : ""}.`;
    case "promise":
      return `On ${when}, you promised to pay ${speakNaira(entry.promisedAmount)}${entry.promisedDate ? ` by ${formatDate(entry.promisedDate)}` : ""}.`;
    case "callback":
      return `On ${when}, a callback was requested.`;
    default:
      return `On ${when}, ${entry.type}, ${speakNaira(entry.amount)}.`;
  }
}

/**
 * Create a conversation session for one customer.
 * appendEntry(fields) must append to the caller's entry list and
 * return the stored entry (browser: local state; relay: voice store).
 */
export function createAgentSession({
  business,
  customers,
  entries,
  customerId,
  lang = "en",
  appendEntry,
  today = isoDate(),
}) {
  const customer = customers.find((c) => c.id === customerId) || customers[0];
  const t = stringsFor(lang);
  let stage = "menu"; // menu|confirm-intent|next-action|promise-amount|promise-day|promise-confirm|verify-code|done
  let pending = {};
  let failures = 0;

  const reply = (text, done = false, action = null) => ({ text, done, action, stage });

  function greeting() {
    return reply(`${t.greeting(customer.name, business.name)} ${t.menu}`);
  }

  function callback(reason) {
    appendEntry({
      customerId: customer.id, type: "callback", amount: 0,
      note: `Callback requested via voice (${reason})`,
    });
    stage = "done";
    return reply(
      `${t.fallbackNote}No wahala. We have logged a callback request, and someone from the shop will call you back. ${t.goodbye}`,
      true, "callback"
    );
  }

  function balanceText() {
    const balance = balanceOf(entries, customer.id);
    const rows = entriesFor(entries, customer.id);
    const lastPayment = [...rows].reverse().find((e) => e.type === "payment");
    const overdue = overdueOf(entries, customer.id, today);
    const due = nextDueDate(entries, customer.id, today);
    const parts = [];
    if (balance > 0) parts.push(t.balance(customer.name, business.name, speakNaira(balance)));
    else if (balance === 0) parts.push(t.settled(customer.name));
    else parts.push(`${customer.name}, you are in credit by ${speakNaira(balance)}. The shop owes you that amount.`);
    if (t.fallbackNote) parts.push(t.fallbackNote.trim());
    if (lastPayment) {
      parts.push(`Your last payment was ${speakNaira(lastPayment.amount)} on ${formatDate(lastPayment.createdAt)}, by ${lastPayment.method || "cash"}.`);
    }
    if (overdue.overdueAmount > 0) {
      parts.push(`Please note, ${speakNaira(overdue.overdueAmount)} of that is overdue by ${overdue.daysOverdue} day${overdue.daysOverdue === 1 ? "" : "s"}.`);
    } else if (due && balance > 0) {
      parts.push(`Your next payment is due on ${formatDate(due)}.`);
    }
    return { text: parts.join(" "), balance, overdueAmount: overdue.overdueAmount };
  }

  function offerNextAction(text, balance, overdueAmount) {
    if (balance <= 0) {
      stage = "done";
      return reply(`${text} ${t.goodbye}`, true);
    }
    stage = "next-action";
    const offer = overdueAmount > 0
      ? "Would you like to promise a payment now, so the shop knows when to expect it?"
      : "Would you like to promise a payment now?";
    return reply(`${text} ${offer} Say yes, or press 1. Say no, or press 2, to finish.`);
  }

  function confirmPromise(amount, date) {
    stage = "promise-confirm";
    pending = { amount, date };
    return reply(
      `Just to confirm, ${customer.name}: you will pay ${speakNaira(amount)} by ${formatDate(date)}. ` +
      "Is that correct? Say yes, or press 1, to record it. Say no, or press 2, to change it."
    );
  }

  function askAmount(restart = false) {
    stage = "promise-amount";
    return reply(
      (restart ? "No problem, let us start that promise again. " : "") +
      "How much will you pay? Say the amount, for example, one hundred thousand naira."
    );
  }

  function askDay(amount) {
    stage = "promise-day";
    pending = { amount };
    return reply(
      `You will pay ${speakNaira(amount)}. On which day? Say today, tomorrow, or a day like Friday.`
    );
  }

  function verifyResult(found) {
    const { code, entry, customer: receiptCustomer, balanceAfter } = found;
    const balanceText = balanceAfter > 0
      ? `The balance remaining after that payment was ${speakNaira(balanceAfter)}.`
      : balanceAfter < 0
        ? `That payment put the account in credit by ${speakNaira(balanceAfter)}.`
        : "That payment settled the account in full. Balance remaining, zero naira.";
    stage = "done";
    return reply(
      `${t.fallbackNote}Receipt ${speakReceiptCode(code)} is confirmed. ` +
      `${receiptCustomer ? receiptCustomer.name : "The customer"} paid ${speakNaira(entry.amount)} ` +
      `on ${formatDate(entry.createdAt)}, by ${entry.method || "cash"}. ${balanceText} ${t.goodbye}`,
      true, "receipt-verified"
    );
  }

  function dispatch(intent, text, preset = {}) {
    failures = 0;
    if (intent === "balance") {
      const b = balanceText();
      return offerNextAction(b.text, b.balance, b.overdueAmount);
    }
    if (intent === "verify") {
      const code = normalizeReceiptCode(text);
      const found = code && findReceipt(entries, customers, code);
      if (found) return verifyResult(found);
      stage = "verify-code";
      return reply(
        (code ? "Sorry, that code was not recognised. " : "") +
        "Please say your receipt code, for example, O W B 4 X 5 P."
      );
    }
    if (intent === "statement") {
      const last3 = entriesFor(entries, customer.id).slice(-3);
      const balance = balanceOf(entries, customer.id);
      const overdue = overdueOf(entries, customer.id, today);
      const spoken = last3.length
        ? last3.map(describeEntry).join(" ")
        : "There are no transactions on this account yet.";
      return offerNextAction(
        `${t.fallbackNote}${customer.name}, here are your last ${last3.length} transactions. ${spoken} ` +
        `Your balance now is ${balance > 0 ? speakNaira(balance) : "zero naira"}.`,
        balance, overdue.overdueAmount
      );
    }
    // promise
    const amount = preset.amount || parseSpokenAmount(text);
    const day = preset.date || parsePromiseDay(text, "");
    if (amount && day) return confirmPromise(amount, day);
    if (amount) return askDay(amount);
    return askAmount();
  }

  function unclear(what) {
    failures += 1;
    if (failures >= 2) return callback(`unclear ${what}`);
    return reply(`Sorry, we did not catch that. ${what === "menu" ? t.menu : "Please try again, slowly."}`);
  }

  /** Handle one user turn. digits = DTMF/keypad equivalent, if any. */
  function handle(text = "", { digits = "", confidence } = {}) {
    if (stage === "done") return reply(t.goodbye, true);
    if (detectFrustration(text)) return callback("caller frustrated or asked for a human");

    switch (stage) {
      case "confirm-intent": {
        if (isAffirmative(text, digits)) {
          const { intent, amount, date } = pending;
          pending = {};
          return dispatch(intent, "", { amount, date });
        }
        if (isNegative(text, digits)) {
          stage = "menu";
          return reply(`No problem. Let us try again. ${t.menu}`);
        }
        return unclear("clarification answer");
      }
      case "next-action": {
        if (isAffirmative(text, digits) || parseIntent(text, "") === "promise") {
          const amount = parseSpokenAmount(text);
          const day = parsePromiseDay(text, "");
          if (amount && day) return confirmPromise(amount, day);
          if (amount) return askDay(amount);
          return askAmount();
        }
        stage = "done";
        return reply(t.goodbye, true);
      }
      case "promise-amount": {
        const amount = parseSpokenAmount(text) || parseSpokenAmount(digits);
        if (!amount) return unclear("promise amount");
        const day = parsePromiseDay(text, "");
        return day ? confirmPromise(amount, day) : askDay(amount);
      }
      case "promise-day": {
        const day = parsePromiseDay(text, digits);
        if (!day) return unclear("promise day");
        return confirmPromise(pending.amount, day);
      }
      case "promise-confirm": {
        if (isAffirmative(text, digits)) {
          const { amount, date } = pending;
          appendEntry({
            customerId: customer.id, type: "promise", amount: 0,
            promisedAmount: amount, promisedDate: date,
            note: `Payment promise by voice: ${speakNaira(amount)} by ${formatDate(date)}`,
          });
          const balance = balanceOf(entries, customer.id);
          stage = "done";
          return reply(
            `${t.fallbackNote}Done, ${customer.name}. We have recorded your promise to pay ` +
            `${speakNaira(amount)} by ${formatDate(date)}. Your balance remains ` +
            `${balance > 0 ? speakNaira(balance) : "zero naira"} until the payment is received. ${t.goodbye}`,
            true, "promise-recorded"
          );
        }
        if (isNegative(text, digits)) return askAmount(true);
        return unclear("promise confirmation");
      }
      case "verify-code": {
        const code = normalizeReceiptCode(text);
        const found = code && findReceipt(entries, customers, code);
        if (found) return verifyResult(found);
        failures += 1;
        if (failures >= 2) {
          stage = "done";
          return reply(
            `${t.fallbackNote}Sorry, that receipt code was not recognised. Please check the code ` +
            `on your receipt and try again, or ask the shop to confirm it. ${t.goodbye}`,
            true
          );
        }
        return reply("Sorry, that code was not recognised. Please say your receipt code again, for example, O W B 4 X 5 P.");
      }
      default: { // menu
        const analysis = analyzeUtterance(text, digits, confidence);
        if (!analysis.intent) return unclear("menu");
        if (analysis.needsClarification) {
          stage = "confirm-intent";
          pending = { intent: analysis.intent, amount: analysis.amount, date: analysis.day };
          return reply(
            `Sorry, the line was not clear. Did you want to ${INTENT_LABELS[analysis.intent]}? ` +
            "Say yes, or press 1. Say no, or press 2, to hear the options again."
          );
        }
        return dispatch(analysis.intent, text, { amount: analysis.amount, date: analysis.day });
      }
    }
  }

  return { greeting, handle, get stage() { return stage; }, customer };
}
