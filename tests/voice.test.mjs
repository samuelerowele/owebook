import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { balanceOf } from "../js/ledger.js";
import {
  callLogPayload,
  createStore,
  handleVoice,
  isValidTwilioSignature,
  parsePromiseDay,
  parseSpokenAmount,
  speakNaira,
} from "../lib/voice-ledger.mjs";

// Simulate a Twilio webhook POST: form params + step query.
const call = (store, params, query = {}) =>
  handleVoice({ CallSid: "CA-test", ...params }, query, store).body;

test("known caller is greeted by name, chooses a language, then gets the intents", () => {
  const store = createStore();
  // Mama Nkechi's seed number is 08030000001 -> +2348030000001
  const ask = call(store, { From: "+2348030000001" });
  assert.match(ask, /Welcome to OweBook, Mama Nkechi Stores/);
  assert.match(ask, /Choose your language/);
  assert.match(ask, /Press 1 for English/);
  assert.match(ask, /Press 5 for Igbo/);
  assert.match(ask, /<Gather/);

  const twiml = call(
    store,
    { From: "+2348030000001", Digits: "1" },
    { step: "language", customer: "c-mama-nkechi" }
  );
  assert.match(twiml, /Welcome to OweBook, Mama Nkechi Stores/);
  assert.match(twiml, /press 1/);
  assert.match(twiml, /press 2/);
  assert.match(twiml, /press 3/);
  assert.match(twiml, /press 4/); // verify receipt
});

test("balance enquiry speaks the derived balance, last payment and due date", () => {
  const store = createStore();
  const twiml = call(
    store,
    { From: "+2348030000001", Digits: "1" },
    { step: "menu", customer: "c-mama-nkechi" }
  );
  // Demo story: ₦450,000 credit - ₦200,000 paid = ₦250,000 owing.
  assert.match(twiml, /two hundred and fifty thousand naira/);
  assert.match(twiml, /last payment was two hundred thousand naira/);
  assert.match(twiml, /due on/);
  assert.match(twiml, /<Hangup\/>/);
});

test("overdue caller hears the overdue amount", () => {
  const store = createStore();
  const twiml = call(
    store,
    { From: "+2348030000002", SpeechResult: "how much do I owe" },
    { step: "menu", customer: "c-okafor" }
  );
  assert.match(twiml, /six hundred and thirty thousand naira/);
  assert.match(twiml, /overdue/);
});

test("unknown caller identifies by spoken shop name (fuzzy match)", () => {
  const store = createStore();
  const languageAsk = call(store, { From: "+2347000000000" });
  assert.match(languageAsk, /Choose your language/);
  const ask = call(
    store,
    { From: "+2347000000000", Digits: "1" },
    { step: "language" }
  );
  assert.match(ask, /say your shop name/);

  const twiml = call(
    store,
    { From: "+2347000000000", SpeechResult: "this is Mama Nkechi" },
    { step: "identify" }
  );
  assert.match(twiml, /Thank you, Mama Nkechi Stores/);
  assert.match(twiml, /press 1/);
});

test("unknown caller can identify with a DTMF shop code", () => {
  const store = createStore();
  const twiml = call(
    store,
    { From: "+2347000000000", Digits: "2" },
    { step: "identify" }
  );
  assert.match(twiml, /Thank you, Okafor Wholesale/);
});

test("payment promise appends a zero-amount entry; balance does not move", () => {
  const store = createStore();
  const before = balanceOf(store.entries, "c-mama-nkechi");
  assert.equal(before, 250000);

  const amountStep = call(
    store,
    { From: "+2348030000001", SpeechResult: "one hundred thousand naira" },
    { step: "promise-amount", customer: "c-mama-nkechi" }
  );
  assert.match(amountStep, /You will pay one hundred thousand naira/);
  assert.match(amountStep, /On which day/);

  const confirm = call(
    store,
    { From: "+2348030000001", SpeechResult: "Friday" },
    { step: "promise-day", customer: "c-mama-nkechi", amount: "100000" }
  );
  // Confirm-back first: nothing is recorded until the caller says yes.
  assert.match(confirm, /Just to confirm/);
  assert.match(confirm, /you will pay one hundred thousand naira by/);
  assert.equal(store.entries.find((e) => e.type === "promise"), undefined);

  const date = confirm.match(/date=([0-9-]+)/)[1];
  const done = call(
    store,
    { From: "+2348030000001", Digits: "1" },
    { step: "promise-confirm", customer: "c-mama-nkechi", amount: "100000", date }
  );
  assert.match(done, /recorded your promise to pay one hundred thousand naira by/);
  assert.match(done, /balance remains two hundred and fifty thousand naira/);

  const promise = store.entries.find((e) => e.type === "promise");
  assert.ok(promise, "promise entry appended");
  assert.equal(promise.amount, 0);
  assert.equal(promise.promisedAmount, 100000);
  assert.ok(promise.promisedDate > new Date().toISOString().slice(0, 10));
  assert.equal(promise.source, "voice");
  assert.equal(balanceOf(store.entries, "c-mama-nkechi"), before);
});

test("promise amount also works by DTMF digits", () => {
  const store = createStore();
  const twiml = call(
    store,
    { From: "+2348030000001", Digits: "50000" },
    { step: "promise-amount", customer: "c-mama-nkechi" }
  );
  assert.match(twiml, /You will pay fifty thousand naira/);
});

test("statement reads the last three entries and the balance", () => {
  const store = createStore();
  const twiml = call(
    store,
    { From: "+2348030000005", Digits: "3" },
    { step: "menu", customer: "c-grace" }
  );
  assert.match(twiml, /last 3 transactions/);
  assert.match(twiml, /goods on credit, one million two hundred thousand naira/);
  assert.match(twiml, /payment received, one million naira/);
  assert.match(twiml, /adjustment of fifteen thousand naira/);
  assert.match(twiml, /balance now is one hundred and eighty-five thousand naira/);
  assert.doesNotMatch(twiml, /We will also send/); // no unfulfilled WhatsApp promise
  assert.match(twiml, /promise a payment now/); // next-best-action offer
});

test("unclear speech repeats once, then logs a callback entry", () => {
  const store = createStore();
  const repeat = call(
    store,
    { From: "+2348030000001", SpeechResult: "um what" },
    { step: "menu", customer: "c-mama-nkechi" }
  );
  assert.match(repeat, /did not understand/);

  const fallback = call(
    store,
    { From: "+2348030000001", SpeechResult: "still nothing" },
    { step: "menu", customer: "c-mama-nkechi", retry: "1" }
  );
  assert.match(fallback, /logged a callback request/);
  const callback = store.entries.find((e) => e.type === "callback");
  assert.ok(callback, "callback entry appended");
  assert.equal(callback.amount, 0);
  assert.equal(balanceOf(store.entries, "c-mama-nkechi"), 250000);
});

test("every call is logged and visible via the call-log payload", () => {
  const store = createStore();
  call(store, { From: "+2348030000001", CallSid: "CA-1" });
  call(store, { From: "+2348030000001", CallSid: "CA-1", Digits: "1" },
    { step: "menu", customer: "c-mama-nkechi" });

  const payload = callLogPayload(store);
  assert.equal(payload.calls.length, 1);
  assert.equal(payload.calls[0].customerName, "Mama Nkechi Stores");
  assert.ok(payload.calls[0].events.some((e) => e.type === "call-start"));
  assert.ok(payload.calls[0].events.some((e) => e.type === "balance-read" && e.balance === 250000));
  assert.equal(
    payload.balances.find((b) => b.customerId === "c-mama-nkechi").balance,
    250000
  );
});

test("spoken amounts and naira speech parse/render correctly", () => {
  assert.equal(speakNaira(250000), "two hundred and fifty thousand naira");
  assert.equal(speakNaira(1200000), "one million two hundred thousand naira");
  assert.equal(speakNaira(96000), "ninety-six thousand naira");
  assert.equal(parseSpokenAmount("two hundred and fifty thousand"), 250000);
  assert.equal(parseSpokenAmount("100,000"), 100000);
  assert.equal(parseSpokenAmount("250k"), 250000);
  assert.equal(parseSpokenAmount("fifty thousand naira"), 50000);
  assert.equal(parseSpokenAmount("hello"), null);
  assert.equal(parsePromiseDay("tomorrow", "", new Date(2026, 11, 13)), "2026-12-14");
  assert.equal(parsePromiseDay("", "3", new Date(2026, 11, 13)), "2026-12-16");
});

test("Twilio signature validation only bites when a token is configured", () => {
  const params = { CallSid: "CA1", From: "+2348030000001" };
  const url = "https://owebook.vercel.app/api/voice";
  // No token configured -> accepted (demo/local).
  assert.equal(isValidTwilioSignature({ authToken: "", signature: "", url, params }), true);
  // Correct signature -> accepted; wrong -> rejected.
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const good = createHmac("sha1", "test-token").update(data).digest("base64");
  assert.equal(
    isValidTwilioSignature({ authToken: "test-token", signature: good, url, params }),
    true
  );
  assert.equal(
    isValidTwilioSignature({ authToken: "test-token", signature: "bogus", url, params }),
    false
  );
});
