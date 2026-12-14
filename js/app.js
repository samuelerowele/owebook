/**
 * OweBook web app — rendering + interaction.
 * All money logic lives in ledger.js (pure, tested). This file only:
 *   1. loads/saves state (localStorage for the demo; an API later),
 *   2. renders views from that state,
 *   3. appends new entries — it never edits or deletes one.
 */

import {
  balanceOf,
  entriesFor,
  formatDate,
  formatDateTime,
  formatNaira,
  isoDate,
  ledgerWithRunningBalance,
  makeEntry,
  nextDueDate,
  overdueOf,
  summarise,
} from "./ledger.js";
import { seedState } from "./seed.js";
import { mergeVoiceEntries, voiceActivity } from "./voice-ui.js";
import { findReceipt, receiptCodeForEntry } from "./receipt.js";
import { LANGUAGES, isLanguage, welcomeLine } from "./i18n.js";
import { TOUR_CUSTOMER_ID, TOUR_STEPS, tourStep } from "./tour.js";
import { createAgentSession } from "./agent.js";

const STORAGE_KEY = "owebook:v1";
const app = document.getElementById("app");

/* ------------------------------------------------------------------ state */
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.customers) && Array.isArray(parsed.entries)) {
        return parsed;
      }
    }
  } catch {
    /* corrupted storage falls through to a clean seed */
  }
  const fresh = seedState();
  saveState(fresh);
  return fresh;
}
function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* private-mode storage failure: app still works for the session */
  }
}

let state = loadState();
let view = { name: "home" }; // home | customer | verify
let filter = "all"; // all | overdue | owing | settled
let search = "";
let verifyPrefill = "";
let tourIndex = null; // null = tour closed; otherwise index into TOUR_STEPS

const LANG_KEY = "owebook:lang";
let language = (() => {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    return isLanguage(saved) ? saved : "en";
  } catch { return "en"; }
})();
function setLanguage(code) {
  language = isLanguage(code) ? code : "en";
  try { localStorage.setItem(LANG_KEY, language); } catch { /* session only */ }
  document.documentElement.lang = language === "pcm" ? "en" : language;
}

/* Voice-call activity from /api/call-log (the web ↔ voice loop).
   status: idle | loading | loaded | error. Fetched once, then cached;
   the Refresh button forces a re-fetch after a demo call. */
let voiceState = { status: "idle", payload: null };

async function fetchVoiceCalls(force = false) {
  if (voiceState.status === "loading") return;
  if (!force && voiceState.status !== "idle") return;
  if (!/^https?:$/.test(window.location.protocol)) {
    voiceState = { status: "error", payload: null }; // e.g. opened as a local file
    return;
  }
  voiceState = { ...voiceState, status: "loading" };
  paintVoiceSection();
  try {
    // On static hosts (AWS Amplify) there is no /api; read voice activity
    // from the voice deployment so the web ↔ voice loop still shows.
    let res = await fetch("/api/call-log", { cache: "no-store" }).catch(() => null);
    if (!res || !res.ok) {
      res = await fetch("https://owebook.vercel.app/api/call-log", { cache: "no-store" });
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    voiceState = { status: "loaded", payload: await res.json() };
  } catch {
    voiceState = { status: "error", payload: null };
  }
  paintVoiceSection();
  // A promise made by phone should also appear in that customer's ledger.
  if (view.name === "customer" && voiceState.status === "loaded") setLanguage(language);
render();

/* PWA: installable + offline shell. The service worker caches static
   assets only and never touches /api (voice/call-log must stay live). */
if ("serviceWorker" in navigator && /^https?:$/.test(window.location.protocol)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* offline is a bonus */ });
  });
}
}

const today = () => isoDate();
const customerById = (id) => state.customers.find((c) => c.id === id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
const initials = (name) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

/** Status for one customer: settled / overdue / due-soon / owing. */
function statusOf(customer) {
  const balance = balanceOf(state.entries, customer.id);
  const overdue = overdueOf(state.entries, customer.id, today());
  const due = nextDueDate(state.entries, customer.id, today());
  if (balance <= 0) return { kind: "settled", balance, overdue, due };
  if (overdue.overdueAmount > 0) return { kind: "overdue", balance, overdue, due };
  const soon =
    due && (new Date(`${due}T00:00:00`) - new Date(`${today()}T00:00:00`)) / 86400000 <= 3;
  return { kind: soon ? "due-soon" : "owing", balance, overdue, due };
}

function statusPill(status) {
  switch (status.kind) {
    case "overdue":
      return `<span class="status-pill overdue">Overdue ${status.overdue.daysOverdue}d · ${formatNaira(status.overdue.overdueAmount)}</span>`;
    case "due-soon":
      return `<span class="status-pill due-soon">Due ${formatDate(status.due)}</span>`;
    case "settled":
      return `<span class="status-pill settled">${status.balance < 0 ? "In credit" : "Settled ✓"}</span>`;
    default:
      return `<span class="status-pill">${status.due ? `Due ${formatDate(status.due)}` : "Owing"}</span>`;
  }
}

/* ------------------------------------------------------------ voice calls */
function voiceRowHtml(row) {
  const inner = `
    <span class="entry-icon voice-${row.kind}" aria-hidden="true">${row.icon}</span>
    <span class="activity-main">
      <p class="activity-title">${esc(row.title)} · ${esc(row.customerName)}</p>
      <p class="activity-when">${esc(row.detail)}${row.whenLabel ? ` · ${esc(row.whenLabel)}` : ""}</p>
    </span>`;
  return row.customerId && customerById(row.customerId)
    ? `<button class="activity-row" type="button" data-customer="${esc(row.customerId)}">${inner}</button>`
    : `<div class="activity-row">${inner}</div>`;
}

function voiceSectionHtml() {
  let body;
  if (voiceState.status === "loading" || voiceState.status === "idle") {
    body = `<div class="empty voice-empty"><p>Checking for voice calls…</p></div>`;
  } else if (voiceState.status === "error") {
    body = `<div class="empty voice-empty">
      <p><strong>Voice activity unavailable here.</strong></p>
      <p>Open the deployed app to see calls, promises and callback requests from the OweBook phone line.</p>
    </div>`;
  } else {
    const activity = voiceActivity(voiceState.payload, (id) => customerById(id)?.name);
    if (!activity.hasActivity) {
      body = `<div class="empty voice-empty">
        <p><strong>No voice calls yet.</strong></p>
        <p>Call the OweBook number and ask for a balance, or promise a payment — it will show up here, in the same ledger.</p>
      </div>`;
    } else {
      body = `
        ${activity.promisesAndCallbacks.length ? `
          <p class="voice-subhead">Promises &amp; callback requests</p>
          <div class="activity">${activity.promisesAndCallbacks.map(voiceRowHtml).join("")}</div>` : ""}
        ${activity.calls.length ? `
          <p class="voice-subhead">Recent calls</p>
          <div class="activity">${activity.calls.map(voiceRowHtml).join("")}</div>` : ""}`;
    }
  }
  return `
    <div class="section-head">
      <h2>☎ Voice calls</h2>
      <button class="btn btn-ghost voice-refresh" id="voiceRefreshBtn" type="button">↻ Refresh</button>
    </div>
    <div id="voiceSectionBody">${body}</div>`;
}

/** Re-paint just the voice section (after fetch), without a full render. */
function paintVoiceSection() {
  const host = document.getElementById("voiceSection");
  if (!host) return;
  host.innerHTML = voiceSectionHtml();
  wireVoiceSection();
}

function wireVoiceSection() {
  const refresh = document.getElementById("voiceRefreshBtn");
  if (refresh) refresh.addEventListener("click", () => fetchVoiceCalls(true));
  app.querySelectorAll("#voiceSection [data-customer]").forEach((btn) =>
    btn.addEventListener("click", () => {
      view = { name: "customer", id: btn.dataset.customer };
      render();
      window.scrollTo({ top: 0 });
    })
  );
}


/* ------------------------------------------- Talk to OweBook (browser demo)
   Same agent, same NLP engine, same ledger as the phone line — running
   in the browser via the Web Speech API where available, with a text
   fallback everywhere else. This is a browser demo of the agent, NOT a
   phone call; the Twilio number is the phone front door. */
let demoSession = null;
let demoCustomerId = "c-mama-nkechi";
let demoLines = [];
let demoMuted = false;
let demoRecognition = null;
let demoListening = false;

function demoSectionHtml() {
  const speechOk = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
  return `
    <div class="section-head"><h2>🎙 Talk to OweBook</h2></div>
    <div class="demo-card">
      <p class="demo-note"><strong>Browser demo of the same voice agent</strong> — not a phone call.
      Same intent engine, same ledger, demo data. ${speechOk
        ? "Tap Talk and speak, or type below."
        : "Speech recognition is not available in this browser, so type below — the agent is identical."}</p>
      <label class="demo-label">You are calling as
        <select id="demoCustomer" aria-label="Demo customer">
          ${state.customers.map((c) => `<option value="${c.id}" ${c.id === demoCustomerId ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
        </select>
      </label>
      <div class="demo-transcript" id="demoTranscript" aria-live="polite" aria-label="Conversation transcript">
        ${demoLines.length
          ? demoLines.map((l) => `<p class="demo-line ${l.who}"><strong>${l.who === "agent" ? "OweBook" : "You"}:</strong> ${esc(l.text)}</p>`).join("")
          : `<p class="demo-line agent">Tap <strong>Start</strong>, then ask: “How much I dey owe?”</p>`}
      </div>
      <div class="demo-chips" role="group" aria-label="Example phrases">
        ${["How much I dey owe?", "I go pay two fifty k on Friday", "Verify receipt O W B 4 X 5 P", "Send my statement"]
          .map((phrase) => `<button class="chip" type="button" data-demo-phrase="${esc(phrase)}">${esc(phrase)}</button>`).join("")}
      </div>
      <form class="demo-form" id="demoForm">
        <input class="search demo-input" id="demoInput" type="text" autocomplete="off"
          placeholder="Type what you would say…" aria-label="Type what you would say" />
        <button class="btn btn-ghost" type="submit">Send</button>
      </form>
      <div class="demo-controls">
        <button class="btn btn-amber" id="demoStartBtn" type="button">${demoSession ? "↻ Restart" : "▶ Start"}</button>
        <button class="btn btn-ghost" id="demoTalkBtn" type="button" ${speechOk ? "" : "disabled"}>${demoListening ? "■ Stop listening" : "🎙 Talk"}</button>
        <button class="btn btn-ghost" id="demoMuteBtn" type="button" aria-pressed="${demoMuted}">${demoMuted ? "🔇 Voice off" : "🔊 Voice on"}</button>
      </div>
    </div>`;
}

function paintDemoSection() {
  const host = document.getElementById("demoSection");
  if (!host) return;
  host.innerHTML = demoSectionHtml();
  wireDemoSection();
  const transcript = document.getElementById("demoTranscript");
  if (transcript) transcript.scrollTop = transcript.scrollHeight;
}

function demoSpeak(text) {
  if (demoMuted || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-GB";
  utterance.rate = 1.02;
  window.speechSynthesis.speak(utterance);
}

function demoStart() {
  demoSession = createAgentSession({
    business: state.business,
    customers: state.customers,
    entries: state.entries,
    customerId: demoCustomerId,
    lang: language,
    appendEntry: (fields) => {
      const entry = makeEntry({
        id: `browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        source: "browser-demo",
        ...fields,
      });
      state.entries.push(entry);
      saveState(state);
      return entry;
    },
  });
  const greeting = demoSession.greeting();
  demoLines = [{ who: "agent", text: greeting.text }];
  paintDemoSection();
  demoSpeak(greeting.text);
}

function demoTurn(text, confidence) {
  const said = String(text || "").trim();
  if (!said) return;
  if (!demoSession) demoStart();
  demoLines.push({ who: "you", text: said });
  const result = demoSession.handle(said, { confidence });
  demoLines.push({ who: "agent", text: result.text });
  paintDemoSection();
  demoSpeak(result.text);
  if (result.action === "promise-recorded" || result.action === "callback") {
    toast(result.action === "promise-recorded"
      ? "Promise recorded in the ledger below"
      : "Callback request recorded");
    // Refresh dashboard totals/ledger while keeping the transcript.
    const lines = demoLines;
    renderHome();
    demoLines = lines;
    paintDemoSection();
  }
}

function wireDemoSection() {
  const start = document.getElementById("demoStartBtn");
  if (start) start.addEventListener("click", demoStart);
  const customerSelect = document.getElementById("demoCustomer");
  if (customerSelect) customerSelect.addEventListener("change", () => {
    demoCustomerId = customerSelect.value;
    demoSession = null;
    demoLines = [];
    paintDemoSection();
  });
  const form = document.getElementById("demoForm");
  if (form) form.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("demoInput");
    demoTurn(input.value);
  });
  app.querySelectorAll("[data-demo-phrase]").forEach((btn) =>
    btn.addEventListener("click", () => demoTurn(btn.dataset.demoPhrase))
  );
  const mute = document.getElementById("demoMuteBtn");
  if (mute) mute.addEventListener("click", () => {
    demoMuted = !demoMuted;
    if (demoMuted && "speechSynthesis" in window) window.speechSynthesis.cancel();
    paintDemoSection();
  });
  const talk = document.getElementById("demoTalkBtn");
  if (talk) talk.addEventListener("click", () => {
    if (demoListening && demoRecognition) {
      demoRecognition.stop();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return;
    if (!demoSession) demoStart();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    demoRecognition = new Recognition();
    demoRecognition.lang = "en-GB";
    demoRecognition.interimResults = false;
    demoRecognition.maxAlternatives = 1;
    demoRecognition.onresult = (event) => {
      const alt = event.results[0][0];
      demoTurn(alt.transcript, alt.confidence);
    };
    demoRecognition.onend = () => { demoListening = false; paintDemoSection(); };
    demoRecognition.onerror = () => {
      demoListening = false;
      demoLines.push({ who: "agent", text: "Sorry, I could not hear that. Please type it below instead." });
      paintDemoSection();
    };
    demoListening = true;
    paintDemoSection();
    demoRecognition.start();
  });
}

/* ------------------------------------------------------------------- home */
function renderHome() {
  const s = summarise(state.customers, state.entries, today());
  const rows = state.customers
    .map((customer) => ({ customer, status: statusOf(customer) }))
    .filter(({ customer, status }) => {
      if (filter === "overdue" && status.kind !== "overdue") return false;
      if (filter === "owing" && status.balance <= 0) return false;
      if (filter === "settled" && status.balance > 0) return false;
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return [customer.name, customer.contact, customer.area, customer.phone]
        .join(" ")
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => {
      const rank = (r) => (r.status.kind === "overdue" ? 0 : r.status.balance > 0 ? 1 : 2);
      return rank(a) - rank(b) || b.status.balance - a.status.balance;
    });

  const recent = [...state.entries]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 5);

  app.innerHTML = `
    <section class="welcome-bar" aria-label="Welcome">
      <p class="welcome-line" id="welcomeLine">${esc(welcomeLine(language))}</p>
      <label class="lang-picker">
        <span class="sr-only">Language</span>
        <select id="languageSelect" aria-label="Language">
          ${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === language ? "selected" : ""}>${l.label}</option>`).join("")}
        </select>
      </label>
    </section>
    <div class="home-actions">
      <button class="btn btn-amber" id="watchStoryBtn" type="button">▶ Watch the story</button>
      <button class="btn btn-ghost" id="verifyReceiptBtn" type="button">🔎 Verify a receipt</button>
    </div>
    <div class="dashboard-top">
    <section class="hero" data-tour="hero" aria-label="Total outstanding">
      <p class="hero-label">Total outstanding</p>
      <p class="hero-amount">${formatNaira(s.totalOutstanding)}</p>
      <p class="hero-sub">Owed by ${s.owingCount} customer${s.owingCount === 1 ? "" : "s"}${
        s.overdueCount
          ? ` · <span class="overdue-flag">${s.overdueCount} overdue</span>`
          : " · nobody overdue 🎉"
      }</p>
    </section>

    <section class="stat-grid" aria-label="Summary">
      <div class="stat">
        <p class="stat-label">Overdue</p>
        <p class="stat-value ${s.overdueAmount ? "red" : "green"}">${formatNaira(s.overdueAmount)}</p>
        <p class="stat-note">${s.overdueCount} account${s.overdueCount === 1 ? "" : "s"} past due date</p>
      </div>
      <div class="stat">
        <p class="stat-label">Collected this month</p>
        <p class="stat-value green">${formatNaira(s.collectedThisMonth)}</p>
        <p class="stat-note">Payments recorded in ${new Date().toLocaleDateString("en-GB", { month: "long" })}</p>
      </div>
      <div class="stat">
        <p class="stat-label">Customers owing</p>
        <p class="stat-value">${s.owingCount}</p>
        <p class="stat-note">of ${state.customers.length} on the book</p>
      </div>
      <div class="stat">
        <p class="stat-label">Ledger entries</p>
        <p class="stat-value">${state.entries.length}</p>
        <p class="stat-note">Append-only, timestamped</p>
      </div>
    </section>
    </div>

    <div class="dashboard-columns">
    <div class="dashboard-main">
    <div class="section-head">
      <h2>Customers</h2>
      <button class="btn btn-amber" id="addCustomerBtn" type="button" style="min-height:44px;padding:0.55rem 1rem">+ Add customer</button>
    </div>
    <input class="search" id="searchInput" type="search" inputmode="search"
      placeholder="Search name, area or phone…" value="${esc(search)}" aria-label="Search customers" />
    <div class="chips" role="group" aria-label="Filter customers">
      ${[["all", "All"], ["overdue", "Overdue"], ["owing", "Owing"], ["settled", "Settled"]]
        .map(
          ([key, label]) =>
            `<button class="chip" type="button" data-filter="${key}" aria-pressed="${filter === key}">${label}</button>`
        )
        .join("")}
    </div>

    ${
      rows.length
        ? `<div class="customer-list">${rows
            .map(
              ({ customer, status }) => `
          <button class="customer-card ${status.kind === "overdue" ? "is-overdue" : status.kind === "settled" ? "is-settled" : ""}"
                  type="button" data-customer="${customer.id}" ${customer.id === TOUR_CUSTOMER_ID ? 'data-tour="mama-card"' : ""}>
            <span class="avatar" aria-hidden="true">${esc(initials(customer.name))}</span>
            <span class="customer-main">
              <p class="customer-name">${esc(customer.name)}</p>
              <p class="customer-meta">${esc(customer.area)} · ${esc(customer.contact)}</p>
            </span>
            <span class="customer-side">
              <p class="customer-balance ${status.balance <= 0 ? "settled" : ""}">${
                status.balance <= 0 ? formatNaira(Math.abs(status.balance)) : formatNaira(status.balance)
              }</p>
              ${statusPill(status)}
            </span>
          </button>`
            )
            .join("")}</div>`
        : `<div class="empty"><p><strong>No customers match.</strong></p><p>Try a different search or filter.</p></div>`
    }

    </div>
    <aside class="dashboard-side">
    <div class="section-head"><h2>Recent activity</h2></div>
    <div class="activity">
      ${recent
        .map((e) => {
          const c = customerById(e.customerId);
          return `
          <button class="activity-row" type="button" data-customer="${e.customerId}">
            <span class="entry-icon ${e.type}" aria-hidden="true">${entryIcon(e.type)}</span>
            <span class="activity-main">
              <p class="activity-title">${esc(entryTitle(e))} · ${esc(c ? c.name : "")}</p>
              <p class="activity-when">${formatDateTime(e.createdAt)}${e.source === "voice" ? " · by phone call" : e.source === "browser-demo" ? " · browser demo" : ""}</p>
            </span>
            <span class="entry-amount ${e.amount >= 0 ? "pos" : "neg"}">${entryAmountLabel(e)}</span>
          </button>`;
        })
        .join("")}
    </div>

    <section id="voiceSection" data-tour="voice" aria-label="Voice calls">${voiceSectionHtml()}</section>

    <section id="demoSection" aria-label="Talk to OweBook browser demo">${demoSectionHtml()}</section>

    <section class="pricing-card" aria-label="Pricing for distributors">
      <div>
        <h2>For distributors</h2>
        <p><strong>Free pilot</strong> while OweBook is in hackathon/demo stage — no card, no fake customers, no invented numbers.</p>
        <p class="pricing-planned">Planned pricing after pilot (not charged today): <strong>₦2,500/month</strong> per distributor for ledger + WhatsApp receipts; voice line as a paid add-on once call costs are proven with real shops.</p>
      </div>
      <div class="pricing-badge">Pilot<br><strong>₦0</strong></div>
    </section>
    </aside>
    </div>`;

  document.getElementById("addCustomerBtn").addEventListener("click", openAddCustomer);
  document.getElementById("watchStoryBtn").addEventListener("click", () => startTour(0));
  document.getElementById("verifyReceiptBtn").addEventListener("click", () => {
    verifyPrefill = "";
    view = { name: "verify" };
    render();
    window.scrollTo({ top: 0 });
  });
  document.getElementById("languageSelect").addEventListener("change", (e) => {
    setLanguage(e.target.value);
    renderHome();
    toast(`Language: ${LANGUAGES.find((l) => l.code === language).label}`);
  });
  const searchInput = document.getElementById("searchInput");
  searchInput.addEventListener("input", () => {
    search = searchInput.value;
    const pos = searchInput.selectionStart;
    renderHome();
    const again = document.getElementById("searchInput");
    again.focus();
    again.setSelectionRange(pos, pos);
  });
  app.querySelectorAll("[data-filter]").forEach((btn) =>
    btn.addEventListener("click", () => {
      filter = btn.dataset.filter;
      renderHome();
    })
  );
  app.querySelectorAll("[data-customer]").forEach((btn) => {
    if (btn.closest("#voiceSection")) return; // wired by wireVoiceSection()
    btn.addEventListener("click", () => {
      view = { name: "customer", id: btn.dataset.customer };
      render();
      window.scrollTo({ top: 0 });
    });
  });
  wireVoiceSection();
  wireDemoSection();
  fetchVoiceCalls(); // once; cached afterwards, Refresh forces a re-fetch
}

/* --------------------------------------------------------------- customer */
function entryIcon(type) {
  return type === "credit" ? "↑"
    : type === "payment" ? "✓"
    : type === "promise" ? "◷"
    : type === "callback" ? "↩"
    : "±";
}
function entryTitle(e) {
  if (e.type === "credit") return "Credit given";
  if (e.type === "payment")
    return `Payment received${e.method ? ` · ${e.method === "pos" ? "POS" : e.method}` : ""}`;
  if (e.type === "promise")
    return `Payment promised${e.promisedDate ? ` · by ${formatDate(e.promisedDate)}` : ""}`;
  if (e.type === "callback") return "Callback requested";
  return "Adjustment";
}
/** Signed amount, except promise/callback which never move a balance. */
function entryAmountLabel(e) {
  if (e.type === "promise") return `${formatNaira(e.promisedAmount)} promised`;
  if (e.type === "callback") return "—";
  return `${e.amount >= 0 ? "+" : "−"}${formatNaira(Math.abs(e.amount))}`;
}

function renderCustomer(id) {
  const customer = customerById(id);
  if (!customer) {
    view = { name: "home" };
    return renderHome();
  }
  const status = statusOf(customer);
  // Merge in promises/callbacks made by phone (zero-amount, so the
  // running balance is unaffected) — the web ↔ voice loop, in the ledger.
  const voiceEntries =
    voiceState.status === "loaded"
      ? mergeVoiceEntries(state.entries, voiceState.payload, id)
      : [];
  if (voiceState.status === "idle") fetchVoiceCalls();
  const rows = ledgerWithRunningBalance([...state.entries, ...voiceEntries], id)
    .reverse(); // newest first
  const lastPayment = entriesFor(state.entries, id).filter((e) => e.type === "payment").pop();

  const dueNote =
    status.kind === "overdue"
      ? `<p class="due-note overdue">⚠ ${formatNaira(status.overdue.overdueAmount)} overdue since ${formatDate(status.overdue.oldestDueDate)} (${status.overdue.daysOverdue} days)</p>`
      : status.balance > 0 && status.due
        ? `<p class="due-note">Next due date: <strong>${formatDate(status.due)}</strong></p>`
        : status.balance < 0
          ? `<p class="due-note">In credit — next supply is covered up to ${formatNaira(-status.balance)}.</p>`
          : `<p class="due-note">Nothing owing. Account settled ✓</p>`;

  app.innerHTML = `
    <button class="back-btn" id="backBtn" type="button">← All customers</button>
    <div class="customer-layout">
    <section class="detail-head ${status.kind === "overdue" ? "is-overdue" : ""}" data-tour="customer-head">
      <div class="detail-top">
        <span class="avatar" aria-hidden="true">${esc(initials(customer.name))}</span>
        <div style="min-width:0">
          <h2 class="detail-name">${esc(customer.name)}</h2>
          <p class="detail-meta">${esc(customer.contact)} · ${esc(customer.area)}<br>
          ${esc(customer.phone)} · customer since ${esc(customer.since)}</p>
        </div>
      </div>
      <div class="detail-balance-row" data-tour="balance">
        <div>
          <p class="detail-balance-label">${status.balance < 0 ? "In credit" : "Balance owed"}</p>
          <p class="detail-balance ${status.balance <= 0 ? "settled" : ""}">${formatNaira(Math.abs(status.balance))}</p>
          ${dueNote}
          ${lastPayment ? `<p class="due-note" style="color:var(--muted)">Last payment ${formatNaira(-lastPayment.amount)} on ${formatDate(lastPayment.createdAt)}</p>` : ""}
        </div>
        ${statusPill(status)}
      </div>
      <div class="action-row">
        <button class="btn btn-primary" id="recordPaymentBtn" type="button">✓ Record payment</button>
        <button class="btn btn-amber" id="giveCreditBtn" type="button">↑ Give credit</button>
      </div>
      <div class="action-row-secondary">
        <a class="btn btn-whatsapp" href="${whatsappLink(customer, balanceMessage(customer, status))}" target="_blank" rel="noopener">Share balance on WhatsApp</a>
        <button class="btn btn-ghost" id="adjustBtn" type="button">± Adjustment</button>
      </div>
    </section>
    <div class="customer-ledger-col">
    <div class="section-head"><h2>Ledger</h2><span style="color:var(--muted);font-size:0.88rem">${rows.length} entries</span></div>
    ${
      rows.length
        ? `<div class="ledger" data-tour="ledger">${rows
            .map(
              (e) => `
          <article class="entry">
            <span class="entry-icon ${e.type}" aria-hidden="true">${entryIcon(e.type)}</span>
            <div class="entry-main">
              <p class="entry-title">${esc(entryTitle(e))}</p>
              ${e.note ? `<p class="entry-note">${esc(e.note)}</p>` : ""}
              ${e.type === "payment" ? `<p class="entry-receipt"><button class="receipt-code-chip" type="button" data-verify-code="${receiptCodeForEntry(e)}" title="Verify this receipt">🧾 ${receiptCodeForEntry(e)}</button></p>` : ""}
              <p class="entry-when">${formatDateTime(e.createdAt)}${
                e.dueDate ? ` · due ${formatDate(e.dueDate)}` : ""
              }${e.source === "voice" ? " · recorded by phone call" : e.source === "browser-demo" ? " · recorded in browser demo" : ""}</p>
            </div>
            <div class="entry-side">
              <p class="entry-amount ${e.type === "promise" ? "promise-amount" : e.amount >= 0 ? "pos" : "neg"}">${entryAmountLabel(e)}</p>
              <p class="entry-running">bal ${formatNaira(e.runningBalance)}</p>
            </div>
          </article>`
            )
            .join("")}</div>
          <p class="ledger-note">Balance = sum of all entries above. Entries can't be edited or deleted — a correction is a new adjustment entry.</p>`
        : `<div class="empty"><p><strong>No entries yet.</strong></p><p>Give credit or record a payment to start this ledger.</p></div>`
    }
    </div>
    </div>`;

  document.getElementById("backBtn").addEventListener("click", () => {
    view = { name: "home" };
    render();
  });
  document.getElementById("recordPaymentBtn").addEventListener("click", () => openEntryForm(customer, "payment"));
  document.getElementById("giveCreditBtn").addEventListener("click", () => openEntryForm(customer, "credit"));
  document.getElementById("adjustBtn").addEventListener("click", () => openEntryForm(customer, "adjustment"));
  app.querySelectorAll("[data-verify-code]").forEach((btn) =>
    btn.addEventListener("click", () => {
      verifyPrefill = btn.dataset.verifyCode;
      view = { name: "verify" };
      render();
      window.scrollTo({ top: 0 });
    })
  );
}

/* --------------------------------------------------------------- WhatsApp */
function whatsappNumber(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("234")) return digits;
  if (digits.startsWith("0")) return `234${digits.slice(1)}`;
  return digits;
}
function whatsappLink(customer, message) {
  const number = whatsappNumber(customer.phone);
  const base = number ? `https://wa.me/${number}` : "https://wa.me/";
  return `${base}?text=${encodeURIComponent(message)}`;
}
function balanceMessage(customer, status) {
  const lines = [
    `Hello ${customer.contact}, this is ${state.business.name} (${state.business.location}).`,
    status.balance > 0
      ? `Your OweBook balance is ${formatNaira(status.balance)}${status.due ? `, due ${formatDate(status.due)}` : ""}.`
      : `Your OweBook account is settled. Thank you!`,
    `Full record is in our ledger — ask us any time and we'll show every entry.`,
  ];
  return lines.join("\n");
}
function receiptMessage(customer, entry, newBalance) {
  return [
    `Payment confirmation — ${state.business.name}`,
    ``,
    `Received from: ${customer.name}`,
    `Amount: ${formatNaira(-entry.amount)} (${entry.method === "pos" ? "POS" : entry.method})`,
    `Date: ${formatDateTime(entry.createdAt)}`,
    `Reference: ${entry.id.toUpperCase()}`,
    `Receipt code: ${receiptCodeForEntry(entry)} — verify it any time in OweBook (Verify a receipt) or by calling the OweBook number and pressing 4.`,
    newBalance > 0
      ? `Balance remaining: ${formatNaira(newBalance)}`
      : newBalance < 0
        ? `Account in credit: ${formatNaira(-newBalance)}`
        : `Balance remaining: ₦0 — settled in full ✓`,
    ``,
    `Thank you for your business.`,
  ].join("\n");
}

/* ----------------------------------------------------------------- sheets */
const sheetBackdrop = document.getElementById("sheetBackdrop");
const sheetTitle = document.getElementById("sheetTitle");
const sheetBody = document.getElementById("sheetBody");
const receiptBackdrop = document.getElementById("receiptBackdrop");
const receiptBody = document.getElementById("receiptBody");

function openSheet(title, html) {
  sheetTitle.textContent = title;
  sheetBody.innerHTML = html;
  sheetBackdrop.hidden = false;
  const first = sheetBody.querySelector("input, select, textarea, button");
  if (first) setTimeout(() => first.focus(), 60);
}
function closeSheet() {
  sheetBackdrop.hidden = true;
  sheetBody.innerHTML = "";
}
document.getElementById("sheetClose").addEventListener("click", closeSheet);
sheetBackdrop.addEventListener("click", (e) => {
  if (e.target === sheetBackdrop) closeSheet();
});
receiptBackdrop.addEventListener("click", (e) => {
  if (e.target === receiptBackdrop) receiptBackdrop.hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeSheet();
    receiptBackdrop.hidden = true;
  }
});

let toastTimer;
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3400);
}

const newId = (prefix) =>
  `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Record credit / payment / adjustment for a customer. */
function openEntryForm(customer, type) {
  const balance = balanceOf(state.entries, customer.id);
  const titles = {
    credit: `Give credit — ${customer.name}`,
    payment: `Record payment — ${customer.name}`,
    adjustment: `Adjustment — ${customer.name}`,
  };
  const defaultDue = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return isoDate(d);
  })();

  openSheet(
    titles[type],
    `
    <form id="entryForm" novalidate>
      <p style="margin:0;color:var(--muted)">Current balance: <strong style="color:var(--ink)">${formatNaira(balance)}</strong></p>
      ${
        type === "adjustment"
          ? `<div class="field"><label>Direction</label>
              <div class="seg" id="directionSeg">
                <button type="button" data-dir="decrease" aria-pressed="true">Reduce balance</button>
                <button type="button" data-dir="increase" aria-pressed="false">Increase balance</button>
              </div>
              <p class="hint" style="margin-top:0.4rem">For returned goods, corrections, agreed discounts. The original entry stays visible.</p>
            </div>`
          : ""
      }
      <div class="field">
        <label for="amountInput">Amount <span class="hint">(whole naira)</span></label>
        <div class="amount-wrap"><span class="naira">₦</span>
          <input id="amountInput" type="number" inputmode="numeric" min="1" step="1"
                 placeholder="0" autocomplete="off" required /></div>
      </div>
      ${
        type === "payment"
          ? `<div class="field"><label for="methodSelect">How was it paid?</label>
              <select id="methodSelect">
                <option value="transfer">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="pos">POS</option>
              </select></div>`
          : ""
      }
      ${
        type === "credit"
          ? `<div class="field"><label for="dueInput">Due date</label>
              <input id="dueInput" type="date" value="${defaultDue}" />
              <p class="hint" style="margin-top:0.4rem">After this date, unpaid credit shows as overdue.</p></div>`
          : ""
      }
      <div class="field">
        <label for="noteInput">Note ${type === "adjustment" ? '<span class="hint">(required — say why)</span>' : '<span class="hint">(optional)</span>'}</label>
        <textarea id="noteInput" rows="2" placeholder="${
          type === "credit"
            ? "e.g. 20 cartons noodles, 5 bags rice"
            : type === "payment"
              ? "e.g. Part payment, rest promised Friday"
              : "e.g. 3 damaged cartons returned"
        }"></textarea>
      </div>
      <div class="balance-preview" id="balancePreview" hidden></div>
      <div class="form-error" id="formError" hidden></div>
      <div class="form-actions">
        <button class="btn ${type === "credit" ? "btn-amber" : "btn-primary"} btn-block" type="submit">
          ${type === "credit" ? "↑ Save credit entry" : type === "payment" ? "✓ Save payment" : "± Save adjustment"}
        </button>
        <button class="btn btn-ghost btn-block" type="button" id="cancelBtn">Cancel</button>
      </div>
    </form>`
  );

  let direction = "decrease";
  const seg = document.getElementById("directionSeg");
  if (seg) {
    seg.querySelectorAll("button").forEach((btn) =>
      btn.addEventListener("click", () => {
        direction = btn.dataset.dir;
        seg.querySelectorAll("button").forEach((b) =>
          b.setAttribute("aria-pressed", String(b === btn))
        );
        updatePreview();
      })
    );
  }

  const amountInput = document.getElementById("amountInput");
  const preview = document.getElementById("balancePreview");
  function updatePreview() {
    const amount = Math.round(Number(amountInput.value) || 0);
    if (amount <= 0) {
      preview.hidden = true;
      return;
    }
    const delta = type === "credit" ? amount : type === "payment" ? -amount : direction === "decrease" ? -amount : amount;
    const next = balance + delta;
    preview.hidden = false;
    preview.innerHTML = `New balance after this entry: <strong>${formatNaira(next)}</strong>${
      next < 0 ? " (customer in credit)" : next === 0 ? " — settled in full ✓" : ""
    }`;
  }
  amountInput.addEventListener("input", updatePreview);
  document.getElementById("cancelBtn").addEventListener("click", closeSheet);

  document.getElementById("entryForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const error = document.getElementById("formError");
    const amount = Math.round(Number(amountInput.value) || 0);
    const note = document.getElementById("noteInput").value.trim();
    const fail = (msg) => {
      error.textContent = msg;
      error.hidden = false;
    };
    if (amount <= 0) return fail("Enter an amount above ₦0.");
    if (type === "adjustment" && !note) return fail("An adjustment needs a note explaining why.");

    let entry;
    try {
      entry = makeEntry({
        id: newId("e"),
        customerId: customer.id,
        type,
        amount,
        direction,
        note,
        method: type === "payment" ? document.getElementById("methodSelect").value : null,
        dueDate: type === "credit" ? document.getElementById("dueInput").value || null : null,
        source: "web",
      });
    } catch (err) {
      return fail(err.message);
    }

    state.entries.push(entry); // append-only: the ledger only ever grows
    saveState(state);
    closeSheet();
    render();

    if (type === "payment") {
      showReceipt(customer, entry);
    } else {
      toast(
        type === "credit"
          ? `Credit of ${formatNaira(amount)} recorded for ${customer.name}`
          : `Adjustment recorded for ${customer.name}`
      );
    }
  });
}

/** Payment confirmation / receipt with WhatsApp share. */
function showReceipt(customer, entry) {
  const newBalance = balanceOf(state.entries, customer.id);
  receiptBody.innerHTML = `
    <div class="receipt">
      <div class="receipt-check" aria-hidden="true">✓</div>
      <h2 id="receiptTitle">Payment recorded</h2>
      <p class="receipt-amount">${formatNaira(-entry.amount)}</p>
      <p class="receipt-from">from <strong>${esc(customer.name)}</strong></p>
      <div class="receipt-card">
        <div class="receipt-row"><span>Method</span><span>${entry.method === "pos" ? "POS" : esc(entry.method)}</span></div>
        <div class="receipt-row"><span>Date</span><span>${formatDateTime(entry.createdAt)}</span></div>
        <div class="receipt-row"><span>Reference</span><span>${esc(entry.id.toUpperCase())}</span></div>
        <div class="receipt-row receipt-code-row"><span>Receipt code</span><span class="receipt-code-big">${receiptCodeForEntry(entry)}</span></div>
        <p class="receipt-verify-note">Either side can verify this code in OweBook or by calling the OweBook number and pressing 4.</p>
        <div class="receipt-row"><span>${newBalance < 0 ? "In credit" : "Balance remaining"}</span>
          <span>${formatNaira(Math.abs(newBalance))}${newBalance === 0 ? " — settled ✓" : ""}</span></div>
      </div>
      <div class="receipt-actions">
        <a class="btn btn-whatsapp btn-block" target="_blank" rel="noopener"
           href="${whatsappLink(customer, receiptMessage(customer, entry, newBalance))}">
          Send receipt on WhatsApp</a>
        <button class="btn btn-ghost btn-block" type="button" id="receiptDone">Done</button>
      </div>
    </div>`;
  receiptBackdrop.hidden = false;
  document.getElementById("receiptDone").addEventListener("click", () => {
    receiptBackdrop.hidden = true;
  });
}

/** Add a new customer (starts with an empty ledger). */
function openAddCustomer() {
  openSheet(
    "Add customer",
    `
    <form id="customerForm" novalidate>
      <div class="field"><label for="nameInput">Shop / business name</label>
        <input id="nameInput" type="text" placeholder="e.g. Mama Ngozi Stores" autocomplete="off" required /></div>
      <div class="field"><label for="contactInput">Contact person</label>
        <input id="contactInput" type="text" placeholder="e.g. Ngozi A." autocomplete="off" /></div>
      <div class="field"><label for="areaInput">Area</label>
        <input id="areaInput" type="text" placeholder="e.g. Rumuola" autocomplete="off" /></div>
      <div class="field"><label for="phoneInput">Phone / WhatsApp <span class="hint">(for receipts)</span></label>
        <input id="phoneInput" type="tel" inputmode="tel" placeholder="0803 000 0000" autocomplete="off" /></div>
      <div class="form-error" id="formError" hidden></div>
      <div class="form-actions">
        <button class="btn btn-primary btn-block" type="submit">Add customer</button>
        <button class="btn btn-ghost btn-block" type="button" id="cancelBtn">Cancel</button>
      </div>
    </form>`
  );
  document.getElementById("cancelBtn").addEventListener("click", closeSheet);
  document.getElementById("customerForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("nameInput").value.trim();
    const error = document.getElementById("formError");
    if (!name) {
      error.textContent = "Give the shop a name.";
      error.hidden = false;
      return;
    }
    const customer = {
      id: newId("c"),
      name,
      contact: document.getElementById("contactInput").value.trim() || name,
      area: document.getElementById("areaInput").value.trim() || "Port Harcourt",
      phone: document.getElementById("phoneInput").value.replace(/\s+/g, ""),
      since: String(new Date().getFullYear()),
    };
    state.customers.push(customer);
    saveState(state);
    closeSheet();
    view = { name: "customer", id: customer.id };
    render();
    toast(`${name} added to the book`);
  });
}

/* ---------------------------------------------------------- verify receipt */
function verifyResultHtml(codeInput) {
  if (!codeInput) return "";
  const found = findReceipt(state.entries, state.customers, codeInput);
  if (!found) {
    return `<div class="verify-result not-found" role="status">
      <p class="verify-status">✕ Code not recognised</p>
      <p>No payment in this ledger matches <strong>${esc(codeInput.toUpperCase())}</strong>.
      Check the code on the receipt — it looks like <strong>OWB-7K2P</strong> — and try again.</p>
    </div>`;
  }
  const { code, entry, customer, balanceAfter } = found;
  return `<div class="verify-result found" role="status">
    <p class="verify-status">✓ Receipt confirmed</p>
    <p class="receipt-code-big">${code}</p>
    <div class="receipt-card">
      <div class="receipt-row"><span>Amount paid</span><span>${formatNaira(-entry.amount)}</span></div>
      <div class="receipt-row"><span>Customer</span><span>${esc(customer ? customer.name : "—")}</span></div>
      <div class="receipt-row"><span>Date</span><span>${formatDateTime(entry.createdAt)}</span></div>
      <div class="receipt-row"><span>Method</span><span>${entry.method === "pos" ? "POS" : esc(entry.method || "cash")}</span></div>
      <div class="receipt-row"><span>${balanceAfter < 0 ? "In credit after" : "Balance after"}</span>
        <span>${formatNaira(Math.abs(balanceAfter))}${balanceAfter === 0 ? " — settled ✓" : ""}</span></div>
    </div>
    <p class="verify-note">The same answer the voice agent gives: call the OweBook number, press 4, and say or key in this code.</p>
  </div>`;
}

function renderVerify() {
  app.innerHTML = `
    <button class="back-btn" id="backBtn" type="button">← Back to dashboard</button>
    <section class="verify-card">
      <h2>🔎 Verify a receipt</h2>
      <p>Every OweBook payment carries a trust-receipt code like <strong>OWB-7K2P</strong>.
      Enter it to see the amount, customer, date, method and balance after — proof either side can check.</p>
      <form id="verifyForm" novalidate>
        <div class="field">
          <label for="verifyInput">Receipt code</label>
          <input id="verifyInput" type="text" inputmode="text" autocomplete="off"
            autocapitalize="characters" spellcheck="false" placeholder="OWB-7K2P"
            value="${esc(verifyPrefill)}" />
        </div>
        <button class="btn btn-primary btn-block" type="submit" style="margin-top:1rem">Verify receipt</button>
      </form>
      <div id="verifyResult">${verifyResultHtml(verifyPrefill)}</div>
    </section>`;
  document.getElementById("backBtn").addEventListener("click", () => {
    view = { name: "home" };
    render();
  });
  document.getElementById("verifyForm").addEventListener("submit", (e) => {
    e.preventDefault();
    verifyPrefill = document.getElementById("verifyInput").value.trim();
    document.getElementById("verifyResult").innerHTML = verifyResultHtml(verifyPrefill);
  });
}

/* ------------------------------------------------------------- guided tour */
/* Read-only: navigates + captions real screens, never mutates state. */
function mamaReceiptCode() {
  const payment = entriesFor(state.entries, TOUR_CUSTOMER_ID)
    .filter((e) => e.type === "payment")
    .pop();
  return payment ? receiptCodeForEntry(payment) : "OWB-7K2P";
}

function clearTourHighlight() {
  document.querySelectorAll(".tour-highlight").forEach((el) =>
    el.classList.remove("tour-highlight")
  );
}

function paintTour() {
  const root = document.getElementById("tourRoot");
  if (!root) return;
  if (tourIndex === null) {
    root.innerHTML = "";
    clearTourHighlight();
    return;
  }
  const step = tourStep(tourIndex);
  const code = mamaReceiptCode();
  root.innerHTML = `
    <div class="tour-card" role="dialog" aria-modal="false" aria-labelledby="tourTitle">
      <div class="tour-head">
        <p class="tour-kicker">Watch the story · ${tourIndex + 1} of ${TOUR_STEPS.length}</p>
        <button class="icon-btn" id="tourSkip" type="button" aria-label="Skip tour">✕</button>
      </div>
      <h2 id="tourTitle">${esc(step.title)}</h2>
      <p class="tour-caption">${esc(step.caption.replaceAll("{receiptCode}", code))}</p>
      <div class="tour-dots" aria-hidden="true">
        ${TOUR_STEPS.map((_, i) => `<span class="${i === tourIndex ? "on" : ""}"></span>`).join("")}
      </div>
      <div class="tour-actions">
        <button class="btn btn-ghost" id="tourBack" type="button" ${tourIndex === 0 ? "disabled" : ""}>← Back</button>
        <button class="btn btn-primary" id="tourNext" type="button">
          ${tourIndex === TOUR_STEPS.length - 1 ? "Finish ✓" : "Next →"}
        </button>
      </div>
    </div>`;
  document.getElementById("tourSkip").addEventListener("click", endTour);
  document.getElementById("tourBack").addEventListener("click", () => goTour(tourIndex - 1));
  document.getElementById("tourNext").addEventListener("click", () =>
    tourIndex === TOUR_STEPS.length - 1 ? endTour() : goTour(tourIndex + 1)
  );
  // Highlight + reveal the real UI element this step is about.
  clearTourHighlight();
  const target = step.target ? document.querySelector(step.target) : null;
  if (target) {
    target.classList.add("tour-highlight");
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
  }
  document.getElementById("tourNext")?.focus({ preventScroll: true });
}

function goTour(index) {
  tourIndex = Math.min(Math.max(index, 0), TOUR_STEPS.length - 1);
  const step = tourStep(tourIndex);
  if (step.view === "customer") view = { name: "customer", id: TOUR_CUSTOMER_ID };
  else if (step.view === "verify") {
    verifyPrefill = mamaReceiptCode();
    view = { name: "verify" };
  } else view = { name: "home" };
  render(); // render() re-paints the tour overlay for the new view
}

function startTour(index = 0) {
  goTour(index);
}

function endTour() {
  tourIndex = null;
  view = { name: "home" }; // tour is read-only; land back on the dashboard
  render();
  window.scrollTo({ top: 0 });
  toast("Tour finished — the book is yours to explore");
}

document.addEventListener("keydown", (e) => {
  if (tourIndex === null) return;
  if (e.key === "Escape") endTour();
  else if (e.key === "ArrowRight") goTour(tourIndex + 1);
  else if (e.key === "ArrowLeft") goTour(tourIndex - 1);
});

/* ------------------------------------------------------------------- boot */
function render() {
  document.getElementById("businessName").textContent =
    `${state.business.name} · ${state.business.location}`;
  if (view.name === "customer") renderCustomer(view.id);
  else if (view.name === "verify") renderVerify();
  else renderHome();
  paintTour();
}

document.getElementById("brandBtn").addEventListener("click", () => {
  view = { name: "home" };
  render();
  window.scrollTo({ top: 0 });
});
document.getElementById("resetDemoBtn").addEventListener("click", () => {
  state = seedState();
  saveState(state);
  view = { name: "home" };
  filter = "all";
  search = "";
  render();
  toast("Demo data reset");
});

render();
