// Every month of your history, year by year. Deliberately outside the range
// control: this is the long view, for comparing months and years.

import { useState } from 'react';
import { Cell, Tag, useMaskedFmt } from '../../components/UI';
import { monthLabel } from '../../core/insights';
import type { MetricKey, MonthCell } from '../../core/insights';
import { useAppUI } from '../../store/useAppStore';
import { BAD_TEXT, DIVERGE, Empty, GOOD_TEXT, Segmented, compactUSD, inkOn } from './kit';

const METRIC: Record<MetricKey, { label: string; goodWhen: 'up' | 'down'; up: string; down: string }> = {
  netWorth: { label: 'Net worth', goodWhen: 'up', up: 'grew', down: 'shrank' },
  liquid: { label: 'Liquid', goodWhen: 'up', up: 'grew', down: 'shrank' },
  invested: { label: 'Invested', goodWhen: 'up', up: 'grew', down: 'shrank' },
  debt: { label: 'Debt', goodWhen: 'down', up: 'grew', down: 'paid down' },
  credit: { label: 'Credit cards', goodWhen: 'down', up: 'rose', down: 'fell' },
};
const ORDER: MetricKey[] = ['netWorth', 'liquid', 'invested', 'debt', 'credit'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const GRID = 'grid grid-cols-[44px_repeat(12,minmax(46px,1fr))_74px_66px] gap-[3px] min-w-[780px]';

export function MonthByMonth({ months }: { months: MonthCell[] }) {
  const [metric, setMetric] = useState<MetricKey>('netWorth');
  const [view, setView] = useState<'grid' | 'table'>('grid');
  const [hover, setHover] = useState<string | null>(null);
  const privacy = useAppUI(s => s.privacyMode);
  const fmt = useMaskedFmt();
  const money = (n: number, sign = false) => fmt(n, { showCents: false, showSign: sign });
  const compact = (n: number) => (privacy ? '•••' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${compactUSD(Math.abs(n))}`);

  const spec = METRIC[metric];
  const byMonth = new Map(months.map(m => [m.month, m]));
  const years = [...new Set(months.map(m => m.year))].sort((a, b) => b - a);
  // Scale to the 90th-percentile move so one outlier month doesn't wash the rest out.
  const mags = months.map(m => m.change[metric]).filter((v): v is number => v != null && v !== 0).map(Math.abs).sort((a, b) => a - b);
  const scale = mags.length ? mags[Math.min(mags.length - 1, Math.floor(mags.length * 0.9))] : 1;
  const step = (v: number) => Math.min(3, Math.floor((Math.abs(v) / (scale || 1)) * 4));
  const isGood = (v: number) => (spec.goodWhen === 'up' ? v > 0 : v < 0);
  const tone = (v: number) => (v === 0 ? 'text-ink-200' : '');
  const toneStyle = (v: number) => (v === 0 ? undefined : { color: isGood(v) ? GOOD_TEXT : BAD_TEXT });
  const hovered = hover ? byMonth.get(hover) : undefined;

  return (
    <Cell
      className="min-w-0"
      helpTitle="Month by Month"
      help={<>
        <p>Each square is one calendar month: how much the selected total changed from the end of the previous month to the end of this one. The current month runs to today.</p>
        <p>Blue means the month helped you (an asset grew or a debt shrank); red means it hurt. Darker is a bigger move, scaled to your typical month so one big month doesn’t wash out the rest. Gray dashes are months with no snapshots, when balances are assumed unchanged.</p>
        <p><strong>Total</strong> adds up the year’s months; <strong>Avg/mo</strong> divides by the months on record, so partial years compare fairly. Switch to <strong>Table</strong> for every month-end value.</p>
      </>}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pr-7">
        <Tag>{view === 'grid' ? `${spec.label} · change each month` : 'Month-end balances'}</Tag>
        <div className="flex flex-wrap items-center gap-2">
          {view === 'grid' && (
            <Segmented label="Metric" value={metric} onChange={setMetric} options={ORDER.map(k => ({ value: k, label: METRIC[k].label }))} />
          )}
          <Segmented label="View" value={view} onChange={setView} options={[{ value: 'grid', label: 'Heatmap' }, { value: 'table', label: 'Table' }]} />
        </div>
      </div>

      {!months.length ? (
        <Empty title="No history yet">Months fill in as snapshots are recorded.</Empty>
      ) : view === 'grid' ? (
        <>
          <div className="overflow-x-auto mt-3 -mx-1 px-1 pb-1">
            <div className={GRID} role="table" aria-label={`${spec.label} change by month`} onMouseLeave={() => setHover(null)}>
              <div role="row" className="contents">
                <span role="columnheader" />
                {MONTHS.map(m => <span role="columnheader" key={m} className="text-[10px] text-ink-200 text-center">{m}</span>)}
                <span role="columnheader" className="text-[10px] text-ink-200 text-right pr-1">Total</span>
                <span role="columnheader" className="text-[10px] text-ink-200 text-right pr-1">Avg/mo</span>
              </div>
              {years.map(y => {
                const cells = MONTHS.map((_, i) => byMonth.get(`${y}-${String(i + 1).padStart(2, '0')}`));
                const vals = cells.map(c => c?.change[metric]).filter((v): v is number => v != null);
                const total = vals.reduce((s, v) => s + v, 0);
                return (
                  <div role="row" key={y} className="contents">
                    <span role="rowheader" className="text-[11px] font-bold text-ink-900 self-center">{y}</span>
                    {cells.map((c, i) => {
                      if (!c) return <span key={i} role="cell" aria-hidden className="h-[30px]" />;
                      const v = c.change[metric];
                      const quiet = !c.observed || v == null;
                      const s = v == null ? 0 : step(v);
                      const fill = quiet || v === 0 ? DIVERGE.mid : isGood(v!) ? DIVERGE.up[s] : DIVERGE.down[s];
                      const label = quiet ? '–' : compact(v!);
                      return (
                        <span
                          key={c.month}
                          role="cell"
                          tabIndex={0}
                          onMouseEnter={() => setHover(c.month)}
                          onFocus={() => setHover(c.month)}
                          onBlur={() => setHover(null)}
                          aria-label={`${monthLabel(c.month)}: ${quiet ? 'no snapshots' : money(v!, true)}`}
                          className={`h-[30px] rounded-[4px] grid place-items-center text-[10px] font-semibold tabular cursor-default outline-none transition-shadow ${
                            hover === c.month ? 'ring-2 ring-ink-900/70' : 'focus-visible:ring-2 focus-visible:ring-ink-900/70'
                          } ${c.partial ? 'ring-1 ring-inset ring-ink-200/60' : ''}`}
                          style={{ background: fill, color: quiet || v === 0 ? '#71717a' : inkOn(s) }}
                        >
                          {label}
                        </span>
                      );
                    })}
                    <span role="cell" className={`text-[11px] font-bold tabular text-right self-center pr-1 ${tone(total)}`} style={toneStyle(total)}>
                      {vals.length ? compact(total) : '–'}
                    </span>
                    <span role="cell" className={`text-[11px] font-semibold tabular text-right self-center pr-1 ${tone(total)}`} style={toneStyle(total)}>
                      {vals.length ? compact(total / vals.length) : '–'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 mt-2 min-h-[18px] text-[10px] text-ink-500">
            <span className="min-w-0">
              {hovered ? <MonthReadout cell={hovered} money={money} /> : 'Hover or tab to a month to see what moved in it.'}
            </span>
            <span className="inline-flex items-center gap-3 shrink-0">
              <span className="inline-flex items-center gap-1">{DIVERGE.up.map(c => <span key={c} className="w-2.5 h-2.5 rounded-[2px]" style={{ background: c }} />)} {spec.goodWhen === 'up' ? spec.up : spec.down}</span>
              <span className="inline-flex items-center gap-1">{DIVERGE.down.map(c => <span key={c} className="w-2.5 h-2.5 rounded-[2px]" style={{ background: c }} />)} {spec.goodWhen === 'up' ? spec.down : spec.up}</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[2px]" style={{ background: DIVERGE.mid }} /> no updates</span>
              <span className="text-ink-200">darker = bigger</span>
            </span>
          </div>
        </>
      ) : (
        <MonthTable months={months} money={money} />
      )}
    </Cell>
  );
}

function MonthReadout({ cell, money }: { cell: MonthCell; money: (n: number, sign?: boolean) => string }) {
  const parts = ORDER.filter(k => k !== 'netWorth' && cell.change[k] != null && Math.abs(cell.change[k]!) >= 0.5);
  return (
    <>
      <strong className="text-ink-900">{monthLabel(cell.month)}{cell.partial && ' (so far)'}</strong>
      {!cell.observed && ' · no snapshots this month'}
      {cell.change.netWorth != null && <> · Net worth {money(cell.change.netWorth, true)}</>}
      {parts.length > 0 && <> ({parts.map(k => `${METRIC[k].label} ${money(cell.change[k]!, true)}`).join(', ')})</>}
      {cell.end.netWorth != null && <> · ended at {money(cell.end.netWorth)}</>}
    </>
  );
}

function MonthTable({ months, money }: { months: MonthCell[]; money: (n: number, sign?: boolean) => string }) {
  const rows = [...months].reverse();
  const val = (v: number | null) => (v == null ? '—' : money(v));
  return (
    <div className="mt-3 max-h-[420px] overflow-auto rounded-lg border border-paper-200">
      <table className="w-full text-[11px] tabular">
        <thead className="sticky top-0 bg-white z-10">
          <tr className="text-ink-200 text-right border-b border-paper-200">
            <th className="font-medium text-left py-1.5 px-2">Month</th>
            <th className="font-medium py-1.5 px-2">Net worth</th>
            <th className="font-medium py-1.5 px-2">Change</th>
            <th className="font-medium py-1.5 px-2">Liquid</th>
            <th className="font-medium py-1.5 px-2">Invested</th>
            <th className="font-medium py-1.5 px-2">Debt</th>
            <th className="font-medium py-1.5 px-2">Credit cards</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(m => {
            const ch = m.change.netWorth;
            return (
              <tr key={m.month} className={`text-right border-b border-paper-100 last:border-b-0 ${m.observed ? 'text-ink-900' : 'text-ink-200'}`}>
                <td className="text-left py-1.5 px-2 font-semibold whitespace-nowrap">
                  {monthLabel(m.month)}
                  {m.partial && <span className="font-normal text-ink-200"> · so far</span>}
                  {!m.observed && <span className="font-normal"> · no updates</span>}
                </td>
                <td className="py-1.5 px-2 font-semibold">{val(m.end.netWorth)}</td>
                <td className="py-1.5 px-2 font-semibold" style={ch && m.observed ? { color: ch > 0 ? GOOD_TEXT : BAD_TEXT } : undefined}>
                  {ch == null ? '—' : money(ch, true)}
                </td>
                <td className="py-1.5 px-2">{val(m.end.liquid)}</td>
                <td className="py-1.5 px-2">{val(m.end.invested)}</td>
                <td className="py-1.5 px-2">{val(m.end.debt)}</td>
                <td className="py-1.5 px-2">{val(m.end.credit)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
