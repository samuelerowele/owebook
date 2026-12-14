/**
 * OweBook shared NLP engine — pure, dependency-light, runs identically
 * in the browser demo, the Twilio phone webhook, and the Conversation
 * Relay handler. Deterministic intent + entity extraction for formal
 * English, informal English and Nigerian Pidgin. No LLM, no external
 * APIs: every amount and date accepted is explainable and unit-tested.
 * An LLM classifier could later implement the same analyze() shape
 * (see createIntentEngine) — none is called or claimed today.
 */

import { isoDate } from "./ledger.js";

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
/* Deterministic NLP analysis: confidence, frustration, adapter        */
/* ------------------------------------------------------------------ */

const FRUSTRATION =
  /\b(i (already )?said|you no dey hear|you are not listening|not listening|this (thing )?(no|does not|doesn't) work|stupid|useless|agent|human being|speak to (a )?(human|person|agent)|talk to (a )?(human|person|agent)|call me back|callback)\b/;

/** Caller is frustrated or asking for a human: escalate, don't loop. */
export function detectFrustration(speech) {
  return FRUSTRATION.test(String(speech || "").toLowerCase());
}

export function isAffirmative(speech, digits) {
  if (String(digits || "").trim() === "1") return true;
  return /^\s*(yes|yeah|yep|correct|na so|exactly|confirm|okay|ok)\b/i.test(String(speech || ""));
}

export function isNegative(speech, digits) {
  if (String(digits || "").trim() === "2") return true;
  return /^\s*(no|nope|not correct|wrong|cancel|stop)\b/i.test(String(speech || ""));
}

/**
 * Analyse one utterance: intent + entities + a confidence level.
 * Twilio sends a speech Confidence (0-1) on <Gather> results; DTMF is
 * unambiguous, so it scores 1. Without a Twilio confidence value the
 * score is a transparent heuristic from what matched — never invented
 * precision. Low confidence must trigger a clarification turn, and a
 * misheard money amount must never silently record (see the
 * promise-confirm step).
 */
export function analyzeUtterance(speech, digits, twilioConfidence) {
  const intent = parseIntent(speech, digits);
  const amount = intent === "promise" ? parseSpokenAmount(speech) : null;
  const day = intent === "promise" ? parsePromiseDay(speech, "") : null;
  const frustrated = detectFrustration(speech);
  let confidence;
  const parsed = Number(twilioConfidence);
  if (String(digits || "").trim()) confidence = 1;
  else if (Number.isFinite(parsed) && twilioConfidence !== undefined && twilioConfidence !== "") {
    confidence = Math.min(1, Math.max(0, parsed));
  } else if (!String(speech || "").trim()) confidence = 0;
  else if (intent && (amount || day)) confidence = 0.9;
  else if (intent) confidence = 0.85;
  else confidence = 0.3;
  const level = confidence >= 0.75 ? "high" : confidence >= 0.55 ? "medium" : "low";
  return {
    intent, amount, day, frustrated, confidence, level,
    needsClarification: Boolean(intent) && level === "low" && !String(digits || "").trim(),
    engine: "deterministic-nlp",
  };
}

/**
 * Adapter interface for utterance understanding. The shipped engine is
 * deterministic and dependency-free; a future LLM classifier only has
 * to implement analyze(speech, digits, confidence) returning the same
 * shape. Ledger writes stay deterministic either way.
 */
export const deterministicIntentEngine = {
  name: "deterministic-nlp",
  analyze: analyzeUtterance,
};

export function createIntentEngine(custom) {
  return custom && typeof custom.analyze === "function" ? custom : deterministicIntentEngine;
}

