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
- **Trust-receipt verification codes** — every payment carries a short code like `OWB-4X5P`, deterministically derived from the entry (no secret, nothing extra stored), shown on the receipt, in the WhatsApp share text, and as a chip in the customer's ledger. Either side can verify it in the web app (**Verify a receipt**) or by phone (**press 4**) and hear/see the amount, customer, date, method and balance after — proof, not just a record
- **Guided demo tour** — "▶ Watch the story" walks a judge through Mama Nkechi's ₦450k → ₦200k → ₦250k story in 7 steps over the real UI (highlight ring, captions, progress dots, keyboard arrows, reduced-motion respected). Read-only: it never touches the data
- **Nigerian languages** — English, Pidgin, Hausa, Yoruba and Igbo greetings/menu/balance on the voice line, and a persisted language selector for the web welcome line. Complex voice flows fall back to English with a polite note; full localisation is roadmap
- **Installable PWA** — manifest + service worker cache the static shell for offline use; `/api/*` is never cached, so voice activity is always live
- **Responsive, phone to wide desktop** — breakpoints at 430 / 560 / 768 / 1024 / 1440px: bottom-sheet flows and ≥44px touch targets on phone, multi-column dashboard (customers + voice/pricing rail) and sticky customer summary on desktop, hover states only on hover-capable devices, visible keyboard focus, no horizontal overflow, large naira amounts wrap instead of clipping
- **Payment confirmation receipt** — amount, method, date, reference, receipt code, and balance remaining, shareable to the customer via a WhatsApp link
- **Talk to OweBook (browser demo)** — the same voice agent in the browser via the Web Speech API (text fallback where recognition is unavailable): balance, promise with confirm-back, statement and receipt verify in Pidgin/English, transcript, mute/stop controls, clearly labelled a browser demo — not a phone call. Promises made here append to the same ledger, marked "browser demo"
- **Voice calls, visible in the web app** — a "Voice calls" section on the dashboard shows recent calls, payment promises and callback requests from the phone line (fetched from `/api/call-log`, with a Refresh button); promises made by phone also appear inside the customer's ledger, marked as recorded by phone call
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
js/voice-ui.js      Pure helpers shaping /api/call-log for the Voice calls section
js/receipt.js       Trust-receipt codes: derive, normalise, DTMF encode/decode, lookup
js/i18n.js          English/Pidgin/Hausa/Yoruba/Igbo greetings, menu, balance lines
js/tour.js          Guided demo tour step definitions (pure data)
js/nlp.js           Shared deterministic NLP engine (intent/entities/confidence)
js/agent.js         Shared conversation agent (browser demo + relay)
manifest.json + sw.js  PWA installability + offline shell (never caches /api)
assets/             Logo mark + Open Graph image (SVG)
api/voice.js        Twilio Voice webhook (serverless, Vercel)
api/call-log.js     GET recent call activity as JSON (web ↔ voice loop)
lib/voice-ledger.mjs  Voice call-flow state machine + spoken-naira helpers
lib/voice-state-store.mjs  Persistence adapter (GitHub Contents API or in-memory)
lib/relay.mjs       Conversation Relay handler (tested, gated — not live on Trial)
api/relay.js        Relay TwiML entry point; falls back to /api/voice unconfigured
docs/               Devpost submission draft, demo script, AWS article draft
tests/              node:test suite (ledger, voice, Pidgin parsing, persistence)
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

1. **Language** — press 1 English, 2 Pidgin, 3 Hausa, 4 Yoruba, 5 Igbo (or say the name). Greetings, menu and the balance sentence localise; complex flows continue in English with a polite note in the chosen language. Silence defaults to English — never a dead end.
2. **Identify** — the caller's number is matched against customer phone numbers. Unknown callers say their shop name (fuzzy-matched, e.g. "Mama Nkechi") or press a demo shop code (1 = Mama Nkechi Stores, 2 = Okafor Wholesale, in seed order).
3. **Four intents** — say it or press it, in formal English, informal English or Nigerian Pidgin:
   - **Balance (1)** — "how much do I owe?", "how much I dey owe?", "wetin remain?", "my balance" reads the derived balance, last payment, and due/overdue status.
   - **Payment promise (2)** — "I will pay one hundred thousand naira on Friday", or one-shot "I go pay two fifty k on Friday" / "na Friday I go pay" (amounts like `two fifty k`, `250 thousand`, `₦100,000`, `one point five million`; days like `tomorrow`, `next tomorrow`, `next week Monday`, `end of month`; or keypad amount + `#` and days-from-now 1–7) appends a zero-amount `promise` ledger entry and confirms it back. The balance does not move until payment is actually received — a promise is not money.
   - **Statement (3)** — "send my statement", "wetin I don pay" reads the last three ledger entries aloud, states the balance, and notes a WhatsApp summary link will follow.
   - **Verify receipt (4)** — "verify receipt" then say the code ("O W B 4 X 5 P") or key it in multi-tap style: each character is its keypad key + tap position, digits use tap 0 (so `4X5P` = `40 92 50 71`), then `#`. The agent reads back amount, date, method and balance after, or says the code was not recognised (one retry).
4. **Conversation quality** — callers can interrupt any prompt (barge-in); low-confidence speech gets a clarification turn before acting; a frustrated caller or anyone asking for a human is escalated to a logged callback instead of looping; after a balance/statement the agent offers a payment promise in the same call (next-best-action, especially when overdue); and every promise is confirmed back — amount and day — before anything is written.
5. **Fallbacks** — unclear speech is repeated once; a second miss logs a `callback` entry and closes politely.
6. **Every call is logged and visible in the web app** — `GET /api/call-log` returns recent calls, their events, voice-appended entries, and current balances; the dashboard's **Voice calls** section renders it (promises & callback requests first, then recent calls, with a Refresh button), and phone promises appear inside the customer's ledger. That web ↔ voice loop is the demo moment: promise by phone, see it in the ledger.

Amounts are spoken in words ("two hundred and fifty thousand naira"), and the voice layer imports the **same** `js/ledger.js` core and `js/seed.js` demo business as the web app — one balance derivation, two ways in. Understanding is a deterministic NLP engine (`js/nlp.js`) shared by the phone webhook, the browser demo and the Conversation Relay handler, behind an adapter interface an LLM classifier could later implement — no LLM is called or claimed today. Every webhook turn is timed and logged (`webhook-timing` call events, `X-OweBook-Handler-Ms` header); the hot path is synchronous with no external calls.

**Conversation Relay readiness:** relay events (setup/prompt/interrupt/dtmf/error) are handled and unit-tested in `lib/relay.mjs`, and `/api/relay` only returns `<ConversationRelay>` when `CONVERSATION_RELAY_WSS_URL` points at a real WebSocket host — otherwise it falls back out loud to the classic flow. Relay is not live: it needs an upgraded (non-Trial) account, a WebSocket host, and speech/LLM provider config. Exact steps: [docs/twilio-go-live.md](docs/twilio-go-live.md).

### Pointing a Twilio number at it

Once the account has a voice-capable number (promo credit / upgrade):

1. Twilio Console → Phone Numbers → your number → Voice Configuration.
2. "A call comes in": **Webhook**, `https://owebook.vercel.app/api/voice`, **HTTP POST**.
3. Save, then call the number. On a Trial account, callers must be verified numbers and Twilio plays a trial message first — expected, not a bug.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `TWILIO_AUTH_TOKEN` | Production only | When set, `/api/voice` validates Twilio's `X-Twilio-Signature` (HMAC-SHA1) and rejects unsigned requests. Unset = demo/local mode, all requests accepted. Never commit the token. |
| `GITHUB_TOKEN` | Optional (persistence) | Fine-grained GitHub token, **Contents read/write on the state repo only** (see below). With `GITHUB_STATE_REPO`, voice state survives serverless recycling. Never commit the token. |
| `GITHUB_STATE_REPO` | Optional (persistence) | `owner/repo` of a **private** repo holding the voice-state JSON file. |
| `GITHUB_STATE_PATH` | Optional | State file path in that repo. Default `owebook-voice-state.json`. |
| `CONVERSATION_RELAY_WSS_URL` | Optional (Relay) | `wss://` URL of a WebSocket host running `lib/relay.mjs`. Unset = `/api/relay` falls back to the classic flow. Relay also needs a non-Trial account. |

### Persistence setup (optional, ₦0)

Without persistence, call logs and phone promises live in memory and reset when the serverless instance recycles. To make them durable at demo scale:

1. Create a **private** GitHub repo, e.g. `owebook-state` (it will hold customer call data — never make it public).
2. GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token: repository access = **only** that repo; permissions = **Contents: Read and write**; shortest expiry you're comfortable renewing.
3. In Vercel (Project → Settings → Environment Variables) set `GITHUB_TOKEN` to the token and `GITHUB_STATE_REPO` to `your-username/owebook-state`. Redeploy.
4. Verify: `GET /api/call-log` should report `"persistence": "github"`.

The adapter (`lib/voice-state-store.mjs`) is a tiny load/save interface; load/save failures fall back to memory-only and never break a phone call. Production replaces it with PostgreSQL behind the same interface.

### Demo script (under 3 minutes)

Full shot-by-shot script: [docs/demo-script.md](docs/demo-script.md). Short version: call the number → press 2 for Pidgin → "how much I dey owe?" → balance ₦250,000 → call again, "I go pay two fifty k on Friday" → press 4 and verify receipt `OWB-4X5P` by voice → open the web app, tap Refresh in Voice calls, show the promise and the same code verified in the ledger. No phone handy? The web **Watch the story** tour tells the same story in 60 seconds.

Submission drafts live in [docs/](docs/): Devpost submission (with judging-criteria mapping), demo video pack, Twilio go-live checklist, AWS article draft.

### Known limitation

Voice state (call log, voice-appended entries) is seeded from the demo data. With the persistence env vars above it survives instance recycling; without them it is memory-only. Either way the store is isolated behind `createStore()`/`getStore()` in `lib/voice-ledger.mjs` so the production database (Java/Spring Boot + PostgreSQL) replaces it without touching the call flow. Concurrent calls could race on the state file — acceptable at demo scale, solved properly by the database.

## Pricing (honest)

**Free pilot** while OweBook is in hackathon/demo stage — no card, no invented customers or metrics. Planned after pilot (not charged today): **₦2,500/month per distributor** for the ledger + WhatsApp receipts, with the voice line as a paid add-on once call costs are proven with real shops. The in-app "For distributors" card says exactly this.

## Cost to run

**₦0 / $0 at demo scale.** The web app is static files (HTML/CSS/JS, no build step); the voice webhooks are two small serverless functions with no database or paid API. Twilio call minutes are the only metered cost, covered at demo scale by the hackathon promo credit. Amplify's free tier pauses rather than bills if limits are ever exceeded, and the whole app is well under 100 KB.

## Screenshots

Product renders of the real UI and demo data (no headless browser in the build environment, so these are faithful programmatic renders, labelled DEMO as in the app):

| Dashboard | Customer ledger | Receipt verification |
| --- | --- | --- |
| ![OweBook dashboard: total outstanding, overdue, customers, voice calls](assets/promo/dashboard-phone.png) | ![Mama Nkechi Stores ledger with receipt code OWB-4X5P](assets/promo/customer-ledger-phone.png) | ![Receipt OWB-4X5P confirmed: ₦200,000 paid, ₦250,000 balance](assets/promo/receipt-verify-phone.png) |

| Voice agent | Share card | Instagram |
| --- | --- | --- |
| ![OweBook Voice: "Wetin remain?" answered with the exact balance, five languages](assets/promo/voice-call-promo.png) | ![OweBook — the credit book both sides can trust](assets/promo/social-card.png) | ![OweBook Instagram square](assets/promo/instagram-square.png) |

## Licence

MIT © Samuel Erowele — see [LICENSE](LICENSE).
