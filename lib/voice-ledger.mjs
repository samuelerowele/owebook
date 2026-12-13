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
 * State: an in-memory store on globalThis. That is a demo limitation —
 * serverless instances are ephemeral, so call logs and voice-appended
 * entries survive only while the instance stays warm. The store is
 * isolated behind createStore()/getStore() so a real database
 * (PostgreSQL, per the roadmap) can replace it without touching the
 * call flow.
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
  return globalThis.__owebookVoiceStore;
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

/** Parse "250000", "250,000", "250k", "two hundred and fifty thousand". */
export function parseSpokenAmount(text) {
  if (!text) return null;
  const cleaned = String(text).toLowerCase().replace(/naira|ngn|₦/g, " ").trim();

  const kMatch = cleaned.match(/([\d,.]+)\s*k\b/);
  if (kMatch) {
    const v = Math.round(parseFloat(kMatch[1].replace(/,/g, "")) * 1000);
    return v > 0 ? v : null;
  }
  const digits = cleaned.replace(/[,\s]/g, "").match(/\d+/);
  if (digits && !/[a-z]/.test(cleaned.replace(/and/g, ""))) {
    const v = parseInt(digits[0], 10);
    return v > 0 ? v : null;
  }
  // Word form: accumulate with hundred/thousand/million multipliers.
  let total = 0;
  let current = 0;
  let seen = false;
  for (const word of cleaned.replace(/-/g, " ").split(/\s+/)) {
    if (word in WORD_VALUES) {
      current += WORD_VALUES[word];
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
  const value = total + current;
  return seen && value > 0 ? value : null;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** "friday" / "tomorrow" / DTMF days-from-now -> ISO date, or null. */
export function parsePromiseDay(text, digits, today = new Date()) {
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const addDays = (d) => {
    const date = new Date(base);
    date.setDate(date.getDate() + d);
    return isoDate(date);
  };
  if (digits && /^[1-9]$/.test(digits.trim())) return addDays(parseInt(digits, 10));
  const said = String(text || "").toLowerCase();
  if (/\btoday\b/.test(said)) return addDays(0);
  if (/\btomorrow\b/.test(said)) return addDays(1);
  if (/next week/.test(said)) return addDays(7);
  for (let i = 0; i < WEEKDAYS.length; i++) {
    if (said.includes(WEEKDAYS[i])) {
      let delta = (i - base.getDay() + 7) % 7;
      if (delta === 0) delta = 7; // "Friday" said on a Friday means next Friday
      return addDays(delta);
    }
  }
  const inDays = said.match(/in (\d+) days?/);
  if (inDays) return addDays(parseInt(inDays[1], 10));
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

export function parseIntent(speech, digits) {
  const d = String(digits || "").trim();
  if (d === "1") return "balance";
  if (d === "2") return "promise";
  if (d === "3") return "statement";
  const said = String(speech || "").toLowerCase();
  if (/statement|history|last (three|3)|transactions/.test(said)) return "statement";
  if (/pay|promise|friday|monday|tuesday|wednesday|thursday|saturday|sunday|tomorrow/.test(said)) {
    return "promise";
  }
  if (/balance|owe|how much|outstanding|remain/.test(said)) return "balance";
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

function balanceSpeech(store, customer, today) {
  const balance = balanceOf(store.entries, customer.id);
  const rows = entriesFor(store.entries, customer.id);
  const lastPayment = [...rows].reverse().find((e) => e.type === "payment");
  const overdue = overdueOf(store.entries, customer.id, today);
  const due = nextDueDate(store.entries, customer.id, today);

  const parts = [];
  if (balance > 0) {
    parts.push(
      `${customer.name}, your balance with ${store.business.name} is ${speakNaira(balance)}.`
    );
  } else if (balance === 0) {
    parts.push(`${customer.name}, you have cleared your account. Your balance is zero naira. Thank you.`);
  } else {
    parts.push(
      `${customer.name}, you are in credit by ${speakNaira(balance)}. The shop owes you that amount.`
    );
  }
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
/* start -> (known caller) menu -> balance | promise-amount ->         */
/*          promise-day -> done | statement -> done                    */
/* start -> (unknown) identify -> menu | retry once -> callback        */
/* Any unclear step: repeat once, then log a callback and close.       */
/* ------------------------------------------------------------------ */

const MENU_PROMPT =
  "Say balance, or press 1, to hear how much you owe. " +
  "Say payment promise, or press 2, to tell us when you will pay. " +
  "Say statement, or press 3, to hear your last three transactions.";
const MENU_HINTS = "balance, how much do I owe, payment promise, I will pay, statement";

function menuResponse(store, params, customer, greeting) {
  logCall(store, params, { type: "menu", customerId: customer.id }, customer.id);
  return twiml(
    gather({
      action: actionUrl("menu", { customer: customer.id }),
      prompt: `${greeting} ${MENU_PROMPT}`,
      hints: MENU_HINTS,
      numDigits: 1,
    }) +
      // No input at all: Twilio falls through to here.
      say("We did not hear you. " + MENU_PROMPT) +
      `<Redirect method="POST">${esc(actionUrl("menu", { customer: customer.id, retry: "1" }))}</Redirect>`
  );
}

function callbackResponse(store, params, customer, reason) {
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
      "No wahala. We have logged a callback request, and someone from the shop will call you back. " +
        "Thank you for calling OweBook. Goodbye."
    ) + "<Hangup/>"
  );
}

function identifyResponse(store, params, retry) {
  const prompt = retry
    ? "Sorry, we still could not match that shop. Please say your shop name clearly, for example, Mama Nkechi Stores. " +
      "Or press your shop code: 1 for Mama Nkechi Stores, 2 for Okafor Wholesale."
    : `Welcome to OweBook, the credit book for ${store.business.name}. ` +
      "We could not recognise this phone number. Please say your shop name, for example, Mama Nkechi Stores. " +
      "Or press your shop code: 1 for Mama Nkechi Stores, 2 for Okafor Wholesale.";
  return twiml(
    gather({
      action: actionUrl("identify", retry ? { retry: "1" } : {}),
      prompt,
      hints: store.customers.map((c) => c.name).join(", "),
      numDigits: 1,
    }) +
      say("We did not hear you.") +
      `<Redirect method="POST">${esc(actionUrl("identify", { retry: retry ? "2" : "1" }))}</Redirect>`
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

  const ok = (body) => ({ status: 200, contentType: "text/xml", body });

  switch (step) {
    case "start": {
      const known = customerByPhone(store, params.From);
      logCall(store, params, { type: "call-start", identifiedBy: known ? "phone" : null }, known?.id || null);
      if (known) {
        return ok(
          menuResponse(
            store, params, known,
            `Welcome to OweBook, ${known.name}. This is the credit book for ${store.business.name}.`
          )
        );
      }
      return ok(identifyResponse(store, params, false));
    }

    case "identify": {
      const retry = Number(query.retry || 0);
      const matched =
        customerByShopCode(store, digits) || customerBySpokenName(store, speech);
      if (matched) {
        logCall(store, params, { type: "identified", via: digits ? "shop-code" : "speech" }, matched.id);
        return ok(menuResponse(store, params, matched, `Thank you, ${matched.name}.`));
      }
      if (retry >= 1) return ok(callbackResponse(store, params, null, "could not identify caller"));
      return ok(identifyResponse(store, params, true));
    }

    case "menu": {
      if (!customer) return ok(identifyResponse(store, params, false));
      const intent = parseIntent(speech, digits);
      if (!intent) {
        if (Number(query.retry || 0) >= 1) {
          return ok(callbackResponse(store, params, customer, "unclear menu choice"));
        }
        return ok(
          menuResponse(store, params, customer, "Sorry, we did not understand that.")
        );
      }
      logCall(store, params, { type: "intent", intent }, customer.id);

      if (intent === "balance") {
        const { text, balance } = balanceSpeech(store, customer, today);
        logCall(store, params, { type: "balance-read", balance }, customer.id);
        return ok(twiml(say(`${text} Thank you for calling OweBook. Goodbye.`) + "<Hangup/>"));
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
              `${customer.name}, here are your last ${last3.length} transactions. ${spoken} ` +
                `Your balance now is ${balance > 0 ? speakNaira(balance) : "zero naira"}. ` +
                "We will also send a summary link to the WhatsApp number we have for you. " +
                "Thank you for calling OweBook. Goodbye."
            ) + "<Hangup/>"
          )
        );
      }

      // intent === "promise"
      return ok(
        twiml(
          gather({
            action: actionUrl("promise-amount", { customer: customer.id }),
            prompt:
              "How much will you pay? Say the amount, for example, one hundred thousand naira. " +
              "Or type the amount on your keypad and press hash.",
            hints: "one hundred thousand naira, fifty thousand, two hundred thousand",
            finishOnKey: "#",
          }) +
            say("We did not hear an amount.") +
            `<Redirect method="POST">${esc(actionUrl("promise-amount", { customer: customer.id, retry: "1" }))}</Redirect>`
        )
      );
    }

    case "promise-amount": {
      if (!customer) return ok(identifyResponse(store, params, false));
      const amount = parseSpokenAmount(speech) || parseSpokenAmount(digits);
      if (!amount) {
        if (Number(query.retry || 0) >= 1) {
          return ok(callbackResponse(store, params, customer, "unclear promise amount"));
        }
        return ok(
          twiml(
            gather({
              action: actionUrl("promise-amount", { customer: customer.id, retry: "1" }),
              prompt:
                "Sorry, we did not catch that amount. Please say it again, slowly. " +
                "For example, one hundred thousand naira. Or type it and press hash.",
              finishOnKey: "#",
            }) +
              say("We still did not hear an amount.") +
              `<Redirect method="POST">${esc(actionUrl("promise-amount", { customer: customer.id, retry: "2" }))}</Redirect>`
          )
        );
      }
      return ok(
        twiml(
          gather({
            action: actionUrl("promise-day", { customer: customer.id, amount: String(amount) }),
            prompt:
              `You will pay ${speakNaira(amount)}. On which day? Say today, tomorrow, or a day like Friday. ` +
              "Or press the number of days from now, 1 for tomorrow, up to 7.",
            hints: "today, tomorrow, Friday, Monday, next week",
            numDigits: 1,
          }) +
            say("We did not hear a day.") +
            `<Redirect method="POST">${esc(actionUrl("promise-day", { customer: customer.id, amount: String(amount), retry: "1" }))}</Redirect>`
        )
      );
    }

    case "promise-day": {
      if (!customer) return ok(identifyResponse(store, params, false));
      const amount = Number(query.amount || 0);
      const promisedDate = parsePromiseDay(speech, digits);
      if (!amount || !promisedDate) {
        if (Number(query.retry || 0) >= 1) {
          return ok(callbackResponse(store, params, customer, "unclear promise day"));
        }
        return ok(
          twiml(
            gather({
              action: actionUrl("promise-day", { customer: customer.id, amount: String(amount), retry: "1" }),
              prompt:
                "Sorry, we did not catch that day. Say today, tomorrow, or a day like Friday. " +
                "Or press the number of days from now, 1 to 7.",
              numDigits: 1,
            }) +
              say("We still did not hear a day.") +
              `<Redirect method="POST">${esc(actionUrl("promise-day", { customer: customer.id, amount: String(amount), retry: "2" }))}</Redirect>`
          )
        );
      }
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
      return ok(
        twiml(
          say(
            `Done, ${customer.name}. We have recorded your promise to pay ${speakNaira(amount)} by ${formatDate(promisedDate)}. ` +
              `Your balance remains ${balance > 0 ? speakNaira(balance) : "zero naira"} until the payment is received. ` +
              "Thank you for calling OweBook. Goodbye."
          ) + "<Hangup/>"
        )
      );
    }

    default:
      return ok(identifyResponse(store, params, false));
  }
}

/** Recent call activity + voice-appended entries, for the web/demo loop. */
export function callLogPayload(store = getStore()) {
  return {
    business: store.business,
    note: "In-memory demo store: resets when the serverless instance recycles. Production replaces this with a database.",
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
