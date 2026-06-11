import type { Account, Liability, PaycheckEvent, FixedExpense, Cadence, BalanceEntry, IncomeSource } from '../types';
import { convertCadence, startOfYear, toAnnual } from './dates';

export function totalLiquid(accounts: Account[]): number {
  return accounts
    .filter(a => a.type === 'checking' || a.type === 'hysa' || a.type === 'cash')
    .reduce((s, a) => s + a.balance, 0);
}

export function totalInvested(accounts: Account[]): number {
  return accounts
    .filter(a => a.type === 'roth_ira' || a.type === 'brokerage')
    .reduce((s, a) => s + a.balance, 0);
}

export function totalOther(accounts: Account[]): number {
  return accounts
    .filter(a => a.type === 'other')
    .reduce((s, a) => s + a.balance, 0);
}

export function totalAssets(accounts: Account[]): number {
  return accounts.reduce((s, a) => s + a.balance, 0);
}

export function totalDebt(liabilities: Liability[]): number {
  return liabilities
    .filter(l => l.isActive)
    .reduce((s, l) => s + l.balance, 0);
}

export function netWorth(accounts: Account[], liabilities: Liability[]): number {
  return totalAssets(accounts) - totalDebt(liabilities);
}

export function monthlyExpenseTotal(expenses: FixedExpense[]): number {
  return expenses
    .filter(e => e.isActive)
    .reduce((s, e) => s + convertCadence(e.amount, e.cadence, 'monthly'), 0);
}

export function bankExpensesPerPeriod(expenses: FixedExpense[], payCadence: Cadence): number {
  return expenses
    .filter(e => e.isActive && e.paymentMethod === 'Bank Transfer')
    .reduce((s, e) => s + convertCadence(e.amount, e.cadence, payCadence), 0);
}

/**
 * Baseline balance for one entity at the start of the year: the latest
 * observation dated before Jan 1, else the earliest observation this year.
 * Returns null when the entity has no observations at all.
 */
function baselineBalance(entries: BalanceEntry[], yearStartMs: number): number | null {
  let prior: BalanceEntry | null = null;
  let firstThisYear: BalanceEntry | null = null;
  for (const e of entries) {
    const t = new Date(e.date).getTime();
    if (t < yearStartMs) {
      if (!prior || e.date >= prior.date) prior = e;
    } else if (!firstThisYear || e.date < firstThisYear.date) {
      firstThisYear = e;
    }
  }
  return (prior ?? firstThisYear)?.balance ?? null;
}

/**
 * Observed YTD savings, derived from balance deltas rather than paycheck
 * allocations: growth across every non-checking account plus paydown of every
 * liability since the year's baseline. Checking is excluded — it churns with
 * spending. Note: account growth includes market movement.
 */
export function ytdSavingsObserved(
  history: BalanceEntry[], accounts: Account[], liabilities: Liability[], now = new Date(),
): number {
  const yearStartMs = startOfYear(now).getTime();
  let saved = 0;
  for (const a of accounts) {
    if (a.type === 'checking') continue;
    const base = baselineBalance(history.filter(e => e.accountId === a.id), yearStartMs);
    if (base != null) saved += a.balance - base;
  }
  for (const l of liabilities) {
    const base = baselineBalance(history.filter(e => e.liabilityId === l.id), yearStartMs);
    if (base != null) saved += base - l.balance;
  }
  return saved;
}

/**
 * Estimated YTD net income: regular income sources prorated over the elapsed
 * year, plus logged paycheck events from sources that can't be estimated
 * (irregular cadence or not configured as a source).
 */
export function estimatedIncomeYTD(
  sources: IncomeSource[], history: PaycheckEvent[], now = new Date(),
): number {
  const yearStart = startOfYear(now);
  const elapsedYears = (now.getTime() - yearStart.getTime()) / (365 * 86400000);
  let income = 0;
  const estimatedNames = new Set<string>();
  for (const s of sources) {
    if (!s.isActive || s.cadence === 'irregular') continue;
    estimatedNames.add(s.name);
    income += toAnnual(s.amount, s.cadence) * elapsedYears;
  }
  income += history
    .filter(p => new Date(p.date).getTime() >= yearStart.getTime() && !estimatedNames.has(p.source))
    .reduce((s, p) => s + p.netAmount, 0);
  return income;
}

/** Observed savings ÷ estimated income, both YTD. */
export function savingsRateObserved(
  history: BalanceEntry[], accounts: Account[], liabilities: Liability[],
  sources: IncomeSource[], paychecks: PaycheckEvent[], now = new Date(),
): number {
  const income = estimatedIncomeYTD(sources, paychecks, now);
  if (income <= 0) return 0;
  return ytdSavingsObserved(history, accounts, liabilities, now) / income;
}

/**
 * Project when the current outstanding CC statement can be paid off,
 * given current checking and upcoming paychecks.
 */
export function ccRunway(
  ccBalance: number,
  ccDueDate: string | undefined,
  checkingBalance: number,
  payAmount: number,
  payCadence: Cadence,
  bankExpensesPerPeriod: number,
  now = new Date(),
): { daysUntilDue: number; shortfall: number; paychecksUntilDue: number; onTrack: boolean } {
  if (!ccDueDate) {
    return { daysUntilDue: Infinity, shortfall: 0, paychecksUntilDue: 0, onTrack: true };
  }
  const due = new Date(ccDueDate);
  const daysUntilDue = Math.ceil((due.getTime() - now.getTime()) / 86400000);
  const daysPerPeriod = payCadence === 'biweekly' ? 14 : payCadence === 'weekly' ? 7 : 15;
  const paychecksUntilDue = Math.max(0, Math.floor(daysUntilDue / daysPerPeriod));
  const projectedChecking = checkingBalance + paychecksUntilDue * (payAmount - bankExpensesPerPeriod);
  const shortfall = Math.max(0, ccBalance - projectedChecking);
  return {
    daysUntilDue,
    shortfall,
    paychecksUntilDue,
    onTrack: shortfall === 0,
  };
}
