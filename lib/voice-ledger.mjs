/**
 * OweBook Voice — Twilio webhook logic (TwiML + <Gather>).
 *
 * Classic Voice webhooks, deliberately: they work on a Twilio Trial
 * account today and upgrade cleanly to Conversation Relay later.
 * No LLM, no external APIs, no secrets in code. Understanding is a
 * deterministic NLP intent engine (intent + amount/day entities +
 * confidence + frustration detection) behind a small adapter
 * interface, so an LLM classifier could be swapped in later without
 * touching the call flow or the ledger writes — but none is claimed
 * or called today.
 *
 * The balance maths is NOT reimplemented here. This module imports the
 * same pure ledger core the web app uses (js/ledger.js) and seeds from
 * the same demo business (js/seed.js), so a phone call and the web
 * dashboard can never disagree about what Mama Nkechi owes.
 *
 * State: an in-memory store on globalThis, optionally persisted through
 * the adapter in lib/voice-state-store.mjs. With GITHUB_TOKEN +
 * GITHUB_STATE_REPO set, call logs and voice-appended entries survive
 * serverless instance recycling (stored as JSON in a private repo);
 * without them, state is memory-only as before. The store is isolated
 * behind createStore()/getStore() so a real database (PostgreSQL, per
 * the roadmap) can replace it without touching the call flow.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import {
  balanceOf,
  entriesFor,
  formatDate,
  isoDate,
  makeEntry,
  nextDueDate,
  overdueOf,
} from "../js/ledger.js";
import { seedState } from "../js/seed.js";
import {
  decodeReceiptCodeDtmf,
  findReceipt,
  normalizeReceiptCode,
  speakReceiptCode,
} from "../js/receipt.js";
import {
  LANGUAGE_PROMPT,
  isLanguage,
  parseLanguageChoice,
  stringsFor,
} from "../js/i18n.js";
import { createVoiceStateAdapter } from "./voice-state-store.mjs";
import {
  analyzeUtterance,
  createIntentEngine,
  detectFrustration,
  isAffirmative,
  isNegative,
  parseIntent,
  parsePromiseDay,
  parseSpokenAmount,
  speakNaira,
} from "../js/nlp.js";

// Re-exported so existing imports/tests keep working; the engine itself
// lives in js/nlp.js and is shared with the browser demo.
export {
  analyzeUtterance,
  createIntentEngine,
  detectFrustration,
  deterministicIntentEngine,
  isAffirmative,
  isNegative,
  parseIntent,
  parsePromiseDay,
  parseSpokenAmount,
  speakNaira,
} from "../js/nlp.js";

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

export function createStore() {
  const { business, customers, entries } = seedState();
  return {
    business,
    customers,
    entries: [...entries],
    callLog: [], // { callSid, from, customerId, events: [], startedAt, updatedAt }
    seq: 0,
  };
}

/** Warm-instance singleton (see limitation note above). */
export function getStore() {
  if (!globalThis.__owebookVoiceStore) {
    globalThis.__owebookVoiceStore = createStore();
  }
  return globalThis.__owebookVoiceStore;
}

export function resetStore() {
  globalThis.__owebookVoiceStore = createStore();
  globalThis.__owebookVoiceLoadPromise = null;
  globalThis.__owebookVoiceAdapter = null;
  return globalThis.__owebookVoiceStore;
}

/* ------------------------------------------------------------------ */
/* Persistence (optional, via lib/voice-state-store.mjs)               */
/* Only voice-appended entries + call log are persisted; the seed      */
/* business itself is rebuilt fresh on every cold start.               */
/* ------------------------------------------------------------------ */

export function serializeVoiceState(store) {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    seq: store.seq,
    voiceEntries: store.entries.filter((e) => e.source === "voice"),
    callLog: store.callLog.slice(0, 50),
  };
}

export function hydrateVoiceState(store, data) {
  if (!data || typeof data !== "object") return store;
  const knownIds = new Set(store.entries.map((e) => e.id));
  for (const entry of Array.isArray(data.voiceEntries) ? data.voiceEntries : []) {
    if (entry && entry.id && !knownIds.has(entry.id)) {
      store.entries.push(entry);
      knownIds.add(entry.id);
    }
  }
  if (Array.isArray(data.callLog) && data.callLog.length && !store.callLog.length) {
    store.callLog = data.callLog;
  }
  if (Number.isFinite(data.seq)) store.seq = Math.max(store.seq, data.seq);
  return store;
}

function getAdapter(options = {}) {
  if (options.adapter) return options.adapter;
  if (!globalThis.__owebookVoiceAdapter) {
    globalThis.__owebookVoiceAdapter = createVoiceStateAdapter(
      options.env || process.env,
      options.fetchImpl || fetch
    );
  }
  return globalThis.__owebookVoiceAdapter;
}

/**
 * Load persisted voice state into the singleton store, once per
 * instance. Failures fall back to memory-only — a persistence outage
 * must never break a phone call. Returns the adapter kind in use.
 */
export async function loadPersistentStore(options = {}) {
  const adapter = getAdapter(options);
  if (adapter.kind === "memory") return "memory";
  if (!globalThis.__owebookVoiceLoadPromise) {
    globalThis.__owebookVoiceLoadPromise = (async () => {
      try {
        const data = await adapter.load();
        if (data) hydrateVoiceState(getStore(), data);
        return "github";
      } catch (err) {
        console.error("OweBook voice state load failed, memory-only:", err.message);
        return "memory-fallback";
      }
    })();
  }
  return globalThis.__owebookVoiceLoadPromise;
}

/** Persist current voice state. No-op (false) in memory mode. Never throws. */
export async function persistPersistentStore(options = {}) {
  const adapter = getAdapter(options);
  if (adapter.kind === "memory") return false;
  try {
    await adapter.save(serializeVoiceState(getStore()));
    return true;
  } catch (err) {
    console.error("OweBook voice state save failed:", err.message);
    return false;
  }
}

export function persistenceKind(options = {}) {
  return getAdapter(options).kind;
}

function logCall(store, params, event, customerId = null) {
  const callSid = params.CallSid || "unknown-call";
  let record = store.callLog.find((c) => c.callSid === callSid);
  if (!record) {
    record = {
      callSid,
      from: params.From || null,
      customerId,
      events: [],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.callLog.unshift(record);
  }
  if (customerId) record.customerId = customerId;
  record.events.push({ at: new Date().toISOString(), ...event });
  record.updatedAt = new Date().toISOString();
  return record;
}

function appendVoiceEntry(store, fields) {
  const entry = makeEntry({
    id: `voice-${Date.now()}-${++store.seq}`,
    source: "voice",
    ...fields,
  });
  store.entries.push(entry);
  return entry;
}

/** Normalise Nigerian numbers: 0803... / +234803... / 234803... -> 803... */
export function normalisePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("234")) return digits.slice(3);
  if (digits.startsWith("0")) return digits.slice(1);
  return digits;
}

export function customerByPhone(store, from) {
  const needle = normalisePhone(from);
  if (!needle) return null;
  return store.customers.find((c) => normalisePhone(c.phone) === needle) || null;
}

/** Demo shop codes: press 1 for the first seed customer, 2 for the next… */
export function customerByShopCode(store, digits) {
  const index = parseInt(String(digits || "").trim(), 10) - 1;
  return store.customers[index] || null;
}

/** Fuzzy shop-name match: token overlap against name + contact. */
export function customerBySpokenName(store, speech) {
  const said = String(speech || "").toLowerCase();
  if (!said.trim()) return null;
  let best = null;
  let bestScore = 0;
  for (const customer of store.customers) {
    const haystack = `${customer.name} ${customer.contact}`.toLowerCase();
    const tokens = haystack.split(/[^a-z]+/).filter((t) => t.length > 2);
    const score = tokens.filter((t) => said.includes(t)).length;
    if (score > bestScore) {
      best = customer;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : null;
}

/* ------------------------------------------------------------------ */
/* TwiML helpers                                                       */
/* ------------------------------------------------------------------ */

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const say = (text) => `<Say voice="Polly.Amy" language="en-GB">${esc(text)}</Say>`;

function gather({ action, prompt, hints, numDigits, finishOnKey }) {
  const attrs = [
    `input="speech dtmf"`,
    `action="${esc(action)}"`,
    `method="POST"`,
    `speechTimeout="auto"`,
    // Callers can interrupt a prompt mid-sentence (barge-in), and the
    // recogniser is tuned for phone-call speech. DTMF always works.
    `bargeIn="true"`,
    `speechModel="phone_call"`,
    `language="en-GB"`,
    hints ? `hints="${esc(hints)}"` : "",
    numDigits ? `numDigits="${numDigits}"` : "",
    finishOnKey ? `finishOnKey="${finishOnKey}"` : "",
  ].filter(Boolean).join(" ");
  return `<Gather ${attrs}>${say(prompt)}</Gather>`;
}

const twiml = (inner) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;

const actionUrl = (step, extra = {}) => {
  const q = new URLSearchParams({ step, ...extra });
  return `/api/voice?${q.toString()}`;
};

/* ------------------------------------------------------------------ */
/* Spoken ledger summaries (same derivation rules as the web app)      */
/* ------------------------------------------------------------------ */

function balanceSpeech(store, customer, today, lang = "en") {
  const balance = balanceOf(store.entries, customer.id);
  const rows = entriesFor(store.entries, customer.id);
  const lastPayment = [...rows].reverse().find((e) => e.type === "payment");
  const overdue = overdueOf(store.entries, customer.id, today);
  const due = nextDueDate(store.entries, customer.id, today);

  const t = stringsFor(lang);
  const parts = [];
  if (balance > 0) {
    parts.push(t.balance(customer.name, store.business.name, speakNaira(balance)));
  } else if (balance === 0) {
    parts.push(t.settled(customer.name));
  } else {
    parts.push(
      `${customer.name}, you are in credit by ${speakNaira(balance)}. The shop owes you that amount.`
    );
  }
  if (t.fallbackNote) parts.push(t.fallbackNote.trim());
  if (lastPayment) {
    parts.push(
      `Your last payment was ${speakNaira(lastPayment.amount)} on ${formatDate(lastPayment.createdAt)}, by ${lastPayment.method || "cash"}.`
    );
  }
  if (overdue.overdueAmount > 0) {
    parts.push(
      `Please note, ${speakNaira(overdue.overdueAmount)} of that is overdue by ${overdue.daysOverdue} day${overdue.daysOverdue === 1 ? "" : "s"}.`
    );
  } else if (due && balance > 0) {
    parts.push(`Your next payment is due on ${formatDate(due)}.`);
  }
  return { text: parts.join(" "), balance };
}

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

/* ------------------------------------------------------------------ */
/* Call flow state machine                                             */
/*                                                                     */
/* start -> language (1 en, 2 pcm, 3 ha, 4 yo, 5 ig) ->                */
/*   (known caller) menu -> balance | promise | statement | verify     */
/*   (unknown) identify -> menu | retry once -> callback               */
/* Any unclear step: repeat once, then log a callback and close.       */
/* ------------------------------------------------------------------ */

const MENU_HINTS =
  "balance, how much do I owe, how much I dey owe, wetin remain, " +
  "payment promise, I will pay, I go pay, statement, verify receipt, receipt code";
const menuPrompt = (lang) => stringsFor(lang).menu;

function menuResponse(store, params, customer, greeting, lang = "en") {
  logCall(store, params, { type: "menu", customerId: customer.id, lang }, customer.id);
  return twiml(
    gather({
      action: actionUrl("menu", { customer: customer.id, lang }),
      prompt: `${greeting} ${menuPrompt(lang)}`,
      hints: MENU_HINTS,
      numDigits: 1,
    }) +
      // No input at all: Twilio falls through to here.
      say("We did not hear you. " + menuPrompt(lang)) +
      `<Redirect method="POST">${esc(actionUrl("menu", { customer: customer.id, lang, retry: "1" }))}</Redirect>`
  );
}

function languageResponse(store, params, known, retry = false) {
  const welcome = known
    ? `Welcome to OweBook, ${known.name}. `
    : `Welcome to OweBook, the credit book for ${store.business.name}. `;
  return twiml(
    gather({
      action: actionUrl("language", known ? { customer: known.id } : {}),
      prompt: welcome + LANGUAGE_PROMPT.replace("Welcome to OweBook. ", ""),
      hints: "English, Pidgin, Hausa, Yoruba, Igbo",
      numDigits: 1,
    }) +
      say("We did not hear you. We will continue in English.") +
      `<Redirect method="POST">${esc(actionUrl("language", { ...(known ? { customer: known.id } : {}), retry: retry ? "2" : "1" }))}</Redirect>`
  );
}

function callbackResponse(store, params, customer, reason, lang = "en") {
  if (customer) {
    appendVoiceEntry(store, {
      customerId: customer.id,
      type: "callback",
      amount: 0,
      note: `Callback requested via voice (${reason})`,
    });
  }
  logCall(store, params, { type: "callback", reason }, customer?.id || null);
  return twiml(
    say(
      stringsFor(lang).fallbackNote +
        "No wahala. We have logged a callback request, and someone from the shop will call you back. " +
        stringsFor(lang).goodbye
    ) + "<Hangup/>"
  );
}

function identifyResponse(store, params, retry, lang = "en") {
  const prompt = retry
    ? "Sorry, we still could not match that shop. Please say your shop name clearly, for example, Mama Nkechi Stores. " +
      "Or press your shop code: 1 for Mama Nkechi Stores, 2 for Okafor Wholesale."
    : `${stringsFor(lang).greeting("friend", store.business.name)} ` +
      "We could not recognise this phone number. Please say your shop name, for example, Mama Nkechi Stores. " +
      "Or press your shop code: 1 for Mama Nkechi Stores, 2 for Okafor Wholesale.";
  return twiml(
    gather({
      action: actionUrl("identify", { lang, ...(retry ? { retry: "1" } : {}) }),
      prompt,
      hints: store.customers.map((c) => c.name).join(", "),
      numDigits: 1,
    }) +
      say("We did not hear you.") +
      `<Redirect method="POST">${esc(actionUrl("identify", { lang, retry: retry ? "2" : "1" }))}</Redirect>`
  );
}

/** Append the promise entry, log it, and confirm back by voice. */
function recordPromiseResponse(store, params, customer, amount, promisedDate, lang = "en") {
  const entry = appendVoiceEntry(store, {
    customerId: customer.id,
    type: "promise",
    amount: 0,
    promisedAmount: amount,
    promisedDate,
    note: `Payment promise by phone: ${speakNaira(amount)} by ${formatDate(promisedDate)}`,
  });
  const balance = balanceOf(store.entries, customer.id);
  logCall(
    store, params,
    { type: "promise-recorded", entryId: entry.id, promisedAmount: amount, promisedDate, balance },
    customer.id
  );
  return twiml(
    say(
      stringsFor(lang).fallbackNote +
        `Done, ${customer.name}. We have recorded your promise to pay ${speakNaira(amount)} by ${formatDate(promisedDate)}. ` +
        `Your balance remains ${balance > 0 ? speakNaira(balance) : "zero naira"} until the payment is received. ` +
        stringsFor(lang).goodbye
    ) + "<Hangup/>"
  );
}

function promiseDayGather(customer, amount, lang = "en") {
  return twiml(
    gather({
      action: actionUrl("promise-day", { customer: customer.id, amount: String(amount), lang }),
      prompt:
        `You will pay ${speakNaira(amount)}. On which day? Say today, tomorrow, or a day like Friday. ` +
        "Or press the number of days from now, 1 for tomorrow, up to 7.",
      hints: "today, tomorrow, Friday, Monday, next week, end of month",
      numDigits: 1,
    }) +
      say("We did not hear a day.") +
      `<Redirect method="POST">${esc(actionUrl("promise-day", { customer: customer.id, amount: String(amount), lang, retry: "1" }))}</Redirect>`
  );
}

function promiseAmountGather(customer, lang = "en", retry = false) {
  return twiml(
    gather({
      action: actionUrl("promise-amount", { customer: customer.id, lang, ...(retry ? { retry: "1" } : {}) }),
      prompt:
        (retry ? "No problem, let us start that promise again. " : "") +
        "How much will you pay? Say the amount, for example, one hundred thousand naira. " +
        "Or type the amount on your keypad and press hash.",
      hints: "one hundred thousand naira, fifty thousand, two fifty k, two hundred thousand",
      finishOnKey: "#",
    }) +
      say("We did not hear an amount.") +
      `<Redirect method="POST">${esc(actionUrl("promise-amount", { customer: customer.id, lang, retry: "1" }))}</Redirect>`
  );
}

/**
 * Confirm-back before any money promise is appended. Speech recognition
 * can mishear an amount or a day; the caller hears exactly what will be
 * recorded and must say yes (or press 1) before anything is written.
 */
function promiseConfirmGather(customer, amount, promisedDate, lang = "en") {
  return twiml(
    gather({
      action: actionUrl("promise-confirm", {
        customer: customer.id, amount: String(amount), date: promisedDate, lang,
      }),
      prompt:
        `Just to confirm, ${customer.name}: you will pay ${speakNaira(amount)} ` +
        `by ${formatDate(promisedDate)}. Is that correct? Say yes, or press 1, to record it. ` +
        "Say no, or press 2, to change it.",
      hints: "yes, correct, no, change it",
      numDigits: 1,
    }) +
      say("We did not hear your answer.") +
      `<Redirect method="POST">${esc(actionUrl("promise-confirm", {
        customer: customer.id, amount: String(amount), date: promisedDate, lang, retry: "1",
      }))}</Redirect>`
  );
}

const INTENT_LABELS = {
  balance: "hear your balance",
  promise: "make a payment promise",
  statement: "hear your last three transactions",
  verify: "verify a receipt code",
};

/** Low-confidence clarification: check the intent before acting on it. */
function confirmIntentGather(customer, analysis, lang = "en") {
  const extra = { customer: customer.id, lang, intent: analysis.intent };
  if (analysis.amount) extra.amount = String(analysis.amount);
  if (analysis.day) extra.date = analysis.day;
  return twiml(
    gather({
      action: actionUrl("confirm-intent", extra),
      prompt:
        `Sorry, the line was not clear. Did you want to ${INTENT_LABELS[analysis.intent]}? ` +
        "Say yes, or press 1. Say no, or press 2, to hear the options again.",
      hints: "yes, correct, no",
      numDigits: 1,
    }) +
      say("We did not hear your answer.") +
      `<Redirect method="POST">${esc(actionUrl("confirm-intent", { ...extra, retry: "1" }))}</Redirect>`
  );
}

/**
 * Smart next-best-action after a balance read: if money is owing (above
 * all if it is overdue), offer the payment promise in the same call
 * instead of hanging up and making the caller start again.
 */
function balanceResponse(store, params, customer, today, lang = "en") {
  const { text, balance } = balanceSpeech(store, customer, today, lang);
  const overdue = overdueOf(store.entries, customer.id, today);
  logCall(store, params, { type: "balance-read", balance, lang, overdueAmount: overdue.overdueAmount }, customer.id);
  if (balance <= 0) {
    return twiml(say(`${text} ${stringsFor(lang).goodbye}`) + "<Hangup/>");
  }
  const offer = overdue.overdueAmount > 0
    ? "Would you like to promise a payment now, so the shop knows when to expect it?"
    : "Would you like to promise a payment now?";
  return twiml(
    gather({
      action: actionUrl("next-action", { customer: customer.id, lang }),
      prompt: `${text} ${offer} Say yes, or press 1. Say no, or press 2, to finish.`,
      hints: "yes, payment promise, no",
      numDigits: 1,
    }) +
      say("We did not hear your answer. " + stringsFor(lang).goodbye) +
      "<Hangup/>"
  );
}

const VERIFY_PROMPT =
  "Please say your receipt code, for example, O W B 7 K 2 P. " +
  "Or key it in: for each character press its keypad key, then its tap position, " +
  "using zero for digits. For example, 7 K 2 P is 70, 52, 20, 71. Then press hash.";

function verifyGather(customer, lang, retry = false) {
  return twiml(
    gather({
      action: actionUrl("verify-code", { customer: customer.id, lang, ...(retry ? { retry: "1" } : {}) }),
      prompt: (retry ? "Sorry, that code was not recognised. " : "") + VERIFY_PROMPT,
      hints: "O W B, receipt code",
      finishOnKey: "#",
    }) +
      say("We did not hear a code.") +
      `<Redirect method="POST">${esc(actionUrl("verify-code", { customer: customer.id, lang, retry: retry ? "2" : "1" }))}</Redirect>`
  );
}

function verifyResultResponse(store, params, customer, found, lang) {
  const { code, entry, customer: receiptCustomer, balanceAfter } = found;
  logCall(store, params, { type: "receipt-verified", code, entryId: entry.id }, customer.id);
  const balanceText =
    balanceAfter > 0
      ? `The balance remaining after that payment was ${speakNaira(balanceAfter)}.`
      : balanceAfter < 0
        ? `That payment put the account in credit by ${speakNaira(balanceAfter)}.`
        : "That payment settled the account in full. Balance remaining, zero naira.";
  return twiml(
    say(
      stringsFor(lang).fallbackNote +
        `Receipt ${speakReceiptCode(code)} is confirmed. ` +
        `${receiptCustomer ? receiptCustomer.name : "The customer"} paid ${speakNaira(entry.amount)} ` +
        `on ${formatDate(entry.createdAt)}, by ${entry.method || "cash"}. ${balanceText} ` +
        stringsFor(lang).goodbye
    ) + "<Hangup/>"
  );
}


/** Dispatch a confirmed intent. Shared by the menu and the
 *  low-confidence clarification turn so both behave identically. */
function dispatchIntent(store, params, customer, intent, speech, lang, today, preset = {}) {
  logCall(store, params, { type: "intent", intent }, customer.id);

  if (intent === "balance") {
    return balanceResponse(store, params, customer, today, lang);
  }

  if (intent === "verify") {
    // One-shot: "verify receipt O W B 7 K 2 P" already carries the code.
    const spokenCode = normalizeReceiptCode(speech);
    const found = spokenCode && findReceipt(store.entries, store.customers, spokenCode);
    if (found) return verifyResultResponse(store, params, customer, found, lang);
    return verifyGather(customer, lang, Boolean(spokenCode));
  }

  if (intent === "statement") {
    const last3 = entriesFor(store.entries, customer.id).slice(-3);
    const balance = balanceOf(store.entries, customer.id);
    const spoken = last3.length
      ? last3.map(describeEntry).join(" ")
      : "There are no transactions on this account yet.";
    logCall(store, params, { type: "statement-read", balance }, customer.id);
    const offer = balance > 0
      ? "Would you like to promise a payment now? Say yes, or press 1. Say no, or press 2, to finish."
      : stringsFor(lang).goodbye;
    const inner = balance > 0
      ? gather({
          action: actionUrl("next-action", { customer: customer.id, lang }),
          prompt:
            stringsFor(lang).fallbackNote +
            `${customer.name}, here are your last ${last3.length} transactions. ${spoken} ` +
            `Your balance now is ${speakNaira(balance)}. ${offer}`,
          hints: "yes, payment promise, no",
          numDigits: 1,
        }) + say("We did not hear your answer. " + stringsFor(lang).goodbye) + "<Hangup/>"
      : say(
          stringsFor(lang).fallbackNote +
            `${customer.name}, here are your last ${last3.length} transactions. ${spoken} ` +
            `Your balance now is zero naira. ${offer}`
        ) + "<Hangup/>";
    return twiml(inner);
  }

  // intent === "promise". One-shot: "I go pay two fifty k on Friday"
  // already carries amount + day; confirm-back still runs before writing.
  const spokenAmount = preset.amount || parseSpokenAmount(speech);
  const spokenDay = preset.date || parsePromiseDay(speech, "");
  if (spokenAmount && spokenDay) {
    return promiseConfirmGather(customer, spokenAmount, spokenDay, lang);
  }
  if (spokenAmount) return promiseDayGather(customer, spokenAmount, lang);
  return promiseAmountGather(customer, lang);
}

/**
 * Handle one Twilio webhook POST. Pure enough to test: pass the parsed
 * form params plus the step query, get back { status, contentType, body }.
 */
export function handleVoice(params = {}, query = {}, store = getStore(), options = {}) {
  const startedAt = performance.now();
  const intentEngine = createIntentEngine(options.intentEngine);
  const step = query.step || "start";
  const today = isoDate();
  const speech = params.SpeechResult || "";
  const digits = params.Digits || "";
  const customer = query.customer
    ? store.customers.find((c) => c.id === query.customer) || null
    : null;
  const lang = isLanguage(query.lang) ? query.lang : "en";

  // Latency instrumentation: every webhook turn is timed and logged to
  // the call record. The hot path stays synchronous with no external
  // calls, so a turn is single-digit milliseconds of handler time;
  // the number is evidence, not a claim.
  const ok = (body) => {
    const handlerMs = Math.round((performance.now() - startedAt) * 10) / 10;
    logCall(store, params, { type: "webhook-timing", step, handlerMs }, customer?.id || null);
    return { status: 200, contentType: "text/xml", body, handlerMs };
  };

  switch (step) {
    case "start": {
      const known = customerByPhone(store, params.From);
      logCall(store, params, { type: "call-start", identifiedBy: known ? "phone" : null }, known?.id || null);
      // Language first: greetings/menu/balance localise from here on.
      // Direct menu/identify steps (tests, deep links) default to English.
      return ok(languageResponse(store, params, known));
    }

    case "language": {
      const chosen = parseLanguageChoice(speech, digits);
      const retry = Number(query.retry || 0);
      if (!chosen && retry < 1) {
        return ok(languageResponse(store, params, customer, true));
      }
      const chosenLang = chosen || "en"; // silence/invalid -> English, never a dead end
      logCall(store, params, { type: "language", lang: chosenLang }, customer?.id || null);
      if (customer) {
        return ok(
          menuResponse(
            store, params, customer,
            stringsFor(chosenLang).greeting(customer.name, store.business.name),
            chosenLang
          )
        );
      }
      return ok(identifyResponse(store, params, false, chosenLang));
    }

    case "identify": {
      const retry = Number(query.retry || 0);
      const matched =
        customerByShopCode(store, digits) || customerBySpokenName(store, speech);
      if (matched) {
        logCall(store, params, { type: "identified", via: digits ? "shop-code" : "speech" }, matched.id);
        return ok(menuResponse(store, params, matched, `Thank you, ${matched.name}.`, lang));
      }
      if (retry >= 1) return ok(callbackResponse(store, params, null, "could not identify caller", lang));
      return ok(identifyResponse(store, params, true, lang));
    }

    case "menu": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
      const analysis = intentEngine.analyze(speech, digits, params.Confidence);
      logCall(store, params, {
        type: "nlp-analysis", intent: analysis.intent,
        confidence: analysis.confidence, level: analysis.level,
        frustrated: analysis.frustrated, engine: analysis.engine || intentEngine.name,
      }, customer.id);
      if (analysis.frustrated) {
        return ok(callbackResponse(store, params, customer, "caller frustrated or asked for a human", lang));
      }
      if (!analysis.intent) {
        if (Number(query.retry || 0) >= 1) {
          return ok(callbackResponse(store, params, customer, "unclear menu choice", lang));
        }
        return ok(
          menuResponse(store, params, customer, "Sorry, we did not understand that.", lang)
        );
      }
      if (analysis.needsClarification) {
        logCall(store, params, { type: "clarification", intent: analysis.intent }, customer.id);
        return ok(confirmIntentGather(customer, analysis, lang));
      }
      return ok(dispatchIntent(store, params, customer, analysis.intent, speech, lang, today, {
        amount: analysis.amount, date: analysis.day,
      }));
    }

    case "confirm-intent": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
      if (detectFrustration(speech)) {
        return ok(callbackResponse(store, params, customer, "caller frustrated or asked for a human", lang));
      }
      if (isAffirmative(speech, digits)) {
        return ok(dispatchIntent(store, params, customer, query.intent, "", lang, today, {
          amount: Number(query.amount || 0) || null, date: query.date || null,
        }));
      }
      if (isNegative(speech, digits)) {
        return ok(menuResponse(store, params, customer, "No problem. Let us try again.", lang));
      }
      if (Number(query.retry || 0) >= 1) {
        return ok(callbackResponse(store, params, customer, "unclear clarification answer", lang));
      }
      return ok(confirmIntentGather(customer, {
        intent: query.intent, amount: Number(query.amount || 0) || null, day: query.date || null,
      }, lang));
    }

    case "next-action": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
      if (detectFrustration(speech)) {
        return ok(callbackResponse(store, params, customer, "caller frustrated or asked for a human", lang));
      }
      if (isAffirmative(speech, digits) || parseIntent(speech, "") === "promise") {
        const amount = parseSpokenAmount(speech);
        const day = parsePromiseDay(speech, "");
        if (amount && day) return ok(promiseConfirmGather(customer, amount, day, lang));
        if (amount) return ok(promiseDayGather(customer, amount, lang));
        logCall(store, params, { type: "next-action-accepted" }, customer.id);
        return ok(promiseAmountGather(customer, lang));
      }
      return ok(twiml(say(stringsFor(lang).goodbye) + "<Hangup/>"));
    }

    case "promise-confirm": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
      const amount = Number(query.amount || 0);
      const promisedDate = query.date || null;
      if (!amount || !promisedDate) return ok(promiseAmountGather(customer, lang));
      if (detectFrustration(speech)) {
        return ok(callbackResponse(store, params, customer, "caller frustrated or asked for a human", lang));
      }
      if (isAffirmative(speech, digits)) {
        return ok(recordPromiseResponse(store, params, customer, amount, promisedDate, lang));
      }
      if (isNegative(speech, digits)) {
        logCall(store, params, { type: "promise-confirm-declined", amount, promisedDate }, customer.id);
        return ok(promiseAmountGather(customer, lang, true));
      }
      if (Number(query.retry || 0) >= 1) {
        return ok(callbackResponse(store, params, customer, "unclear promise confirmation", lang));
      }
      return ok(promiseConfirmGather(customer, amount, promisedDate, lang));
    }

    case "promise-amount": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
      if (detectFrustration(speech)) {
        return ok(callbackResponse(store, params, customer, "caller frustrated or asked for a human", lang));
      }
      const amount = parseSpokenAmount(speech) || parseSpokenAmount(digits);
      if (!amount) {
        if (Number(query.retry || 0) >= 1) {
          return ok(callbackResponse(store, params, customer, "unclear promise amount", lang));
        }
        return ok(
          twiml(
            gather({
              action: actionUrl("promise-amount", { customer: customer.id, lang, retry: "1" }),
              prompt:
                "Sorry, we did not catch that amount. Please say it again, slowly. " +
                "For example, one hundred thousand naira. Or type it and press hash.",
              finishOnKey: "#",
            }) +
              say("We still did not hear an amount.") +
              `<Redirect method="POST">${esc(actionUrl("promise-amount", { customer: customer.id, lang, retry: "2" }))}</Redirect>`
          )
        );
      }
      // Amount step may also carry the day: "two fifty k on Friday".
      const spokenDay = parsePromiseDay(speech, "");
      if (spokenDay) {
        return ok(promiseConfirmGather(customer, amount, spokenDay, lang));
      }
      return ok(promiseDayGather(customer, amount, lang));
    }

    case "promise-day": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
      if (detectFrustration(speech)) {
        return ok(callbackResponse(store, params, customer, "caller frustrated or asked for a human", lang));
      }
      const amount = Number(query.amount || 0);
      const promisedDate = parsePromiseDay(speech, digits);
      if (!amount || !promisedDate) {
        if (Number(query.retry || 0) >= 1) {
          return ok(callbackResponse(store, params, customer, "unclear promise day", lang));
        }
        return ok(
          twiml(
            gather({
              action: actionUrl("promise-day", { customer: customer.id, amount: String(amount), lang, retry: "1" }),
              prompt:
                "Sorry, we did not catch that day. Say today, tomorrow, or a day like Friday. " +
                "Or press the number of days from now, 1 to 7.",
              numDigits: 1,
            }) +
              say("We still did not hear a day.") +
              `<Redirect method="POST">${esc(actionUrl("promise-day", { customer: customer.id, amount: String(amount), lang, retry: "2" }))}</Redirect>`
          )
        );
      }
      return ok(promiseConfirmGather(customer, amount, promisedDate, lang));
    }

    case "verify-code": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
      const code =
        normalizeReceiptCode(speech) || decodeReceiptCodeDtmf(digits);
      const found = code && findReceipt(store.entries, store.customers, code);
      if (found) return ok(verifyResultResponse(store, params, customer, found, lang));
      logCall(store, params, { type: "receipt-not-recognised" }, customer.id);
      if (Number(query.retry || 0) >= 1) {
        return ok(
          twiml(
            say(
              stringsFor(lang).fallbackNote +
                "Sorry, that receipt code was not recognised. Please check the code on your receipt " +
                "and call again, or ask the shop to confirm it. " +
                stringsFor(lang).goodbye
            ) + "<Hangup/>"
          )
        );
      }
      return ok(verifyGather(customer, lang, true));
    }

    default:
      return ok(identifyResponse(store, params, false, lang));
  }
}

/** Recent call activity + voice-appended entries, for the web/demo loop. */
export function callLogPayload(store = getStore()) {
  return {
    business: store.business,
    persistence: persistenceKind(),
    note:
      persistenceKind() === "github"
        ? "Voice state persisted via GitHub Contents API (private state repo); survives instance recycling."
        : "In-memory demo store: resets when the serverless instance recycles. Set GITHUB_TOKEN + GITHUB_STATE_REPO to persist (see README).",
    calls: store.callLog.slice(0, 20).map((call) => ({
      ...call,
      customerName:
        store.customers.find((c) => c.id === call.customerId)?.name || null,
    })),
    voiceEntries: store.entries
      .filter((e) => e.source === "voice")
      .slice(-20)
      .reverse(),
    balances: store.customers.map((c) => ({
      customerId: c.id,
      name: c.name,
      balance: balanceOf(store.entries, c.id),
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Twilio signature validation (only when a token is configured)       */
/* ------------------------------------------------------------------ */

/**
 * Twilio signs webhook requests with HMAC-SHA1 over the full URL plus
 * sorted POST params. Validate only if TWILIO_AUTH_TOKEN is set, so
 * local/demo testing works without one; production must set it.
 */
export function isValidTwilioSignature({ authToken, signature, url, params }) {
  if (!authToken) return true;
  if (!signature || !url) return false;
  const data =
    url +
    Object.keys(params || {})
      .sort()
      .map((k) => k + params[k])
      .join("");
  const expected = createHmac("sha1", authToken).update(data).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && timingSafeEqual(a, b);
}
