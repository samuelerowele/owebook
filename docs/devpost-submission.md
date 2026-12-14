# OweBook Voice — Devpost submission draft

_Twilio Voice AI Hackathon, Track 1: The Voice AI Agent. Draft — paste into Devpost and adjust before submitting. Everything below is verifiable in the repo; no invented users or metrics._

## Title

OweBook Voice

## Tagline

The credit book Nigerian shops can call: check your balance, promise a payment, hear your statement — by voice, in plain language and Pidgin.

## What it does

Across Nigeria, goods move on credit every day. A distributor supplies a retailer with ₦450,000 of stock, the retailer pays ₦200,000 two weeks later, and the record of both events lives in a paper book, a WhatsApp chat, and two people's memories. When the balance is disputed — and it is disputed — payment stalls.

OweBook is the ledger both sides can trust: credit given, payments received, adjustments with reasons, all append-only and timestamped. The balance is always the sum of the entries, never a typed-in number that can drift or be quietly changed.

OweBook Voice puts that same ledger on an ordinary phone call, because many retailers would rather call than open an app. A retailer dials the OweBook number and can:

1. **Ask their balance** — "how much do I owe?", "how much I dey owe?", "wetin remain?" The agent reads the derived balance, last payment, and due or overdue status.
2. **Promise a payment** — "I go pay two fifty k on Friday." The promise is appended to the same ledger the web app shows, confirmed back by voice, and the balance correctly does not move until money is actually received. A promise is not money.
3. **Hear their statement** — the last three transactions read aloud, with the current balance.
4. **Verify a trust receipt** — every payment carries a code like `OWB-4X5P`; say it or key it in and hear the amount, date, method and balance after. Proof, not just a record.

After a balance or statement, the agent offers the next step in the same call — "Would you like to promise a payment now?" — above all when the account is overdue. And before any promise is recorded, it confirms back: "Just to confirm: you will pay two hundred and fifty thousand naira by Friday. Is that correct?" A misheard amount never silently writes to the ledger.

**Try the agent right now, no phone needed:** the live site has a **Talk to OweBook** browser demo — the same agent, same intent engine, same ledger, running via the Web Speech API with a text fallback, clearly labelled as a browser demo (demo data). The Twilio number is the phone front door; it is pending the hackathon promo credit (requested 13 Dec, checked 14 Dec — not landed yet), and the same-day go-live checklist is in `docs/twilio-go-live.md`.

Every call is logged, and promises and callback requests appear in the web app's Voice calls section and inside the customer's ledger — the web ↔ voice loop, visible on one screen.

Live demo: https://owebook.vercel.app · Repo: https://github.com/samuelerowele/owebook

## How we built it

- **One ledger core, two ways in.** The balance maths lives in a pure, dependency-free module (`js/ledger.js`). The web app and the voice webhook import the *same* code and the same demo business, so a phone call and the dashboard can never disagree about what a customer owes.
- **Web app:** mobile-first HTML/CSS/vanilla JS, no build step, no framework. Dashboard with total outstanding and overdue flags (FIFO allocation of payments to oldest credit, so "overdue" means unpaid goods past their agreed date), customer ledgers with running balances, WhatsApp-shareable payment receipts.
- **Voice agent:** Twilio Voice webhooks (TwiML + `<Gather>` speech/DTMF) as small serverless functions, with barge-in so callers can interrupt prompts. Understanding is a deterministic NLP intent engine (`js/nlp.js`, shared by phone, browser demo and the Conversation Relay handler): intent + amount/day entities for formal English, informal English and Nigerian Pidgin ("wetin remain", "na Friday I go pay", "two fifty k", "one point five million", "end of month"), speech-confidence handling (low confidence gets a clarification turn before acting), frustration/human-request detection that escalates to a logged callback instead of looping, and a smart next-best-action after balance/statement. No LLM, no paid API, nothing to hallucinate a balance. The engine sits behind a small adapter interface, so an LLM classifier could be swapped in later without touching call flow or ledger writes — none is claimed or called today.
- **Latency:** the webhook hot path is synchronous with zero external calls; every turn is timed and logged to the call record (`webhook-timing` events, `X-OweBook-Handler-Ms` header) — evidence, not a claim.
- **Conversation Relay readiness:** relay event handling (setup/prompt/interrupt/dtmf/error) is implemented and unit-tested on the same agent (`lib/relay.mjs`), and `/api/relay` only connects when a WebSocket host is configured, otherwise it falls back out loud to the classic flow. Relay is **not live**: it is unavailable on Trial and needs an upgraded account, a WebSocket host, and speech/LLM provider config. The exact remaining steps and costs are documented in `docs/twilio-go-live.md`.
- **Persistence adapter:** voice state (call log + voice-appended entries) persists through a tiny load/save adapter — a JSON file in a private GitHub repo via the Contents API when configured, in-memory otherwise. The production database replaces the adapter without touching the call flow.
- **Tests:** 59 automated tests (`npm test`, zero dependencies) covering the ledger core, call flows, Pidgin phrasing, amounts, days, the persistence adapter with mocked fetch, and Twilio signature validation.

## How it uses Twilio

- Twilio Voice webhook (`POST /api/voice`) receives the call; caller identification matches the `From` number against customer phone numbers, with spoken shop-name fuzzy matching and DTMF shop codes as fallback.
- `<Gather input="speech dtmf" bargeIn="true" speechModel="phone_call" speechTimeout="auto">` drives a four-intent conversation (balance / payment promise / statement / receipt verify) in five languages, with speech hints, confidence-based clarification, confirm-back before money writes, frustration escalation, and a logged callback request instead of a dead end. DTMF works at every step.
- `X-Twilio-Signature` HMAC-SHA1 validation is enforced when `TWILIO_AUTH_TOKEN` is configured.
- Classic webhooks were a deliberate choice: they work on a Twilio Trial account today (Conversation Relay does not), cost nothing beyond call minutes, and upgrade cleanly to Conversation Relay later.

## Judging criteria, mapped honestly

Devpost's 14 Dec email lists five criteria. Where OweBook stands on each:

1. **Technological Implementation** — Twilio Voice webhooks + `<Gather>` speech/DTMF with barge-in (interruptions), phone-call speech model, real-time turn-taking, per-turn latency instrumentation, and a deterministic NLP intent/entity engine with confidence + frustration handling behind an LLM-ready adapter. Honest limit: no LLM is integrated today (Trial account, no paid keys) and Conversation Relay is implemented-but-not-live for the same reason; both upgrade paths are documented, neither is faked.
2. **Design** — clear turn-taking with confirm-back on money, clarification on low confidence, graceful reprompts, DTMF at every step, callback instead of dead ends, five Nigerian languages for greeting/menu/balance with an honest English fallback note for complex flows.
3. **Potential Impact** — a specific, real problem (informal trade credit disputes) for a specific audience (Nigerian distributors/retailers), reachable by ordinary phone call and browser, with the promise visible in the distributor's web ledger seconds later.
4. **Innovation/Idea** — not a support bot: an append-only trust ledger where balances are derived, promises never move money, and either side can verify a payment by receipt code over the phone, in Pidgin.
5. **Presentation** — demo script puts a live end-to-end call in the first 15 seconds (docs/demo-script.md), with a browser-demo fallback cut labelled honestly if the number is still pending at recording time. Video not yet recorded — it waits on the promo credit/number, by design, so the call in it is real.

## Challenges we ran into

- **Trial-account constraints.** Conversation Relay is unavailable on trial, and the $25 promo credit takes days to land. Building on classic TwiML + `<Gather>` meant the whole agent could be built and tested before the number even exists.
- **Speech that sounds like the market.** Traders don't say "I would like to enquire about my outstanding balance." They say "wetin remain?" Amounts come as "two fifty k", days as "next tomorrow" and "when month end". Teaching deterministic parsers those phrasings — and testing each family — was most of the voice work.
- **Serverless amnesia.** A promise logged on one call must still exist on the next, but serverless instances recycle. The GitHub-backed persistence adapter solves it for demo scale at ₦0, behind an interface a real database will replace.
- **Trust is the product.** A ledger that can be quietly edited is just a paper book with a screen. Append-only entries, derived balances, and promises that don't move money are design decisions, not features.

## Accomplishments we're proud of

- A working end-to-end loop: promise by phone, see it in the web ledger seconds later.
- One balance derivation shared by web and voice — architecturally incapable of disagreeing.
- Pidgin and informal speech handled as first-class input, with tests.
- 59 passing tests, zero dependencies, ₦0 running cost at demo scale.
- Built solo, in Port Harcourt, for a market the builder actually lives in.

## What we learned

- The interface is the adoption strategy. For this user, a phone call beats an app — voice isn't a novelty feature here, it's the front door.
- Deterministic parsing beats a general LLM for money: every amount and date the agent accepts is explainable and testable.
- Designing for trial/free-tier constraints early (classic webhooks, no database, no paid APIs) made the whole thing buildable now instead of "after funding".

## What's next

- Point a real Twilio number at the webhook once promo credit lands; record the live-call demo.
- Conversation Relay upgrade for free-flowing conversation once off trial, keeping the deterministic ledger writes.
- Production backend (Java/Spring Boot + PostgreSQL — the builder's day-job stack) with per-business accounts, replacing the demo persistence adapter.
- WhatsApp statement delivery after a statement call (currently noted in-call; link sharing exists in the web app).
- Pilot conversations with Port Harcourt distributors: the hackathon is the deadline, the product is the asset.

## Built with

Twilio Voice (TwiML, `<Gather>` speech/DTMF), JavaScript (Node serverless functions), HTML/CSS, Vercel (interim hosting), AWS Amplify (planned deployment, free tier), GitHub Contents API (demo persistence), node:test.

## Images for the Devpost gallery

Product renders of the real UI/demo data, in `assets/promo/` (upload in this order):

1. `voice-call-promo.png` (1200×1500) — gallery lead: "Wetin remain?" call, five languages
2. `dashboard-phone.png` (1080×1680) — dashboard, ₦1,531,000 outstanding
3. `customer-ledger-phone.png` (1080×1680) — Mama Nkechi ledger, receipt code chip
4. `receipt-verify-phone.png` (1080×1680) — OWB-4X5P confirmed
5. `social-card.png` (1200×630) — thumbnail / share card
6. `instagram-square.png` (1080×1080) — social posts
