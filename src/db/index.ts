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
type ExportedData = Omit<Awaited<ReturnType<typeof exportAllData>>, 'balanceHistory'> & {
  balanceHistory?: BalanceEntry[];
};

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
      await db.accounts.bulkAdd(data.accounts);
      await db.liabilities.bulkAdd(data.liabilities);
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
