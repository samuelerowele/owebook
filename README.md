# OweBook 📒

**The credit book Nigerian distributors and shops can trust — who owes what, what was paid, and proof both sides can see.**

Built by [Samuel Erowele](https://github.com/samuelerowele), a senior Java backend developer in Port Harcourt, for the AWS Amplify Your Ideas hackathon (Commercial Potential) and the Twilio Voice AI Hackathon.

**Live demo:** https://owebook.vercel.app (interim hosting; Amplify deployment pending AWS account verification)

## The problem

Across Nigeria, goods move on credit every day. A distributor supplies a retailer with ₦450,000 of stock, the retailer pays ₦200,000 two weeks later, and the record of both events lives in a paper book, a WhatsApp chat, and two people's memories. When the balance is disputed — and it is disputed — payment stalls and a trading relationship built over years can break over one number nobody can prove.

OweBook replaces the paper book with a ledger both sides can trust:

1. The distributor records credit given, with a due date.
2. A part-payment is recorded with its method (cash, transfer, POS) and a timestamp.
3. The balance is **always the sum of the ledger entries** — never a typed-in number that can drift or be quietly changed.
4. The customer gets a payment confirmation on WhatsApp showing the amount, reference, and balance remaining.
5. Overdue credit is flagged automatically, so follow-up happens before it becomes a dispute.

## Features (MVP)

- **Dashboard** — total outstanding, overdue amount and count, collected this month, recent activity
- **Customers** — running balance per retailer, search, filters (all / overdue / owing / settled), overdue highlighting
- **Append-only ledger** — credit given, payment received, and adjustment entries, timestamped with notes. Entries are never edited or deleted; a correction is a new adjustment entry with a reason, so the full history stays visible
- **Overdue logic that means something** — payments are allocated to the oldest credit first (FIFO), so "overdue" is unpaid goods past their agreed due date, not just "has a balance"
- **Payment confirmation receipt** — amount, method, date, reference, and balance remaining, shareable to the customer via a WhatsApp link
- **Mobile-first** — designed for the phone in the distributor's pocket; works just as well on desktop
- **Demo data built in** — a working Port Harcourt distribution business loads instantly, no signup wall. Dates are generated relative to today, so the demo never goes stale

## How to run locally

No build step, no dependencies. Any static file server works:

```bash
git clone https://github.com/samuelerowele/owebook.git
cd owebook
python3 -m http.server 8000
# open http://localhost:8000
```

Or with Node: `npx serve .`

Run the ledger tests (Node 18+, no packages to install):

```bash
npm test
```

## Architecture

```
index.html          Page shell
css/styles.css      Mobile-first styles (no framework)
js/ledger.js        Pure ledger core — balance derivation, FIFO overdue, formatting. No DOM.
js/seed.js          Demo business data, dates relative to today
js/app.js           Rendering + interaction; appends entries, never edits them
api/voice.js        Twilio Voice webhook (serverless, Vercel)
api/call-log.js     GET recent call activity as JSON (web ↔ voice loop)
lib/voice-ledger.mjs  Voice call-flow state machine + spoken-naira helpers
tests/              node:test suite (ledger core + voice webhooks)
amplify.yml         AWS Amplify Hosting build spec (static, no build step)
```

The design decision that matters: **a balance is derived, never stored.**

```js
// js/ledger.js
export function balanceOf(entries, customerId) {
  return entriesFor(entries, customerId).reduce((sum, e) => sum + e.amount, 0);
}
```

Credit entries are positive, payments negative, adjustments signed — all whole-naira integers, so there is no floating-point money anywhere. Because the ledger core is pure functions with no DOM or storage dependencies, the same code will sit behind the API that the Twilio voice agent calls: the web app and the phone call can never disagree about a balance.

Demo state persists in `localStorage` (key `owebook:v1`) so entries you add survive a refresh; "Reset demo data" in the footer restores the seed business. The production version moves the same entry model to a backend (Java/Spring Boot + PostgreSQL) with per-business accounts.

## OweBook Voice (Twilio)

The same ledger, reachable by an ordinary phone call — because many retailers would rather call than open an app. Built with classic Twilio Voice webhooks (TwiML + `<Gather>` speech/DTMF), deliberately: they work on a Twilio **Trial** account today (Conversation Relay does not), need no LLM or paid API, and upgrade cleanly later.

### Call flow

1. **Identify** — the caller's number is matched against customer phone numbers. Unknown callers say their shop name (fuzzy-matched, e.g. "Mama Nkechi") or press a demo shop code (1 = Mama Nkechi Stores, 2 = Okafor Wholesale, in seed order).
2. **Three intents only** — say it or press it:
   - **Balance (1)** — "how much do I owe?" reads the derived balance, last payment, and due/overdue status.
   - **Payment promise (2)** — "I will pay one hundred thousand naira on Friday" (speech or keypad amount + `#`, day by speech or days-from-now 1–7) appends a zero-amount `promise` ledger entry and confirms it back. The balance does not move until payment is actually received — a promise is not money.
   - **Statement (3)** — reads the last three ledger entries aloud, states the balance, and notes a WhatsApp summary link will follow.
3. **Fallbacks** — unclear speech is repeated once; a second miss logs a `callback` entry and closes politely.
4. **Every call is logged** — `GET /api/call-log` returns recent calls, their events, voice-appended entries, and current balances. That web ↔ voice loop is the demo moment: promise by phone, see it in the ledger.

Amounts are spoken in words ("two hundred and fifty thousand naira"), and the voice layer imports the **same** `js/ledger.js` core and `js/seed.js` demo business as the web app — one balance derivation, two ways in.

### Pointing a Twilio number at it

Once the account has a voice-capable number (promo credit / upgrade):

1. Twilio Console → Phone Numbers → your number → Voice Configuration.
2. "A call comes in": **Webhook**, `https://owebook.vercel.app/api/voice`, **HTTP POST**.
3. Save, then call the number. On a Trial account, callers must be verified numbers and Twilio plays a trial message first — expected, not a bug.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `TWILIO_AUTH_TOKEN` | Production only | When set, `/api/voice` validates Twilio's `X-Twilio-Signature` (HMAC-SHA1) and rejects unsigned requests. Unset = demo/local mode, all requests accepted. Never commit the token. |

### Demo script (under 3 minutes)

Call the number → (unknown number) say "Mama Nkechi Stores" → press 1: balance ₦250,000, last payment ₦200,000 → call again, press 2, say "one hundred thousand naira", say "Friday" → open `/api/call-log` (or the web app) and show the promise entry sitting in the same ledger.

### Known limitation

Voice state (call log, voice-appended entries) lives in an in-memory store seeded from the demo data. Serverless instances are ephemeral, so it resets when the instance recycles. The store is isolated behind `createStore()`/`getStore()` in `lib/voice-ledger.mjs` so the production database (Java/Spring Boot + PostgreSQL) replaces it without touching the call flow.

## Cost to run

**₦0 / $0 at demo scale.** The web app is static files (HTML/CSS/JS, no build step); the voice webhooks are two small serverless functions with no database or paid API. Twilio call minutes are the only metered cost, covered at demo scale by the hackathon promo credit. Amplify's free tier pauses rather than bills if limits are ever exceeded, and the whole app is well under 100 KB.

## Screenshots

<!-- TODO: add screenshots before submission (dashboard, customer ledger, receipt) -->
| Dashboard | Customer ledger | Payment receipt |
| --- | --- | --- |
| _coming soon_ | _coming soon_ | _coming soon_ |

## Licence

MIT © Samuel Erowele — see [LICENSE](LICENSE).
