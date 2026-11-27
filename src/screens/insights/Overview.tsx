// Top of the trends area: the range control every trend chart follows, the
// headline tiles, and the net-worth story (level over time + what moved it).

import { Fragment, useState } from 'react';
import {
  Area, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Cell, Money, Tag, useMaskedFmt } from '../../components/UI';
import {
  RANGE_KEYS, RANGE_NAME, isoToMs, metricChange, netWorthMoves, observedEnd, perMonth, sampleSeries, shortDate, zeroCrossing,
} from '../../core/insights';
import type { MetricKey, RangeKey, TrendRow, TrendWindow } from '../../core/insights';
import {
  C, Delta, Empty, Legend, Segmented, TipBox, TrendSpark, jumpTo, moneyAxisProps, rowNote, snapshotDot,
  staleArea, timeAxisProps, useMoneyScale, windowSpan,
} from './kit';
import type { TipProps } from './kit';

// ─── Range bar ────────────────────────────────────────────────

/**
 * Sticky while the trend section is on screen; it scopes everything inside that section.
 * Pinned at -16px with 16px of top padding so it covers the scroll container's own padding.
 */
export function RangeBar({ range, onChange, window: w }: { range: RangeKey; onChange: (r: RangeKey) => void; window: TrendWindow }) {
  return (
    <div className="sticky -top-4 z-20 -mx-1 px-1 pt-3 pb-2 bg-paper-50 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Segmented label="Time range" value={range} onChange={onChange} options={RANGE_KEYS.map(k => ({ value: k, label: k }))} />
      <span className="text-[11px] text-ink-200">
        <span className="font-semibold text-ink-500">{RANGE_NAME[range]}</span>
        {' · '}changes since {shortDate(w.start, true)}
        {w.clipped && ' (your first snapshot)'}
      </span>
    </div>
  );
}

// ─── Headline tiles ───────────────────────────────────────────

const TILES: { key: MetricKey; label: string; goodWhen: 'up' | 'down'; target: string }[] = [
  { key: 'netWorth', label: 'Net worth', goodWhen: 'up', target: 'nw' },
  { key: 'liquid', label: 'Liquid', goodWhen: 'up', target: 'liquid' },
  { key: 'invested', label: 'Invested', goodWhen: 'up', target: 'invested' },
  { key: 'debt', label: 'Debt', goodWhen: 'down', target: 'debt' },
  { key: 'credit', label: 'Credit cards', goodWhen: 'down', target: 'credit' },
];

export function KpiStrip({ window: w }: { window: TrendWindow }) {
  const now = w.rows[w.rows.length - 1];
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
      {TILES.map(k => {
        const hero = k.key === 'netWorth';
        const ch = metricChange(w.rows, k.key);
        const value = now[k.key];
        return (
          <button
            key={k.key}
            type="button"
            onClick={() => jumpTo(k.target)}
            title={`Jump to ${k.label}`}
            className={`cell cell-pad-sm text-left flex flex-col gap-1 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
              hero ? 'cell-green col-span-2 sm:col-span-1 hover:brightness-[0.97]' : 'hover:border-paper-400 hover:bg-paper-50'
            }`}
          >
            <span className={hero ? 'tag-on-green' : 'tag'}>{k.label}</span>
            <span className={`num-md normal-nums ${hero ? 'text-black' : 'text-ink-900'}`}>
              {value == null ? '—' : <Money amount={value} showCents={false} className="normal-nums" />}
            </span>
            {/* Wraps the sparkline under the change on narrow tiles instead of overlapping it. */}
            <span className="flex flex-wrap items-end justify-between gap-x-2 gap-y-1 text-[11px] min-h-[28px]">
              <span className="min-w-0">
                {ch && w.rows.length > 1
                  // Percent change means nothing when the start is zero or negative (net worth often is).
                  ? <Delta value={ch.delta} goodWhen={k.goodWhen} pctChange={k.key === 'netWorth' ? null : ch.pct} onGreen={hero} />
                  : <span className={hero ? 'text-black/60' : 'text-ink-200'}>No history yet</span>}
              </span>
              <span className="ml-auto"><TrendSpark data={sampleSeries(w.rows, k.key)} onGreen={hero} /></span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ─── Net worth over time ──────────────────────────────────────

/** Direct label at a line's right end only — the value the reader came for. */
const endLabel = (text: (v: number) => string, last: number) => (p: { x?: number; y?: number; index?: number; value?: number }) =>
  p.index === last && p.x != null && p.y != null && p.value != null
    ? <text key="end" x={p.x + 6} y={p.y} dy={3.5} fontSize={10} fontWeight={600} fill="#3f3f46">{text(p.value)}</text>
    : <g key={p.index} />;

export function NetWorthTrend({ window: w }: { window: TrendWindow }) {
  const [view, setView] = useState<'net' | 'split'>('net');
  const fmt = useMaskedFmt();
  const rows = w.rows;
  const drawn = rows.flatMap(r => (view === 'net' ? [r.netWorth] : [r.assets, r.debt]));
  // The net view fills to $0, so its axis always includes zero.
  const scale = useMoneyScale(Math.min(0, ...drawn), Math.max(0, ...drawn));
  const axis = scale.tickFormatter;
  const [min, max] = windowSpan(w);
  const change = metricChange(rows, 'netWorth');
  const monthly = change ? perMonth(change, observedEnd(w)) : null;
  const crossed = view === 'net' ? zeroCrossing(rows) : null;
  const dots = rows.filter(r => r.kind === 'snapshot').length <= 40;
  const last = rows.length - 1;
  const money = (n: number) => fmt(n, { showCents: false });

  return (
    <Cell
      className="xl:col-span-2 min-w-0 flex flex-col"
      helpTitle="Net Worth Over Time"
      help={<>
        <p><strong>Net worth</strong> = everything you own (every account) minus everything you owe (every active debt).</p>
        <p>Each step is a snapshot — the app records one on any day a balance changes. Balances hold flat between snapshots, so the line is drawn as steps. The faded stretch at the end means no updates since the last snapshot; today’s value uses your current balances.</p>
        <p><strong>Assets &amp; debt</strong> shows the two halves separately: net worth is the gap between the lines.</p>
      </>}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pr-7">
        <Tag>Net worth over time</Tag>
        <Segmented label="Chart view" value={view} onChange={setView}
          options={[{ value: 'net', label: 'Net worth' }, { value: 'split', label: 'Assets & debt' }]} />
      </div>
      <div className="text-[11px] text-ink-500 mt-1.5 min-h-[16px]">
        {change && rows.length > 1 && (
          <>
            <Delta value={change.delta} /> since {shortDate(change.fromDate, true)}
            {monthly != null && Math.abs(monthly) >= 1 && <> · about {money(Math.abs(monthly))} a month {monthly >= 0 ? 'added' : 'lost'}</>}
          </>
        )}
      </div>
      {rows.length < 2 ? (
        <Empty title="Not enough history yet">Snapshots are recorded whenever a balance changes — the chart starts with your second.</Empty>
      ) : (
        <div className="h-[260px] mt-2">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={rows} margin={{ top: 16, right: view === 'net' ? 52 : 76, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={C.grid} />
              <XAxis {...timeAxisProps(min, max)} />
              <YAxis {...moneyAxisProps} {...scale} />
              {view === 'net' && rows.some(r => r.netWorth < 0) && <ReferenceLine y={0} stroke={C.base} />}
              <Tooltip
                cursor={{ stroke: C.base, strokeWidth: 1 }}
                content={({ active, payload }: TipProps) => {
                  const r: TrendRow | undefined = active ? payload?.[0]?.payload : undefined;
                  if (!r) return null;
                  return <TipBox title={shortDate(r.date, true)} note={rowNote(r, w)} rows={[
                    { name: 'Net worth', value: money(r.netWorth), color: view === 'net' ? C.net : undefined, strong: true },
                    { name: 'Assets', value: money(r.assets), color: view === 'split' ? C.up : undefined },
                    { name: 'Debt', value: money(r.debt), color: view === 'split' ? C.down : undefined },
                  ]} />;
                }}
              />
              {view === 'net' && (
                <Area dataKey="netWorth" name="Net worth" type="stepAfter" stroke={C.net} strokeWidth={2} fill={C.net} fillOpacity={0.08}
                  baseValue={0} dot={dots ? snapshotDot(C.net) : false} activeDot={{ r: 4, fill: C.net, stroke: '#fff', strokeWidth: 2 }}
                  label={endLabel(v => axis(v), last)} isAnimationActive={false} />
              )}
              {view === 'split' && (
                <Line dataKey="assets" name="Assets" type="stepAfter" stroke={C.up} strokeWidth={2} dot={dots ? snapshotDot(C.up) : false}
                  activeDot={{ r: 4, fill: C.up, stroke: '#fff', strokeWidth: 2 }} label={endLabel(v => `Assets ${axis(v)}`, last)} isAnimationActive={false} />
              )}
              {view === 'split' && (
                <Line dataKey="debt" name="Debt" type="stepAfter" stroke={C.down} strokeWidth={2} dot={dots ? snapshotDot(C.down) : false}
                  activeDot={{ r: 4, fill: C.down, stroke: '#fff', strokeWidth: 2 }} label={endLabel(v => `Debt ${axis(v)}`, last)} isAnimationActive={false} />
              )}
              {crossed && (
                // Label sits below-right of the dot: after crossing, the line is above $0, so that corner stays clear.
                <ReferenceDot x={isoToMs(crossed)} y={0} r={4} fill={C.net} stroke="#fff" strokeWidth={2}
                  label={{
                    content: (p: { viewBox?: unknown }) => {
                      // Cartesian chart, so the viewBox is the dot's box: { x, y, width, height }.
                      const b = (p.viewBox ?? {}) as { x?: number; y?: number; width?: number; height?: number };
                      return (
                        <text x={(b.x ?? 0) + (b.width ?? 0) + 4} y={(b.y ?? 0) + (b.height ?? 0) + 11} fontSize={10} fill="#52525b">
                          {`Above $0 since ${shortDate(crossed, true)}`}
                        </text>
                      );
                    },
                  }} />
              )}
              {staleArea(w)}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      {view === 'split' && rows.length > 1 && <Legend items={[['Assets', C.up, true], ['Debt', C.down, true]]} />}
    </Cell>
  );
}

// ─── What moved it ────────────────────────────────────────────

export function WhatMoved({ window: w }: { window: TrendWindow }) {
  const fmt = useMaskedFmt();
  const money = (n: number, sign = false) => fmt(n, { showCents: false, showSign: sign });
  const steps = netWorthMoves(w.rows);
  const vals = steps.flatMap(s => [s.from, s.to]);
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const x = (v: number) => ((v - lo) / (hi - lo || 1)) * 100;
  const drivers = steps.filter(s => s.kind === 'step');
  const best = drivers.reduce<typeof drivers[number] | null>((a, s) => (s.delta > 0 && (!a || s.delta > a.delta) ? s : a), null);
  const worst = drivers.reduce<typeof drivers[number] | null>((a, s) => (s.delta < 0 && (!a || s.delta < a.delta) ? s : a), null);
  const total = steps.length ? steps[steps.length - 1].to - steps[0].to : 0;

  return (
    <Cell
      className="min-w-0"
      helpTitle="What Moved Your Net Worth"
      help={<>
        <p>Walks from your net worth at the start of the range to today. Each row is how much that part of your money <strong>added to</strong> (blue) or <strong>took away from</strong> (red) net worth.</p>
        <p>Debt rows are flipped: paying a loan down raises net worth, so it shows as a blue, positive step. Credit cards are split from loans because their balances swing with spending.</p>
        <p>The steps add up exactly to today’s net worth.</p>
      </>}
    >
      <Tag>What moved it</Tag>
      {w.rows.length < 2 ? (
        <Empty title="Nothing to compare yet">This fills in once there’s a second snapshot.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(84px,auto)_1fr_auto] mt-3" role="table" aria-label="Net worth change by category">
            {steps.map((s, i) => {
              const isTotal = s.kind === 'total';
              const a = x(Math.min(s.from, s.to)), b = x(Math.max(s.from, s.to));
              const color = isTotal ? C.net : s.delta > 0 ? C.up : s.delta < 0 ? C.down : C.muted;
              const rightEnd = isTotal ? s.to >= 0 : s.delta >= 0;
              const prev = steps[i - 1];
              return (
                <Fragment key={s.key}>
                  <div role="cell" className="py-1.5 pr-3 min-w-0">
                    <div className={`text-[11px] leading-tight ${isTotal ? 'font-bold' : 'font-semibold'} text-ink-900`}>{s.label}</div>
                    <div className="text-[10px] text-ink-200 leading-tight">{s.key === 'end' ? 'today' : s.note}</div>
                  </div>
                  <div role="cell" className="relative min-w-[80px]" aria-hidden>
                    <div className="absolute inset-y-0 w-px bg-paper-400" style={{ left: `${x(0)}%` }} />
                    {prev && <div className="absolute top-0 h-1/2 w-px bg-ink-100/70" style={{ left: `${x(prev.to)}%` }} />}
                    {i < steps.length - 1 && <div className="absolute bottom-0 h-1/2 w-px bg-ink-100/70" style={{ left: `${x(s.to)}%` }} />}
                    <div
                      className={`absolute top-1/2 -translate-y-1/2 h-3 ${rightEnd ? 'rounded-r-[4px]' : 'rounded-l-[4px]'}`}
                      style={{ left: `${a}%`, width: `max(2px, ${b - a}%)`, background: color }}
                    />
                  </div>
                  <div role="cell" className={`py-1.5 pl-3 text-right text-[11px] tabular whitespace-nowrap self-center ${isTotal ? 'font-bold' : 'font-semibold'} text-ink-900`}>
                    {isTotal ? money(s.to) : money(s.delta, true)}
                  </div>
                </Fragment>
              );
            })}
          </div>
          <div className="text-[10px] text-ink-500 mt-3 leading-relaxed">
            Net worth {total >= 0 ? 'rose' : 'fell'} {money(Math.abs(total))}.
            {best && <> <strong className="text-ink-900">{best.label}</strong> added the most ({money(best.delta, true)}).</>}
            {worst && <> <strong className="text-ink-900">{worst.label}</strong> held it back ({money(worst.delta, true)}).</>}
          </div>
        </>
      )}
    </Cell>
  );
}
