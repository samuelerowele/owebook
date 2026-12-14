/**
 * POST /api/voice — Twilio Voice webhook for OweBook.
 *
 * Point a Twilio number's Voice webhook (HTTP POST) at:
 *   https://owebook.vercel.app/api/voice
 *
 * Works on a Trial account (classic TwiML + <Gather>). Set
 * TWILIO_AUTH_TOKEN in the environment to enforce Twilio's request
 * signature; without it, requests are accepted (demo/local only).
 * Never hardcode the token here.
 */

import {
  handleVoice,
  isValidTwilioSignature,
  loadPersistentStore,
  persistPersistentStore,
} from "../lib/voice-ledger.mjs";

async function readParams(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    return Object.fromEntries(new URLSearchParams(req.body));
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return Object.fromEntries(new URLSearchParams(raw));
}

export default async function handler(req, res) {
  const startedAt = performance.now();
  if (req.method !== "POST") {
    res.status(405).setHeader("Content-Type", "text/plain").send("POST only");
    return;
  }
  const params = await readParams(req);
  const url = new URL(req.url, `https://${req.headers.host || "owebook.vercel.app"}`);
  const query = Object.fromEntries(url.searchParams);

  const authToken = process.env.TWILIO_AUTH_TOKEN || "";
  const valid = isValidTwilioSignature({
    authToken,
    signature: req.headers["x-twilio-signature"],
    url: url.toString(),
    params,
  });
  if (!valid) {
    res.status(403).setHeader("Content-Type", "text/plain").send("Invalid Twilio signature");
    return;
  }

  await loadPersistentStore(); // no-op unless GITHUB_TOKEN + GITHUB_STATE_REPO set
  const { status, contentType, body, handlerMs } = handleVoice(params, query);
  await persistPersistentStore(); // never throws; a save failure must not break the call
  // Latency evidence without slowing the call: handler time is logged
  // per turn in the call record and exposed as a response header.
  const totalMs = Math.round((performance.now() - startedAt) * 10) / 10;
  console.log(JSON.stringify({
    event: "owebook-voice-webhook", step: query.step || "start",
    handlerMs, totalMs,
  }));
  res.status(status)
    .setHeader("Content-Type", contentType)
    .setHeader("X-OweBook-Handler-Ms", String(handlerMs ?? totalMs))
    .send(body);
}
