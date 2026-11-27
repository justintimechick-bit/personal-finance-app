import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BarChart, Bar as RBar, LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine, LabelList,
} from 'recharts';
import { db } from '../db';
import { Cell, Tag, Money, Bar, useMaskedFmt } from '../components/UI';
import { totalAssets, totalDebt, totalLiquid, totalOther, monthlyExpenseTotal } from '../core/calc';
import {
  DAY_MS, RANGE_KEYS, todayISO, isoToMs, msToISO, daysBetween, shortDate, aprFraction, monthLabel,
  allocationByType, netWorthPoints, livePoint, trendWindow, monthTable, activityByDay, lastBalanceDate,
  payoffScenarios, rothPace, monthlyIncome, expensesByCategory, dataFindings, prettyCategory,
} from '../core/insights';
import type { CategoryKey, Finding, RangeKey, RothPace } from '../core/insights';
import type { Account, AccountType, FixedExpense, IncomeSource, Liability, Settings } from '../types';
import { KpiStrip, NetWorthTrend, RangeBar, WhatMoved } from './insights/Overview';
import { CategoryPanel } from './insights/CategoryPanel';
import { MonthByMonth } from './insights/MonthByMonth';
import {
  C, ORDINAL, SEQ, TYPE_COLOR, Empty, Legend, SectionTitle, TipBox, compactUSD, jumpTo, monthFromNow, pct, useAxisMoney,
  useMoneyScale,
} from './insights/kit';
import type { TipProps } from './insights/kit';

// Page order follows the questions people ask of their money:
//   1. Trends (scoped by the range bar): how has it moved, and why?
//      Net worth first, then each part of it — Liquid, Invested, Debt, Credit cards.
//   2. Month by month: the long view across every month and year.
//   3. Today: where the money sits right now.
//   4. Plans: budget, runway, debt payoff, Roth pace.
//   5. Data health: what would make all of the above more accurate.

const RANGE_STORAGE = 'finance.insightsRange';
const CATEGORIES: CategoryKey[] = ['liquid', 'invested', 'debt', 'credit'];

function useRange(): [RangeKey, (r: RangeKey) => void] {
  const [range, setRange] = useState<RangeKey>(() => {
    try {
      const saved = localStorage.getItem(RANGE_STORAGE) as RangeKey | null;
      return saved && RANGE_KEYS.includes(saved) ? saved : 'All';
    } catch { return 'All'; }
  });
  const update = (r: RangeKey) => {
    setRange(r);
    try { localStorage.setItem(RANGE_STORAGE, r); } catch { /* private mode: keep it in memory */ }
  };
  return [range, update];
}

export default function Insights() {
  const accounts = useLiveQuery(() => db.accounts.toArray(), []);
  const liabilities = useLiveQuery(() => db.liabilities.toArray(), []);
  const incomeSources = useLiveQuery(() => db.incomeSources.toArray(), []);
  const expenses = useLiveQuery(() => db.fixedExpenses.toArray(), []);
  const paychecks = useLiveQuery(() => db.paycheckEvents.toArray(), []);
  const snapshots = useLiveQuery(() => db.netWorthSnapshots.orderBy('date').toArray(), []);
  const history = useLiveQuery(() => db.balanceHistory.toArray(), []);
  const settings = useLiveQuery(() => db.settings.get(1), []);
  const fmt = useMaskedFmt();
  const [range, setRange] = useRange();

  const today = todayISO();
  const points = useMemo(() => (snapshots ? netWorthPoints(snapshots) : []), [snapshots]);
  const live = useMemo(() => (accounts && liabilities ? livePoint(accounts, liabilities, today) : null), [accounts, liabilities, today]);
  const win = useMemo(() => (live ? trendWindow(points, live, today, range) : null), [points, live, today, range]);
  const months = useMemo(() => (live ? monthTable(points, live, today) : []), [points, live, today]);

  if (!accounts || !liabilities || !incomeSources || !expenses || !paychecks || !snapshots || !history || !settings || !win) {
    return <div className="text-ink-500 p-8">Loading…</div>;
  }

  const money = (n: number) => fmt(n, { showCents: false });
  const last = lastBalanceDate(history, accounts);
  const cadence = incomeSources.find(s => s.isActive && s.sourceType === 'paycheck')?.cadence ?? settings.defaultCadence;
  const findings = dataFindings({ accounts, liabilities, history, points, incomeSources, expenses, paychecks, today }, money);

  if (!accounts.length && !liabilities.length) {
    return (
      <>
        <Header meta="Nothing to analyze yet" />
        <Cell className="grid place-items-center py-16">
          <div className="text-center">
            <div className="text-[14px] text-ink-900 font-semibold mb-1">Add an account to get started</div>
            <div className="text-[11px] text-ink-500">Insights build from your balances, snapshots and paychecks.</div>
            <Link to="/accounts" className="btn-primary mt-3">Go to Accounts →</Link>
          </div>
        </Cell>
      </>
    );
  }

  const age = last ? daysBetween(last, today) : null;
  const meta = [
    points.length ? `${points.length} snapshot${points.length === 1 ? '' : 's'} since ${shortDate(points[0].date, true)}` : 'No snapshots yet',
    last ? `last balance update ${shortDate(last, true)}${age ? ` (${age} day${age === 1 ? '' : 's'} ago)` : ' (today)'}` : 'no balance updates yet',
  ].join(' · ');

  return (
    <div className="pb-8">
      <Header meta={meta} />
      <DataNotice findings={findings} />

      {/* Everything in this section follows the range bar, which stays pinned while the section is on screen. */}
      <section aria-label="Trends">
        <RangeBar range={range} onChange={setRange} window={win} />
        <KpiStrip window={win} />

        <SectionTitle id="nw" title="Net worth" meta="Where it’s been, and what moved it" />
        {/* Side by side only when the waterfall gets enough width to read; stacked below that. */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-2">
          <NetWorthTrend window={win} />
          <WhatMoved window={win} />
        </div>

        <SectionTitle title="Liquid · Invested · Debt · Credit cards" meta="What each total is made of, and how it moved" />
        <div className="space-y-2">
          {CATEGORIES.map(cat => (
            <CategoryPanel key={cat} cat={cat} window={win} accounts={accounts} liabilities={liabilities}
              history={history} expenses={expenses} paychecks={paychecks} />
          ))}
        </div>
      </section>

      <SectionTitle id="months" title="Month by month"
        meta={months.length ? `All history · ${monthLabel(months[0].month)} – ${monthLabel(today)}` : 'All history'} />
      <MonthByMonth months={months} />

      <SectionTitle title="Where your money sits today" meta="Current balances, whatever the range above" />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-2">
        <Cell
          className="lg:col-span-2 min-w-0"
          helpTitle="Balance Sheet"
          help={<p>Top bar: everything you own, one segment per account. Bottom bar: who has a claim on it: your creditors (debt) and you (net worth). The debt share is your debt-to-asset ratio.</p>}
        >
          <Tag>Balance sheet</Tag>
          <BalanceSheet accounts={accounts} liabilities={liabilities} />
        </Cell>
        <Cell
          className="min-w-0"
          helpTitle="Asset Mix"
          help={<p>Every account balance grouped by type, and how the types roll up into the Dashboard’s totals: <strong>Liquid</strong> is checking, HYSA and cash; <strong>Invested</strong> is Roth IRA and brokerage. Accounts typed <strong>Other</strong> count toward net worth only.</p>}
        >
          <Tag>Asset mix</Tag>
          <AssetMix accounts={accounts} />
        </Cell>
      </div>

      <SectionTitle title="Cash flow & plans" meta="Your monthly budget and what’s ahead" />
      <Cell
        className="min-w-0"
        helpTitle="Monthly Budget"
        help={<p>Active income sources and fixed expenses, normalized to a monthly amount. Irregular income isn’t included. The black marker shows how far expenses can go while still meeting your savings target from Settings.</p>}
      >
        <Tag>Monthly budget</Tag>
        <CashFlow incomeSources={incomeSources} expenses={expenses} settings={settings} />
      </Cell>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 mt-2">
        <Cell
          className="min-w-0"
          helpTitle="Cash Runway"
          help={<p>How many months your liquid cash covers. With fixed expenses entered, this uses their monthly total. Without them, it tests a range of monthly spending.</p>}
        >
          <Tag>Cash runway</Tag>
          <Runway accounts={accounts} expenses={expenses} />
        </Cell>
        <Cell
          className="min-w-0"
          helpTitle="Roth IRA Pace"
          help={<p>Contributions are this tax year’s Payday allocations into accounts typed Roth IRA. The cap and tax year come from Settings. Per-paycheck pace uses your paycheck cadence.</p>}
        >
          <RothPaceCard pace={rothPace(accounts, paychecks, settings, cadence, today)} />
        </Cell>
      </div>
      <Cell
        className="mt-2"
        helpTitle="Debt Payoff"
        help={<>
          <p>Level monthly payments that clear the balance over a few horizons, plus the minimum payment when one is set. Interest compounds monthly at the liability’s APR.</p>
          <p>When a debt has no APR on file you can preview it at common card rates. Nothing is saved.</p>
        </>}
      >
        <Tag>Debt payoff planner</Tag>
        <PayoffPlanner liabilities={liabilities} today={today} />
      </Cell>

      <SectionTitle id="health" title="Data health" meta="What makes the numbers above more or less reliable" />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-2">
        <Cell
          className="lg:col-span-2 min-w-0"
          helpTitle="Findings"
          help={<p>Gaps and settings that make the numbers on this screen and the Dashboard less accurate. Everything here is computed from your data: fix the source and the finding disappears.</p>}
        >
          <Tag>Findings</Tag>
          <Findings findings={findings} />
        </Cell>
        <Cell className="min-w-0">
          <Tag>Records on file</Tag>
          <Coverage counts={[
            ['Accounts', accounts.length], ['Liabilities', liabilities.length],
            ['Net-worth snapshots', snapshots.length], ['Balance observations', history.length],
            ['Income sources', incomeSources.length], ['Fixed expenses', expenses.length],
            ['Paychecks logged', paychecks.length],
          ]} />
        </Cell>
      </div>
      <Cell
        className="mt-2"
        helpTitle="Update Activity"
        help={<p>Each square is a day; darker means more records (balance observations and logged paychecks). Gaps are stretches where nothing was recorded, so the trends above assume nothing changed.</p>}
      >
        <Tag>Update activity · last 26 weeks</Tag>
        <ActivityHeatmap activity={activityByDay(history, paychecks)} today={today} />
      </Cell>
    </div>
  );
}

// ─── Page chrome ──────────────────────────────────────────────

function Header({ meta }: { meta: string }) {
  return (
    <div className="screen-header flex-wrap gap-x-4 gap-y-1">
      <h1 className="screen-title">Insights</h1>
      <div className="screen-meta">{meta}</div>
    </div>
  );
}

/** Surfaces data problems before the charts they distort, instead of only at the bottom. */
function DataNotice({ findings }: { findings: Finding[] }) {
  const issues = findings.filter(f => f.severity !== 'info');
  if (!issues.length) return null;
  const serious = issues.some(f => f.severity === 'serious');
  return (
    <button
      type="button"
      onClick={() => jumpTo('health')}
      className="cell cell-warn cell-pad-sm w-full flex items-center gap-2.5 text-left hover:brightness-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
    >
      <span className="w-4 h-4 rounded-full grid place-items-center text-[10px] font-bold shrink-0"
        style={{ background: serious ? SEVERITY.serious.bg : SEVERITY.warn.bg, color: serious ? '#fff' : '#0a0a0a' }}>!</span>
      <span className="text-[11px] text-ink-900 min-w-0 truncate">
        <strong>{issues.length === 1 ? '1 thing makes' : `${issues.length} things make`} these numbers less accurate:</strong>{' '}
        {issues.map(f => f.title).join(' · ')}
      </span>
      <span className="ml-auto text-[11px] font-semibold text-ink-900 shrink-0 pl-2">Review ↓</span>
    </button>
  );
}

// ─── Where your money sits today ──────────────────────────────

function BalanceSheet({ accounts, liabilities }: { accounts: Account[]; liabilities: Liability[] }) {
  const fmt = useMaskedFmt();
  const assets = totalAssets(accounts);
  const debt = totalDebt(liabilities);
  const nw = assets - debt;
  const scale = Math.max(assets, debt) || 1;
  const own = [...accounts].filter(a => a.balance > 0).sort((a, b) => b.balance - a.balance)
    .map(a => ({ key: `a${a.id}`, name: a.name, v: a.balance, color: C.up }));
  const claims = [
    { key: 'debt', name: 'Debt', v: debt, color: C.down },
    ...(nw > 0 ? [{ key: 'nw', name: 'Your net worth', v: nw, color: C.net }] : []),
  ].filter(s => s.v > 0);

  const row = (label: string, segs: { key: string; name: string; v: number; color: string }[], base: number) => (
    <div className="mt-3">
      <div className="text-[11px] font-semibold text-ink-900 mb-1">{label}</div>
      {segs.length ? (
        <>
          <div className="flex gap-[2px] h-6">
            {segs.map((s, i) => (
              <div key={s.key} title={`${s.name}: ${fmt(s.v, { showCents: false })}`}
                className={`h-full ${i === segs.length - 1 ? 'rounded-r-[4px]' : ''}`}
                style={{ width: `${(s.v / scale) * 100}%`, background: s.color, minWidth: 2 }} />
            ))}
          </div>
          <div className="flex gap-[2px] mt-1">
            {segs.map(s => (
              <div key={s.key} className="min-w-0 text-[10px] leading-tight" style={{ width: `${(s.v / scale) * 100}%` }}>
                {s.v / scale > 0.12 && (
                  <>
                    <div className="text-ink-900 font-semibold truncate">{s.name}</div>
                    <div className="text-ink-200 tabular truncate">{fmt(s.v, { showCents: false })} · {pct(base ? s.v / base : 0)}</div>
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      ) : <div className="text-[11px] text-ink-200">Nothing yet</div>}
    </div>
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <Legend items={[['Accounts', C.up], ['Debt', C.down], ['Your net worth', C.net]]} />
        {assets > 0 && debt > 0 && (
          <div className="text-[11px] text-ink-500 mt-2">
            Debt-to-asset <strong className="text-ink-900">{pct(debt / assets)}</strong>
            {assets >= debt && <> · assets cover debt {(assets / debt).toFixed(1)}×</>}
          </div>
        )}
      </div>
      {row('What you own', own, assets)}
      {row('Claims on it', claims, assets)}
      <div className="text-[10px] text-ink-500 mt-3">
        {assets === 0 && debt === 0 ? 'No balances yet.'
          : debt === 0 ? 'Debt-free: every dollar you own is yours.'
          : debt > assets ? `Debt exceeds assets by ${fmt(debt - assets, { showCents: false })}.`
          : `${pct(debt / assets)} of what you own is matched by debt. Paying it all off would leave net worth at ${fmt(nw, { showCents: false })} with nothing owed.`}
      </div>
    </>
  );
}

const MIX_GROUPS: { label: string; types: AccountType[] }[] = [
  { label: 'Liquid', types: ['checking', 'hysa', 'cash'] },
  { label: 'Invested', types: ['roth_ira', 'brokerage'] },
  { label: 'Other', types: ['other'] },
];

/** A thin segmented bar for the split at a glance; the grouped list beside it carries the figures. */
function AssetMix({ accounts }: { accounts: Account[] }) {
  const fmt = useMaskedFmt();
  const rows = allocationByType(accounts);
  const total = rows.reduce((s, r) => s + Math.max(0, r.value), 0);
  if (total <= 0) return <Empty title="No positive balances">Add a balance on the Accounts screen.</Empty>;
  const slices = rows.filter(r => r.value > 0);
  const other = rows.find(r => r.type === 'other')!.value;

  return (
    <>
      <div className="flex gap-[2px] h-2 mt-3" role="img"
        aria-label={slices.map(r => `${r.label} ${pct(r.value / total)}`).join(', ')}>
        {slices.map((r, i) => (
          <div key={r.type} title={`${r.label}: ${fmt(r.value, { showCents: false })} · ${pct(r.value / total)}`}
            className={`h-full ${i === 0 ? 'rounded-l-full' : ''} ${i === slices.length - 1 ? 'rounded-r-full' : ''}`}
            style={{ width: `${(r.value / total) * 100}%`, background: TYPE_COLOR[r.type], minWidth: 2 }} />
        ))}
      </div>
      <div className="mt-3 space-y-2.5">
        {MIX_GROUPS.map(g => {
          const items = rows.filter(r => g.types.includes(r.type));
          const sub = items.reduce((s, r) => s + r.value, 0);
          if (g.label === 'Other' && sub === 0) return null;
          return (
            <div key={g.label}>
              <div className="flex items-baseline gap-2 text-[11px] font-bold text-ink-900 border-b border-paper-200 pb-0.5">
                <span>{g.label}</span>
                <span className="ml-auto tabular">{fmt(sub, { showCents: false })}</span>
                <span className="w-9 text-right tabular text-ink-200">{pct(Math.max(0, sub) / total)}</span>
              </div>
              <ul className="mt-1 space-y-0.5">
                {items.map(r => (
                  <li key={r.type} className={`flex items-center gap-2 text-[11px] ${r.value > 0 ? 'text-ink-900' : 'text-ink-200'}`}>
                    <span className="w-2.5 h-2.5 rounded-[3px] shrink-0" style={{ background: r.value > 0 ? TYPE_COLOR[r.type] : '#deded9' }} />
                    <span className="truncate">{r.label}</span>
                    <span className="ml-auto tabular">{fmt(r.value, { showCents: false })}</span>
                    <span className="w-9 text-right tabular text-ink-200">{pct(Math.max(0, r.value) / total)}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      {other > 0 && (
        <div className="text-[10px] text-ink-500 mt-3 leading-relaxed">
          {pct(other / total)} is typed <strong>Other</strong>, which the Dashboard leaves out of Liquid and Invested.{' '}
          <Link to="/accounts" className="underline">Set account types</Link>
        </div>
      )}
    </>
  );
}

// ─── Cash flow & plans ────────────────────────────────────────

function CashFlow({ incomeSources, expenses, settings }: { incomeSources: IncomeSource[]; expenses: FixedExpense[]; settings: Settings }) {
  const fmt = useMaskedFmt();
  const income = monthlyIncome(incomeSources);
  const out = monthlyExpenseTotal(expenses);
  const cats = expensesByCategory(expenses);
  const axis = useAxisMoney(Math.max(0, ...cats.map(c => c.monthly)));
  if (!income && !out) {
    return <Empty title="No income or expenses yet">Add income sources and fixed expenses on <Link to="/manage" className="underline">Manage</Link> to see your monthly budget.</Empty>;
  }
  const left = income - out;
  const target = income * settings.targetSavingsRate;
  const scale = Math.max(income, out) || 1;

  return (
    <>
      <div className="grid grid-cols-3 gap-2 mt-2">
        <div><div className="tag">Income</div><div className="num-sm text-ink-900"><Money amount={income} showCents={false} /></div></div>
        <div><div className="tag">Fixed expenses</div><div className="num-sm text-ink-900"><Money amount={out} showCents={false} /></div></div>
        <div><div className="tag">Left over</div><div className={`num-sm ${left < 0 ? 'text-danger' : 'text-ink-900'}`}><Money amount={left} showCents={false} /></div></div>
      </div>
      <div className="relative mt-3 h-5 flex gap-[2px]">
        <div className="h-full" style={{ width: `${(Math.min(out, scale) / scale) * 100}%`, background: C.spend, minWidth: out ? 2 : 0 }} title={`Expenses ${fmt(out, { showCents: false })}`} />
        {left > 0 && <div className="h-full rounded-r-[4px]" style={{ width: `${(left / scale) * 100}%`, background: C.up }} title={`Left over ${fmt(left, { showCents: false })}`} />}
        {income > 0 && target > 0 && (
          <div className="absolute -top-1 -bottom-1 w-[2px] bg-ink-900" style={{ left: `${((income - target) / scale) * 100}%` }} title="Savings target line" />
        )}
      </div>
      <Legend items={[['Fixed expenses', C.spend], ['Left over', C.up]]} />
      <div className="text-[10px] text-ink-500 mt-1">
        {income === 0
          ? 'No regular income recorded, so expenses come straight out of savings.'
          : left < 0
            ? `Fixed expenses exceed income by ${fmt(-left, { showCents: false })}/mo.`
            : `${pct(left / income)} of income is left after fixed bills. Your ${pct(settings.targetSavingsRate)} target is ${fmt(target, { showCents: false })}/mo; the black line marks where expenses would have to stop.`}
      </div>

      {cats.length > 0 && (
        <div className="mt-3" style={{ height: Math.max(80, cats.length * 26 + 20) }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={cats} layout="vertical" margin={{ top: 0, right: 48, bottom: 0, left: 0 }} barCategoryGap="25%">
              <XAxis type="number" hide />
              <YAxis type="category" dataKey="category" width={96} tick={{ fill: C.axis, fontSize: 10 }} tickLine={false} axisLine={false}
                tickFormatter={(v: string) => prettyCategory(v)} />
              <Tooltip cursor={{ fill: C.wash }} content={({ active, payload }: TipProps) => {
                const r = active && payload?.[0]?.payload;
                return r ? <TipBox title={prettyCategory(r.category)} rows={[
                  { name: 'Per month', value: fmt(r.monthly, { showCents: false }), color: C.spend, strong: true },
                  { name: 'Share of fixed', value: pct(out ? r.monthly / out : 0) },
                ]} /> : null;
              }} />
              <RBar dataKey="monthly" fill={C.spend} radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
                <LabelList dataKey="monthly" position="right" fontSize={10} fill="#52525b" formatter={(v: number) => axis(v)} />
              </RBar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </>
  );
}

const WHAT_IF_APRS = [0.18, 0.24];

function PayoffPlanner({ liabilities, today }: { liabilities: Liability[]; today: string }) {
  const fmt = useMaskedFmt();
  const debts = liabilities.filter(l => l.isActive && l.balance > 0);
  const [selected, setSelected] = useState<number | null>(null);
  const [whatIf, setWhatIf] = useState<number | null>(null);
  const L = debts.find(d => d.id === selected) ?? debts[0];
  const scale = useMoneyScale(0, L?.balance ?? 0, 4);
  if (!L) return <Empty title="No active debt">Nothing to pay off. Nice.</Empty>;

  const entered = aprFraction(L.apr);
  const apr = entered === 0 && whatIf != null ? whatIf : entered;
  const plans = payoffScenarios(L.balance, apr, L.minimumPayment);
  const charted = plans.filter(p => Number.isFinite(p.months));
  const longest = Math.max(1, ...charted.map(p => p.months));
  const horizon = Math.min(120, longest);
  const rows = Array.from({ length: horizon + 1 }, (_, m) => ({
    m, ...Object.fromEntries(charted.map((p, i) => [`p${i}`, p.balances[m]])),
  }));
  const colorOf = (p: typeof plans[number]) => ORDINAL[Math.min(ORDINAL.length - 1, Math.round((charted.indexOf(p) / Math.max(1, charted.length - 1)) * (ORDINAL.length - 1)))];
  const every = Math.max(1, Math.ceil(horizon / 6));

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 mt-2">
        {debts.length > 1 && debts.map(d => (
          <button key={d.id} type="button" onClick={() => setSelected(d.id)}
            className={`${d.id === L.id ? 'btn-primary' : 'btn-ghost'} text-[11px] px-2.5 py-1`}>{d.name}</button>
        ))}
        {entered === 0 && (
          <>
            {debts.length > 1 && <span className="w-px h-4 bg-paper-300 mx-1" />}
            <span className="text-[10px] text-ink-500 mr-0.5">APR</span>
            {[null, ...WHAT_IF_APRS].map(r => (
              <button key={String(r)} type="button" onClick={() => setWhatIf(r)}
                className={`${whatIf === r ? 'btn-primary' : 'btn-ghost'} text-[11px] px-2.5 py-1`}>
                {r == null ? '0% (as entered)' : `${Math.round(r * 100)}% what-if`}
              </button>
            ))}
          </>
        )}
      </div>
      <div className="text-[11px] text-ink-500 mt-2">
        <span className="font-semibold text-ink-900">{L.name}</span> · <Money amount={L.balance} showCents={false} /> at {(apr * 100).toFixed(apr * 100 % 1 ? 2 : 0)}% APR
        {L.minimumPayment > 0 ? <> · <Money amount={L.minimumPayment} showCents={false} /> minimum</> : ' · no minimum on file'}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 mt-2">
        <div className="lg:col-span-3 min-w-0">
          <Legend items={charted.map(p => [`${fmt(p.payment, { showCents: false })}/mo`, colorOf(p), true] as [string, string, boolean])} />
          <div className="h-[220px] mt-1">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke={C.grid} />
                <XAxis dataKey="m" type="number" domain={[0, horizon]} ticks={rows.filter(r => r.m % every === 0).map(r => r.m)}
                  tickFormatter={(m: number) => (m === 0 ? 'Now' : monthFromNow(m, today, false))}
                  axisLine={{ stroke: C.base }} tickLine={false} tick={{ fill: C.axis, fontSize: 10 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: C.axis, fontSize: 10 }} width={56} {...scale} />
                <Tooltip cursor={{ stroke: C.base }} content={({ active, payload }: TipProps) => {
                  const r = active && payload?.[0]?.payload;
                  if (!r) return null;
                  return <TipBox title={r.m === 0 ? 'Now' : monthFromNow(r.m, today)}
                    rows={charted.map((p, i) => ({ name: `${fmt(p.payment, { showCents: false })}/mo`, value: r[`p${i}`] != null ? fmt(r[`p${i}`], { showCents: false }) : 'Paid off', color: colorOf(p) }))}
                    note="Remaining balance" />;
                }} />
                {charted.map((p, i) => (
                  <Line key={p.label} dataKey={`p${i}`} name={p.label} type="linear" stroke={colorOf(p)} strokeWidth={2}
                    dot={false} connectNulls={false} isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          {longest > horizon && <div className="text-[10px] text-ink-500 mt-1">Chart shows the first 10 years; the slowest plan runs {Math.ceil(longest / 12)} years.</div>}
        </div>
        <div className="lg:col-span-2 min-w-0 overflow-x-auto">
          <table className="w-full text-[11px] tabular">
            <thead>
              <tr className="text-ink-200 text-left">
                <th className="font-medium py-1 pr-2">Plan</th>
                <th className="font-medium py-1 pr-2 text-right">Payment</th>
                <th className="font-medium py-1 pr-2">Debt-free</th>
                <th className="font-medium py-1 text-right">Interest</th>
              </tr>
            </thead>
            <tbody>
              {plans.map(p => (
                <tr key={p.label} className="border-t border-paper-200">
                  <td className="py-1.5 pr-2 text-ink-900">
                    {Number.isFinite(p.months) && <span className="inline-block w-2.5 h-[3px] rounded-full mr-1.5 align-middle" style={{ background: colorOf(p) }} />}
                    {p.label}
                  </td>
                  <td className="py-1.5 pr-2 text-right font-semibold text-ink-900"><Money amount={p.payment} showCents={false} /></td>
                  <td className="py-1.5 pr-2 text-ink-900">{Number.isFinite(p.months) ? monthFromNow(p.months, today) : 'Never'}</td>
                  <td className="py-1.5 text-right text-ink-900">{Number.isFinite(p.interest) ? <Money amount={p.interest} /> : 'Grows'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plans.some(p => !Number.isFinite(p.months)) && (
            <div className="text-[10px] text-danger mt-1">The minimum payment doesn’t cover monthly interest, so the balance never shrinks.</div>
          )}
          {entered === 0 && (
            <div className="text-[10px] text-ink-500 mt-2 leading-relaxed">
              No APR is on file for this debt. Enter it on <Link to="/accounts" className="underline">Accounts</Link> for a real payoff cost.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function RothPaceCard({ pace }: { pace: RothPace }) {
  return (
    <>
      <Tag>Roth IRA · {pace.year}</Tag>
      <div className="flex items-baseline justify-between mt-2">
        <div className="num-md text-ink-900"><Money amount={pace.contributed} showCents={false} /></div>
        <div className="text-[11px] text-ink-500">of <Money amount={pace.cap} showCents={false} /> cap · {pace.cap ? pct(pace.contributed / pace.cap) : '0%'}</div>
      </div>
      <div className="mt-2"><Bar value={pace.contributed} max={pace.cap} height={8} /></div>
      {pace.remaining === 0 ? (
        <div className="text-[12px] font-semibold text-accent-dim mt-3">Maxed out for {pace.year}.</div>
      ) : (
        <div className="grid grid-cols-2 gap-2 mt-3">
          {pace.checkpoints.map(c => (
            <div key={c.date} className="rounded-lg bg-paper-100 px-3 py-2">
              <div className="tag">Per paycheck by {c.label}</div>
              <div className="num-sm text-ink-900"><Money amount={c.perPaycheck} showCents={false} /></div>
              <div className="text-[10px] text-ink-500">{c.paychecks} paycheck{c.paychecks === 1 ? '' : 's'} left</div>
            </div>
          ))}
          {!pace.checkpoints.length && <div className="text-[11px] text-ink-500 col-span-2">The {pace.year} contribution window has closed. Update the tax year in Settings.</div>}
        </div>
      )}
      <div className="text-[10px] text-ink-500 mt-3 leading-relaxed">
        {pace.hasRothAccount
          ? 'Counts this tax year’s Payday allocations into Roth IRA accounts.'
          : <>No account is typed Roth IRA, so contributions can’t be tracked yet. <Link to="/accounts" className="underline">Add one</Link>.</>}
      </div>
    </>
  );
}

function Runway({ accounts, expenses }: { accounts: Account[]; expenses: FixedExpense[] }) {
  const fmt = useMaskedFmt();
  const liquid = totalLiquid(accounts);
  const other = totalOther(accounts);
  const monthly = monthlyExpenseTotal(expenses);

  if (monthly > 0) {
    const months = liquid / monthly;
    const scale = Math.max(6.5, months * 1.1);
    const gap3 = Math.max(0, monthly * 3 - liquid);
    return (
      <>
        <div className="num-md text-ink-900 mt-2">{months.toFixed(1)} <span className="text-[13px] font-semibold text-ink-500">months</span></div>
        <div className="text-[10px] text-ink-500">Liquid cash ÷ <Money amount={monthly} showCents={false} /> fixed expenses per month</div>
        <div className="relative mt-4 h-4 rounded-full bg-paper-100">
          <div className="h-full rounded-full" style={{ width: `${Math.min(100, (months / scale) * 100)}%`, background: C.up }} />
          {[3, 6].map(m => (
            <div key={m} className="absolute -top-1 -bottom-1 w-[2px] bg-ink-900" style={{ left: `${(m / scale) * 100}%` }}>
              <span className="absolute top-full mt-1 -translate-x-1/2 text-[9px] text-ink-500 whitespace-nowrap">{m} mo</span>
            </div>
          ))}
        </div>
        <div className="text-[10px] text-ink-500 mt-6 leading-relaxed">
          {gap3 > 0 ? `A 3-month emergency fund is ${fmt(monthly * 3, { showCents: false })}: ${fmt(gap3, { showCents: false })} to go.` : 'You clear the 3-month emergency-fund guideline.'}
          {other > 0 && ` Including accounts typed Other: ${((liquid + other) / monthly).toFixed(1)} months.`}
        </div>
      </>
    );
  }

  const spends = [500, 1000, 2000, 3000, 5000];
  const data = spends.map(s => ({ spend: s, liquid: liquid / s, withOther: (liquid + other) / s }));
  return (
    <>
      <Legend items={other > 0 ? [['Liquid', C.up], ['Liquid + Other', C.alt]] : [['Liquid', C.up]]} />
      <div className="h-[200px] mt-1">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 16, right: 8, bottom: 0, left: 0 }} barCategoryGap="25%" barGap={2}>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="spend" axisLine={{ stroke: C.base }} tickLine={false} tick={{ fill: C.axis, fontSize: 10 }} tickFormatter={(v: number) => `${compactUSD(v)}/mo`} />
            <YAxis axisLine={false} tickLine={false} tick={{ fill: C.axis, fontSize: 10 }} width={32} domain={[0, (max: number) => Math.max(3.5, Math.ceil(max))]} allowDecimals={false} />
            <ReferenceLine y={3} stroke="#52525b" strokeDasharray="5 4"
              label={{ value: '3-month guideline', position: 'insideTopRight', fontSize: 10, fill: '#52525b' }} />
            <Tooltip cursor={{ fill: C.wash }} content={({ active, payload }: TipProps) => {
              const r = active && payload?.[0]?.payload;
              return r ? <TipBox title={`Spending ${compactUSD(r.spend)}/mo`} rows={[
                { name: 'Liquid', value: `${r.liquid.toFixed(1)} mo`, color: C.up, strong: true },
                ...(other > 0 ? [{ name: 'Liquid + Other', value: `${r.withOther.toFixed(1)} mo`, color: C.alt }] : []),
              ]} note={`3-month fund: ${fmt(r.spend * 3, { showCents: false })}`} /> : null;
            }} />
            <RBar dataKey="liquid" fill={C.up} radius={[4, 4, 0, 0]} maxBarSize={24} minPointSize={1} isAnimationActive={false} />
            {other > 0 && <RBar dataKey="withOther" fill={C.alt} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="text-[10px] text-ink-500 mt-1 leading-relaxed">
        No fixed expenses are entered, so this tests a range of monthly spending.
        {liquid === 0 && other > 0 && ' Liquid reads $0 because your cash accounts are typed Other.'}
        {' '}<Link to="/manage" className="underline">Add expenses</Link> for a real figure.
      </div>
    </>
  );
}

// ─── Data health ──────────────────────────────────────────────

const SEVERITY: Record<Finding['severity'], { label: string; icon: string; bg: string; fg: string }> = {
  serious: { label: 'Fix', icon: '!', bg: '#dc3c3d', fg: '#fff' },
  warn: { label: 'Check', icon: '!', bg: '#fbb315', fg: '#0a0a0a' },
  info: { label: 'Note', icon: 'i', bg: '#deded9', fg: '#0a0a0a' },
};

function Findings({ findings }: { findings: Finding[] }) {
  if (!findings.length) {
    return <div className="text-[12px] text-ink-900 mt-2"><span className="text-accent-dim font-bold">✓</span> No issues found. Your data is complete and current.</div>;
  }
  return (
    <ul className="mt-1">
      {findings.map(f => {
        const s = SEVERITY[f.severity];
        return (
          <li key={f.id} className="flex gap-3 py-2.5 border-t border-paper-200 first:border-t-0">
            <span className="inline-flex items-center gap-1.5 w-16 shrink-0 text-[10px] font-bold text-ink-900 pt-0.5">
              <span className="w-4 h-4 rounded-full grid place-items-center text-[10px]" style={{ background: s.bg, color: s.fg }}>{s.icon}</span>
              {s.label}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold text-ink-900">{f.title}</div>
              <div className="text-[11px] text-ink-500 leading-relaxed">{f.detail}</div>
            </div>
            {f.fix && <Link to={f.fix.to} className="btn-ghost text-[10px] px-2 py-0.5 self-start shrink-0">{f.fix.label}</Link>}
          </li>
        );
      })}
    </ul>
  );
}

function Coverage({ counts }: { counts: [string, number][] }) {
  const max = Math.max(1, ...counts.map(c => c[1]));
  return (
    <ul className="mt-2 space-y-1.5">
      {counts.map(([label, n]) => (
        <li key={label} className="grid grid-cols-[1fr_auto] gap-x-2 items-center text-[11px]">
          <span className={n ? 'text-ink-900' : 'text-ink-200'}>{label}</span>
          <span className={`tabular font-semibold ${n ? 'text-ink-900' : 'text-ink-200'}`}>{n || 'empty'}</span>
          <div className="col-span-2"><Bar value={n} max={max} tone="info" height={4} /></div>
        </li>
      ))}
    </ul>
  );
}

function ActivityHeatmap({ activity, today }: { activity: Map<string, number>; today: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const WEEKS = 26;
  const end = isoToMs(today);
  const start = end - ((WEEKS - 1) * 7 + new Date(end).getUTCDay()) * DAY_MS;
  const cols = Array.from({ length: WEEKS }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const t = start + (w * 7 + d) * DAY_MS;
      return t > end ? null : msToISO(t);
    }));
  const shade = (n: number) => SEQ[n === 0 ? 0 : n === 1 ? 1 : n === 2 ? 2 : n <= 4 ? 3 : 4];

  const windowStart = msToISO(start);
  const inWindow = [...activity.keys()].filter(d => d >= windowStart && d <= today).sort();
  const allDays = [...activity.keys()].filter(d => d <= today).sort();
  let longest = 0;
  for (let i = 1; i < allDays.length; i++) longest = Math.max(longest, daysBetween(allDays[i - 1], allDays[i]));
  const sinceLast = allDays.length ? daysBetween(allDays[allDays.length - 1], today) : null;
  if (sinceLast != null) longest = Math.max(longest, sinceLast);

  return (
    <div className="mt-2">
      <div className="overflow-x-auto">
        <div className="inline-flex flex-col gap-1">
          <div className="flex gap-[3px] text-[9px] text-ink-200 h-3">
            {cols.map((col, w) => {
              const firstOfMonth = col.find(d => d?.slice(8) === '01');
              const label = firstOfMonth
                ? new Date(isoToMs(firstOfMonth)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }) : '';
              return <div key={w} className="w-3 overflow-visible whitespace-nowrap">{label}</div>;
            })}
          </div>
          <div className="flex gap-[3px]" onMouseLeave={() => setHover(null)}>
            {cols.map((col, w) => (
              <div key={w} className="flex flex-col gap-[3px]">
                {col.map((d, i) => d
                  ? <div key={i} className="w-3 h-3 rounded-[3px] cursor-default"
                      style={{ background: shade(activity.get(d) ?? 0), outline: d === today ? '1px solid #71717a' : undefined }}
                      onMouseEnter={() => setHover(d)} />
                  : <div key={i} className="w-3 h-3" />)}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 mt-2 text-[10px] text-ink-500">
        <span className="tabular">
          {hover
            ? `${shortDate(hover, true)} · ${activity.get(hover) ?? 0} record${(activity.get(hover) ?? 0) === 1 ? '' : 's'}`
            : `${inWindow.length} active day${inWindow.length === 1 ? '' : 's'} in 26 weeks${sinceLast != null ? ` · ${sinceLast} days since the last · longest gap ${longest} days` : ''}`}
        </span>
        <span className="inline-flex items-center gap-1">
          Less {SEQ.map(c => <span key={c} className="w-2.5 h-2.5 rounded-[2px]" style={{ background: c }} />)} More
        </span>
      </div>
    </div>
  );
}
