import assert from "node:assert/strict";
import { test } from "node:test";

import {
  balanceOf,
  formatNaira,
  isoDate,
  ledgerWithRunningBalance,
  makeEntry,
  nextDueDate,
  overdueOf,
  summarise,
} from "../js/ledger.js";
import { seedState } from "../js/seed.js";

const TODAY = "2026-12-13";
const entry = (over) => ({
  id: Math.random().toString(36).slice(2),
  customerId: "c1",
  type: "credit",
  amount: 0,
  note: "",
  method: null,
  dueDate: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  source: "web",
  ...over,
});

test("balance is always the sum of entries (demo story: 450k - 200k = 250k)", () => {
  const entries = [
    entry({ type: "credit", amount: 450000, dueDate: "2026-12-20" }),
    entry({ type: "payment", amount: -200000, method: "transfer", createdAt: "2026-12-11T16:05:00.000Z" }),
  ];
  assert.equal(balanceOf(entries, "c1"), 250000);
  assert.equal(balanceOf(entries, "nobody"), 0);
});

test("makeEntry signs amounts by type and rejects zero", () => {
  assert.equal(makeEntry({ id: "a", customerId: "c1", type: "credit", amount: 5000 }).amount, 5000);
  assert.equal(makeEntry({ id: "b", customerId: "c1", type: "payment", amount: 5000 }).amount, -5000);
  assert.equal(
    makeEntry({ id: "c", customerId: "c1", type: "adjustment", amount: 5000, direction: "decrease" }).amount,
    -5000
  );
  assert.equal(
    makeEntry({ id: "d", customerId: "c1", type: "adjustment", amount: 5000, direction: "increase" }).amount,
    5000
  );
  assert.throws(() => makeEntry({ id: "e", customerId: "c1", type: "credit", amount: 0 }));
});

test("record-payment flow: appending a payment updates the derived balance", () => {
  const entries = [entry({ type: "credit", amount: 250000, dueDate: "2026-12-20" })];
  assert.equal(balanceOf(entries, "c1"), 250000);
  entries.push(
    makeEntry({ id: "p1", customerId: "c1", type: "payment", amount: 100000, method: "cash" })
  );
  assert.equal(balanceOf(entries, "c1"), 150000);
  entries.push(
    makeEntry({ id: "p2", customerId: "c1", type: "payment", amount: 150000, method: "transfer" })
  );
  assert.equal(balanceOf(entries, "c1"), 0);
});

test("running balance follows ledger order", () => {
  const rows = ledgerWithRunningBalance(
    [
      entry({ amount: -200000, type: "payment", createdAt: "2026-12-11T10:00:00.000Z" }),
      entry({ amount: 450000, createdAt: "2026-12-04T10:00:00.000Z" }),
    ],
    "c1"
  );
  assert.deepEqual(rows.map((r) => r.runningBalance), [450000, 250000]);
});

test("overdue uses FIFO allocation: paying the old credit clears its overdue", () => {
  const entries = [
    entry({ amount: 780000, dueDate: "2026-12-04", createdAt: "2026-11-17T10:00:00.000Z" }),
    entry({ amount: -300000, type: "payment", createdAt: "2026-12-01T10:00:00.000Z" }),
    entry({ amount: 150000, dueDate: "2026-12-21", createdAt: "2026-12-07T10:00:00.000Z" }),
  ];
  const overdue = overdueOf(entries, "c1", TODAY);
  assert.equal(overdue.overdueAmount, 480000); // 780k - 300k paid; new 150k not yet due
  assert.equal(overdue.daysOverdue, 9);
  assert.equal(nextDueDate(entries, "c1", TODAY), "2026-12-21");

  entries.push(entry({ amount: -480000, type: "payment", createdAt: "2026-12-13T09:00:00.000Z" }));
  assert.equal(overdueOf(entries, "c1", TODAY).overdueAmount, 0);
  assert.equal(balanceOf(entries, "c1"), 150000);
});

test("settled and in-credit customers are never overdue", () => {
  const entries = [
    entry({ amount: 100000, dueDate: "2026-12-01" }),
    entry({ amount: -120000, type: "payment", createdAt: "2026-12-10T10:00:00.000Z" }),
  ];
  assert.equal(balanceOf(entries, "c1"), -20000);
  assert.equal(overdueOf(entries, "c1", TODAY).overdueAmount, 0);
});

test("seed data tells the demo story and stays fresh relative to today", () => {
  const { customers, entries } = seedState();
  const today = isoDate();
  assert.equal(customers.length, 8);
  assert.equal(balanceOf(entries, "c-mama-nkechi"), 250000);
  assert.equal(balanceOf(entries, "c-ibiye"), 0); // settled example
  assert.ok(overdueOf(entries, "c-okafor", today).overdueAmount > 0); // overdue example
  assert.ok(overdueOf(entries, "c-tamuno", today).overdueAmount > 0);

  const s = summarise(customers, entries, today);
  assert.equal(s.totalOutstanding, 250000 + 630000 + 125000 + 96000 + 185000 + 0 + 200000 + 45000);
  assert.equal(s.owingCount, 7);
  assert.ok(s.overdueCount >= 2);
  assert.ok(s.collectedThisMonth > 0);
});

test("formatNaira renders whole naira with separators", () => {
  assert.equal(formatNaira(1250000), "₦1,250,000");
  assert.equal(formatNaira(0), "₦0");
  assert.equal(formatNaira(-45000), "-₦45,000");
});
