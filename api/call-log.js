/**
 * GET /api/call-log — recent voice-call activity as JSON.
 *
 * This is the web ↔ voice loop for the demo: after a call, the call,
 * its events, any voice-appended ledger entries (payment promises,
 * callback requests), and current derived balances show up here.
 *
 * In-memory demo store: data resets when the serverless instance
 * recycles. Production replaces the store with a database.
 */

import { callLogPayload } from "../lib/voice-ledger.mjs";

export default function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "GET only" });
    return;
  }
  res.status(200).json(callLogPayload());
}
