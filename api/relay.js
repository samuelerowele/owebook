/**
 * /api/relay — Conversation Relay TwiML entry point (readiness only).
 *
 * Returns <Connect><ConversationRelay> ONLY when
 * CONVERSATION_RELAY_WSS_URL points at a real WebSocket host running
 * lib/relay.mjs. Otherwise it falls back, out loud, to the classic
 * /api/voice flow. Conversation Relay is unavailable on Twilio Trial;
 * this endpoint must never be described as live until the go-live
 * checklist in docs/twilio-go-live.md is complete.
 */

import { relayTwiml } from "../lib/relay.mjs";

export default function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host || "owebook.vercel.app"}`);
  const query = Object.fromEntries(url.searchParams);
  res
    .status(200)
    .setHeader("Content-Type", "text/xml")
    .send(relayTwiml(process.env, query));
}
