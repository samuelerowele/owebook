# OweBook Voice — demo video script (under 3 minutes)

_Twilio Voice AI Hackathon. Rule: a live call is ringing in the first 15 seconds. No slides before the call. Record phone screen + call audio (speaker), then cut to the web app._

## Setup checklist (before recording)

- [ ] Twilio number live, Voice webhook → `https://owebook.vercel.app/api/voice` (POST)
- [ ] `TWILIO_AUTH_TOKEN` set in Vercel; persistence env vars set so the promise survives
- [ ] Call once beforehand to warm the serverless instance and verify audio
- [ ] Web app open on a second screen/tab at owebook.vercel.app, Voice calls section visible
- [ ] Quiet room, phone on speaker, screen recording on

## Script

### 0:00–0:15 — Cold open: the call (live)

_Screen: phone dialling the OweBook number. It rings, connects._

**Agent:** "Welcome to OweBook, Mama Nkechi Stores. Choose your language. Press 1 for English. Press 2 for Pidgin. Press 3 for Hausa. Press 4 for Yoruba. Press 5 for Igbo…"

**Caller:** _presses 2_

**Agent:** "How far, Mama Nkechi Stores? Na OweBook be this… Talk balance, or press 1… Talk verify receipt, or press 4…"

**Samuel (voiceover, over the ringing):** "In Nigeria, goods move on credit — and the record lives in a paper book. This retailer is about to check her balance by phone call."

### 0:15–0:45 — Balance, in Pidgin

**Caller:** "How much I dey owe?"

**Agent:** "Mama Nkechi Stores, your balance with Chukwuma Distributors is two hundred and fifty thousand naira. Your last payment was two hundred thousand naira… Your next payment is due on…"

**Voiceover:** "₦450,000 of goods, ₦200,000 paid, ₦250,000 owing. The balance is the sum of the ledger entries — never a typed-in number. And it understands how people actually talk: Pidgin included."

### 0:45–1:30 — The promise (second call)

_Screen: dialling again._

**Caller:** "I go pay two fifty k on Friday."

**Agent:** "Done, Mama Nkechi Stores. We have recorded your promise to pay two hundred and fifty thousand naira by Friday… Your balance remains two hundred and fifty thousand naira until the payment is received."

**Voiceover:** "One sentence — amount, day, done. Notice: the balance did not move. A promise is not money, and OweBook never pretends it is."

### 1:30–1:55 — Verify the receipt by voice (third call, or same call)

**Caller:** _presses 4, then keys in Mama Nkechi's payment code `OWB-4X5P` as `40 92 50 71 #` (or says "O W B 4 X 5 P")_

**Agent:** "Receipt O W B, 4 X 5 P is confirmed. Mama Nkechi Stores paid two hundred thousand naira… The balance remaining after that payment was two hundred and fifty thousand naira."

**Voiceover:** "Every payment carries a trust-receipt code. Either side can verify it by phone or web — proof, not just a record. No app, no smartphone, no argument."

### 1:55–2:25 — The loop closes on the web

_Screen: web app. Tap Refresh in the Voice calls section. The promise appears; open Mama Nkechi's ledger — the promise entry sits in the same ledger._

**Voiceover:** "Seconds later, the promise is in the distributor's web ledger, next to every credit and payment. Same ledger core powers the web app and the phone call, so they can never disagree. Overdue accounts are flagged automatically, receipts go out on WhatsApp."

_Screen: quick scroll — dashboard totals, overdue flag, a payment receipt._

### 2:25–2:55 — How it's built + close

**Voiceover:** "Built with Twilio Voice webhooks and speech gathering — no LLM guessing at money, every amount parsed deterministically and covered by 47 automated tests. Five Nigerian languages, installable on any phone, zero naira at demo scale. OweBook: the credit book both sides can trust — now reachable by an ordinary phone call."

_No phone number yet? Record the web **Watch the story** tour instead — same story, same receipt code, 60 seconds — and say so honestly in the submission._

_Screen: owebook.vercel.app + github.com/samuelerowele/owebook. End._

## Shot list

| Time | Shot | Audio |
| --- | --- | --- |
| 0:00 | Phone screen dialling, call connects | Ringing, agent greeting; VO starts |
| 0:15 | Phone screen, call timer running | Caller Pidgin question, agent balance answer |
| 0:45 | Phone screen, second call | One-shot promise, agent confirmation |
| 1:30 | Phone keypad entering receipt code | Agent confirms payment + balance |
| 1:55 | Web app home → Voice calls → Refresh | VO; promise row appears |
| 2:10 | Mama Nkechi ledger + Verify a receipt showing OWB-4X5P confirmed | VO |
| 2:25 | Dashboard + receipt quick cuts | VO |
| 2:40 | URLs end card | VO close |

## Fallbacks

- **Speech mishears on camera:** press 1 / 2 instead — DTMF always works; keep rolling, it demonstrates the fallback.
- **Trial message plays first:** keep it in or trim in edit; mention nothing — judges know trial accounts.
- **Call fails entirely:** fall back to the recorded rehearsal call; never fake a live call with edited audio.
