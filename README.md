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
tests/              node:test suite for the ledger core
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

## Roadmap: OweBook Voice (Twilio)

The same ledger, reachable by an ordinary phone call — because many retailers would rather call than open an app:

1. **"How much do I owe?"** — the voice agent identifies the customer and reads the balance and last payment from the ledger
2. **"I have paid / I will pay on Friday"** — records a payment or payment promise as a ledger entry and confirms it back by voice
3. **"Send me my statement"** — triggers a WhatsApp summary

Every call ends with a logged entry visible in the web app. That web ↔ voice loop is the product: one ledger, two ways in.

Beyond the hackathons: multi-user business accounts, SMS/WhatsApp due-date reminders, distributor–retailer shared balance links, and a paid tier per business.

## Cost to run

**₦0 / $0 at demo scale.** The app is static files (HTML/CSS/JS, no build step) hosted on AWS Amplify Hosting's free tier; there is no server, database, or paid API in the MVP. Amplify's free tier pauses rather than bills if limits are ever exceeded, and the whole app is well under 100 KB.

## Screenshots

<!-- TODO: add screenshots before submission (dashboard, customer ledger, receipt) -->
| Dashboard | Customer ledger | Payment receipt |
| --- | --- | --- |
| _coming soon_ | _coming soon_ | _coming soon_ |

## Licence

MIT © Samuel Erowele — see [LICENSE](LICENSE).
