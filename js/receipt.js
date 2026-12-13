/**
 * Trust-receipt verification codes — pure functions, no DOM, no secrets.
 *
 * Every payment entry has a short human code such as OWB-7K2P. The code is
 * deterministically derived (hash-based) from stable entry fields, so the
 * web app and the Twilio voice agent always agree on it, seed-entry codes
 * are stable across reloads and days (the relative seed date is deliberately
 * NOT hashed), and nothing extra has to be stored.
 *
 * It is a lookup/confirmation code, not a cryptographic signature: anyone
 * holding the code can ask OweBook to read the payment back. That is the
 * point — proof either side can check by web or by phone call.
 */

import { entriesFor } from "./ledger.js";

/** Unambiguous alphabet: no 0/O, 1/I/L confusion when read aloud. */
export const RECEIPT_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const RECEIPT_PREFIX = "OWB";

/** cyrb53-style hash: small, deterministic, good enough for a short code. */
function hashString(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * The verification code for a payment entry, e.g. "OWB-7K2P".
 * Returns null for non-payment entries. Stable fields only:
 * id + customerId + amount + method (never createdAt — seed dates move).
 */
export function receiptCodeForEntry(entry) {
  if (!entry || entry.type !== "payment") return null;
  const material = [
    "owebook-receipt-v1",
    entry.id,
    entry.customerId,
    entry.amount,
    entry.method || "cash",
  ].join("|");
  let n = hashString(material);
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    suffix += RECEIPT_ALPHABET[n % RECEIPT_ALPHABET.length];
    n = Math.floor(n / RECEIPT_ALPHABET.length);
  }
  return `${RECEIPT_PREFIX}-${suffix}`;
}

/**
 * Normalise anything a human might type or say into "OWB-XXXX", or null.
 * Accepts "owb-7k2p", "OWB 7K2P", "7K2P", "o w b seven k two p",
 * "receipt code 7 K 2 P", with common speech confusions (oh->0 is not in
 * the alphabet, so O is dropped as prefix noise; "for"->4, "ate"->8...).
 */
const SPOKEN_DIGITS = {
  zero: "0", oh: "0", one: "1", two: "2", to: "2", too: "2",
  three: "3", four: "4", for: "4", five: "5", six: "6", seven: "7",
  eight: "8", ate: "8", nine: "9",
};

export function normalizeReceiptCode(input) {
  if (!input) return null;
  const words = String(input)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((w) => SPOKEN_DIGITS[w] || w)
    .filter((w) => !["receipt", "code", "verify", "verification", "number", "is", "the", "my"].includes(w));
  let joined = words.join("").toUpperCase();
  if (joined.startsWith(RECEIPT_PREFIX)) joined = joined.slice(RECEIPT_PREFIX.length);
  // Keep only alphabet characters; a valid suffix is exactly four of them.
  const suffix = [...joined].filter((ch) => RECEIPT_ALPHABET.includes(ch)).join("");
  if (suffix.length !== 4) return null;
  return `${RECEIPT_PREFIX}-${suffix}`;
}

/**
 * DTMF entry, multi-tap style so letters are unambiguous:
 * each character is two key presses — key, then tap position.
 * Digits use tap 0 (7 -> "70"); letters use their phone-keypad key and
 * position (K is the 2nd letter on key 5 -> "52"). So OWB-7K2P is keyed
 * as 70 52 20 71, then #. Documented in README and spoken in the prompt.
 */
const KEYPAD = {
  2: "ABC", 3: "DEF", 4: "GHI", 5: "JKL",
  6: "MNO", 7: "PQRS", 8: "TUV", 9: "WXYZ",
};

export function encodeReceiptCodeDtmf(code) {
  const normalized = normalizeReceiptCode(code);
  if (!normalized) return null;
  return [...normalized.slice(4)]
    .map((ch) => {
      if (/\d/.test(ch)) return `${ch}0`;
      for (const [key, letters] of Object.entries(KEYPAD)) {
        const pos = letters.indexOf(ch);
        if (pos >= 0) return `${key}${pos + 1}`;
      }
      return "";
    })
    .join("");
}

export function decodeReceiptCodeDtmf(digits) {
  const clean = String(digits || "").replace(/\D/g, "");
  if (clean.length !== 8) return null;
  let suffix = "";
  for (let i = 0; i < 8; i += 2) {
    const key = clean[i];
    const tap = Number(clean[i + 1]);
    if (tap === 0) {
      if (!RECEIPT_ALPHABET.includes(key)) return null;
      suffix += key;
    } else {
      const letters = KEYPAD[key];
      if (!letters || tap > letters.length) return null;
      suffix += letters[tap - 1];
    }
  }
  return normalizeReceiptCode(suffix);
}

/**
 * Look a code up across all payment entries.
 * Returns { code, entry, customer, balanceAfter } or null.
 * balanceAfter is the customer's running balance immediately after that
 * payment — derived from the ledger, like every balance in OweBook.
 */
export function findReceipt(entries, customers, codeInput) {
  const code = normalizeReceiptCode(codeInput);
  if (!code) return null;
  for (const entry of entries || []) {
    if (receiptCodeForEntry(entry) !== code) continue;
    const customer = (customers || []).find((c) => c.id === entry.customerId) || null;
    let running = 0;
    let balanceAfter = null;
    for (const row of entriesFor(entries, entry.customerId)) {
      running += row.amount;
      if (row.id === entry.id) {
        balanceAfter = running;
        break;
      }
    }
    return { code, entry, customer, balanceAfter };
  }
  return null;
}

/** "OWB-7K2P" -> "O W B, 7 K 2 P" for text-to-speech. */
export function speakReceiptCode(code) {
  const normalized = normalizeReceiptCode(code);
  if (!normalized) return String(code || "");
  return `O W B, ${[...normalized.slice(4)].join(" ")}`;
}
