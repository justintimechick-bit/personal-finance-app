// One panel per part of your money: Liquid, Invested, Debt, Credit cards.
// Each answers three questions: what is this total, what is it made of, and
// how has it moved over the selected range?

import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Cell, Money, Tag, useMaskedFmt } from '../../components/UI';
import { monthlyExpenseTotal } from '../../core/calc';
import {
  DAY_MS, INVESTED_TYPES, categoryHoldings, composition, extremes, foldHoldings, holdingStats, metricChange, monthLabel,
  monthlyInterest, observedEnd, paydayContributions, payoffDate, perMonth, shortDate, timeWeightedMean, trailingMean,
} from '../../core/insights';
import type { CategoryKey, Composition, CompositionRow, Holding, HoldingStat, MetricKey, TrendWindow } from '../../core/insights';
import type { Account, BalanceEntry, FixedExpense, Liability, PaycheckEvent } from '../../types';
import {
  C, Delta, Empty, Legend, SERIES, TipBox, maxAbsOf, moneyAxisProps, pct, rowNote, staleArea, timeAxisProps, useMoneyScale, windowSpan,
} from './kit';
import type { TipProps } from './kit';

interface Spec {
  title: string;
  metric: MetricKey;
  goodWhen: 'up' | 'down';
  definition: string;
  listTitle: string;
  none: string;
  help: ReactNode;
}

const SPEC: Record<CategoryKey, Spec> = {
  liquid: {
    title: 'Liquid', metric: 'liquid', goodWhen: 'up', listTitle: 'Account',
    definition: 'Checking, HYSA and cash: money you can spend today without selling anything.',
    none: 'No checking, HYSA or cash accounts yet.',
    help: <>
      <p><strong>Liquid</strong> adds up every account typed <strong>Checking</strong>, <strong>HYSA</strong> or <strong>Cash</strong>. It’s the same figure as the Dashboard’s Liquid tile.</p>
      <p>Each colored band is one account, stacked to make the total. Checking sits on top because it swings the most with paychecks and spending.</p>
      <p>Not counted: Roth IRA and brokerage (those are Invested) and accounts typed Other. <strong>Runway</strong> divides Liquid by your monthly fixed expenses.</p>
    </>,
  },
  invested: {
    title: 'Invested', metric: 'invested', goodWhen: 'up', listTitle: 'Account',
    definition: 'Roth IRA and brokerage: long-term money. It moves with what you put in and with the market.',
    none: 'No accounts typed Roth IRA or brokerage yet.',
    help: <>
      <p><strong>Invested</strong> adds up every account typed <strong>Roth IRA</strong> or <strong>Brokerage</strong>. It’s the same figure as the Dashboard’s Invested tile.</p>
      <p>Its change has two sources. <strong>Contributed</strong> counts Payday allocations into these accounts during the range. <strong>Market &amp; other</strong> is everything else: gains, losses, dividends, and any transfers you didn’t log on Payday.</p>
    </>,
  },
  debt: {
    title: 'Debt', metric: 'debt', goodWhen: 'down', listTitle: 'Debt',
    definition: 'Every active loan and credit card balance: everything you owe.',
    none: 'No active debt. Nothing owed.',
    help: <>
      <p><strong>Debt</strong> adds up every active liability, loans and credit cards alike. It’s the Dashboard’s Debt tile.</p>
      <p>Credit cards are one band here; the next panel breaks them out card by card. A paid-off debt keeps its history so you can see it reach zero. A debt you switch off on Accounts stops counting.</p>
      <p><strong>Pace</strong> is the average change per month across the range. <strong>Loans paid off</strong> projects the loans’ pace forward in a straight line; interest and new borrowing will move it. <strong>Interest</strong> estimates what your loans accrue each month at today’s balances and APRs.</p>
    </>,
  },
  credit: {
    title: 'Credit cards', metric: 'credit', goodWhen: 'down', listTitle: 'Card',
    definition: 'The credit-card part of Debt. Balances climb as you spend and drop when a payment posts.',
    none: 'No credit cards on file.',
    help: <>
      <p>The <strong>credit-card</strong> part of Debt: every active liability typed credit card.</p>
      <p>A sawtooth is normal: spending pushes the balance up and each payment drops it. The trend to watch is the low points. If the balance never gets back near zero, you’re carrying debt from month to month and paying interest on it.</p>
      <p><strong>Average</strong> weights each balance by how long it lasted. <strong>Peak</strong> and <strong>Lowest</strong> are the extremes within the range.</p>
    </>,
  },
};

interface Fact { label: string; value: ReactNode; sub: ReactNode }

export function CategoryPanel({ cat, window: w, accounts, liabilities, history, expenses, paychecks }: {
  cat: CategoryKey; window: TrendWindow; accounts: Account[]; liabilities: Liability[]; history: BalanceEntry[];
  expenses: FixedExpense[]; paychecks: PaycheckEvent[];
}) {
  const spec = SPEC[cat];
  const fmt = useMaskedFmt();
  const money = (n: number, sign = false) => fmt(n, { showCents: false, showSign: sign });
  const holdings = useMemo(() => foldHoldings(categoryHoldings(cat, accounts, liabilities, history)), [cat, accounts, liabilities, history]);
  const comp = useMemo(() => composition(holdings, w, spec.metric), [holdings, w, spec.metric]);
  // Card balances saw up and down with every statement; a 30-day average shows the level they really sit at.
  const trend = useMemo(() => (cat === 'credit' ? trailingMean(comp.rows, i => comp.rows[i].total, 30) : null), [cat, comp]);
  // Colors follow the stack order, which never depends on the range — so an account keeps its color as you switch ranges.
  const colorOf = new Map(holdings.map((h, i) => [h.key, h.key === 'more' ? C.fold : SERIES[i % SERIES.length]]));
  const stats = holdingStats(holdings, comp);
  const live = w.rows[w.rows.length - 1];
  const now = (live[spec.metric] as number | null) ?? 0;
  const change = w.rows.length > 1 ? metricChange(w.rows, spec.metric) : null;
  const facts = categoryFacts(cat, { w, accounts, liabilities, expenses, paychecks, now, change, money });
  const notes = footnotes(cat, { w, comp, trend, holdings, accounts, liabilities, money });

  return (
    <Cell className="min-w-0" helpTitle={spec.title} help={spec.help}>
      {/* Jump target, offset so the sticky range bar doesn't cover the panel's top. */}
      <div id={cat} className="absolute -top-14" aria-hidden />
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-3 pr-7">
        <div className="min-w-0 max-w-[480px]">
          <Tag>{spec.title}</Tag>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 mt-1">
            <span className="num-lg normal-nums text-ink-900"><Money amount={now} showCents={false} className="normal-nums" /></span>
            {change && <span className="text-[12px]"><Delta value={change.delta} goodWhen={spec.goodWhen} pctChange={change.pct} /></span>}
          </div>
          <p className="text-[11px] text-ink-500 mt-1 leading-relaxed">{spec.definition}</p>
        </div>
        {holdings.length > 0 && (
          <dl className="grid grid-cols-3 gap-x-6 gap-y-2 min-w-0">
            {facts.map(f => (
              <div key={f.label} className="min-w-0">
                <dt className="tag">{f.label}</dt>
                <dd className="num-sm normal-nums text-ink-900 mt-0.5 whitespace-nowrap">{f.value}</dd>
                <dd className="text-[10px] text-ink-200 leading-snug">{f.sub}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      {holdings.length === 0 ? (
        <div className="text-[11px] text-ink-500 mt-3">{spec.none}</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-x-6 gap-y-4 mt-4">
          <div className="lg:col-span-3 min-w-0">
            {w.rows.length < 2
              ? <Empty title="Not enough history yet">This chart starts with your second snapshot.</Empty>
              : <CompositionChart comp={comp} holdings={holdings} colorOf={colorOf} w={w} trend={trend} />}
          </div>
          <div className="lg:col-span-2 min-w-0">
            <HoldingList stats={stats} colorOf={colorOf} goodWhen={spec.goodWhen} title={spec.listTitle} showRest={comp.maxRest >= 1} />
            {notes.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {notes.map((n, i) => <p key={i} className="text-[10px] text-ink-500 leading-relaxed">{n}</p>)}
              </div>
            )}
          </div>
        </div>
      )}
    </Cell>
  );
}

// ─── Facts ────────────────────────────────────────────────────

function categoryFacts(cat: CategoryKey, d: {
  w: TrendWindow; accounts: Account[]; liabilities: Liability[]; expenses: FixedExpense[]; paychecks: PaycheckEvent[];
  now: number; change: ReturnType<typeof metricChange>; money: (n: number, sign?: boolean) => string;
}): Fact[] {
  const { w, money, change, now } = d;
  const metric = SPEC[cat].metric;
  const ex = extremes(w.rows, metric);
  const high: Fact = { label: 'High', value: ex ? money(ex.high.value) : '—', sub: ex ? shortDate(ex.high.date, true) : 'in this range' };

  if (cat === 'liquid') {
    const monthlyOut = monthlyExpenseTotal(d.expenses);
    return [
      high,
      { label: 'Low', value: ex ? money(ex.low.value) : '—', sub: ex ? shortDate(ex.low.date, true) : 'in this range' },
      monthlyOut > 0
        ? { label: 'Runway', value: `${(now / monthlyOut).toFixed(1)} mo`, sub: `of ${money(monthlyOut)}/mo fixed costs` }
        : { label: 'Runway', value: '—', sub: <Link to="/manage" className="underline">Add fixed expenses</Link> },
    ];
  }

  if (cat === 'invested') {
    const names = new Set(d.accounts.filter(a => INVESTED_TYPES.includes(a.type)).map(a => a.name));
    const contributed = paydayContributions(d.paychecks, names, w.start, w.today);
    const market = change ? change.delta - contributed : null;
    return [
      { label: 'Contributed', value: money(contributed), sub: 'logged on Payday' },
      { label: 'Market & other', value: market == null ? '—' : money(market, true), sub: 'gains, losses, unlogged moves' },
      high,
    ];
  }

  if (cat === 'debt') {
    // Rates use the observed span only: after the last snapshot nothing was measured.
    const until = observedEnd(w);
    const pace = change ? perMonth(change, until) : null;
    // Project loans only: card balances swing with spending and would make the straight line meaningless.
    const known = w.rows.filter(r => r.credit != null && r.date <= until);
    const first = known[0], last = known[known.length - 1];
    const live = w.rows[w.rows.length - 1];
    const loansNow = live.credit != null ? live.debt - live.credit : now;
    const loanPace = first && last && first !== last
      ? perMonth({ from: 0, to: 0, pct: null, fromDate: first.date, delta: (last.debt - last.credit!) - (first.debt - first.credit!) }, last.date)
      : null;
    const done = loanPace != null ? payoffDate(loansNow, -loanPace, w.today) : null;
    const interest = monthlyInterest(d.liabilities);
    const flat = pace != null && Math.abs(pace) < 1;
    return [
      {
        label: 'Pace',
        value: pace == null || flat ? '—' : `${pace < 0 ? '↓' : '↑'} ${money(Math.abs(pace))}/mo`,
        sub: pace == null ? 'needs 6+ weeks of updates' : flat ? 'flat' : pace < 0 ? 'paid down per month' : 'added per month',
      },
      {
        label: 'Loans paid off',
        value: done ? monthLabel(done) : '—',
        sub: done ? 'at this pace' : loansNow <= 0 ? 'no loan balances' : loanPace == null ? 'needs 6+ weeks of updates' : 'not shrinking at this pace',
      },
      { label: 'Interest', value: `${money(interest.loans)}/mo`, sub: 'on loans, at today’s APRs' },
    ];
  }

  const avg = timeWeightedMean(w.rows, 'credit');
  return [
    { label: 'Average', value: avg == null ? '—' : money(avg), sub: 'balance over this range' },
    { label: 'Peak', value: ex ? money(ex.high.value) : '—', sub: ex ? shortDate(ex.high.date, true) : 'in this range' },
    { label: 'Lowest', value: ex ? money(ex.low.value) : '—', sub: ex ? shortDate(ex.low.date, true) : 'in this range' },
  ];
}

function footnotes(cat: CategoryKey, d: {
  w: TrendWindow; comp: Composition; trend: (number | null)[] | null; holdings: Holding[]; accounts: Account[]; liabilities: Liability[];
  money: (n: number, sign?: boolean) => string;
}): ReactNode[] {
  const { w, comp, trend, money } = d;
  const out: ReactNode[] = [];
  if (trend && comp.rows.length > 1) {
    // First full 30-day average in the range vs. the one at the last real snapshot —
    // after that, balances are only assumed, so "now" would just echo the last value.
    const first = comp.rows.findIndex(r => r.t - comp.rows[0].t >= 30 * DAY_MS);
    const stale = !!w.lastSnapshot && w.lastSnapshot < w.today;
    let end = trend.length - 1;
    if (stale) while (end > 0 && comp.rows[end].date > w.lastSnapshot!) end--;
    const a = trend[first >= 0 ? first : 0], b = trend[end];
    if (a != null && b != null && end > (first >= 0 ? first : 0) && Math.abs(b - a) >= 1) {
      out.push(<>
        Typical balance (30-day average) {b > a ? 'rose' : 'fell'} from about <strong className="text-ink-900">{money(a)}</strong> early
        in this range to <strong className="text-ink-900">{money(b)}</strong> {stale ? `by ${shortDate(w.lastSnapshot!)}` : 'now'}.
      </>);
    }
  }
  if (cat === 'liquid' || cat === 'invested') {
    const other = d.accounts.filter(a => a.type === 'other' && a.balance !== 0);
    if (other.length) out.push(<>
      {other.map(a => `${a.name} (${money(a.balance)})`).join(', ')} {other.length === 1 ? 'is' : 'are'} typed Other, so {other.length === 1 ? 'it counts' : 'they count'} toward net worth but not here.{' '}
      <Link to="/accounts" className="underline">Set a type</Link>
    </>);
  }
  if (cat === 'debt') {
    const off = d.liabilities.filter(l => !l.isActive && l.balance > 0);
    if (off.length) out.push(`Switched off, so not counted: ${off.map(l => `${l.name} (${money(l.balance)})`).join(', ')}.`);
  }
  if (cat === 'credit') {
    const interest = monthlyInterest(d.liabilities).cards;
    const now = (w.rows[w.rows.length - 1].credit ?? 0);
    if (now > 0 && interest > 0) out.push(`Paid in full every month, cards charge no interest. Carrying today’s ${money(now)} instead would cost about ${money(interest)} a month at your cards’ APRs.`);
    out.push('Card balances are part of Debt above.');
  }
  if (comp.maxRest >= 1) {
    // Name the cause: records that start partway through the range, or money from an account that's gone.
    const lateStarts = d.holdings.map(h => h.firstDate).filter((f): f is string => !!f && f > w.start).sort();
    const lastGap = [...comp.rows].reverse().find(r => r.rest >= 0.5)?.date;
    const latest = lateStarts[lateStarts.length - 1];
    out.push(latest && lastGap && lastGap < latest
      ? `Some account records start partway through this range (the last on ${shortDate(latest, true)}). Until each one’s first record, its balance sits in the gray band, and its change shows as “—”.`
      : 'The gray band is money in the recorded totals that today’s accounts don’t explain, usually an account that has since been removed.');
  }
  if (comp.overshoot) out.push('On some days these accounts add up to more than the total recorded then, usually because an account was retyped. The dark line is the total as recorded.');
  return out;
}

// ─── Chart ────────────────────────────────────────────────────

const TREND_INK = '#3f3f46';

function CompositionChart({ comp, holdings, colorOf, w, trend }: {
  comp: Composition; holdings: Holding[]; colorOf: Map<string, string>; w: TrendWindow; trend: (number | null)[] | null;
}) {
  const fmt = useMaskedFmt();
  const money = (n: number) => fmt(n, { showCents: false });
  // The stacked "not itemized" band can't go negative; an overshoot is drawn as the recorded-total line instead.
  const rows = comp.rows.map((r, i) => ({ ...r, restPos: Math.max(0, r.rest), avg30: trend?.[i] ?? null }) as CompositionRow);
  const stackMax = rows.reduce((m, r) => Math.max(m, holdings.reduce((s, h) => s + Math.max(0, (r[h.key] as number) ?? 0), 0) + Math.max(0, r.rest)), 0);
  const scale = useMoneyScale(0, Math.max(stackMax, maxAbsOf(rows, ['total'])));
  const [min, max] = windowSpan(w);
  const showRest = comp.maxRest >= 1;

  return (
    <>
    <div className="h-[230px]">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 14, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={C.grid} />
          <XAxis {...timeAxisProps(min, max)} />
          <YAxis {...moneyAxisProps} {...scale} />
          <Tooltip
            cursor={{ stroke: C.base, strokeWidth: 1 }}
            content={({ active, payload }: TipProps) => {
              const r = active ? payload?.[0]?.payload : undefined;
              if (!r) return null;
              // Top band first, matching the stack as drawn.
              const parts = [...holdings].reverse()
                .filter(h => Math.abs((r[h.key] as number) ?? 0) >= 0.005)
                .map(h => ({ name: h.name, value: money(r[h.key]), color: colorOf.get(h.key) }));
              return <TipBox title={shortDate(r.date, true)} note={rowNote(r, w)} rows={[
                { name: 'Total', value: money(r.total ?? 0), strong: true },
                ...(r.avg30 != null ? [{ name: '30-day average', value: money(r.avg30), color: TREND_INK }] : []),
                ...(r.rest ? [{ name: 'Not itemized', value: money(r.rest), color: C.muted }] : []),
                ...parts,
              ]} />;
            }}
          />
          {holdings.map(h => (
            <Area key={h.key} dataKey={h.key} name={h.name} stackId="s" type="stepAfter"
              stroke={colorOf.get(h.key)} strokeWidth={1.5} fill={colorOf.get(h.key)} fillOpacity={0.28}
              activeDot={false} isAnimationActive={false} />
          ))}
          {showRest && (
            <Area dataKey="restPos" name="Not itemized" stackId="s" type="stepAfter" stroke={C.fold} strokeWidth={1}
              fill={C.muted} fillOpacity={0.6} activeDot={false} isAnimationActive={false} />
          )}
          {comp.overshoot && (
            <Line dataKey="total" name="Recorded total" type="stepAfter" stroke={TREND_INK} strokeWidth={1.5} dot={false} activeDot={false} isAnimationActive={false} />
          )}
          {trend && (
            <Line dataKey="avg30" name="30-day average" type="monotone" stroke={TREND_INK} strokeWidth={2} dot={false} activeDot={false}
              connectNulls isAnimationActive={false} />
          )}
          {staleArea(w)}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    {trend && <Legend items={[['30-day average', TREND_INK, true]]} />}
    </>
  );
}

// ─── What's in it ─────────────────────────────────────────────

function HoldingList({ stats, colorOf, goodWhen, title, showRest }: {
  stats: HoldingStat[]; colorOf: Map<string, string>; goodWhen: 'up' | 'down'; title: string; showRest: boolean;
}) {
  const fmt = useMaskedFmt();
  return (
    <div role="table" aria-label={`${title}s in this total`}>
      <div role="row" className="grid grid-cols-[1fr_auto_88px] gap-x-3 text-[10px] font-medium text-ink-200 pb-1 border-b border-paper-200">
        <span role="columnheader">{title}</span>
        <span role="columnheader" className="text-right">Now</span>
        <span role="columnheader" className="text-right">Change</span>
      </div>
      {stats.map(s => (
        <div role="row" key={s.holding.key} className="grid grid-cols-[1fr_auto_88px] gap-x-3 items-center py-1.5 border-b border-paper-200 last:border-b-0">
          <div role="cell" className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-[3px] shrink-0" style={{ background: colorOf.get(s.holding.key) }} />
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-ink-900 truncate" title={s.holding.name}>{s.holding.name}</div>
              <div className="text-[10px] text-ink-200 truncate" title={s.holding.detail}>
                {s.holding.detail}{s.share > 0 && ` · ${pct(s.share)}`}
                {s.isNew && (s.change == null && s.holding.firstDate ? ` · first recorded ${shortDate(s.holding.firstDate)}` : ' · new in range')}
              </div>
            </div>
          </div>
          <div role="cell" className="text-[11px] font-semibold text-ink-900 tabular text-right">{fmt(s.current, { showCents: false })}</div>
          <div role="cell" className="text-[11px] text-right">
            {s.change == null
              ? <span className="text-ink-200" title="No balance on record at the start of this range">—</span>
              : <Delta value={s.change} goodWhen={goodWhen} />}
          </div>
        </div>
      ))}
      {showRest && (
        <div role="row" className="flex items-center gap-2 pt-1.5 text-[10px] text-ink-200">
          <span className="w-2.5 h-2.5 rounded-[3px] shrink-0" style={{ background: C.muted }} />
          Not itemized (see note)
        </div>
      )}
    </div>
  );
}
