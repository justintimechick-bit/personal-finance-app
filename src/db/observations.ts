import { db } from './schema';
import type { Account, Liability, BalanceEntry, BalanceSource, NetWorthSnapshot } from '../types';

// Balance-first model: observed balances are the source of truth.
// Every balance change — manual edit or applied paycheck — flows through here so
// it (a) appends an immutable BalanceEntry and (b) refreshes the day's
// net-worth snapshot. Insights trends and savings stats derive from those two streams,
// so the app stays accurate no matter how money is recorded.

const todayISO = () => new Date().toISOString().slice(0, 10);

function snapshotTotals(accounts: Account[], liabilities: Liability[]) {
  const liquid = accounts.filter(a => ['checking', 'hysa', 'cash'].includes(a.type)).reduce((s, a) => s + a.balance, 0);
  const invested = accounts.filter(a => ['roth_ira', 'brokerage'].includes(a.type)).reduce((s, a) => s + a.balance, 0);
  const assets = accounts.reduce((s, a) => s + a.balance, 0);
  const activeLiabs = liabilities.filter(l => l.isActive);
  const debt = activeLiabs.reduce((s, l) => s + l.balance, 0);
  const cc = activeLiabs.filter(l => l.type === 'credit_card').reduce((s, l) => s + l.balance, 0);
  return { totalLiquid: liquid, totalInvested: invested, totalDebt: debt, totalCreditCard: cc, netWorth: assets - debt };
}

/**
 * Upsert the net-worth snapshot for `date` from current balances.
 * One snapshot per day: repeated edits refresh the same row, so Insights gets a
 * clean daily series. A 'paycheck' label survives later manual edits the same
 * day (the totals still refresh). Safe to call standalone or inside a caller's
 * transaction that includes accounts, liabilities, and netWorthSnapshots.
 */
export async function captureSnapshot(opts: { date?: string; source: BalanceSource; notes?: string }): Promise<void> {
  const date = opts.date ?? todayISO();
  const [accounts, liabilities] = await Promise.all([db.accounts.toArray(), db.liabilities.toArray()]);
  const totals = snapshotTotals(accounts, liabilities);
  const existing = await db.netWorthSnapshots.where('date').equals(date).first();
  if (existing) {
    const keepLabel = existing.source === 'paycheck' && opts.source !== 'paycheck';
    await db.netWorthSnapshots.update(existing.id, {
      ...totals,
      ...(keepLabel ? {} : { source: opts.source, notes: opts.notes }),
    });
  } else {
    await db.netWorthSnapshots.add({ date, ...totals, source: opts.source, notes: opts.notes } as NetWorthSnapshot);
  }
}

/** Record a manual account balance observation: update latest, append history, refresh today's snapshot. */
export async function observeAccountBalance(id: number, balance: number): Promise<void> {
  const date = todayISO();
  await db.transaction('rw', [db.accounts, db.liabilities, db.balanceHistory, db.netWorthSnapshots], async () => {
    await db.accounts.update(id, { balance, lastUpdated: date });
    await db.balanceHistory.add({ accountId: id, date, balance, source: 'manual' } as BalanceEntry);
    await captureSnapshot({ date, source: 'manual', notes: 'Manual balance update' });
  });
}

/** Record a manual liability balance observation: update latest, append history, refresh today's snapshot. */
export async function observeLiabilityBalance(id: number, balance: number): Promise<void> {
  const date = todayISO();
  await db.transaction('rw', [db.accounts, db.liabilities, db.balanceHistory, db.netWorthSnapshots], async () => {
    await db.liabilities.update(id, { balance });
    await db.balanceHistory.add({ liabilityId: id, date, balance, source: 'manual' } as BalanceEntry);
    await captureSnapshot({ date, source: 'manual', notes: 'Manual balance update' });
  });
}

/**
 * Seed one baseline observation per account/liability from current balances.
 * No-op if history already exists. Used after seeding and after importing
 * pre-v2 data (JSON backups / Drive files / XLSX) that lack balanceHistory.
 */
export async function backfillBalanceHistory(): Promise<void> {
  const count = await db.balanceHistory.count();
  if (count > 0) return;
  const today = todayISO();
  const [accounts, liabilities] = await Promise.all([db.accounts.toArray(), db.liabilities.toArray()]);
  const entries = [
    ...accounts.map(a => ({ accountId: a.id, date: a.lastUpdated || today, balance: a.balance, source: 'manual' as const })),
    ...liabilities.map(l => ({ liabilityId: l.id, date: today, balance: l.balance, source: 'manual' as const })),
  ];
  if (entries.length) await db.balanceHistory.bulkAdd(entries as BalanceEntry[]);
}
