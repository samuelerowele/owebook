/**
 * GET /api/call-log — recent voice-call activity as JSON.
 *
 * This is the web ↔ voice loop for the demo: after a call, the call,
 * its events, any voice-appended ledger entries (payment promises,
 * callback requests), and current derived balances show up here.
 * The web app's "Voice calls" section renders this payload.
 *
 * Persistence: with GITHUB_TOKEN + GITHUB_STATE_REPO set, voice state
 * is loaded from the private state repo and survives instance
 * recycling; otherwise it is in-memory demo state. See README.
 */

import { callLogPayload, loadPersistentStore } from "../lib/voice-ledger.mjs";

export default async function handler(req, res) {
  // Read-only demo payload; allow the Amplify-hosted web app to read it.
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "GET") {
    res.status(405).json({ error: "GET only" });
    return;
  }
  await loadPersistentStore();
  res.status(200).json(callLogPayload());
}
