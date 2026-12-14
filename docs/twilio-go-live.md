# Twilio go-live checklist — the day the promo lands

_Status checked 14 Dec 2026, 19:44 WAT: no promo confirmation in Gmail yet.
Trial account expires 28 Feb 2027 — after the 26 Jan 2027 hackathon
deadline, so the trial window covers submission. The $25 promo credit was
requested 13 Dec; Twilio said up to 3 business days and no fulfilment
23 Dec–4 Jan. A daily Gmail watch alerts Samuel when it lands and flags
once if nothing has arrived by 22 Dec._

Everything buildable is built. When the promo email arrives, this is a
checklist, not a project — about 30 minutes end to end.

## Same-day steps (in order)

1. **Confirm the credit.** Open the promo email / Twilio Console billing.
   Confirm the $25 credit is on the account and note its expiry
   (promo credit was stated to expire 25 Jan 2027, 5:00pm PT — before
   the submission deadline, so spend it on the number + test calls first).
2. **Claim a voice-capable number.** Console → Phone Numbers → Buy a
   number. Choose a number with Voice capability. If a Nigerian number
   is unavailable or requires a regulatory bundle, take a US number —
   judges dial internationally and the demo only needs one working line.
   Pay from promo credit; if it asks for a card/payment beyond credit,
   STOP and decide with Samuel first.
3. **Point the webhook.** Number → Voice Configuration → "A call comes
   in": **Webhook**, `https://owebook.vercel.app/api/voice`, **HTTP POST**.
   Save.
4. **Set the auth token env var.** Vercel → owebook project → Settings →
   Environment Variables: `TWILIO_AUTH_TOKEN` = the account Auth Token
   from Console (never in chat, never in code). Redeploy. This turns on
   `X-Twilio-Signature` validation in `/api/voice`.
5. **Persistence (if not already set).** `GITHUB_TOKEN` (fine-grained,
   Contents read/write on the private `owebook-state` repo only) +
   `GITHUB_STATE_REPO=samuelerowele/owebook-state`. Redeploy and verify
   `GET https://owebook.vercel.app/api/call-log` reports
   `"persistence": "github"`.
6. **Verify caller numbers (Trial rule).** On Trial, only verified
   numbers can call in. Console → Phone Numbers → Verified Caller IDs:
   add Samuel's phone. Judges cannot be verified one by one — if the
   account is still Trial at submission, say so honestly in the Devpost
   entry and lead the demo with the recorded live call + browser demo.
   Upgrading off Trial (adding funds) removes the verified-caller and
   trial-message limits; that is a spending decision for Samuel.
7. **Test call, full script.** Call the number and run the demo script
   (docs/demo-script.md) end to end: language → Pidgin balance →
   promise with confirm-back → receipt verify. Then open
   https://owebook.vercel.app, tap Refresh in Voice calls, and confirm
   the call, promise and balances appear.
8. **Record the demo video** the same day while the number and credit
   are fresh (script + shot list in docs/demo-script.md).
9. **Update the submission.** Put the real number in the Devpost entry,
   swap "number pending" wording for the live number, attach the video.

## Conversation Relay — what remains (not live, not claimed)

Implemented and unit-tested: `lib/relay.mjs` handles setup / prompt /
interrupt / dtmf / error events on the same agent as the phone flow,
and `/api/relay` returns `<Connect><ConversationRelay>` only when
`CONVERSATION_RELAY_WSS_URL` is set, otherwise it falls back out loud
to the classic flow.

To go live with Relay, in order:

1. **Upgrade off Trial** (add funds — spending decision, Samuel's call).
   Conversation Relay is unavailable on Trial accounts.
2. **Host the WebSocket.** Vercel serverless cannot hold the relay
   socket. Deploy a small always-on Node service (e.g. Fly.io, Render,
   Railway — check current free/paid tiers before committing) that
   accepts the relay WebSocket and forwards each JSON event to
   `createRelayHandler(store).handle(event)`, sending back the returned
   messages. It needs the same persistence env vars so relay promises
   land in the same ledger.
3. **Speech/LLM providers.** Relay needs a TTS provider and, for
   free-flowing conversation, an LLM. Both are metered paid services
   with their own API keys (keys go in the WS host's env, never in
   code/chat). The deterministic agent can answer relay prompts with
   no LLM at all — that is the ₦0 path; an LLM would only rephrase,
   never write ledger entries.
4. **Point a number at `/api/relay`** (or set `CONVERSATION_RELAY_WSS_URL`
   in Vercel and use that endpoint), test interrupt/barge-in live, and
   only then describe Relay as live anywhere.

## Costs, honestly

- Classic flow today: call minutes only, covered at demo scale by the
  promo credit. No LLM, no paid API, no card.
- Relay later: per-minute relay + TTS (+ LLM tokens if used) on top of
  call minutes, plus WS hosting. Budget it only after pilot shops prove
  call volume.
