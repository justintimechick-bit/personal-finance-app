import Dexie, { type Table } from 'dexie';
import type {
  Account, Liability, IncomeSource, FixedExpense, Tier,
  PaycheckEvent, NetWorthSnapshot, Settings, BalanceEntry,
} from '../types';

export class FinanceDB extends Dexie {
  accounts!: Table<Account, number>;
  liabilities!: Table<Liability, number>;
  incomeSources!: Table<IncomeSource, number>;
  fixedExpenses!: Table<FixedExpense, number>;
  tiers!: Table<Tier, number>;
  paycheckEvents!: Table<PaycheckEvent, number>;
  netWorthSnapshots!: Table<NetWorthSnapshot, number>;
  balanceHistory!: Table<BalanceEntry, number>;
  settings!: Table<Settings, number>;
  // Also stash the File System Access handle as an opaque record
  meta!: Table<{ key: string; value: any }, string>;

  constructor() {
    super('FinanceDB');
    this.version(1).stores({
      accounts: '++id, name, type',
      liabilities: '++id, name, type, isActive',
      incomeSources: '++id, name, isActive',
      fixedExpenses: '++id, name, isActive, paymentMethod',
      tiers: '++id, priority, name, isActive',
      paycheckEvents: '++id, date',
      netWorthSnapshots: '++id, date',
      settings: 'id',
      meta: 'key',
    });
    // v2: balances become the source of truth — every edit appends an
    // observation here instead of silently overwriting the latest value.
    this.version(2).stores({
      balanceHistory: '++id, accountId, liabilityId, date',
    }).upgrade(async tx => {
      // Backfill one baseline observation per existing account/liability so
      // delta-based stats (savings rate, trends) have a starting point.
      // An account's current balance is by definition its balance as of
      // lastUpdated; liabilities don't track that, so they baseline at today.
      const today = new Date().toISOString().slice(0, 10);
      const accounts = await tx.table('accounts').toArray();
      const liabilities = await tx.table('liabilities').toArray();
      const entries = [
        ...accounts.map(a => ({ accountId: a.id, date: a.lastUpdated || today, balance: a.balance, source: 'manual' })),
        ...liabilities.map(l => ({ liabilityId: l.id, date: today, balance: l.balance, source: 'manual' })),
      ];
      if (entries.length) await tx.table('balanceHistory').bulkAdd(entries);
    });
    // v3 added Plaid bank-linking tables; v4 removes them along with the
    // feature. Formerly linked accounts/liabilities become ordinary manual
    // rows, and the stored (encrypted) access tokens are dropped.
    this.version(3).stores({
      plaidItems: '++id, itemId',
      transactions: '++id, &plaidTransactionId, accountId, liabilityId, itemId, date',
    });
    this.version(4).stores({
      plaidItems: null,
      transactions: null,
    }).upgrade(async tx => {
      const strip = (row: any) => {
        delete row.source; delete row.plaidItemId; delete row.plaidAccountId; delete row.mask;
      };
      await tx.table('accounts').toCollection().modify(strip);
      await tx.table('liabilities').toCollection().modify(strip);
    });
  }
}

export const db = new FinanceDB();
