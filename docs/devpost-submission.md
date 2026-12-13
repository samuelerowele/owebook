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

Every call is logged, and promises and callback requests appear in the web app's Voice calls section and inside the customer's ledger — the web ↔ voice loop, visible on one screen.

Live demo: https://owebook.vercel.app · Repo: https://github.com/samuelerowele/owebook

## How we built it

- **One ledger core, two ways in.** The balance maths lives in a pure, dependency-free module (`js/ledger.js`). The web app and the voice webhook import the *same* code and the same demo business, so a phone call and the dashboard can never disagree about what a customer owes.
- **Web app:** mobile-first HTML/CSS/vanilla JS, no build step, no framework. Dashboard with total outstanding and overdue flags (FIFO allocation of payments to oldest credit, so "overdue" means unpaid goods past their agreed date), customer ledgers with running balances, WhatsApp-shareable payment receipts.
- **Voice agent:** Twilio Voice webhooks (TwiML + `<Gather>` speech/DTMF) as small serverless functions. Deterministic intent, amount and day parsing — formal English, informal English and Nigerian Pidgin ("wetin remain", "na Friday I go pay", "two fifty k", "one point five million", "end of month"). No LLM, no paid API, nothing to hallucinate a balance.
- **Persistence adapter:** voice state (call log + voice-appended entries) persists through a tiny load/save adapter — a JSON file in a private GitHub repo via the Contents API when configured, in-memory otherwise. The production database replaces the adapter without touching the call flow.
- **Tests:** 34 automated tests (`npm test`, zero dependencies) covering the ledger core, call flows, Pidgin phrasing, amounts, days, the persistence adapter with mocked fetch, and Twilio signature validation.

## How it uses Twilio

- Twilio Voice webhook (`POST /api/voice`) receives the call; caller identification matches the `From` number against customer phone numbers, with spoken shop-name fuzzy matching and DTMF shop codes as fallback.
- `<Gather input="speech dtmf">` drives a three-intent conversation (balance / payment promise / statement) with speech hints, one-repeat fallbacks, and a logged callback request instead of a dead end.
- `X-Twilio-Signature` HMAC-SHA1 validation is enforced when `TWILIO_AUTH_TOKEN` is configured.
- Classic webhooks were a deliberate choice: they work on a Twilio Trial account today (Conversation Relay does not), cost nothing beyond call minutes, and upgrade cleanly to Conversation Relay later.

## Challenges we ran into

- **Trial-account constraints.** Conversation Relay is unavailable on trial, and the $25 promo credit takes days to land. Building on classic TwiML + `<Gather>` meant the whole agent could be built and tested before the number even exists.
- **Speech that sounds like the market.** Traders don't say "I would like to enquire about my outstanding balance." They say "wetin remain?" Amounts come as "two fifty k", days as "next tomorrow" and "when month end". Teaching deterministic parsers those phrasings — and testing each family — was most of the voice work.
- **Serverless amnesia.** A promise logged on one call must still exist on the next, but serverless instances recycle. The GitHub-backed persistence adapter solves it for demo scale at ₦0, behind an interface a real database will replace.
- **Trust is the product.** A ledger that can be quietly edited is just a paper book with a screen. Append-only entries, derived balances, and promises that don't move money are design decisions, not features.

## Accomplishments we're proud of

- A working end-to-end loop: promise by phone, see it in the web ledger seconds later.
- One balance derivation shared by web and voice — architecturally incapable of disagreeing.
- Pidgin and informal speech handled as first-class input, with tests.
- 34 passing tests, zero dependencies, ₦0 running cost at demo scale.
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
