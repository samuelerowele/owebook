# I built the credit book Nigerian shops can trust — and you can call it

_AWS Amplify Your Ideas article draft (500+ words). Placeholders marked [TODO] must be filled before publishing: Amplify live URL, Agent Toolkit proof, screenshots._

**Category:** #commercial-potential
**Live app:** [TODO: Amplify URL] (interim: https://owebook.vercel.app)
**Repo:** https://github.com/samuelerowele/owebook

## The problem I kept watching

In Port Harcourt, where I live, goods move on credit every day. A distributor supplies a retailer with ₦450,000 of stock. Two weeks later the retailer pays ₦200,000. The record of both events lives in a paper book, a WhatsApp chat, and two people's memories.

Then comes the argument. "I paid you last month." "That was for the previous supply." Neither side can prove the number, payment stalls, and a trading relationship built over years can break over one disputed balance. The paper book isn't just old-fashioned — it's a trust failure with a cash-flow cost.

I am a senior Java backend developer. I build ledgers for banks. It struck me that the smallest businesses in my own city run on the weakest ledger of all: memory. So for Amplify Your Ideas, I built OweBook — the credit book both sides can trust.

## What OweBook does

OweBook records credit given (with a due date), payments received (cash, transfer, POS), and adjustments with reasons — returned goods, corrections, agreed discounts. Every entry is append-only and timestamped. Nothing is ever edited or deleted; a correction is a new entry both sides can see.

The design decision everything hangs on: **a balance is derived, never stored.** Balance = sum of the customer's entries. Credit is positive, payments negative, all whole-naira integers — no floating-point money anywhere. A typed-in balance can drift or be quietly changed. A derived one can always be re-proven, entry by entry, in front of the customer.

Overdue logic uses FIFO allocation: payments settle the oldest credit first, so "overdue" means real unpaid goods past their agreed date, not just "has a balance". Payment confirmations become WhatsApp-shareable receipts with amount, method, reference, and balance remaining — because WhatsApp is where these businesses already live.

[TODO: screenshot — dashboard]
[TODO: screenshot — customer ledger with running balance]
[TODO: screenshot — payment receipt]

## The aha moment: the phone call

Halfway through building the web app, I asked who would actually open it. The distributor, yes. The retailer — Mama Nkechi with a shop to run — would rather just call and ask: "How much I dey owe?"

So OweBook got a voice. Using Twilio Voice webhooks, a retailer dials a number and can check her balance, promise a payment ("I go pay two fifty k on Friday"), or hear her last three transactions read aloud. The promise is appended to the same ledger the web app shows — visible in the dashboard seconds later.

Two details matter. First, the voice layer imports the *same* pure ledger module as the web app. One balance derivation, two ways in: the phone call and the dashboard are architecturally incapable of disagreeing. Second, a payment promise is a zero-amount entry. The balance does not move until money is received. A promise is not money, and a trust product must never pretend it is.

Teaching the parser how the market actually talks — Pidgin ("wetin remain?"), informal amounts ("two fifty k", "one point five million"), informal days ("next tomorrow", "when month end") — was the most enjoyable engineering in the project. Every phrasing family has a test.

## Building on Amplify

[TODO: describe the Amplify deployment once live — connecting the GitHub repo, amplify.yml, free-tier hosting, and the Agent Toolkit Amplify skill proof screenshot.]

The app itself is deliberately boring technology: static HTML/CSS/vanilla JS with no build step, plus two small serverless functions for the voice webhook and call log. That is a feature. It deploys anywhere, loads fast on the phones distributors actually carry, and the whole thing is well under 100 KB.

A tip that helped: **write the ledger core as pure functions first, with tests, before any UI.** Balance derivation, FIFO overdue, formatting — all testable without a browser. By the time I built screens and the voice agent, the money logic was already proven, and both interfaces just rendered it. 59 automated tests now cover the ledger, the call flows, the Pidgin parsing, and persistence.

## What it costs to run

₦0 at demo scale. Static hosting on Amplify's free tier (which pauses rather than bills if limits are exceeded), serverless voice webhooks with no database or paid API, and Twilio call minutes covered by hackathon promo credit. Voice state persists through a tiny adapter — a JSON file in a private GitHub repo via the Contents API — behind an interface the production database will replace. No LLM calls: for money, deterministic parsing beats a model that might improvise an amount.

## What I'd do differently

- **Start with the voice interface.** I built web-first and discovered the call-first insight midway. For this market, voice is the front door, not an add-on.
- **Real persistence from day one.** The adapter works, but designing the entry model against PostgreSQL immediately would have saved a migration later. (The production backend will be Java/Spring Boot + PostgreSQL — my day-job stack.)
- **Record the demo earlier.** Watching your own app on camera finds weak spots no test catches.

## What's next

A real Twilio number pointed at the webhook, pilot conversations with Port Harcourt distributors, per-business accounts on the production backend, and WhatsApp statement delivery after a statement call. The hackathon is the deadline; the product is the asset. The paper book has had a good run — it's time both sides could see the same number.

[TODO: Amplify Agent Toolkit skill proof]
[TODO: demo video link]
