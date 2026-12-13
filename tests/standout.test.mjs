import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  decodeReceiptCodeDtmf,
  encodeReceiptCodeDtmf,
  findReceipt,
  normalizeReceiptCode,
  receiptCodeForEntry,
} from "../js/receipt.js";
import {
  LANGUAGES,
  parseLanguageChoice,
  stringsFor,
  welcomeLine,
} from "../js/i18n.js";
import { TOUR_STEPS } from "../js/tour.js";
import { seedState } from "../js/seed.js";
import { createStore, handleVoice, parseIntent } from "../lib/voice-ledger.mjs";

const call = (store, params, query = {}) =>
  handleVoice({ CallSid: "CA-standout", ...params }, query, store).body;

function mamaPayment() {
  const { customers, entries } = seedState();
  const entry = entries.find(
    (e) => e.customerId === "c-mama-nkechi" && e.type === "payment"
  );
  return { customers, entries, entry, code: receiptCodeForEntry(entry) };
}

test("receipt codes are deterministic, well-formed and stable for seed entries", () => {
  const { entries, entry, code } = mamaPayment();
  assert.match(code, /^OWB-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
  // Same entry data -> same code, every time (web and voice agree).
  assert.equal(receiptCodeForEntry({ ...entry }), code);
  // Seed dates are relative to today; a different createdAt must not
  // change the code, so it is stable across reloads and days.
  assert.equal(
    receiptCodeForEntry({ ...entry, createdAt: "2030-01-01T00:00:00.000Z" }),
    code
  );
  // Non-payments have no receipt code; seed payment codes are distinct.
  assert.equal(receiptCodeForEntry(entries.find((e) => e.type === "credit")), null);
  const codes = entries.filter((e) => e.type === "payment").map(receiptCodeForEntry);
  assert.equal(new Set(codes).size, codes.length);
});

test("receipt lookup returns amount, customer and balance after", () => {
  const { customers, entries, code } = mamaPayment();
  const found = findReceipt(entries, customers, code.toLowerCase());
  assert.equal(found.code, code);
  assert.equal(found.entry.amount, -200000);
  assert.equal(found.customer.name, "Mama Nkechi Stores");
  assert.equal(found.balanceAfter, 250000); // 450k credit - 200k payment
  assert.equal(findReceipt(entries, customers, "OWB-ZZZZ"), null);
  assert.equal(findReceipt(entries, customers, "nonsense"), null);
});

test("spoken and typed receipt codes normalise", () => {
  const { code } = mamaPayment();
  const suffix = code.slice(4);
  assert.equal(normalizeReceiptCode(code), code);
  assert.equal(normalizeReceiptCode(suffix.toLowerCase()), code);
  assert.equal(normalizeReceiptCode(`receipt code ${[...suffix].join(" ")}`), code);
  assert.equal(
    normalizeReceiptCode(`o w b ${[...suffix].map((c) => ({ 4: "four", 5: "five" }[c] || c)).join(" ")}`),
    code
  );
  assert.equal(normalizeReceiptCode("OWB-12"), null);
});

test("DTMF multi-tap encoding round-trips receipt codes", () => {
  const { code } = mamaPayment();
  const dtmf = encodeReceiptCodeDtmf(code);
  assert.match(dtmf, /^\d{8}$/);
  assert.equal(decodeReceiptCodeDtmf(dtmf), code);
  // Documented example: 7K2P -> 70 52 20 71
  assert.equal(encodeReceiptCodeDtmf("OWB-7K2P"), "70522071");
  assert.equal(decodeReceiptCodeDtmf("70522071"), "OWB-7K2P");
  assert.equal(decodeReceiptCodeDtmf("123"), null);
  assert.equal(decodeReceiptCodeDtmf("10203040"), null);
});

test("voice: verify receipt by speech reads back the payment", () => {
  const store = createStore();
  const { code } = mamaPayment();
  const menu = call(
    store,
    { From: "+2348030000001", Digits: "4" },
    { step: "menu", customer: "c-mama-nkechi" }
  );
  assert.match(menu, /say your receipt code/i);

  const spoken = `o w b ${[...code.slice(4)].join(" ")}`;
  const twiml = call(
    store,
    { From: "+2348030000001", SpeechResult: spoken },
    { step: "verify-code", customer: "c-mama-nkechi" }
  );
  assert.match(twiml, /is confirmed/);
  assert.match(twiml, /Mama Nkechi Stores paid two hundred thousand naira/);
  assert.match(twiml, /balance remaining after that payment was two hundred and fifty thousand naira/);
});

test("voice: verify receipt by DTMF, and wrong code is not recognised", () => {
  const store = createStore();
  const { code } = mamaPayment();
  const ok = call(
    store,
    { From: "+2348030000001", Digits: encodeReceiptCodeDtmf(code) },
    { step: "verify-code", customer: "c-mama-nkechi" }
  );
  assert.match(ok, /is confirmed/);

  const retry = call(
    store,
    { From: "+2348030000001", SpeechResult: "o w b z z z z" },
    { step: "verify-code", customer: "c-mama-nkechi" }
  );
  assert.match(retry, /not recognised/);
  assert.match(retry, /<Gather/); // one retry

  const giveUp = call(
    store,
    { From: "+2348030000001", Digits: "99999999" },
    { step: "verify-code", customer: "c-mama-nkechi", retry: "1" }
  );
  assert.match(giveUp, /was not recognised/);
  assert.match(giveUp, /<Hangup\/>/);
});

test("verify intent parses from speech and DTMF 4", () => {
  assert.equal(parseIntent("", "4"), "verify");
  assert.equal(parseIntent("verify receipt", ""), "verify");
  assert.equal(parseIntent("check my receipt code", ""), "verify");
  assert.equal(parseIntent("how much I dey owe", ""), "balance");
});

test("language choice parses digits and spoken names", () => {
  assert.equal(parseLanguageChoice("", "1"), "en");
  assert.equal(parseLanguageChoice("", "2"), "pcm");
  assert.equal(parseLanguageChoice("", "3"), "ha");
  assert.equal(parseLanguageChoice("", "4"), "yo");
  assert.equal(parseLanguageChoice("", "5"), "ig");
  assert.equal(parseLanguageChoice("Pidgin abeg", ""), "pcm");
  assert.equal(parseLanguageChoice("Hausa", ""), "ha");
  assert.equal(parseLanguageChoice("Yoruba", ""), "yo");
  assert.equal(parseLanguageChoice("Igbo", ""), "ig");
  assert.equal(parseLanguageChoice("English", ""), "en");
  assert.equal(parseLanguageChoice("banana", ""), null);
  assert.equal(LANGUAGES.length, 5);
  for (const { code } of LANGUAGES) assert.ok(welcomeLine(code).length > 10);
  assert.match(welcomeLine("pcm"), /How far/);
  assert.match(welcomeLine("ha"), /Barka da zuwa/);
  assert.match(welcomeLine("yo"), /káàbọ̀/);
  assert.match(welcomeLine("ig"), /Nnọọ/);
  assert.equal(stringsFor("xx").welcome, stringsFor("en").welcome);
});

test("voice: each language greets, menus and reads the balance localised", () => {
  const expectations = {
    1: [/Welcome to OweBook/, /press 4/, /your balance with/],
    2: [/How far/, /press 4/, /you still dey owe/],
    3: [/Barka da zuwa/, /danna 4/, /abin da kake bin/],
    4: [/káàbọ̀/, /tẹ 4/i, /iye tí o jẹ/],
    5: [/Nnọọ/, /pịa 4/i, /ego ị ji/],
  };
  for (const [digit, patterns] of Object.entries(expectations)) {
    const store = createStore();
    const menu = call(
      store,
      { From: "+2348030000001", Digits: digit },
      { step: "language", customer: "c-mama-nkechi" }
    );
    assert.match(menu, patterns[0], `greeting for digit ${digit}`);
    assert.match(menu, patterns[1], `menu for digit ${digit}`);
    const lang = parseLanguageChoice("", digit);
    const balance = call(
      store,
      { From: "+2348030000001", Digits: "1" },
      { step: "menu", customer: "c-mama-nkechi", lang }
    );
    assert.match(balance, patterns[2], `balance for ${lang}`);
    assert.match(balance, /two hundred and fifty thousand naira/);
  }
});

test("voice: silence at language choice defaults to English, never a dead end", () => {
  const store = createStore();
  const twiml = call(
    store,
    { From: "+2348030000001" },
    { step: "language", customer: "c-mama-nkechi", retry: "1" }
  );
  assert.match(twiml, /Welcome to OweBook, Mama Nkechi Stores/);
  assert.match(twiml, /press 1/);
});

test("guided tour steps tell the Mama Nkechi story in order", () => {
  assert.equal(TOUR_STEPS.length, 7);
  const text = TOUR_STEPS.map((s) => `${s.title} ${s.caption}`).join(" ");
  assert.match(text, /₦450,000/);
  assert.match(text, /₦200,000/);
  assert.match(text, /₦250,000/);
  assert.match(text, /\{receiptCode\}/);
  assert.equal(TOUR_STEPS.at(-1).view, "verify");
  for (const step of TOUR_STEPS) {
    assert.ok(step.title && step.caption && step.target, step.id);
  }
});

test("PWA manifest + service worker: installable, /api never cached", () => {
  const root = new URL("../", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));
  assert.equal(manifest.short_name, "OweBook");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.length >= 1);
  const sw = readFileSync(new URL("sw.js", root), "utf8");
  assert.match(sw, /startsWith\("\/api\/"\)/);
  assert.match(sw, /owebook-shell/);
  const html = readFileSync(new URL("index.html", root), "utf8");
  assert.match(html, /rel="manifest"/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /assets\/og-image\.svg/);
  assert.match(html, /id="tourRoot"/);
});

test("responsive CSS covers phone, tablet, desktop and wide breakpoints", () => {
  const root = new URL("../", import.meta.url);
  const css = readFileSync(new URL("css/styles.css", root), "utf8");
  for (const bp of ["max-width: 430px", "min-width: 560px", "min-width: 768px", "min-width: 1024px", "min-width: 1440px"]) {
    assert.ok(css.includes(bp), `missing breakpoint ${bp}`);
  }
  assert.match(css, /overflow-x: hidden/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(hover: hover\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /\.dashboard-columns/);
  assert.match(css, /\.customer-layout/);
  assert.match(css, /\.tour-card/);
});
