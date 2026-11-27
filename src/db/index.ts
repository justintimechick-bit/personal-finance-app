export { db, FinanceDB } from './schema';
export { seedDatabase, resetDatabase, wipeDatabase, isFirstLaunch } from './seed';
export { captureSnapshot, observeAccountBalance, observeLiabilityBalance, backfillBalanceHistory } from './observations';

import { db } from './schema';
import { backfillBalanceHistory } from './observations';
import type { BalanceEntry } from '../types';

// Export everything as a single JSON object (for file sync + backup)
export async function exportAllData() {
  const [
    accounts, liabilities, incomeSources, fixedExpenses,
    tiers, paycheckEvents, netWorthSnapshots, balanceHistory, settings,
  ] = await Promise.all([
    db.accounts.toArray(),
    db.liabilities.toArray(),
    db.incomeSources.toArray(),
    db.fixedExpenses.toArray(),
    db.tiers.toArray(),
    db.paycheckEvents.toArray(),
    db.netWorthSnapshots.toArray(),
    db.balanceHistory.toArray(),
    db.settings.toArray(),
  ]);
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    accounts, liabilities, incomeSources, fixedExpenses,
    tiers, paycheckEvents, netWorthSnapshots, balanceHistory, settings,
  };
}

// Restore everything from a JSON object (replaces all DB content).
// Accepts v1 exports too — they lack balanceHistory, so we backfill baselines.
// Exports from the removed Plaid feature may carry plaidItems / transactions
// (ignored) and Plaid fields on accounts/liabilities (stripped below).
type ExportedData = Omit<Awaited<ReturnType<typeof exportAllData>>, 'balanceHistory'> & {
  balanceHistory?: BalanceEntry[];
};

const PLAID_FIELDS = ['source', 'plaidItemId', 'plaidAccountId', 'mask'];
function withoutPlaidFields<T extends object>(rows: T[]): T[] {
  return rows.map(r => {
    const copy: any = { ...r };
    for (const f of PLAID_FIELDS) delete copy[f];
    return copy;
  });
}

export async function importAllData(data: ExportedData) {
  await db.transaction(
    'rw',
    [db.accounts, db.liabilities, db.incomeSources, db.fixedExpenses,
     db.tiers, db.paycheckEvents, db.netWorthSnapshots, db.balanceHistory, db.settings],
    async () => {
      await Promise.all([
        db.accounts.clear(), db.liabilities.clear(), db.incomeSources.clear(),
        db.fixedExpenses.clear(), db.tiers.clear(), db.paycheckEvents.clear(),
        db.netWorthSnapshots.clear(), db.balanceHistory.clear(), db.settings.clear(),
      ]);
      await db.accounts.bulkAdd(withoutPlaidFields(data.accounts));
      await db.liabilities.bulkAdd(withoutPlaidFields(data.liabilities));
      await db.incomeSources.bulkAdd(data.incomeSources);
      await db.fixedExpenses.bulkAdd(data.fixedExpenses);
      await db.tiers.bulkAdd(data.tiers);
      await db.paycheckEvents.bulkAdd(data.paycheckEvents);
      await db.netWorthSnapshots.bulkAdd(data.netWorthSnapshots);
      await db.settings.bulkAdd(data.settings);
      if (data.balanceHistory?.length) {
        await db.balanceHistory.bulkAdd(data.balanceHistory);
      } else {
        await backfillBalanceHistory();
      }
    },
  );
}

// ─── Local data ownership ─────────────────────────────────────
// IndexedDB is per-browser, not per-Google-account, so the local cache must
// record whose data it holds. Every sign-in claims the cache for that email
// and wipes it first if it belonged to someone else (or to no one we can
// prove — pre-ownership caches). Lives in `meta`, which is never exported to
// Drive, so the owner stamp can't travel between accounts.

const OWNER_KEY = 'ownerEmail';

const normalizeEmail = (email: string) => email.trim().toLowerCase();

export async function getLocalOwner(): Promise<string | null> {
  const row = await db.meta.get(OWNER_KEY);
  return typeof row?.value === 'string' ? row.value : null;
}

/** Wipes every user-data table plus the owner stamp. */
export async function clearLocalData(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map(t => t.clear()));
  });
}

/**
 * Makes the local cache safe to show to `email`: if it's owned by anyone
 * else (or unowned), it is wiped before being stamped with the new owner.
 * Returns true when a wipe happened.
 */
export async function claimLocalDataFor(email: string): Promise<boolean> {
  const owner = normalizeEmail(email);
  const current = await getLocalOwner();
  if (current === owner) return false;
  await clearLocalData();
  await db.meta.put({ key: OWNER_KEY, value: owner });
  return true;
}
