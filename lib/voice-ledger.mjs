/**
 * OweBook Voice — Twilio webhook logic (TwiML + <Gather>).
 *
 * Classic Voice webhooks, deliberately: they work on a Twilio Trial
 * account today and upgrade cleanly to Conversation Relay later.
 * No LLM, no external APIs, no secrets in code.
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

/* ------------------------------------------------------------------ */
/* Spoken naira                                                        */
/* ------------------------------------------------------------------ */

const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight",
  "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen",
  "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function underThousand(n) {
  const parts = [];
  if (n >= 100) parts.push(`${ONES[Math.floor(n / 100)]} hundred`);
  const rest = n % 100;
  if (rest >= 20) {
    parts.push(
      (parts.length ? "and " : "") +
        TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : "")
    );
  } else if (rest > 0) {
    parts.push((parts.length ? "and " : "") + ONES[rest]);
  }
  return parts.join(" ");
}

/** 250000 -> "two hundred and fifty thousand naira" */
export function speakNaira(amount) {
  const n = Math.round(Math.abs(Number(amount) || 0));
  if (n === 0) return "zero naira";
  const parts = [];
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  if (millions) parts.push(`${underThousand(millions)} million`);
  if (thousands) parts.push(`${underThousand(thousands)} thousand`);
  if (rest) parts.push(`${parts.length && rest < 100 ? "and " : ""}${underThousand(rest)}`);
  return `${parts.join(" ")} naira`;
}

/* ------------------------------------------------------------------ */
/* Parsing what the caller said / pressed                              */
/* ------------------------------------------------------------------ */

const WORD_VALUES = Object.fromEntries(ONES.map((w, i) => [w, i]));
for (let i = 2; i < TENS.length; i++) WORD_VALUES[TENS[i]] = i * 10;

/**
 * Parse a spoken amount, formal or informal:
 * "250000", "₦100,000", "250k", "two fifty k", "250 thousand",
 * "two hundred and fifty thousand", "one point five million",
 * "half a million", "1.5m".
 */
export function parseSpokenAmount(text) {
  if (!text) return null;
  const cleaned = String(text)
    .toLowerCase()
    .replace(/naira|ngn|₦/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;

  // Fractions of a million/thousand: "half a million", "quarter million".
  const fraction = cleaned.match(/\b(half|quarter)\b[^.]*\b(million|thousand)\b/);
  if (fraction) {
    const base = fraction[2] === "million" ? 1_000_000 : 1000;
    return Math.round(base * (fraction[1] === "half" ? 0.5 : 0.25));
  }

  // Decimal words: "one point five million", "two point five k".
  const decimalWords = cleaned.match(
    /\b(zero|one|two|three|four|five|six|seven|eight|nine)\s+point\s+(zero|one|two|three|four|five|six|seven|eight|nine)\b\s*(million|thousand|k|m)?/
  );
  if (decimalWords) {
    const value = WORD_VALUES[decimalWords[1]] + WORD_VALUES[decimalWords[2]] / 10;
    const multiplier =
      decimalWords[3] === "million" || decimalWords[3] === "m"
        ? 1_000_000
        : decimalWords[3] === "thousand" || decimalWords[3] === "k"
          ? 1000
          : 1;
    const result = Math.round(value * multiplier);
    return result > 0 ? result : null;
  }

  // Digits with a multiplier: "250k", "1.5m", "250 thousand", "2 million".
  const digitMultiplier = cleaned.match(/([\d][\d,.]*)\s*(k|m|thousand|million)\b/);
  if (digitMultiplier) {
    const base = parseFloat(digitMultiplier[1].replace(/,/g, ""));
    const multiplier =
      digitMultiplier[2] === "k" || digitMultiplier[2] === "thousand" ? 1000 : 1_000_000;
    const result = Math.round(base * multiplier);
    return result > 0 ? result : null;
  }

  // Plain digits anywhere: "₦100,000", "I will pay 100000".
  const digits = cleaned.match(/\d[\d,]*/);
  if (digits && !/\b(hundred|thousand|million)\b/.test(cleaned)) {
    const v = parseInt(digits[0].replace(/,/g, ""), 10);
    // A bare small number in a sentence ("pay in 2 days") is not an amount;
    // a bare number alone (DTMF / typed) always is.
    if (v > 0 && (v >= 1000 || cleaned === digits[0])) return v;
    if (!/[a-z]/.test(cleaned)) return v > 0 ? v : null;
  }

  // Word form: accumulate with hundred/thousand/million multipliers.
  // A trailing "k" multiplies the whole word number: "two fifty k" = 250,000.
  const words = cleaned.replace(/-/g, " ").split(/\s+/);
  const trailingK = words.includes("k"); // "two fifty k on Friday"
  let total = 0;
  let current = 0;
  let seen = false;
  for (const word of words) {
    if (word in WORD_VALUES) {
      const value = WORD_VALUES[word];
      // "two fifty" means 250: a lone ones digit before a tens word is
      // the hundreds digit. ("twenty five" still adds normally.)
      if (value >= 20 && current > 0 && current < 10) current = current * 100 + value;
      else current += value;
      seen = true;
    } else if (word === "hundred") {
      current = (current || 1) * 100;
      seen = true;
    } else if (word === "thousand") {
      total += (current || 1) * 1000;
      current = 0;
      seen = true;
    } else if (word === "million") {
      total += (current || 1) * 1_000_000;
      current = 0;
      seen = true;
    }
  }
  let value = total + current;
  if (trailingK && total === 0) value *= 1000;
  return seen && value > 0 ? value : null;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const WEEKDAY_ALIASES = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5, saturday: 6, sat: 6,
};

/**
 * "friday" / "tomorrow" / "next week Monday" / "end of month" /
 * "next tomorrow" (Pidgin: day after tomorrow) / DTMF days-from-now
 * -> ISO date, or null.
 */
export function parsePromiseDay(text, digits, today = new Date()) {
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const addDays = (d) => {
    const date = new Date(base);
    date.setDate(date.getDate() + d);
    return isoDate(date);
  };
  if (digits && /^[1-9]$/.test(digits.trim())) return addDays(parseInt(digits, 10));
  const said = String(text || "").toLowerCase();

  if (/\b(end of (the )?month|month[ -]?end|when month end)\b/.test(said)) {
    return isoDate(new Date(base.getFullYear(), base.getMonth() + 1, 0));
  }
  if (/\bnext tomorrow\b/.test(said)) return addDays(2);
  if (/\btoday\b/.test(said)) return addDays(0);
  if (/\btomorrow\b/.test(said)) return addDays(1);

  const weekdayMatch = said.match(
    /\b(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat)\b/
  );
  if (weekdayMatch) {
    const target = WEEKDAY_ALIASES[weekdayMatch[1]];
    let delta = (target - base.getDay() + 7) % 7;
    if (/\bnext week\b/.test(said)) {
      // "next week Monday" is the Monday of next week, not this coming one.
      return addDays(delta + 7);
    }
    if (delta === 0 && !/\bthis\b/.test(said)) delta = 7; // "Friday" on a Friday = next Friday
    return addDays(delta);
  }

  const inWeeks = said.match(/\b(?:in\s+)?(\d+|one|two|three|four)\s+weeks?\b/);
  if (inWeeks) {
    const n = /^\d+$/.test(inWeeks[1]) ? parseInt(inWeeks[1], 10) : WORD_VALUES[inWeeks[1]];
    if (n) return addDays(n * 7);
  }
  if (/next week/.test(said)) return addDays(7);
  const inDays = said.match(/in (\d+|one|two|three|four|five|six|seven) days?/);
  if (inDays) {
    const n = /^\d+$/.test(inDays[1]) ? parseInt(inDays[1], 10) : WORD_VALUES[inDays[1]];
    if (n) return addDays(n);
  }
  return null;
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

/**
 * Intent from speech or DTMF. Formal English, informal English and
 * Nigerian Pidgin all land in the same three intents:
 *   balance   "how much do I owe", "how much I dey owe", "wetin remain",
 *             "my balance", "na how much I still owe"
 *   promise   "I will pay Friday", "I go pay Friday", "na Friday I go pay",
 *             "I wan pay two fifty k tomorrow"
 *   statement "send my statement", "wetin I don pay", "show my record"
 */
export function parseIntent(speech, digits) {
  const d = String(digits || "").trim();
  if (d === "1") return "balance";
  if (d === "2") return "promise";
  if (d === "3") return "statement";
  if (d === "4") return "verify";
  const said = String(speech || "").toLowerCase().trim();
  if (!said) return null;

  if (/verify|receipt code|check (my|the) receipt|confirm (my|the) payment/.test(said)) {
    return "verify";
  }
  if (
    /statement|history|transactions?|last (three|3)|my record|wetin i don pay|what (have|did) i (paid|pay)|send (me )?(my|the) (statement|record|summary)/.test(said)
  ) {
    return "statement";
  }
  // Promise before balance: "I go pay" must not be read as a balance ask,
  // but a pure balance question ("how much I dey owe") has no pay verb.
  if (
    /\b(i|we)\s+(go|gonna|will|wan|want to|promise to|dey go)\s+pay\b/.test(said) ||
    /\bna\b[^.]*\bi go pay\b/.test(said) ||
    /\bpay(ment)?\s+promise\b/.test(said) ||
    /\bpromise\b/.test(said) ||
    /\bpay\b[^.]*\b(today|tomorrow|next tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|end of (the )?month|next week)\b/.test(said) ||
    /\b(today|tomorrow|next tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b[^.]*\bpay\b/.test(said)
  ) {
    return "promise";
  }
  if (
    /balance|how much|wetin remain|wetin i (still )?owe|dey owe|still owe|outstanding|remain(ing)?|na how much/.test(said)
  ) {
    return "balance";
  }
  if (/\bpay\b/.test(said)) return "promise";
  return null;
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

/**
 * Handle one Twilio webhook POST. Pure enough to test: pass the parsed
 * form params plus the step query, get back { status, contentType, body }.
 */
export function handleVoice(params = {}, query = {}, store = getStore()) {
  const step = query.step || "start";
  const today = isoDate();
  const speech = params.SpeechResult || "";
  const digits = params.Digits || "";
  const customer = query.customer
    ? store.customers.find((c) => c.id === query.customer) || null
    : null;
  const lang = isLanguage(query.lang) ? query.lang : "en";

  const ok = (body) => ({ status: 200, contentType: "text/xml", body });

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
      const intent = parseIntent(speech, digits);
      if (!intent) {
        if (Number(query.retry || 0) >= 1) {
          return ok(callbackResponse(store, params, customer, "unclear menu choice", lang));
        }
        return ok(
          menuResponse(store, params, customer, "Sorry, we did not understand that.", lang)
        );
      }
      logCall(store, params, { type: "intent", intent }, customer.id);

      if (intent === "balance") {
        const { text, balance } = balanceSpeech(store, customer, today, lang);
        logCall(store, params, { type: "balance-read", balance, lang }, customer.id);
        return ok(twiml(say(`${text} ${stringsFor(lang).goodbye}`) + "<Hangup/>"));
      }

      if (intent === "verify") {
        // One-shot: "verify receipt O W B 7 K 2 P" already carries the code.
        const spokenCode = normalizeReceiptCode(speech);
        const found = spokenCode && findReceipt(store.entries, store.customers, spokenCode);
        if (found) return ok(verifyResultResponse(store, params, customer, found, lang));
        return ok(verifyGather(customer, lang, Boolean(spokenCode)));
      }

      if (intent === "statement") {
        const last3 = entriesFor(store.entries, customer.id).slice(-3);
        const balance = balanceOf(store.entries, customer.id);
        const spoken = last3.length
          ? last3.map(describeEntry).join(" ")
          : "There are no transactions on this account yet.";
        logCall(store, params, { type: "statement-read", balance }, customer.id);
        return ok(
          twiml(
            say(
              stringsFor(lang).fallbackNote +
                `${customer.name}, here are your last ${last3.length} transactions. ${spoken} ` +
                `Your balance now is ${balance > 0 ? speakNaira(balance) : "zero naira"}. ` +
                "We will also send a summary link to the WhatsApp number we have for you. " +
                stringsFor(lang).goodbye
            ) + "<Hangup/>"
          )
        );
      }

      // intent === "promise". One-shot: "I go pay two fifty k on Friday"
      // already carries amount + day, so record it without extra turns.
      const spokenAmount = parseSpokenAmount(speech);
      const spokenDay = parsePromiseDay(speech, "");
      if (spokenAmount && spokenDay) {
        return ok(recordPromiseResponse(store, params, customer, spokenAmount, spokenDay, lang));
      }
      if (spokenAmount) return ok(promiseDayGather(customer, spokenAmount, lang));
      return ok(
        twiml(
          gather({
            action: actionUrl("promise-amount", { customer: customer.id, lang }),
            prompt:
              "How much will you pay? Say the amount, for example, one hundred thousand naira. " +
              "Or type the amount on your keypad and press hash.",
            hints: "one hundred thousand naira, fifty thousand, two fifty k, two hundred thousand",
            finishOnKey: "#",
          }) +
            say("We did not hear an amount.") +
            `<Redirect method="POST">${esc(actionUrl("promise-amount", { customer: customer.id, lang, retry: "1" }))}</Redirect>`
        )
      );
    }

    case "promise-amount": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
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
        return ok(recordPromiseResponse(store, params, customer, amount, spokenDay, lang));
      }
      return ok(promiseDayGather(customer, amount, lang));
    }

    case "promise-day": {
      if (!customer) return ok(identifyResponse(store, params, false, lang));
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
      return ok(recordPromiseResponse(store, params, customer, amount, promisedDate, lang));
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
