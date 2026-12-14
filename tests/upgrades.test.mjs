import assert from "node:assert/strict";
import { test } from "node:test";

import { balanceOf } from "../js/ledger.js";
import { mergeVoiceEntries, voiceActivity, voiceCallSummary } from "../js/voice-ui.js";
import {
  createStore,
  handleVoice,
  hydrateVoiceState,
  loadPersistentStore,
  parseIntent,
  parsePromiseDay,
  parseSpokenAmount,
  persistPersistentStore,
  resetStore,
  serializeVoiceState,
} from "../lib/voice-ledger.mjs";
import { createVoiceStateAdapter } from "../lib/voice-state-store.mjs";

const call = (store, params, query = {}) =>
  handleVoice({ CallSid: "CA-upgrade", ...params }, query, store).body;

/* ------------------------------------------------------- natural speech */

test("Pidgin and informal balance questions land in the balance intent", () => {
  for (const phrase of [
    "how much I dey owe",
    "wetin remain",
    "wetin I still owe",
    "my balance",
    "check my balance",
    "na how much I still owe",
    "how much do I owe",
  ]) {
    assert.equal(parseIntent(phrase, ""), "balance", phrase);
  }
});

test("Pidgin and informal promise phrasing lands in the promise intent", () => {
  for (const phrase of [
    "I go pay Friday",
    "na Friday I go pay",
    "I wan pay tomorrow",
    "I will pay on Friday",
    "payment promise",
    "I go pay two fifty k on Friday",
  ]) {
    assert.equal(parseIntent(phrase, ""), "promise", phrase);
  }
});

test("statement phrasing, formal and Pidgin", () => {
  for (const phrase of [
    "send my statement",
    "wetin I don pay",
    "show my record",
    "my last three transactions",
  ]) {
    assert.equal(parseIntent(phrase, ""), "statement", phrase);
  }
  assert.equal(parseIntent("um what", ""), null);
});

test("informal amounts parse: k-words, digit multipliers, decimal words", () => {
  assert.equal(parseSpokenAmount("two fifty k"), 250000);
  assert.equal(parseSpokenAmount("one fifty k"), 150000);
  assert.equal(parseSpokenAmount("250 thousand"), 250000);
  assert.equal(parseSpokenAmount("₦100,000"), 100000);
  assert.equal(parseSpokenAmount("one point five million"), 1500000);
  assert.equal(parseSpokenAmount("two point five million naira"), 2500000);
  assert.equal(parseSpokenAmount("1.5m"), 1500000);
  assert.equal(parseSpokenAmount("half a million"), 500000);
  assert.equal(parseSpokenAmount("I go pay two fifty k on Friday"), 250000);
  assert.equal(parseSpokenAmount("pay in 2 days"), null); // small bare number in a sentence
});

test("informal days parse: next week weekday, end of month, next tomorrow", () => {
  const sunday = new Date(2026, 11, 13); // Sun 13 Dec 2026
  assert.equal(parsePromiseDay("tomorrow", "", sunday), "2026-12-14");
  assert.equal(parsePromiseDay("next tomorrow", "", sunday), "2026-12-15");
  assert.equal(parsePromiseDay("Friday", "", sunday), "2026-12-18");
  assert.equal(parsePromiseDay("next week Monday", "", sunday), "2026-12-21");
  assert.equal(parsePromiseDay("end of month", "", sunday), "2026-12-31");
  assert.equal(parsePromiseDay("when month end", "", sunday), "2026-12-31");
  assert.equal(parsePromiseDay("in two weeks", "", sunday), "2026-12-27");
  assert.equal(parsePromiseDay("na Friday I go pay", "", sunday), "2026-12-18");
});

test("one-shot Pidgin promise parses amount + day, then confirms before recording", () => {
  const store = createStore();
  const confirm = call(
    store,
    { From: "+2348030000001", SpeechResult: "I go pay two fifty k on Friday" },
    { step: "menu", customer: "c-mama-nkechi" }
  );
  assert.match(confirm, /Just to confirm/);
  assert.match(confirm, /you will pay two hundred and fifty thousand naira by/);
  assert.equal(store.entries.find((e) => e.type === "promise"), undefined);
  const date = confirm.match(/date=([0-9-]+)/)[1];
  const twiml = call(
    store,
    { From: "+2348030000001", SpeechResult: "yes" },
    { step: "promise-confirm", customer: "c-mama-nkechi", amount: "250000", date }
  );
  assert.match(twiml, /recorded your promise to pay two hundred and fifty thousand naira by/);
  const promise = store.entries.find((e) => e.type === "promise");
  assert.equal(promise.promisedAmount, 250000);
  assert.ok(promise.promisedDate > new Date().toISOString().slice(0, 10));
  assert.equal(balanceOf(store.entries, "c-mama-nkechi"), 250000);
});

test("Pidgin balance question at the menu reads the balance", () => {
  const store = createStore();
  const twiml = call(
    store,
    { From: "+2348030000001", SpeechResult: "how much I dey owe" },
    { step: "menu", customer: "c-mama-nkechi" }
  );
  assert.match(twiml, /two hundred and fifty thousand naira/);
});

/* ------------------------------------------------------- voice UI helpers */

const samplePayload = {
  calls: [
    {
      callSid: "CA1",
      customerId: "c-mama-nkechi",
      customerName: "Mama Nkechi Stores",
      startedAt: "2026-12-13T08:00:00.000Z",
      updatedAt: "2026-12-13T08:01:00.000Z",
      events: [
        { type: "call-start" },
        { type: "promise-recorded", entryId: "voice-1", promisedAmount: 100000, promisedDate: "2026-12-18" },
      ],
    },
    {
      callSid: "CA2",
      customerId: "c-okafor",
      customerName: "Okafor Wholesale",
      startedAt: "2026-12-13T07:00:00.000Z",
      updatedAt: "2026-12-13T07:01:00.000Z",
      events: [{ type: "balance-read", balance: 630000 }],
    },
  ],
  voiceEntries: [
    {
      id: "voice-1", customerId: "c-mama-nkechi", type: "promise", amount: 0,
      promisedAmount: 100000, promisedDate: "2026-12-18",
      createdAt: "2026-12-13T08:01:00.000Z", source: "voice",
    },
    {
      id: "voice-2", customerId: "c-okafor", type: "callback", amount: 0,
      note: "Callback requested via voice (unclear menu choice)",
      createdAt: "2026-12-13T07:30:00.000Z", source: "voice",
    },
  ],
};

test("voice activity shapes calls, promises and callbacks for the web UI", () => {
  const activity = voiceActivity(samplePayload, () => null);
  assert.equal(activity.hasActivity, true);
  assert.equal(activity.calls[0].kind, "promise");
  assert.match(activity.calls[0].title, /Payment promise · ₦100,000/);
  assert.match(activity.calls[0].detail, /Promised by 18 Dec 2026/);
  assert.equal(activity.calls[1].kind, "balance");
  assert.equal(activity.promisesAndCallbacks.length, 2);
  assert.equal(activity.promisesAndCallbacks[1].kind, "callback");

  const empty = voiceActivity({ calls: [], voiceEntries: [] });
  assert.equal(empty.hasActivity, false);
  assert.equal(voiceActivity(null).hasActivity, false);
  assert.equal(voiceActivity({ garbage: true }).hasActivity, false);
});

test("call summary falls back gracefully for unknown events", () => {
  assert.equal(voiceCallSummary({ events: [] }).kind, "call");
  assert.equal(voiceCallSummary(null).kind, "call");
  assert.equal(
    voiceCallSummary({ events: [{ type: "callback" }] }).kind,
    "callback"
  );
});

test("voice entries merge into a customer ledger without duplicates", () => {
  const local = [{ id: "voice-1" }, { id: "seed-1" }];
  const merged = mergeVoiceEntries(local, samplePayload, "c-mama-nkechi");
  assert.equal(merged.length, 0); // already present locally
  const fresh = mergeVoiceEntries([], samplePayload, "c-okafor");
  assert.deepEqual(fresh.map((e) => e.id), ["voice-2"]);
  assert.deepEqual(mergeVoiceEntries([], null, "c-okafor"), []);
});

/* ---------------------------------------------------------- persistence */

test("adapter selection: memory without env, github with env", () => {
  assert.equal(createVoiceStateAdapter({}).kind, "memory");
  assert.equal(createVoiceStateAdapter({ GITHUB_TOKEN: "x" }).kind, "memory");
  assert.equal(
    createVoiceStateAdapter({ GITHUB_TOKEN: "x", GITHUB_STATE_REPO: "not-a-repo" }).kind,
    "memory"
  );
  const gh = createVoiceStateAdapter(
    { GITHUB_TOKEN: "x", GITHUB_STATE_REPO: "samuel/owebook-state" },
    async () => ({ ok: false, status: 404 })
  );
  assert.equal(gh.kind, "github");
});

test("github adapter loads 404 as empty, saves with sha on update", async () => {
  const requests = [];
  let stored = null;
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET" });
    if ((options.method || "GET") === "GET") {
      if (!stored) return { ok: false, status: 404 };
      return {
        ok: true, status: 200,
        json: async () => ({
          sha: "sha-1",
          content: Buffer.from(JSON.stringify(stored)).toString("base64"),
        }),
      };
    }
    const body = JSON.parse(options.body);
    stored = JSON.parse(Buffer.from(body.content, "base64").toString("utf8"));
    return { ok: true, status: 200, json: async () => ({ content: { sha: "sha-2" } }) };
  };
  const adapter = createVoiceStateAdapter(
    { GITHUB_TOKEN: "test-token", GITHUB_STATE_REPO: "samuel/owebook-state" },
    fetchImpl
  );
  assert.equal(await adapter.load(), null);
  assert.equal(await adapter.save({ version: 1, voiceEntries: [], callLog: [] }), true);
  const loaded = await adapter.load();
  assert.equal(loaded.version, 1);
  assert.match(requests[0].url, /repos\/samuel\/owebook-state\/contents\/owebook-voice-state\.json/);
});

test("voice state serializes, hydrates into a fresh store, dedupes", () => {
  const store = createStore();
  const confirm = call(store, { From: "+2348030000001", SpeechResult: "I go pay 100k on Friday" },
    { step: "menu", customer: "c-mama-nkechi" });
  const date = confirm.match(/date=([0-9-]+)/)[1];
  call(store, { From: "+2348030000001", Digits: "1" },
    { step: "promise-confirm", customer: "c-mama-nkechi", amount: "100000", date });
  const data = serializeVoiceState(store);
  assert.equal(data.voiceEntries.length, 1);
  assert.ok(data.callLog.length >= 1);

  const fresh = createStore();
  hydrateVoiceState(fresh, data);
  hydrateVoiceState(fresh, data); // second hydrate must not duplicate
  assert.equal(fresh.entries.filter((e) => e.type === "promise").length, 1);
  assert.equal(balanceOf(fresh.entries, "c-mama-nkechi"), 250000);
});

test("persistence load/save round-trip via mocked github; failure falls back", async () => {
  resetStore();
  let stored = null;
  const fetchImpl = async (url, options = {}) => {
    if ((options.method || "GET") === "GET") {
      if (!stored) return { ok: false, status: 404 };
      return {
        ok: true, status: 200,
        json: async () => ({
          sha: "sha-1",
          content: Buffer.from(JSON.stringify(stored)).toString("base64"),
        }),
      };
    }
    stored = JSON.parse(
      Buffer.from(JSON.parse(options.body).content, "base64").toString("utf8")
    );
    return { ok: true, status: 200, json: async () => ({ content: { sha: "sha-2" } }) };
  };
  const env = { GITHUB_TOKEN: "t", GITHUB_STATE_REPO: "samuel/owebook-state" };
  const adapter = createVoiceStateAdapter(env, fetchImpl);

  assert.equal(await loadPersistentStore({ adapter }), "github");
  assert.equal(await persistPersistentStore({ adapter }), true);
  assert.ok(stored && Array.isArray(stored.voiceEntries));

  // Load failure -> memory fallback, never throws into a phone call.
  resetStore();
  const broken = {
    kind: "github",
    load: async () => { throw new Error("boom"); },
    save: async () => { throw new Error("boom"); },
  };
  assert.equal(await loadPersistentStore({ adapter: broken }), "memory-fallback");
  assert.equal(await persistPersistentStore({ adapter: broken }), false);
  resetStore();
});
