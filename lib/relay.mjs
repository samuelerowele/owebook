/**
 * Conversation Relay readiness — honestly scoped.
 *
 * This module implements the relay message handling as tested pure
 * functions on top of the same agent/NLP/ledger as the phone webhook
 * and browser demo. It is NOT live: Conversation Relay is unavailable
 * on a Twilio Trial account, and it needs a WebSocket host (Vercel
 * serverless functions cannot hold the socket) plus speech/LLM
 * provider configuration. See docs/twilio-go-live.md for the exact
 * remaining steps and costs. Until then the classic TwiML flow in
 * lib/voice-ledger.mjs is the shipped phone agent.
 *
 * Relay protocol (Twilio -> us): setup / prompt / interrupt / dtmf /
 * error JSON messages over the WebSocket.
 * Us -> Twilio: { type: "text", token, last } and { type: "end" }.
 */

import { createAgentSession } from "../js/agent.js";
import { makeEntry } from "../js/ledger.js";

const textMessage = (token, last = true) => ({ type: "text", token, last });

function normalisePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("234")) return digits.slice(3);
  if (digits.startsWith("0")) return digits.slice(1);
  return digits;
}

/**
 * Create a relay event handler bound to a voice store
 * ({ business, customers, entries }). One handler per call/socket.
 * appendEntry is injectable for tests; by default entries append to
 * the store exactly like the classic webhook (source: "voice").
 */
export function createRelayHandler(store, options = {}) {
  let session = null;
  let seq = 0;
  const appendEntry = options.appendEntry || ((fields) => {
    const entry = makeEntry({
      id: `relay-${Date.now()}-${++seq}`,
      source: "voice",
      ...fields,
    });
    store.entries.push(entry);
    return entry;
  });

  function ensureSession(event) {
    if (session) return session;
    const params = event.customParameters || {};
    const byId = params.customerId
      ? store.customers.find((c) => c.id === params.customerId)
      : null;
    const needle = normalisePhone(event.from || params.from);
    const byPhone = needle
      ? store.customers.find((c) => normalisePhone(c.phone) === needle)
      : null;
    const customer = byId || byPhone || store.customers[0];
    session = createAgentSession({
      business: store.business,
      customers: store.customers,
      entries: store.entries,
      customerId: customer.id,
      lang: params.lang || "en",
      appendEntry,
    });
    return session;
  }

  /** Handle one relay event; returns an array of messages to send. */
  function handle(event = {}) {
    switch (event.type) {
      case "setup": {
        const s = ensureSession(event);
        return [textMessage(s.greeting().text)];
      }
      case "prompt": {
        const s = ensureSession(event);
        if (event.last === false) return []; // partial transcript; wait
        const result = s.handle(event.voicePrompt || "", {
          confidence: event.confidence,
        });
        const messages = [textMessage(result.text)];
        if (result.done) messages.push({ type: "end", handoffData: JSON.stringify({ action: result.action }) });
        return messages;
      }
      case "dtmf": {
        const s = ensureSession(event);
        const result = s.handle("", { digits: String(event.digit || "") });
        const messages = [textMessage(result.text)];
        if (result.done) messages.push({ type: "end", handoffData: JSON.stringify({ action: result.action }) });
        return messages;
      }
      case "interrupt": {
        // Caller barged in. Acknowledge briefly and yield the floor;
        // the following prompt event carries what they actually said.
        ensureSession(event);
        return [textMessage("Sorry, go ahead. I am listening.")];
      }
      case "error": {
        return [textMessage(
          "Sorry, something went wrong on our side. We have logged a callback request, " +
          "and someone from the shop will call you back. Thank you for calling OweBook. Goodbye."
        ), { type: "end", handoffData: JSON.stringify({ action: "relay-error" }) }];
      }
      default:
        return [];
    }
  }

  return { handle, get session() { return session; } };
}

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * TwiML for the relay entry point. Only returns <ConversationRelay>
 * when CONVERSATION_RELAY_WSS_URL is configured (a real WebSocket host
 * running createRelayHandler). Otherwise it speaks a clear fallback
 * and redirects into the classic flow, so pointing a number here can
 * never strand a caller.
 */
export function relayTwiml(env = {}, query = {}) {
  const wssUrl = env.CONVERSATION_RELAY_WSS_URL || "";
  if (!/^wss:\/\//.test(wssUrl)) {
    return `<?xml version="1.0" encoding="UTF-8"?><Response>` +
      `<Say voice="Polly.Amy" language="en-GB">Conversation Relay is not configured yet. ` +
      `Connecting you to the OweBook voice agent.</Say>` +
      `<Redirect method="POST">/api/voice</Redirect></Response>`;
  }
  const params = [
    query.customer ? `<Parameter name="customerId" value="${esc(query.customer)}"/>` : "",
    query.lang ? `<Parameter name="lang" value="${esc(query.lang)}"/>` : "",
  ].join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect>` +
    `<ConversationRelay url="${esc(wssUrl)}" ` +
    `welcomeGreeting="Welcome to OweBook, the credit book both sides can trust." ` +
    `interruptible="true">${params}</ConversationRelay>` +
    `</Connect></Response>`;
}
