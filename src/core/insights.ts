// Pure derivations behind the Insights screen. Everything here reads the same
// tables the rest of the app writes — no extra state — so the screen stays
// accurate however money was recorded (manual edit or Payday).
//
// Two data streams feed the trend views:
//   • netWorthSnapshots — the totals the app recorded each day balances moved
//     (liquid, invested, debt, credit cards, net worth). These are the source
//     of truth for every total and every "change over this period" figure.
//   • balanceHistory — one row per observed account/liability balance. Used
//     only to show what a total is MADE OF (the bands and lists in each
//     category panel). In normal use the two agree to the cent; where they
//     don't (history recorded before per-account tracking, a retyped or
//     deleted account) the panel shows the difference as "not itemized".

import type {
  Account, AccountType, BalanceEntry, Cadence, FixedExpense, IncomeSource, Liability, LiabilityType,
  NetWorthSnapshot, PaycheckEvent, Settings,
} from '../types';
import { convertCadence, toAnnual } from './dates';

export const DAY_MS = 86_400_000;
const AVG_MONTH_DAYS = 30.44;

/** Local calendar date as YYYY-MM-DD (matches how observations are stamped). */
export function todayISO(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** UTC midnight for an ISO date, so day math never drifts across DST. */
export function isoToMs(iso: string): number {
  return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
}

export function msToISO(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((isoToMs(b) - isoToMs(a)) / DAY_MS);
}

export function shortDate(iso: string, withYear = false): string {
  return new Date(isoToMs(iso)).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC',
  });
}

/** "Mar 2026" (or "Mar" without the year) for a YYYY-MM or YYYY-MM-DD string. */
export function monthLabel(iso: string, withYear = true): string {
  return new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, 1)).toLocaleDateString('en-US', {
    month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC',
  });
}

/** Same day `months` later (or earlier), clamped to the target month's length. */
export function addMonthsISO(iso: string, months: number): string {
  const first = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1 + months, 1));
  const y = first.getUTCFullYear(), m = first.getUTCMonth();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return msToISO(Date.UTC(y, m, Math.min(+iso.slice(8, 10), lastDay)));
}

/**
 * APR is stored as a fraction (0.22), but the Accounts input labels it "%",
 * so a typed 22 lands as 22. Read both: anything above 1 is a percentage.
 */
export function aprFraction(apr: number): number {
  return apr > 1 ? apr / 100 : apr;
}

const cents = (n: number) => Math.round(n * 100) / 100;

// ─── Allocation ───────────────────────────────────────────────

export const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  checking: 'Checking', hysa: 'HYSA', cash: 'Cash', roth_ira: 'Roth IRA', brokerage: 'Brokerage', other: 'Other',
};

export const LIABILITY_TYPE_LABEL: Record<LiabilityType, string> = {
  credit_card: 'Credit card', student_loan: 'Student loan', auto_loan: 'Auto loan', personal_loan: 'Personal loan', other: 'Other debt',
};

export const LIQUID_TYPES: AccountType[] = ['checking', 'hysa', 'cash'];
export const INVESTED_TYPES: AccountType[] = ['roth_ira', 'brokerage'];

/** Balance per account type, in a fixed order so each type keeps its color. */
export function allocationByType(accounts: Account[]): { type: AccountType; label: string; value: number }[] {
  return (Object.keys(ACCOUNT_TYPE_LABEL) as AccountType[]).map(type => ({
    type,
    label: ACCOUNT_TYPE_LABEL[type],
    value: accounts.filter(a => a.type === type).reduce((s, a) => s + a.balance, 0),
  }));
}

// ─── Recorded totals over time ────────────────────────────────

export type MetricKey = 'netWorth' | 'liquid' | 'invested' | 'debt' | 'credit';
export const METRIC_KEYS: MetricKey[] = ['netWorth', 'liquid', 'invested', 'debt', 'credit'];

export interface NetWorthPoint {
  date: string;
  t: number;
  netWorth: number;
  assets: number;
  debt: number;
  liquid: number;
  invested: number;
  /** Accounts typed Other: in net worth, but neither Liquid nor Invested. */
  other: number;
  /** Credit-card part of debt. Null on snapshots recorded before it was tracked. */
  credit: number | null;
  note?: string;
}

/** One point per snapshot date (the last write wins if a date repeats). */
export function netWorthPoints(snapshots: NetWorthSnapshot[]): NetWorthPoint[] {
  const byDate = new Map<string, NetWorthSnapshot>();
  for (const s of [...snapshots].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) byDate.set(s.date.slice(0, 10), s);
  return [...byDate.entries()].map(([date, s]) => {
    const assets = cents(s.netWorth + s.totalDebt);
    return {
      date, t: isoToMs(date),
      netWorth: s.netWorth, assets, debt: s.totalDebt,
      liquid: s.totalLiquid, invested: s.totalInvested, other: cents(assets - s.totalLiquid - s.totalInvested),
      credit: s.totalCreditCard ?? null, note: s.notes,
    };
  });
}

/** Today's totals from the live balances — the same figures the Dashboard shows. */
export function livePoint(accounts: Account[], liabilities: Liability[], today: string): NetWorthPoint {
  const sumOf = (types: AccountType[]) => accounts.filter(a => types.includes(a.type)).reduce((s, a) => s + a.balance, 0);
  const assets = cents(accounts.reduce((s, a) => s + a.balance, 0));
  const liquid = cents(sumOf(LIQUID_TYPES)), invested = cents(sumOf(INVESTED_TYPES));
  const active = liabilities.filter(l => l.isActive);
  const debt = cents(active.reduce((s, l) => s + l.balance, 0));
  const credit = cents(active.filter(l => l.type === 'credit_card').reduce((s, l) => s + l.balance, 0));
  return {
    date: today, t: isoToMs(today), netWorth: cents(assets - debt), assets, debt,
    liquid, invested, other: cents(assets - liquid - invested), credit,
  };
}

// ─── Time ranges ──────────────────────────────────────────────

export type RangeKey = '3M' | '6M' | 'YTD' | '1Y' | 'All';
export const RANGE_KEYS: RangeKey[] = ['3M', '6M', 'YTD', '1Y', 'All'];
export const RANGE_NAME: Record<RangeKey, string> = {
  '3M': 'Last 3 months', '6M': 'Last 6 months', YTD: 'Year to date', '1Y': 'Last 12 months', All: 'All history',
};

/** First day a range asks for, or null for all history. */
export function rangeStart(key: RangeKey, today: string): string | null {
  if (key === 'All') return null;
  if (key === 'YTD') return `${today.slice(0, 4)}-01-01`;
  return addMonthsISO(today, key === '3M' ? -3 : key === '6M' ? -6 : -12);
}

export type RowKind = 'start' | 'snapshot' | 'today';
export interface TrendRow extends NetWorthPoint { kind: RowKind }

export interface TrendWindow {
  /** Ascending. First row = value at the range start; last row = today (live balances). */
  rows: TrendRow[];
  /** Effective start date (the requested start, or the first snapshot if history is shorter). */
  start: string;
  today: string;
  /** Last day a snapshot was recorded in or before the window — later days are assumed flat. */
  lastSnapshot: string | null;
  /** True when the range reaches back further than the recorded history. */
  clipped: boolean;
}

/**
 * The recorded series cut to a range. Balances hold flat between snapshots,
 * so the value at the range start is carried from the last snapshot before
 * it, and the window always ends on today's live balances.
 */
export function trendWindow(points: NetWorthPoint[], live: NetWorthPoint, today: string, key: RangeKey): TrendWindow {
  const req = rangeStart(key, today);
  const past = points.filter(p => p.date <= today);
  const prior = req ? [...past].reverse().find(p => p.date < req) : undefined;
  const inRange = past.filter(p => !req || p.date >= req);
  const rows: TrendRow[] = [];
  // Carry a value onto the start date only when no snapshot landed on it — one row per date
  // keeps the headline change and the per-account breakdown measuring from the same point.
  if (prior && req && inRange[0]?.date !== req) rows.push({ ...prior, date: req, t: isoToMs(req), kind: 'start', note: undefined });
  for (const p of inRange) rows.push({ ...p, kind: 'snapshot' });
  const lastSnapshot = inRange.length ? inRange[inRange.length - 1].date : prior?.date ?? null;
  const tail = rows[rows.length - 1];
  if (tail && tail.date === today) rows[rows.length - 1] = { ...live, kind: 'today', note: tail.note };
  else rows.push({ ...live, kind: 'today' });
  return {
    rows, start: rows[0].date, today, lastSnapshot,
    clipped: !!req && (!past.length || past[0].date > req),
  };
}

export interface Change { from: number; to: number; delta: number; pct: number | null; fromDate: string }

/** First → last value of a metric across the window (nulls skipped). */
export function metricChange(rows: NetWorthPoint[], key: MetricKey): Change | null {
  const vals = rows.filter(r => r[key] != null);
  if (!vals.length) return null;
  const from = vals[0][key] as number, to = vals[vals.length - 1][key] as number;
  return { from, to, delta: cents(to - from), pct: from > 0 ? (to - from) / from : null, fromDate: vals[0].date };
}

/** Evenly spaced samples (stepped, so the first and last match the window ends). */
export function sampleSeries(rows: NetWorthPoint[], key: MetricKey, n = 24): number[] {
  const vals = rows.filter(r => r[key] != null);
  if (vals.length < 2) return vals.map(v => v[key] as number);
  const t0 = vals[0].t, t1 = vals[vals.length - 1].t;
  if (t1 === t0) return [vals[0][key] as number, vals[vals.length - 1][key] as number];
  const out: number[] = [];
  for (let i = 0, j = 0; i < n; i++) {
    const t = t0 + ((t1 - t0) * i) / (n - 1);
    while (j + 1 < vals.length && vals[j + 1].t <= t) j++;
    out.push(vals[j][key] as number);
  }
  return out;
}

export interface Extreme { value: number; date: string }

/** Highest and lowest recorded value in the window, dated when it was first reached. */
export function extremes(rows: NetWorthPoint[], key: MetricKey): { high: Extreme; low: Extreme } | null {
  const vals = rows.filter(r => r[key] != null);
  if (!vals.length) return null;
  let high = vals[0], low = vals[0];
  for (const r of vals) {
    if ((r[key] as number) > (high[key] as number)) high = r;
    if ((r[key] as number) < (low[key] as number)) low = r;
  }
  return { high: { value: high[key] as number, date: high.date }, low: { value: low[key] as number, date: low.date } };
}

/**
 * Time-weighted average over the trailing `days` at each row of a stepped
 * series (each value holds until the next row). Smooths a sawtooth, like card
 * balances, into the level it actually sits at. Early rows use what's available.
 */
export function trailingMean(rows: { t: number }[], value: (i: number) => number | null, days = 30): (number | null)[] {
  const W = days * DAY_MS;
  return rows.map((row, i) => {
    const b = row.t, a = Math.max(rows[0].t, b - W);
    let acc = 0, span = 0;
    for (let j = i - 1; j >= 0 && rows[j + 1].t > a; j--) {
      const v = value(j);
      const lo = Math.max(rows[j].t, a), hi = Math.min(rows[j + 1].t, b);
      if (v != null && hi > lo) { acc += v * (hi - lo); span += hi - lo; }
    }
    return span > 0 ? acc / span : value(i);
  });
}

/** Average over time — each value weighted by how long it held. */
export function timeWeightedMean(rows: NetWorthPoint[], key: MetricKey): number | null {
  const vals = rows.filter(r => r[key] != null);
  if (!vals.length) return null;
  const span = vals[vals.length - 1].t - vals[0].t;
  if (span <= 0) return vals[vals.length - 1][key] as number;
  let acc = 0;
  for (let i = 0; i < vals.length - 1; i++) acc += (vals[i][key] as number) * (vals[i + 1].t - vals[i].t);
  return acc / span;
}

/** The latest date net worth went from below zero to zero or above, if any. */
export function zeroCrossing(rows: NetWorthPoint[]): string | null {
  for (let i = rows.length - 1; i > 0; i--) {
    if (rows[i - 1].netWorth < 0 && rows[i].netWorth >= 0) return rows[i].date;
  }
  return null;
}

// ─── What moved net worth ─────────────────────────────────────

export interface MoveStep {
  key: string;
  label: string;
  /** Plain-language reading of the step ("paid down", "grew"). */
  note: string;
  kind: 'total' | 'step';
  from: number;   // running net worth before this step (0 for totals)
  to: number;     // running net worth after it
  delta: number;  // effect on net worth (debt paydown is positive)
}

/**
 * Splits the window's net-worth change into what caused it: each asset group
 * adds its change, each debt group subtracts its change. Steps sum exactly to
 * the end value.
 */
export function netWorthMoves(rows: NetWorthPoint[]): MoveStep[] {
  if (!rows.length) return [];
  const a = rows[0], b = rows[rows.length - 1];
  const asset = (key: string, label: string, d: number, up: string, down: string) => ({ key, label, d, note: d > 0 ? up : d < 0 ? down : 'no change' });
  const parts = [
    asset('liquid', 'Liquid', b.liquid - a.liquid, 'grew', 'shrank'),
    asset('invested', 'Invested', b.invested - a.invested, 'grew', 'shrank'),
    ...(a.other !== 0 || b.other !== 0 ? [asset('other', 'Other accounts', b.other - a.other, 'grew', 'shrank')] : []),
  ];
  if (a.credit != null && b.credit != null) {
    const loansA = cents(a.debt - a.credit), loansB = cents(b.debt - b.credit);
    const loansD = cents(loansB - loansA), cardD = cents(b.credit - a.credit);
    if (loansA !== 0 || loansB !== 0) parts.push({ key: 'loans', label: 'Loans', d: -loansD, note: loansD < 0 ? 'paid down' : loansD > 0 ? 'grew' : 'no change' });
    if (a.credit !== 0 || b.credit !== 0) parts.push({ key: 'credit', label: 'Credit cards', d: -cardD, note: cardD < 0 ? 'balances fell' : cardD > 0 ? 'balances rose' : 'no change' });
  } else {
    const debtD = b.debt - a.debt;
    parts.push({ key: 'debt', label: 'Debt', d: -debtD, note: debtD < 0 ? 'paid down' : debtD > 0 ? 'grew' : 'no change' });
  }
  const steps: MoveStep[] = [{ key: 'start', label: 'Start', note: shortDate(a.date, true), kind: 'total', from: 0, to: a.netWorth, delta: a.netWorth }];
  let run = a.netWorth;
  for (const p of parts) {
    const d = cents(p.d);
    steps.push({ key: p.key, label: p.label, note: p.note, kind: 'step', from: run, to: cents(run + d), delta: d });
    run = cents(run + d);
  }
  steps.push({ key: 'end', label: 'Now', note: shortDate(b.date, true), kind: 'total', from: 0, to: b.netWorth, delta: b.netWorth });
  return steps;
}

// ─── What each category is made of ────────────────────────────

export type CategoryKey = 'liquid' | 'invested' | 'debt' | 'credit';

type Entry = { date: string; balance: number };

export interface Holding {
  /** Stable chart key: a12 (account), l3 (liability), cards, more. */
  key: string;
  name: string;
  /** Type or status, e.g. "HYSA", "Student loan", "Paid off", "2 cards". */
  detail: string;
  /** Live balance today (summed for groups). */
  current: number;
  /** Observed balances, one sorted list per member account/liability. */
  members: Entry[][];
  /** Highest balance ever observed (used to decide what folds into "more"). */
  peak: number;
  /** Earliest observation across members. */
  firstDate: string | null;
}

const LIQUID_RANK: Partial<Record<AccountType, number>> = { hysa: 0, cash: 1, checking: 2 };
const INVESTED_RANK: Partial<Record<AccountType, number>> = { roth_ira: 0, brokerage: 1 };
const LIABILITY_RANK: Record<LiabilityType, number> = { student_loan: 0, auto_loan: 1, personal_loan: 2, other: 3, credit_card: 4 };

function entriesBy(history: BalanceEntry[], pick: (h: BalanceEntry) => number | undefined): Map<number, Entry[]> {
  const m = new Map<number, Entry[]>();
  for (const h of [...history].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
    const id = pick(h);
    if (id == null) continue;
    const list = m.get(id);
    const entry = { date: h.date.slice(0, 10), balance: h.balance };
    if (list) list.push(entry); else m.set(id, [entry]);
  }
  return m;
}

function holdingOf(key: string, name: string, detail: string, current: number, members: Entry[][]): Holding {
  const all = members.flat();
  return {
    key, name, detail, current, members,
    peak: Math.max(current, ...all.map(e => e.balance)),
    firstDate: all.length ? all.map(e => e.date).sort()[0] : null,
  };
}

/** A liability counts toward debt while active; a paid-off one keeps its history. */
function countedLiability(l: Liability, observed: boolean): boolean {
  return l.isActive || (l.balance === 0 && observed);
}

/**
 * The accounts or liabilities that make up a category, bottom of the stack
 * first: steady balances low, volatile ones (checking, cards) on top so they
 * don't make everything above them wobble. Order never depends on the range,
 * so each holding keeps its color as you switch ranges.
 */
export function categoryHoldings(cat: CategoryKey, accounts: Account[], liabilities: Liability[], history: BalanceEntry[]): Holding[] {
  const byAccount = entriesBy(history, h => h.accountId);
  const byLiability = entriesBy(history, h => h.liabilityId);

  if (cat === 'liquid' || cat === 'invested') {
    const rank = cat === 'liquid' ? LIQUID_RANK : INVESTED_RANK;
    return accounts
      .filter(a => rank[a.type] != null)
      .sort((a, b) => rank[a.type]! - rank[b.type]! || (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || a.id - b.id)
      .map(a => holdingOf(`a${a.id}`, a.name, ACCOUNT_TYPE_LABEL[a.type], a.balance, [byAccount.get(a.id) ?? []]));
  }

  const counted = liabilities
    .filter(l => countedLiability(l, byLiability.has(l.id)))
    .sort((a, b) => LIABILITY_RANK[a.type] - LIABILITY_RANK[b.type] || a.id - b.id);
  const liabilityHolding = (l: Liability) => holdingOf(
    `l${l.id}`, l.name, l.isActive ? LIABILITY_TYPE_LABEL[l.type] : 'Paid off', l.isActive ? l.balance : 0, [byLiability.get(l.id) ?? []],
  );
  const cards = counted.filter(l => l.type === 'credit_card');
  if (cat === 'credit') return cards.map(liabilityHolding);

  const loans = counted.filter(l => l.type !== 'credit_card').map(liabilityHolding);
  if (!cards.length) return loans;
  // Debt shows cards as one band; the Credit cards panel itemizes them.
  const group = holdingOf(
    'cards', 'Credit cards', `${cards.length} card${cards.length === 1 ? '' : 's'}`,
    cards.filter(l => l.isActive).reduce((s, l) => s + l.balance, 0),
    cards.map(l => byLiability.get(l.id) ?? []),
  );
  return [...loans, group];
}

/** Past `max` bands, the smallest (by peak) fold into one "N more" band. */
export function foldHoldings(holdings: Holding[], max = 8): Holding[] {
  if (holdings.length <= max) return holdings;
  const keep = new Set([...holdings].sort((a, b) => b.peak - a.peak).slice(0, max - 1).map(h => h.key));
  const rest = holdings.filter(h => !keep.has(h.key));
  const more = holdingOf('more', `${rest.length} more`, rest.map(h => h.name).join(', '), rest.reduce((s, h) => s + h.current, 0), rest.flatMap(h => h.members));
  return [...holdings.filter(h => keep.has(h.key)), more];
}

export type CompositionRow = { t: number; date: string; kind: RowKind | 'update'; total: number | null; rest: number } & Record<string, number | string | null>;

export interface Composition {
  rows: CompositionRow[];
  /** Largest recorded amount the holdings don't account for (drawn as "Not itemized"). */
  maxRest: number;
  /** True if the holdings ever add up to MORE than the recorded total. */
  overshoot: boolean;
  /** First day any holding in the category has an observation. */
  itemizedFrom: string | null;
}

/**
 * Per-holding balances at every date in the window (carried forward), beside
 * the recorded category total. Today's row uses live balances.
 */
export function composition(holdings: Holding[], w: TrendWindow, metric: MetricKey): Composition {
  const dates = new Set(w.rows.map(r => r.date));
  for (const h of holdings) for (const list of h.members) for (const e of list) if (e.date > w.start && e.date < w.today) dates.add(e.date);
  const ptr = holdings.map(h => h.members.map(() => -1));
  const rows: CompositionRow[] = [];
  let wi = 0, maxRest = 0, overshoot = false;
  for (const date of [...dates].sort()) {
    while (wi + 1 < w.rows.length && w.rows[wi + 1].date <= date) wi++;
    const wr = w.rows[wi];
    const row = { t: isoToMs(date), date, kind: wr.date === date ? wr.kind : 'update', total: null, rest: 0 } as CompositionRow;
    let sum = 0;
    holdings.forEach((h, i) => {
      let v = 0;
      h.members.forEach((list, j) => {
        let p = ptr[i][j];
        while (p + 1 < list.length && list[p + 1].date <= date) p++;
        ptr[i][j] = p;
        if (p >= 0) v += list[p].balance;
      });
      if (date === w.today) v = h.current;
      row[h.key] = cents(v);
      sum += v;
    });
    const recorded = wr[metric] as number | null;
    row.total = recorded ?? cents(sum);
    const rest = recorded == null ? 0 : cents(recorded - sum);
    row.rest = Math.abs(rest) < 0.5 ? 0 : rest;
    if (row.rest > maxRest) maxRest = row.rest;
    if (row.rest < 0) overshoot = true;
    rows.push(row);
  }
  const firsts = holdings.map(h => h.firstDate).filter((d): d is string => !!d).sort();
  return { rows, maxRest, overshoot, itemizedFrom: firsts[0] ?? null };
}

export interface HoldingStat {
  holding: Holding;
  start: number;
  current: number;
  /** Null when the starting balance is unknown (its records begin after the range start). */
  change: number | null;
  /** Had no balance on record at the range start (opened, or first logged, later). */
  isNew: boolean;
  share: number;
}

/** Start/now/change per holding for the window; holdings at $0 throughout are dropped. */
export function holdingStats(holdings: Holding[], comp: Composition): HoldingStat[] {
  const first = comp.rows[0];
  const total = holdings.reduce((s, h) => s + Math.max(0, h.current), 0);
  // If the recorded total held money no account explains at the start, a holding first
  // recorded later probably already existed — its starting balance is unknown, not $0.
  const unexplainedAtStart = (first?.rest ?? 0) >= 0.5;
  return holdings
    .map(h => {
      const start = first ? (first[h.key] as number) ?? 0 : 0;
      const seen = comp.rows.some(r => Math.abs((r[h.key] as number) ?? 0) >= 0.005);
      const isNew = start === 0 && !!h.firstDate && h.firstDate > (first?.date ?? '');
      return {
        holding: h, start, current: h.current,
        change: isNew && unexplainedAtStart ? null : cents(h.current - start),
        isNew,
        share: total > 0 ? Math.max(0, h.current) / total : 0,
        seen,
      };
    })
    .filter(s => s.seen || Math.abs(s.current) >= 0.005)
    .map(({ seen, ...s }) => s)
    .sort((a, b) => b.current - a.current || b.start - a.start);
}

// ─── Month by month ───────────────────────────────────────────

export interface MonthCell {
  month: string; // YYYY-MM
  year: number;
  m: number;     // 1–12
  /** Value at the end of the month (today's live value for the current month). */
  end: Record<MetricKey, number | null>;
  /** End minus the previous month's end (minus the first recorded value, for the first month). */
  change: Record<MetricKey, number | null>;
  /** At least one snapshot was recorded this month. */
  observed: boolean;
  /** The month in progress. */
  partial: boolean;
}

/** Every calendar month from the first snapshot through today. */
export function monthTable(points: NetWorthPoint[], live: NetWorthPoint, today: string): MonthCell[] {
  const past = points.filter(p => p.date <= today);
  if (!past.length) return [];
  const series = past[past.length - 1].date === today ? [...past.slice(0, -1), live] : [...past, live];
  const observed = new Set(past.map(p => p.date.slice(0, 7)));
  const pick = (p: NetWorthPoint) => Object.fromEntries(METRIC_KEYS.map(k => [k, p[k] ?? null])) as Record<MetricKey, number | null>;
  const out: MonthCell[] = [];
  const thisMonth = today.slice(0, 7);
  let prev = pick(series[0]);
  for (let y = +series[0].date.slice(0, 4), m = +series[0].date.slice(5, 7), j = 0; ; m++) {
    if (m > 12) { m = 1; y++; }
    const month = `${y}-${String(m).padStart(2, '0')}`;
    if (month > thisMonth) break;
    while (j + 1 < series.length && series[j + 1].date.slice(0, 7) <= month) j++;
    const end = pick(series[j]);
    const change = Object.fromEntries(METRIC_KEYS.map(k => [
      k, end[k] != null && prev[k] != null ? cents((end[k] as number) - (prev[k] as number)) : null,
    ])) as Record<MetricKey, number | null>;
    out.push({ month, year: y, m, end, change, observed: observed.has(month), partial: month === thisMonth });
    prev = end;
  }
  return out;
}

// ─── Category facts ───────────────────────────────────────────

/** Payday allocations into the named accounts, logged after `from` through `to`. */
export function paydayContributions(paychecks: PaycheckEvent[], accountNames: Set<string>, from: string, to: string): number {
  return paychecks
    .filter(p => p.date.slice(0, 10) > from && p.date.slice(0, 10) <= to)
    .flatMap(p => p.allocations)
    .filter(a => a.targetAccount && accountNames.has(a.targetAccount))
    .reduce((s, a) => s + a.amount, 0);
}

/**
 * Last day the window actually observed. After the final snapshot balances are
 * only assumed flat, so rates ("$ a month") are measured up to here, not today.
 */
export function observedEnd(w: TrendWindow): string {
  if (!w.lastSnapshot || w.lastSnapshot >= w.today) return w.today;
  return w.lastSnapshot > w.start ? w.lastSnapshot : w.start;
}

/** Average change per month from `change.fromDate` to `end`, or null for spans under ~6 weeks. */
export function perMonth(change: Change, end: string): number | null {
  const days = daysBetween(change.fromDate, end);
  return days < 45 ? null : change.delta / (days / AVG_MONTH_DAYS);
}

/** Straight-line date a balance reaches zero at `perMonthPaydown`, or null if it isn't shrinking. */
export function payoffDate(balance: number, perMonthPaydown: number | null, today: string): string | null {
  if (balance <= 0 || perMonthPaydown == null || perMonthPaydown <= 0) return null;
  const months = Math.ceil(balance / perMonthPaydown);
  return months > 600 ? null : addMonthsISO(today, months);
}

/** Interest accruing per month at today's balances. Cards only charge it on a carried balance. */
export function monthlyInterest(liabilities: Liability[]): { loans: number; cards: number } {
  const active = liabilities.filter(l => l.isActive && l.balance > 0);
  const interest = (ls: Liability[]) => ls.reduce((s, l) => s + (l.balance * aprFraction(l.apr)) / 12, 0);
  return {
    loans: interest(active.filter(l => l.type !== 'credit_card')),
    cards: interest(active.filter(l => l.type === 'credit_card')),
  };
}

// ─── Activity ─────────────────────────────────────────────────

/** Count of records you made per day: balance observations + logged paychecks. */
export function activityByDay(history: BalanceEntry[], paychecks: PaycheckEvent[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const d of [...history.map(h => h.date), ...paychecks.map(p => p.date)]) {
    const k = d.slice(0, 10);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/** Most recent balance observation; falls back to account edit dates. */
export function lastBalanceDate(history: BalanceEntry[], accounts: Account[]): string | null {
  const dates = history.length ? history.map(h => h.date.slice(0, 10)) : accounts.map(a => a.lastUpdated);
  return dates.sort().pop() ?? null;
}

// ─── Debt payoff ──────────────────────────────────────────────

/** Level monthly payment that clears `balance` in `months` at `apr` (fraction). */
export function paymentToClear(balance: number, apr: number, months: number): number {
  const r = apr / 12;
  if (r === 0) return balance / months;
  return (balance * r) / (1 - Math.pow(1 + r, -months));
}

export interface PayoffPlan {
  label: string;
  payment: number;
  balances: number[]; // index = months from now
  months: number;     // Infinity when the payment never covers interest
  interest: number;
}

export function simulatePayoff(balance: number, apr: number, payment: number, label: string, cap = 600): PayoffPlan {
  const r = apr / 12;
  const balances = [balance];
  let b = balance, interest = 0;
  while (b > 0.005 && balances.length <= cap) {
    const i = b * r;
    if (payment <= i) return { label, payment, balances, months: Infinity, interest: Infinity };
    interest += i;
    b = Math.max(0, b + i - payment);
    balances.push(b);
  }
  return { label, payment, balances, months: balances.length - 1, interest };
}

/**
 * The minimum payment (when set) plus level payments that clear the balance
 * over horizons scaled to its size — a $500 card and an $18k loan need
 * different yardsticks.
 */
export function payoffScenarios(balance: number, apr: number, minimumPayment: number): PayoffPlan[] {
  if (balance <= 0) return [];
  const horizons = balance < 2_000 ? [12, 6, 3] : balance < 20_000 ? [36, 24, 12] : [120, 60, 36];
  const plans: PayoffPlan[] = [];
  if (minimumPayment > 0) plans.push(simulatePayoff(balance, apr, minimumPayment, 'Minimum'));
  for (const n of horizons) {
    const p = Math.ceil(paymentToClear(balance, apr, n));
    if (plans.some(x => Math.abs(x.payment - p) < 1)) continue;
    plans.push(simulatePayoff(balance, apr, p, `Clear in ${n} mo`));
  }
  return plans.sort((a, b) => a.payment - b.payment);
}

// ─── Roth pace ────────────────────────────────────────────────

export interface RothPace {
  year: number;
  cap: number;
  contributed: number;
  remaining: number;
  hasRothAccount: boolean;
  checkpoints: { label: string; date: string; paychecks: number; perPaycheck: number }[];
}

/**
 * Contributions = this tax year's Payday allocations into accounts typed
 * roth_ira (the same source the tier waterfall uses). Pace is spread across
 * the paychecks left before Dec 31 and before the April 15 deadline.
 */
export function rothPace(accounts: Account[], paychecks: PaycheckEvent[], settings: Settings, cadence: Cadence, today: string): RothPace {
  const year = settings.rothContributionYear;
  const cap = settings.rothAnnualCap || 0;
  const roth = new Set(accounts.filter(a => a.type === 'roth_ira').map(a => a.name));
  const contributed = paychecks
    .filter(p => p.date.slice(0, 4) === String(year))
    .flatMap(p => p.allocations)
    .filter(a => a.targetAccount && roth.has(a.targetAccount))
    .reduce((s, a) => s + a.amount, 0);
  const remaining = Math.max(0, cap - contributed);
  const perYear = toAnnual(1, cadence) || 12;
  const checkpoints = [
    { label: 'Dec 31', date: `${year}-12-31` },
    { label: `Apr 15, ${year + 1} deadline`, date: `${year + 1}-04-15` },
  ]
    .filter(c => c.date >= today)
    .map(c => {
      const paychecksLeft = Math.max(1, Math.floor((daysBetween(today, c.date) / 365) * perYear));
      return { ...c, paychecks: paychecksLeft, perPaycheck: remaining / paychecksLeft };
    });
  return { year, cap, contributed, remaining, hasRothAccount: roth.size > 0, checkpoints };
}

// ─── Cash flow ────────────────────────────────────────────────

export function monthlyIncome(sources: IncomeSource[]): number {
  return sources
    .filter(s => s.isActive && s.cadence !== 'irregular')
    .reduce((s, x) => s + convertCadence(x.amount, x.cadence, 'monthly'), 0);
}

export function expensesByCategory(expenses: FixedExpense[]): { category: string; monthly: number }[] {
  return groupBy(expenses.filter(e => e.isActive), e => e.category)
    .map(([category, es]) => ({ category, monthly: es.reduce((s, e) => s + convertCadence(e.amount, e.cadence, 'monthly'), 0) }))
    .sort((a, b) => b.monthly - a.monthly);
}

export function prettyCategory(c: string | undefined): string {
  if (!c) return 'Uncategorized';
  const s = c.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ─── Data health ──────────────────────────────────────────────

export type Severity = 'serious' | 'warn' | 'info';

export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  fix?: { to: string; label: string };
}

export function dataFindings(
  d: {
    accounts: Account[]; liabilities: Liability[]; history: BalanceEntry[]; points: NetWorthPoint[];
    incomeSources: IncomeSource[]; expenses: FixedExpense[]; paychecks: PaycheckEvent[]; today: string;
  },
  money: (n: number) => string,
): Finding[] {
  const out: Finding[] = [];
  const untyped = d.accounts.filter(a => a.type === 'other' && a.balance !== 0);
  if (untyped.length) {
    const total = untyped.reduce((s, a) => s + a.balance, 0);
    out.push({
      id: 'untyped', severity: 'serious',
      title: `${money(total)} sits in accounts typed “Other”`,
      detail: `${untyped.map(a => `“${a.name}”`).join(', ')} ${untyped.length === 1 ? 'isn’t' : 'aren’t'} counted as Liquid or Invested, so the Dashboard under-reports both. Set a type on the Accounts screen.`,
      fix: { to: '/accounts', label: 'Open Accounts' },
    });
  }

  const last = lastBalanceDate(d.history, d.accounts);
  if (last) {
    const age = daysBetween(last, d.today);
    if (age > 30) out.push({
      id: 'stale', severity: 'warn',
      title: `No balance updates in ${age} days`,
      detail: `The last observation is from ${shortDate(last, true)}. Every figure here assumes nothing has changed since.`,
      fix: { to: '/accounts', label: 'Update balances' },
    });
  }

  const unset = d.liabilities.filter(l => l.isActive && l.balance > 0 && l.apr === 0 && l.minimumPayment === 0);
  if (unset.length) out.push({
    id: 'apr', severity: 'warn',
    title: `${unset.length === 1 ? `“${unset[0].name}” has` : `${unset.length} debts have`} no APR or minimum payment`,
    detail: 'Those read like unfilled defaults. Payoff projections and interest estimates assume 0% until you enter the real rate.',
    fix: { to: '/accounts', label: 'Edit liabilities' },
  });

  const observedA = new Set(d.history.map(h => h.accountId).filter(Boolean));
  const observedL = new Set(d.history.map(h => h.liabilityId).filter(Boolean));
  const noHistory = [
    ...d.accounts.filter(a => !observedA.has(a.id) && a.balance !== 0).map(a => a.name),
    ...d.liabilities.filter(l => l.isActive && l.balance !== 0 && !observedL.has(l.id)).map(l => l.name),
  ];
  if (noHistory.length) out.push({
    id: 'nohistory', severity: 'warn',
    title: `${noHistory.map(n => `“${n}”`).join(', ')} ${noHistory.length === 1 ? 'has' : 'have'} no balance history`,
    detail: 'A balance was set without being recorded as an observation, so the trend panels can’t tell when it appeared. Re-save its balance to log one.',
  });

  const first = d.points[0];
  if (first && d.points.length > 1 && first.netWorth === 0 && first.debt === 0) {
    const jump = d.points[d.points.length - 1].netWorth - first.netWorth;
    out.push({
      id: 'baseline', severity: 'info',
      title: `The ${shortDate(first.date)} snapshot is an empty baseline`,
      detail: `It’s all zeros${first.note ? ` (“${first.note}”)` : ''}, so the ${money(jump)} change since then includes balances being entered, not only saving.`,
    });
  }

  if (!d.incomeSources.length && !d.paychecks.length) out.push({
    id: 'noincome', severity: 'info',
    title: 'No income recorded',
    detail: 'Savings rate, YTD savings and Roth pace per paycheck need an income source or a logged paycheck.',
    fix: { to: '/manage', label: 'Add income' },
  });
  if (!d.expenses.length) out.push({
    id: 'noexpenses', severity: 'info',
    title: 'No fixed expenses',
    detail: 'Cash runway and the monthly cash-flow picture need your recurring bills.',
    fix: { to: '/manage', label: 'Add expenses' },
  });
  return out;
}

// ─── util ─────────────────────────────────────────────────────

function groupBy<T, K extends string>(xs: T[], key: (x: T) => K): [K, T[]][] {
  const m = new Map<K, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return [...m.entries()];
}
