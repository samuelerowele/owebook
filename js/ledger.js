/**
 * OweBook ledger core — pure functions, no DOM, no storage.
 *
 * The one rule everything else is built on:
 *
 *     balance(customer) = SUM of that customer's ledger entries
 *
 * Entries are append-only. Nothing is ever edited or deleted; a mistake is
 * corrected by appending an adjustment entry, so the full history — and the
 * reason for every balance — is always visible to both sides.
 *
 * Entry shape:
 *   {
 *     id:          string, unique
 *     customerId:  string
 *     type:        "credit" | "payment" | "adjustment" | "promise" | "callback"
 *     amount:      signed integer naira.
 *                  credit     -> positive (increases what is owed)
 *                  payment    -> negative (reduces what is owed)
 *                  adjustment -> either sign (correction, with a note)
 *                  promise    -> 0 (a payment promise; promisedAmount/Date
 *                                carry the detail, balance does not move)
 *                  callback   -> 0 (voice fallback: customer asked for help)
 *     note:        string
 *     method:      "cash" | "transfer" | "pos" | null   (payments)
 *     dueDate:     ISO date string | null               (credit entries)
 *     createdAt:   ISO timestamp string
 *     source:      "web" | "voice" | "seed"
 *   }
 *
 * Amounts are whole naira integers — no floating-point money, ever.
 * The Twilio voice agent will call these same functions through an API,
 * so the web app and the phone call can never disagree about a balance.
 */

export const ENTRY_TYPES = ["credit", "payment", "adjustment", "promise", "callback"];

/** Signed amount for a new entry, given the type and a positive amount. */
export function signedAmount(type, amount, direction = "increase") {
  const value = Math.round(Math.abs(Number(amount) || 0));
  if (type === "credit") return value;
  if (type === "payment") return -value;
  if (type === "adjustment") return direction === "decrease" ? -value : value;
  if (type === "promise" || type === "callback") return 0; // never moves a balance
  throw new Error(`Unknown entry type: ${type}`);
}

/** Create (but do not store) a ledger entry. Storage lives in app.js. */
export function makeEntry({
  id,
  customerId,
  type,
  amount,
  direction = "increase",
  note = "",
  method = null,
  dueDate = null,
  promisedAmount = null,
  promisedDate = null,
  createdAt = new Date().toISOString(),
  source = "web",
}) {
  if (!ENTRY_TYPES.includes(type)) throw new Error(`Unknown entry type: ${type}`);
  const signed = signedAmount(type, amount, direction);
  const zeroAmountOk = type === "promise" || type === "callback";
  if (signed === 0 && !zeroAmountOk) throw new Error("Entry amount must be more than ₦0");
  if (type === "promise" && !(Math.round(Math.abs(Number(promisedAmount) || 0)) > 0)) {
    throw new Error("Promise entries need a promisedAmount more than ₦0");
  }
  return {
    id,
    customerId,
    type,
    amount: signed,
    note: String(note || "").trim(),
    method: type === "payment" ? method || "cash" : null,
    dueDate: type === "credit" ? dueDate || null : null,
    promisedAmount:
      type === "promise" ? Math.round(Math.abs(Number(promisedAmount))) : null,
    promisedDate: type === "promise" ? promisedDate || null : null,
    createdAt,
    source,
  };
}

/** Entries for one customer, oldest first (ledger order). */
export function entriesFor(entries, customerId) {
  return entries
    .filter((e) => e.customerId === customerId)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}

/**
 * THE balance. Always derived, never stored.
 * Positive = customer owes the distributor. Negative = customer is in credit.
 */
export function balanceOf(entries, customerId) {
  return entriesFor(entries, customerId).reduce((sum, e) => sum + e.amount, 0);
}

/** Ledger rows with the running balance after each entry, oldest first. */
export function ledgerWithRunningBalance(entries, customerId) {
  let running = 0;
  return entriesFor(entries, customerId).map((entry) => {
    running += entry.amount;
    return { ...entry, runningBalance: running };
  });
}

/**
 * Which credit is still unpaid, allocating payments oldest-first (FIFO).
 * Returns the unpaid remainder of each credit entry that has a due date,
 * so "overdue" means real unpaid goods past their agreed date — not just
 * "has a balance".
 */
export function unpaidCredit(entries, customerId) {
  const rows = entriesFor(entries, customerId);
  const credits = rows
    .filter((e) => e.amount > 0)
    .map((e) => ({ entry: e, remaining: e.amount }));
  let pool = rows.filter((e) => e.amount < 0).reduce((s, e) => s - e.amount, 0);

  for (const credit of credits) {
    const applied = Math.min(pool, credit.remaining);
    credit.remaining -= applied;
    pool -= applied;
    if (pool <= 0) break;
  }
  return credits.filter((c) => c.remaining > 0);
}

/**
 * Overdue summary for a customer as of `today` (ISO date, yyyy-mm-dd).
 * { overdueAmount, oldestDueDate, daysOverdue } — amount 0 means not overdue.
 */
export function overdueOf(entries, customerId, today) {
  const unpaid = unpaidCredit(entries, customerId).filter(
    (c) => c.entry.dueDate && c.entry.dueDate < today
  );
  if (!unpaid.length) return { overdueAmount: 0, oldestDueDate: null, daysOverdue: 0 };
  const oldestDueDate = unpaid.map((c) => c.entry.dueDate).sort()[0];
  const daysOverdue = Math.round(
    (new Date(`${today}T00:00:00`) - new Date(`${oldestDueDate}T00:00:00`)) / 86400000
  );
  return {
    overdueAmount: unpaid.reduce((s, c) => s + c.remaining, 0),
    oldestDueDate,
    daysOverdue,
  };
}

/** Next due date with unpaid credit still ahead of us, or null. */
export function nextDueDate(entries, customerId, today) {
  const upcoming = unpaidCredit(entries, customerId)
    .map((c) => c.entry.dueDate)
    .filter((d) => d && d >= today)
    .sort();
  return upcoming[0] || null;
}

/** Dashboard totals across every customer. */
export function summarise(customers, entries, today) {
  let totalOutstanding = 0;
  let overdueAmount = 0;
  let overdueCount = 0;
  let owingCount = 0;
  let collectedThisMonth = 0;
  const monthPrefix = today.slice(0, 7);

  for (const customer of customers) {
    const balance = balanceOf(entries, customer.id);
    if (balance > 0) {
      totalOutstanding += balance;
      owingCount += 1;
    }
    const overdue = overdueOf(entries, customer.id, today);
    if (overdue.overdueAmount > 0) {
      overdueAmount += overdue.overdueAmount;
      overdueCount += 1;
    }
  }
  for (const entry of entries) {
    if (entry.type === "payment" && entry.createdAt.slice(0, 7) === monthPrefix) {
      collectedThisMonth += -entry.amount;
    }
  }
  return { totalOutstanding, overdueAmount, overdueCount, owingCount, collectedThisMonth };
}

/** ₦1,250,000 — whole naira, thousands separators, sign preserved. */
export function formatNaira(amount) {
  const sign = amount < 0 ? "-" : "";
  return `${sign}₦${Math.abs(Math.round(amount)).toLocaleString("en-NG")}`;
}

/** "12 Dec 2026" from an ISO timestamp or date. */
export function formatDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** "12 Dec 2026, 4:05 pm" from an ISO timestamp. */
export function formatDateTime(iso) {
  const d = new Date(iso);
  const time = d
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    .toLowerCase();
  return `${formatDate(iso)}, ${time}`;
}

/** Local yyyy-mm-dd for a Date (no UTC day-shift surprises). */
export function isoDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
