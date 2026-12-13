/**
 * Demo seed data — a working Port Harcourt distribution business, so a judge
 * sees real balances, an overdue account, and a settled customer in seconds.
 *
 * Dates are generated relative to today, so the demo never goes stale:
 * the overdue customer is always overdue, the due-soon one always due soon.
 * Phone numbers are clearly-demo numbers (0803 000 xxxx).
 */

import { isoDate } from "./ledger.js";

function daysAgo(days, hour = 10, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

function dueIn(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return isoDate(d);
}

export function seedState() {
  const customers = [
    { id: "c-mama-nkechi", name: "Mama Nkechi Stores", contact: "Nkechi O.", area: "Mile 3, Diobu", phone: "08030000001", since: "2024" },
    { id: "c-okafor", name: "Okafor Wholesale", contact: "Emeka Okafor", area: "Rumuokoro", phone: "08030000002", since: "2023" },
    { id: "c-blessing", name: "Blessing Provision Store", contact: "Blessing A.", area: "Choba", phone: "08030000003", since: "2025" },
    { id: "c-tamuno", name: "Tamuno Mini Mart", contact: "Tamuno D.", area: "Woji", phone: "08030000004", since: "2024" },
    { id: "c-grace", name: "Grace & Sons Supermarket", contact: "Grace E.", area: "Rumuola", phone: "08030000005", since: "2022" },
    { id: "c-ibiye", name: "Ibiye Foodstuffs", contact: "Ibiye F.", area: "Eleme", phone: "08030000006", since: "2025" },
    { id: "c-chidi", name: "Chidi Electronics & Provisions", contact: "Chidi N.", area: "Trans Amadi", phone: "08030000007", since: "2023" },
    { id: "c-ama", name: "Ama's Corner Shop", contact: "Ama P.", area: "Rumuodara", phone: "08030000008", since: "2025" },
  ];

  let n = 0;
  const entry = (customerId, type, amount, days, note, extra = {}) => ({
    id: `seed-${++n}`,
    customerId,
    type,
    amount,
    note,
    method: extra.method || null,
    dueDate: extra.dueDate || null,
    createdAt: daysAgo(days, extra.hour ?? 10, extra.minute ?? 15),
    source: "seed",
  });

  const entries = [
    // The demo story: ₦450,000 of goods, ₦200,000 paid, ₦250,000 still owing.
    entry("c-mama-nkechi", "credit", 450000, 9, "50 cartons noodles, 20 bags rice (50kg), cooking oil", { dueDate: dueIn(5) }),
    entry("c-mama-nkechi", "payment", -200000, 2, "Part payment — balance promised next week", { method: "transfer", hour: 16, minute: 5 }),

    // Overdue: big supply, small part-payment, due date already passed.
    entry("c-okafor", "credit", 780000, 26, "Beverages + packaged foods, full truck load", { dueDate: dueIn(-9) }),
    entry("c-okafor", "payment", -300000, 12, "Part payment at warehouse", { method: "cash" }),
    entry("c-okafor", "credit", 150000, 6, "Top-up: malt drinks, biscuits", { dueDate: dueIn(8) }),

    // Healthy: recent credit, not yet due.
    entry("c-blessing", "credit", 185000, 4, "Rice, beans, garri, tomato paste", { dueDate: dueIn(10) }),
    entry("c-blessing", "payment", -60000, 1, "POS payment in shop", { method: "pos", hour: 13, minute: 40 }),

    // Overdue, smaller shop.
    entry("c-tamuno", "credit", 96000, 19, "Soft drinks + bottled water", { dueDate: dueIn(-4) }),

    // Long-standing customer, mostly settled, small balance due soon.
    entry("c-grace", "credit", 1200000, 30, "Monthly supermarket supply", { dueDate: dueIn(-2) }),
    entry("c-grace", "payment", -1000000, 8, "Bank transfer — main invoice", { method: "transfer" }),
    entry("c-grace", "adjustment", -15000, 8, "Damaged cartons returned (15 × ₦1,000)", { hour: 11, minute: 30 }),

    // Settled in full — shows the "cleared" state.
    entry("c-ibiye", "credit", 142500, 14, "Frozen foods + dry goods", { dueDate: dueIn(-1) }),
    entry("c-ibiye", "payment", -142500, 3, "Paid in full, thank you", { method: "transfer", hour: 9, minute: 20 }),

    // Due today-ish, part paid.
    entry("c-chidi", "credit", 320000, 11, "Provisions + phone accessories", { dueDate: dueIn(1) }),
    entry("c-chidi", "payment", -120000, 5, "Cash part payment", { method: "cash" }),

    // New customer, first small credit.
    entry("c-ama", "credit", 45000, 2, "First order: snacks + drinks", { dueDate: dueIn(12) }),
  ];

  return {
    business: { name: "Chukwuma Distributors", location: "Port Harcourt" },
    customers,
    entries,
  };
}
