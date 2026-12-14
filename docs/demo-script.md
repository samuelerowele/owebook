# OweBook Voice — demo video pack (under 3 minutes, record-ready)

_Twilio Voice AI Hackathon. Everything is prepared except recording it:
the live call must be real, so recording waits for the promo credit /
number (checklist: docs/twilio-go-live.md). If the number is still
pending at recording time, shoot the fallback cut (browser demo) and
label it honestly on screen and in the submission._

Rules honoured: live end-to-end call ringing in the first 15 seconds,
no slides before the call, Twilio's role explained in exact lines,
demo data labelled demo, no invented users or metrics.

## Setup checklist (before recording)

- [ ] Twilio number live, Voice webhook → `https://owebook.vercel.app/api/voice` (POST)
- [ ] `TWILIO_AUTH_TOKEN` set in Vercel; persistence env vars set so the promise survives (`/api/call-log` shows `"persistence": "github"`)
- [ ] Samuel's phone added as a Verified Caller ID (Trial rule)
- [ ] One warm-up call completed; audio levels checked on speaker
- [ ] Web app open on a second screen at owebook.vercel.app, Voice calls + Talk to OweBook sections visible
- [ ] Quiet room, phone on speaker, screen recording on, captions on

## Primary cut — live phone call (2:55)

### 0:00–0:15 — Cold open: the call is ringing (live)

_Screen: phone dialling the OweBook number. It rings, connects.
On-screen text: "Live call · demo data"._

**Agent:** "Welcome to OweBook, Mama Nkechi Stores. Choose your language. Press 1 for English. Press 2 for Pidgin…"

**Caller:** _presses 2, then interrupts the menu mid-prompt:_ "How much I dey owe?"

**Samuel (voiceover, over the ringing):** "In Nigeria, goods move on credit — and the record lives in a paper book. This retailer is checking her balance by phone call. Notice she can interrupt the agent, like a real conversation."

_Caption: "Barge-in: callers can interrupt any prompt"_

### 0:15–0:50 — Balance in Pidgin + next-best-action

**Agent:** "Mama Nkechi Stores, na two hundred and fifty thousand naira you still dey owe Chukwuma Distributors. Your last payment was two hundred thousand naira… Would you like to promise a payment now?"

**Voiceover:** "₦450,000 of goods, ₦200,000 paid, ₦250,000 owing. The balance is the sum of the ledger entries — never a typed-in number. Twilio carries the call and the speech; OweBook's own engine understands Pidgin amounts and days, with no LLM guessing at money. And the agent offers the next step in the same call."

_Caption: "Twilio Voice + <Gather> speech/DTMF · deterministic NLP, no LLM"_

### 0:50–1:35 — Promise with confirm-back (same call)

**Caller:** "Yes. I go pay two fifty k on Friday."

**Agent:** "Just to confirm, Mama Nkechi Stores: you will pay two hundred and fifty thousand naira by Friday. Is that correct? Say yes, or press 1…"

**Caller:** _presses 1_

**Agent:** "Done… We have recorded your promise to pay two hundred and fifty thousand naira by Friday. Your balance remains two hundred and fifty thousand naira until the payment is received."

**Voiceover:** "One sentence — amount, day, confirmed back before anything is written, so a misheard amount can never silently enter the ledger. And the balance did not move: a promise is not money."

_Caption: "Confirm-back before every money write"_

### 1:35–2:00 — Verify the trust receipt by voice

**Caller:** _calls again, presses 4, keys `OWB-4X5P` as `40 92 50 71 #` (or says "O W B 4 X 5 P")_

**Agent:** "Receipt O W B, 4 X 5 P is confirmed. Mama Nkechi Stores paid two hundred thousand naira… The balance remaining after that payment was two hundred and fifty thousand naira."

**Voiceover:** "Every payment carries a trust-receipt code. Either side can verify it by phone or web — proof, not just a record. No app, no smartphone, no argument."

_Caption: "Trust receipts: verify by voice or web"_

### 2:00–2:30 — The loop closes on the web

_Screen: web app. Tap Refresh in Voice calls. The promise appears; open
Mama Nkechi's ledger — the promise sits in the same ledger. Quick cut:
Talk to OweBook browser demo answering the same question._

**Voiceover:** "Seconds later, the promise is in the distributor's web ledger. The same ledger core and the same intent engine power the phone call, this browser demo, and the dashboard — they cannot disagree. Judges can talk to the agent right now on the site, even without dialling."

_Caption: "One ledger, one engine: phone · browser · web"_

### 2:30–2:55 — How it's built + close

**Voiceover:** "Built solo in Port Harcourt by a senior Java backend developer. Twilio Voice webhooks with barge-in, confidence-based clarification, and per-turn latency logging; 59 automated tests; five Nigerian languages; zero naira at demo scale. Conversation Relay is built and tested behind a config gate for when the account upgrades — not claimed as live today. OweBook: the credit book both sides can trust, now reachable by an ordinary phone call."

_Screen: owebook.vercel.app + github.com/samuelerowele/owebook. End._

## Fallback cut — browser demo (if the number is still pending)

Same timings and voiceover, with these swaps, labelled honestly:

- 0:00 screen: owebook.vercel.app → **Talk to OweBook** → Start.
  On-screen text: "Browser demo of the same agent — phone number pending promo credit".
- Caller lines are spoken into the browser mic (or typed if speech
  recognition is unavailable — say so in one caption).
- Voiceover line at 0:15 becomes: "…checking her balance by talking to
  the agent in her browser. The same agent answers the Twilio phone
  line; the number lands with the hackathon promo credit."
- Keep the confirm-back, receipt verify, and web-loop shots identical.
- Never edit browser audio to sound like a phone call.

## Shot list

| Time | Shot | Audio / on-screen text |
| --- | --- | --- |
| 0:00 | Phone dialling, call connects, caller interrupts menu | Ringing, agent greeting; "Live call · demo data" |
| 0:15 | Phone screen, call timer | Pidgin balance + promise offer |
| 0:50 | Phone screen, same call | One-shot promise, confirm-back, press 1 |
| 1:35 | Phone keypad entering receipt code | Agent confirms payment + balance |
| 2:00 | Web Voice calls → Refresh → Mama ledger | Promise row appears |
| 2:15 | Talk to OweBook browser demo | Same agent answering |
| 2:30 | Dashboard + receipt quick cuts | Build/close voiceover |
| 2:45 | URLs end card | owebook.vercel.app · github.com/samuelerowele/owebook |

## Judging checklist (tick before uploading)

- [ ] Live end-to-end call audible in the first 15 seconds
- [ ] Interruption/barge-in shown, not just claimed
- [ ] Confirm-back before the promise writes; balance visibly unmoved
- [ ] Receipt verified by voice; same code visible on web
- [ ] Twilio's role stated in words (call + speech gathering)
- [ ] Audience named (Nigerian distributors/retailers), problem named (credit disputes)
- [ ] Demo data labelled; no invented users, revenue or testimonials
- [ ] Under 3 minutes; captions burned in; URLs on the end card

## Fallbacks on the day

- **Speech mishears on camera:** press 1 / 2 instead — DTMF always works; keep rolling, it demonstrates the fallback.
- **Trial message plays first:** keep it in or trim in edit; judges know trial accounts.
- **Call fails entirely:** shoot the browser fallback cut; never fake a live call with edited audio.
