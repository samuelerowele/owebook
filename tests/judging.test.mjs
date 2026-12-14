/**
 * Twilio judging-criteria upgrades: barge-in, confidence handling,
 * frustration escalation, promise confirm-back, next-best-action,
 * latency instrumentation, the shared browser agent, and
 * Conversation Relay readiness (pure functions only — not live).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { balanceOf } from "../js/ledger.js";
import { seedState } from "../js/seed.js";
import { createAgentSession } from "../js/agent.js";
import {
  analyzeUtterance,
  createStore,
  detectFrustration,
  handleVoice,
} from "../lib/voice-ledger.mjs";
import { createRelayHandler, relayTwiml } from "../lib/relay.mjs";

const call = (store, params, query = {}) =>
  handleVoice({ CallSid: "CA-judging", ...params }, query, store);

/* ------------------------------------------------ Technological impl. */

test("every Gather allows barge-in with a phone-call speech model", () => {
  const store = createStore();
  const { body } = call(store, { From: "+2348030000001" });
  assert.match(body, /<Gather[^>]*bargeIn="true"/);
  assert.match(body, /<Gather[^>]*speechModel="phone_call"/);
  assert.match(body, /<Gather[^>]*speechTimeout="auto"/);
  assert.match(body, /input="speech dtmf"/); // DTMF fallback intact
});

test("webhook turns are timed and logged as latency evidence", () => {
  const store = createStore();
  const result = call(store, { From: "+2348030000001", Digits: "1" },
    { step: "menu", customer: "c-mama-nkechi" });
  assert.equal(typeof result.handlerMs, "number");
  assert.ok(result.handlerMs >= 0 && result.handlerMs < 1000);
  const record = store.callLog.find((c) => c.callSid === "CA-judging");
  const timing = record.events.find((e) => e.type === "webhook-timing");
  assert.ok(timing, "timing event logged");
  assert.equal(timing.step, "menu");
});

test("analyzeUtterance scores DTMF as certain and low speech as low", () => {
  assert.equal(analyzeUtterance("", "1").confidence, 1);
  const low = analyzeUtterance("how much do I owe", "", 0.32);
  assert.equal(low.intent, "balance");
  assert.equal(low.level, "low");
  assert.equal(low.needsClarification, true);
  const pidgin = analyzeUtterance("I go pay two fifty k on Friday");
  assert.equal(pidgin.intent, "promise");
  assert.equal(pidgin.amount, 250000);
  assert.ok(pidgin.day);
  assert.equal(pidgin.needsClarification, false);
});

test("low-confidence speech gets a clarification turn, then dispatches", () => {
  const store = createStore();
  const clarify = call(store,
    { From: "+2348030000001", SpeechResult: "how much do I owe", Confidence: "0.32" },
    { step: "menu", customer: "c-mama-nkechi" });
  assert.match(clarify.body, /line was not clear/);
  assert.match(clarify.body, /hear your balance/);
  const yes = call(store, { From: "+2348030000001", Digits: "1" },
    { step: "confirm-intent", customer: "c-mama-nkechi", intent: "balance" });
  assert.match(yes.body, /two hundred and fifty thousand naira/);
});

test("frustrated caller escalates to a callback instead of looping", () => {
  assert.equal(detectFrustration("I already said balance, you no dey hear"), true);
  assert.equal(detectFrustration("speak to a human please"), true);
  assert.equal(detectFrustration("how much I dey owe"), false);
  const store = createStore();
  const { body } = call(store,
    { From: "+2348030000001", SpeechResult: "this thing no work, call me back" },
    { step: "menu", customer: "c-mama-nkechi" });
  assert.match(body, /logged a callback request/);
  assert.ok(store.entries.some((e) => e.type === "callback"));
});

/* ---------------------------------------------------------------- Design */

test("misheard promise can be corrected at confirm-back; nothing writes on no", () => {
  const store = createStore();
  const confirm = call(store,
    { From: "+2348030000001", SpeechResult: "I go pay two fifty k on Friday" },
    { step: "menu", customer: "c-mama-nkechi" });
  assert.match(confirm.body, /Just to confirm/);
  const date = confirm.body.match(/date=([0-9-]+)/)[1];
  const no = call(store, { From: "+2348030000001", Digits: "2" },
    { step: "promise-confirm", customer: "c-mama-nkechi", amount: "250000", date });
  assert.match(no.body, /start that promise again/);
  assert.equal(store.entries.find((e) => e.type === "promise"), undefined);
  assert.equal(balanceOf(store.entries, "c-mama-nkechi"), 250000);
});

test("balance read offers the promise in the same call (next-best-action)", () => {
  const store = createStore();
  // Okafor Wholesale is overdue in the seed.
  const balance = call(store, { From: "+2348030000002", Digits: "1" },
    { step: "menu", customer: "c-okafor" });
  assert.match(balance.body, /overdue/);
  assert.match(balance.body, /promise a payment now/);
  assert.match(balance.body, /step=next-action/); // stays on the call
  const yes = call(store, { From: "+2348030000002", Digits: "1" },
    { step: "next-action", customer: "c-okafor" });
  assert.match(yes.body, /How much will you pay/);
  const no = call(store, { From: "+2348030000002", Digits: "2" },
    { step: "next-action", customer: "c-okafor" });
  assert.match(no.body, /Goodbye/);
});

/* ------------------------------------------------- Browser agent (shared) */

function browserSession() {
  const { business, customers, entries } = seedState();
  const session = createAgentSession({
    business, customers, entries,
    customerId: "c-mama-nkechi", lang: "pcm",
    appendEntry: (fields) => {
      const entry = { id: `browser-${entries.length}`, source: "browser-demo", ...fields };
      entries.push(entry);
      return entry;
    },
  });
  return { session, entries };
}

test("browser agent: Pidgin balance, then promise with confirm-back", () => {
  const { session, entries } = browserSession();
  assert.match(session.greeting().text, /How far, Mama Nkechi Stores/);
  const balance = session.handle("How much I dey owe?");
  assert.match(balance.text, /two hundred and fifty thousand naira/);
  assert.match(balance.text, /promise a payment now/);
  const amount = session.handle("yes");
  assert.match(amount.text, /How much will you pay/);
  const confirm = session.handle("two fifty k on Friday");
  assert.match(confirm.text, /Just to confirm/);
  assert.equal(entries.find((e) => e.type === "promise"), undefined);
  const done = session.handle("yes");
  assert.match(done.text, /recorded your promise to pay two hundred and fifty thousand naira/);
  assert.equal(done.action, "promise-recorded");
  assert.equal(balanceOf(entries, "c-mama-nkechi"), 250000);
});

test("browser agent: receipt verify and statement use the same ledger", () => {
  const { session } = browserSession();
  session.greeting();
  const verified = session.handle("Verify receipt O W B 4 X 5 P");
  assert.match(verified.text, /is confirmed/);
  assert.match(verified.text, /two hundred thousand naira/);

  const second = browserSession().session;
  second.greeting();
  const statement = second.handle("wetin I don pay");
  assert.match(statement.text, /last 2 transactions/);
  assert.match(statement.text, /promise a payment now/);
});

test("browser agent: low confidence clarifies, frustration callbacks", () => {
  const { session, entries } = browserSession();
  session.greeting();
  const clarify = session.handle("how much do I owe", { confidence: 0.3 });
  assert.match(clarify.text, /line was not clear/);
  const balance = session.handle("yes");
  assert.match(balance.text, /two hundred and fifty thousand naira/);

  const angry = browserSession();
  angry.session.greeting();
  const callback = angry.session.handle("you no dey hear me, call me back");
  assert.equal(callback.action, "callback");
  assert.ok(angry.entries.some((e) => e.type === "callback"));
  assert.ok(entries.length > 0);
});

/* ------------------------------------------- Conversation Relay readiness */

test("relay handler: setup, prompt, interrupt, dtmf, error", () => {
  const store = createStore();
  const relay = createRelayHandler(store);
  const setup = relay.handle({ type: "setup", from: "+2348030000001", customParameters: {} });
  assert.equal(setup[0].type, "text");
  assert.match(setup[0].token, /Welcome to OweBook, Mama Nkechi Stores/);

  const partial = relay.handle({ type: "prompt", voicePrompt: "how much", last: false });
  assert.deepEqual(partial, []);

  const balance = relay.handle({ type: "prompt", voicePrompt: "wetin remain", last: true });
  assert.match(balance[0].token, /two hundred and fifty thousand naira/);
  assert.match(balance[0].token, /promise a payment now/);

  const interrupt = relay.handle({ type: "interrupt", utteranceUntilInterrupt: "wait" });
  assert.match(interrupt[0].token, /go ahead/);

  const dtmf = relay.handle({ type: "dtmf", digit: "2" });
  assert.match(dtmf[0].token, /Goodbye/);
  assert.equal(dtmf[1].type, "end");

  const error = createRelayHandler(createStore()).handle({ type: "error" });
  assert.match(error[0].token, /callback request/);
  assert.equal(error[1].type, "end");
});

test("relay TwiML only connects when a WSS host is configured", () => {
  const fallback = relayTwiml({});
  assert.match(fallback, /not configured yet/);
  assert.match(fallback, /<Redirect method="POST">\/api\/voice<\/Redirect>/);
  assert.doesNotMatch(fallback, /ConversationRelay/);

  const live = relayTwiml(
    { CONVERSATION_RELAY_WSS_URL: "wss://relay.example.com/ws" },
    { customer: "c-mama-nkechi", lang: "pcm" }
  );
  assert.match(live, /<Connect><ConversationRelay url="wss:\/\/relay\.example\.com\/ws"/);
  assert.match(live, /interruptible="true"/);
  assert.match(live, /name="customerId" value="c-mama-nkechi"/);
});
