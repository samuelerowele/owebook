/**
 * Pure helpers for rendering voice-call activity in the web app.
 * No DOM here — app.js owns rendering; these functions turn the
 * /api/call-log payload into display-ready rows and are unit-tested.
 */

import { formatDate, formatDateTime, formatNaira } from "./ledger.js";

/** One-line summary of what happened on a call, from its events. */
export function voiceCallSummary(call) {
  const events = Array.isArray(call?.events) ? call.events : [];
  const find = (type) => [...events].reverse().find((e) => e.type === type);

  const promise = find("promise-recorded");
  if (promise) {
    return {
      kind: "promise",
      icon: "◷",
      title: `Payment promise · ${formatNaira(promise.promisedAmount)}`,
      detail: promise.promisedDate
        ? `Promised by ${formatDate(promise.promisedDate)}`
        : "Payment promised by phone",
    };
  }
  const callback = find("callback");
  if (callback) {
    return {
      kind: "callback",
      icon: "↩",
      title: "Callback requested",
      detail: "Caller needs a call back from the shop",
    };
  }
  const balance = find("balance-read");
  if (balance) {
    return {
      kind: "balance",
      icon: "☎",
      title: "Balance checked by phone",
      detail: `Balance read out: ${formatNaira(balance.balance)}`,
    };
  }
  const statement = find("statement-read");
  if (statement) {
    return {
      kind: "statement",
      icon: "☎",
      title: "Statement heard by phone",
      detail: `Last transactions read out · balance ${formatNaira(statement.balance)}`,
    };
  }
  return {
    kind: "call",
    icon: "☎",
    title: "Voice call",
    detail: "Call to the OweBook number",
  };
}

/** Display row for one call-log call. */
export function voiceCallRow(call) {
  const summary = voiceCallSummary(call);
  return {
    ...summary,
    customerId: call.customerId || null,
    customerName: call.customerName || "Unknown caller",
    when: call.updatedAt || call.startedAt || null,
    whenLabel: call.updatedAt || call.startedAt
      ? formatDateTime(call.updatedAt || call.startedAt)
      : "",
  };
}

/** Display row for a voice-appended ledger entry (promise / callback). */
export function voiceEntryRow(entry, customerName) {
  if (entry.type === "promise") {
    return {
      kind: "promise",
      icon: "◷",
      customerId: entry.customerId,
      customerName: customerName || "Customer",
      title: `Promise · ${formatNaira(entry.promisedAmount)}`,
      detail: entry.promisedDate
        ? `Promised by ${formatDate(entry.promisedDate)} · by phone call`
        : "Promised by phone call",
      when: entry.createdAt,
      whenLabel: formatDateTime(entry.createdAt),
    };
  }
  return {
    kind: "callback",
    icon: "↩",
    customerId: entry.customerId,
    customerName: customerName || "Customer",
    title: "Callback requested",
    detail: entry.note || "Requested by phone call",
    when: entry.createdAt,
    whenLabel: formatDateTime(entry.createdAt),
  };
}

/**
 * Shape a /api/call-log payload into render-ready sections.
 * Tolerates missing/garbage fields so a bad payload degrades to the
 * empty state instead of breaking the dashboard.
 */
export function voiceActivity(payload, nameForCustomer = () => null) {
  const calls = Array.isArray(payload?.calls) ? payload.calls : [];
  const entries = Array.isArray(payload?.voiceEntries) ? payload.voiceEntries : [];
  return {
    calls: calls.slice(0, 5).map(voiceCallRow),
    promisesAndCallbacks: entries
      .filter((e) => e && (e.type === "promise" || e.type === "callback"))
      .slice(0, 5)
      .map((e) => voiceEntryRow(e, nameForCustomer(e.customerId))),
    hasActivity: calls.length > 0 || entries.length > 0,
  };
}

/**
 * Voice entries for one customer that are not already in the local
 * ledger (dedupe by id), so a promise made by phone shows up in the
 * customer's ledger view next to web entries.
 */
export function mergeVoiceEntries(localEntries, payload, customerId) {
  const known = new Set(localEntries.map((e) => e.id));
  const voice = Array.isArray(payload?.voiceEntries) ? payload.voiceEntries : [];
  return voice.filter(
    (e) => e && e.customerId === customerId && !known.has(e.id)
  );
}
