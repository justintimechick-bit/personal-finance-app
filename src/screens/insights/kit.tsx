// Shared chart pieces for the Insights screen: one palette, one tooltip, one
// set of axis rules, so every chart on the page reads the same way.

import type { ReactNode } from 'react';
import { ReferenceArea } from 'recharts';
import { useAppUI } from '../../store/useAppStore';
import { useMaskedFmt } from '../../components/UI';
import { DAY_MS, isoToMs, monthLabel, msToISO, shortDate } from '../../core/insights';
import type { TrendWindow } from '../../core/insights';
import type { AccountType } from '../../types';

// ─── Palette ──────────────────────────────────────────────────
// The dataviz reference palette, checked with its validator on the white cell
// surface: worst adjacent colorblind ΔE 11.8, normal-vision ΔE 20.5. Slots are
// assigned in this order and never cycled. Four slots sit under 3:1 contrast on
// white, so every chart using them also prints its values as text beside it.
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];

export const C = {
  up: '#257de0',     // raised net worth — diverging blue (step 450)
  down: '#d04947',   // lowered net worth — diverging red, lightness-matched to `up`
  net: '#0e3d7e',    // net worth itself: the one emphasised series on the page
  spend: '#f47230',  // fixed expenses
  alt: '#00b894',
  grid: '#ebebea',
  axis: '#71717a',
  base: '#c2c2c2',   // zero line
  muted: '#d4d4d0',  // recorded amount not broken down by account
  fold: '#a1a1aa',   // folded "N more" band
  wash: '#f4f4f3',   // hover wash behind bars
};

/** Diverging scale for monthly change: four steps per arm around a gray midpoint. */
export const DIVERGE = {
  up: ['#b6d5f8', '#6aabf1', '#257de0', '#1757ac'],
  down: ['#f6c3be', '#ea8780', '#d04947', '#9d2b2c'],
  mid: '#efefef',
};
/** Label ink inside a diverging fill: near-black on the two light steps, white on the two dark ones. */
export const inkOn = (step: number) => (step >= 2 ? '#ffffff' : '#0b0b0b');

/** Sequential (activity heat): neutral, then four blue steps. */
export const SEQ = ['#efefef', '#cce3fd', '#84b9f3', '#338ced', '#1757ac'];
/** Ordinal payoff plans: lighter = smaller payment. */
export const ORDINAL = ['#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];

export const TYPE_COLOR: Record<AccountType, string> = {
  checking: SERIES[0], hysa: SERIES[1], cash: SERIES[2], roth_ira: SERIES[3], brokerage: SERIES[4], other: SERIES[5],
};

/** Text inks for a change that's good or bad for you (both clear 6:1 on white). */
export const GOOD_TEXT = '#006c10';
export const BAD_TEXT = '#b91c1c';

export const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Smooth-scrolls to a section; the sticky range bar is offset by each target's scroll margin. */
export function jumpTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ─── Layout pieces ────────────────────────────────────────────

export function SectionTitle({ id, title, meta }: { id?: string; title: string; meta?: ReactNode }) {
  return (
    <div id={id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 mt-7 mb-2 px-0.5 scroll-mt-14">
      <h2 className="text-[13px] font-bold tracking-tight text-ink-900">{title}</h2>
      {meta && <div className="text-[11px] text-ink-200">{meta}</div>}
    </div>
  );
}

/** Legend keys mirror the mark: a short line for lines, a square for areas and bars. */
export function Legend({ items }: { items: [string, string, boolean?][] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[11px] text-ink-300">
      {items.map(([label, color, line], i) => (
        // Index in the key: labels can collide (e.g. every amount reads ••••/mo in privacy mode).
        <span key={`${i}-${label}`} className="inline-flex items-center gap-1.5">
          <span className={line ? 'w-3.5 h-[3px] rounded-full' : 'w-2.5 h-2.5 rounded-[3px]'} style={{ background: color }} />
          {label}
        </span>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="py-8 text-center">
      <div className="text-[13px] text-ink-900 font-semibold mb-1">{title}</div>
      <div className="text-[11px] text-ink-500 leading-relaxed">{children}</div>
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-paper-100 border border-paper-300 p-0.5 shrink-0">
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
            o.value === value ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-200 hover:text-ink-900'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Signed change with an arrow, green when the move is good for you and red when it isn't. */
export function Delta({ value, goodWhen = 'up', pctChange, onGreen, suffix = '' }: {
  value: number; goodWhen?: 'up' | 'down'; pctChange?: number | null; onGreen?: boolean; suffix?: string;
}) {
  const fmt = useMaskedFmt();
  if (Math.abs(value) < 0.5) return <span className={onGreen ? 'text-black/60' : 'text-ink-200'}>No change</span>;
  const good = goodWhen === 'up' ? value > 0 : value < 0;
  return (
    <span className="font-semibold tabular whitespace-nowrap" style={{ color: onGreen ? '#000' : good ? GOOD_TEXT : BAD_TEXT }}>
      {value > 0 ? '↑' : '↓'} {fmt(Math.abs(value), { showCents: false })}{suffix}
      {pctChange != null && Number.isFinite(pctChange) && Math.abs(pctChange) >= 0.005 && (
        <span className="font-medium"> · {pctChange > 0 ? '+' : ''}{Math.round(pctChange * 100)}%</span>
      )}
    </span>
  );
}

/** Trend sparkline: the shape in a quiet gray, today as a dot. */
export function TrendSpark({ data, width = 92, height = 28, onGreen }: { data: number[]; width?: number; height?: number; onGreen?: boolean }) {
  if (data.length < 2) return null;
  const min = Math.min(...data), max = Math.max(...data), range = max - min || 1;
  const x = (i: number) => 2 + (i / (data.length - 1)) * (width - 6);
  const y = (v: number) => height - 4 - ((v - min) / range) * (height - 8);
  const last = data.length - 1;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="shrink-0">
      <polyline points={data.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none"
        stroke={onGreen ? 'rgba(0,0,0,0.35)' : '#a1a1aa'} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last)} cy={y(data[last])} r={3} fill={onGreen ? '#000' : '#0a0a0a'} stroke={onGreen ? '#4ade80' : '#fff'} strokeWidth={1.5} />
    </svg>
  );
}

// ─── Tooltip ──────────────────────────────────────────────────

export type TipRow = { name: string; value: string; color?: string; strong?: boolean };
export type TipProps = { active?: boolean; payload?: any[]; label?: any };

/** Values are the strong element; each series is keyed with a short stroke of its color. */
export function TipBox({ title, rows, note }: { title: string; rows: TipRow[]; note?: string }) {
  return (
    <div className="bg-white border border-paper-300 rounded-lg shadow-lg px-3 py-2 text-[11px] min-w-[170px] max-w-[270px]">
      <div className="font-semibold text-ink-900 mb-1">{title}</div>
      {rows.map((r, i) => (
        <div key={`${i}-${r.name}`} className="flex items-center gap-1.5 py-px">
          <span className="w-2.5 h-[2px] rounded-full shrink-0" style={{ background: r.color ?? 'transparent' }} />
          <span className="text-ink-200 truncate">{r.name}</span>
          <span className={`ml-auto pl-3 tabular text-ink-900 ${r.strong ? 'font-extrabold' : 'font-semibold'}`}>{r.value}</span>
        </div>
      ))}
      {note && <div className="text-[10px] text-ink-200 mt-1 leading-snug">{note}</div>}
    </div>
  );
}

// ─── Axes ─────────────────────────────────────────────────────

export function compactUSD(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${+(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${+(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K` : `${Math.round(a)}`;
  return `${v < 0 ? '-' : ''}$${s}`;
}

const fullUSD = (v: number) => `${v < 0 ? '-' : ''}$${Math.round(Math.abs(v)).toLocaleString('en-US')}`;

/**
 * Money tick formatter: full figures when the axis stays under $10,000,
 * compact (10K) when it reaches it — one style per axis. Masked in privacy mode.
 */
export function useAxisMoney(maxAbs: number) {
  const privacy = useAppUI(s => s.privacyMode);
  const compact = maxAbs >= 10_000;
  return (v: number) => (privacy ? (v === 0 ? '$0' : '•••') : compact ? compactUSD(v) : fullUSD(v));
}

/** Largest absolute value across rows/keys, for picking an axis style. */
export function maxAbsOf(rows: Record<string, any>[], keys: string[]): number {
  let m = 0;
  for (const r of rows) for (const k of keys) if (typeof r[k] === 'number') m = Math.max(m, Math.abs(r[k]));
  return m;
}

/**
 * Clean money ticks (steps of 1, 2, 2.5 or 5 × 10ⁿ) spanning [lo, hi]. Because
 * every tick is a multiple of the step, $0 is always a tick when it's in range.
 */
export function niceTicks(lo: number, hi: number, target = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (hi - lo < 1e-9) { lo = Math.min(0, lo); hi = Math.max(0, hi, lo + 1); }
  const raw = (hi - lo) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let k = Math.floor(lo / step); k <= Math.ceil(hi / step); k++) out.push(k * step);
  return out;
}

/** Y-axis domain + ticks + formatter in one, from the values the chart will draw. */
export function useMoneyScale(lo: number, hi: number, target = 5) {
  const ticks = niceTicks(lo, hi, target);
  const tickFormatter = useAxisMoney(Math.max(...ticks.map(Math.abs)));
  return { ticks, domain: [ticks[0], ticks[ticks.length - 1]] as [number, number], tickFormatter, interval: 0 as const };
}

/** Calendar-aligned month ticks (every 1/2/3/6/12 months, ≤ 7) across long spans; even day ticks across short ones. */
export function timeTicks(min: number, max: number): number[] {
  const span = (max - min) / DAY_MS;
  if (span > 75) {
    const starts: number[] = [];
    const d = new Date(min);
    for (let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); t <= max; ) {
      starts.push(t);
      const n = new Date(t);
      t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1);
    }
    const step = [1, 2, 3, 6, 12].find(s => starts.filter(t => new Date(t).getUTCMonth() % s === 0).length <= 7) ?? 12;
    return starts.filter(t => new Date(t).getUTCMonth() % step === 0);
  }
  const n = Math.min(5, Math.max(1, Math.round(span)));
  return Array.from({ length: n + 1 }, (_, i) => Math.round((min + ((max - min) * i) / n) / DAY_MS) * DAY_MS);
}

/** Tick label: "Oct 7" on short spans, "Oct" within a year, "Oct '25" across years. */
export function timeTickLabel(min: number, max: number) {
  const span = (max - min) / DAY_MS;
  const multiYear = new Date(min).getUTCFullYear() !== new Date(max).getUTCFullYear();
  return (t: number) => {
    const iso = msToISO(t);
    if (span <= 75) return shortDate(iso);
    return multiYear ? `${monthLabel(iso, false)} '${iso.slice(2, 4)}` : monthLabel(iso, false);
  };
}

// ─── Time-series chart pieces ─────────────────────────────────

/** [first, last] timestamps of a window, never zero-width. */
export function windowSpan(w: TrendWindow): [number, number] {
  const min = isoToMs(w.start), max = isoToMs(w.today);
  return [min, max > min ? max : min + DAY_MS];
}

/** Shared props for a time x-axis: hairline baseline, calendar ticks, quiet labels. */
export function timeAxisProps(min: number, max: number) {
  return {
    dataKey: 't', type: 'number' as const, scale: 'time' as const, domain: [min, max],
    ticks: timeTicks(min, max), tickFormatter: timeTickLabel(min, max),
    axisLine: { stroke: C.base }, tickLine: false, tick: { fill: C.axis, fontSize: 10 }, minTickGap: 8,
  };
}

export const moneyAxisProps = { axisLine: false, tickLine: false, tick: { fill: C.axis, fontSize: 10 }, width: 56 };

/**
 * Fades the stretch after the last recorded snapshot: balances there are
 * assumed unchanged, not observed. Must be called inline (Recharts only
 * recognises its own elements as direct children).
 */
export function staleArea(w: TrendWindow) {
  if (!w.lastSnapshot || w.lastSnapshot >= w.today) return null;
  const [min, max] = windowSpan(w);
  const x1 = Math.max(isoToMs(w.lastSnapshot), min);
  const share = (max - x1) / (max - min);
  // Label only what fits: the full sentence when wide, a short tag when narrow, nothing when a sliver.
  const text = share >= 0.2 ? `No updates since ${shortDate(w.lastSnapshot)}` : share >= 0.075 ? 'No updates' : null;
  return (
    <ReferenceArea
      x1={x1} x2={max} fill="#ffffff" fillOpacity={0.62} stroke="none" ifOverflow="hidden"
      label={text ? { value: text, position: 'insideTop', fontSize: 10, fill: C.axis, offset: 6 } : undefined}
    />
  );
}

/** Dots only on real snapshots (not the carried range start or today's live point). */
export function snapshotDot(color: string) {
  return (p: { cx?: number; cy?: number; index?: number; payload?: { kind?: string } }) =>
    p.payload?.kind === 'snapshot' && p.cx != null && p.cy != null
      ? <circle key={p.index} cx={p.cx} cy={p.cy} r={4} fill={color} stroke="#fff" strokeWidth={2} />
      : <g key={p.index} />;
}

/** What a hovered point is: a snapshot, the carried range start, or today's live balances. */
export function rowNote(r: { kind: string; note?: string | null }, w: TrendWindow): string {
  if (r.kind === 'start') return 'Start of range · carried from the last earlier snapshot';
  if (r.kind === 'today') return w.lastSnapshot && w.lastSnapshot < w.today ? `Today · no updates since ${shortDate(w.lastSnapshot, true)}` : 'Today';
  if (r.kind === 'update') return 'Balance update';
  return r.note ? `Snapshot · ${r.note}` : 'Snapshot';
}

export function monthFromNow(m: number, today: string, withYear = true): string {
  const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 + m, 1));
  return d.toLocaleDateString('en-US', { month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
}
