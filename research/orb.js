// Opening-range breakout on "stocks in play" (Zarattini, Barbon, Aziz 2024), adapted to stored 5-minute candles.
// Rules were fixed before running (see the header printed below). node research/orb.js
import assert from 'node:assert';
import { loadIntraday, relVol, summary, mean, reporter, inr, dayStr } from './lib.js';

const COST = 0.10;                                   // % of entry value per round trip
const { say, save } = reporter('orb');
const data = loadIntraday();

// One stock-day -> trade or null. xPct = stop distance as % of the 14-day ATR.
export function orbTrade(bars, at, atr, xPct) {
  const r = [at.get(555), at.get(560), at.get(565)];
  if (r.some((k) => !k)) return null;
  const dir = Math.sign(r[2].c - r[0].o); if (!dir) return null;
  const level = dir > 0 ? Math.max(...r.map((k) => k.h)) : Math.min(...r.map((k) => k.l));
  const mins = bars.map((k) => Math.floor(((k.t + 19800) % 86400) / 60));
  const j = bars.findIndex((k, i) => mins[i] >= 570 && mins[i] < 870 && (dir > 0 ? k.h >= level : k.l <= level));
  if (j < 0) return null;
  const e = bars[j], entry = (e.o - level) * dir > 0 ? e.o : level;          // opens beyond the level: fill at the open
  const dist = (atr * xPct) / 100, stop = entry - dir * dist;
  const ambiguous = (dir > 0 ? e.l : e.h) * dir <= stop * dir;                // the entry bar also reached the stop: order unknown
  let exit = null;
  for (let i = j + 1; i < bars.length && exit == null; i++) {
    const k = bars[i];
    if (mins[i] >= 915) exit = k.o;
    else if ((k.o - stop) * dir <= 0) exit = k.o;                             // opens beyond the stop: fill at the open
    else if (((dir > 0 ? k.l : k.h) - stop) * dir <= 0) exit = stop;
  }
  exit ??= bars.at(-1).c;
  const gross = (dir * (exit - entry) / entry) * 100;
  return { dir, entry, stop, exit, gross, net: gross - COST, r: (dir * (exit - entry)) / dist, ambiguous, pess: ambiguous ? (-dist / entry) * 100 - COST : gross - COST };
}

// self-check on made-up bars: long breakout at 101, stop 1 below, rides to the 15:15 open
{
  const T0 = Date.parse('2026-01-05T09:15:00+05:30') / 1000, b = (m, o, h, l, c) => ({ t: T0 + (m - 555) * 60, o, h, l, c, v: 1 });
  const bars = [b(555, 100, 100.5, 99.5, 100.2), b(560, 100.2, 101, 100, 100.8), b(565, 100.8, 101, 100.6, 100.9), b(570, 100.9, 101.5, 100.8, 101.4), b(575, 101.4, 103, 101.2, 102.8), b(915, 104, 104, 104, 104)];
  const at = new Map(bars.map((k) => [Math.floor(((k.t + 19800) % 86400) / 60), k]));
  const t = orbTrade(bars, at, 10, 10);
  assert(t.dir === 1 && t.entry === 101 && t.stop === 100 && t.exit === 104 && Math.abs(t.r - 3) < 1e-9 && !t.ambiguous, JSON.stringify(t));
  const s = orbTrade([...bars.slice(0, 4), b(575, 101.4, 101.5, 99, 99.5), b(915, 104, 104, 104, 104)], at, 10, 10);
  assert(s.exit === 100 && Math.abs(s.r + 1) < 1e-9, JSON.stringify(s));
}

// setups: every stock-day with 14 prior sessions
const setups = [];
for (const [sym, d] of data) {
  for (let di = 14; di < d.days.length; di++) {
    const prior = d.days.slice(di - 14, di).map((x, i) => {                  // daily H/L/C from the 5-minute bars
      const c = d.c.slice(x.a, x.b), h = Math.max(...c.map((k) => k.h)), l = Math.min(...c.map((k) => k.l));
      const pc = di - 14 + i > 0 ? d.c[x.a - 1].c : null;
      return pc == null ? h - l : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    });
    setups.push({ sym, day: d.days[di].day, bars: d.c.slice(d.days[di].a, d.days[di].b), at: d.days[di].at, atr: mean(prior), rv: relVol(d, di) });
  }
}
const days = [...new Set(setups.map((s) => s.day))].sort((a, b) => a - b);
const top20 = new Set();
// top 20 by relative volume each day, ranked at 09:30 before any entry
for (const day of days) setups.filter((s) => s.day === day && s.rv != null).sort((a, b) => b.rv - a.rv).slice(0, 20).forEach((s) => top20.add(s));

say('Opening-range breakout (Zarattini, Barbon, Aziz 2024), fixed rules:');
say('  range = 09:15-09:30; direction = sign(09:25 close - 09:15 open); stop order at the range high/low, live 09:30-14:30;');
say('  stop = X% of the 14-day ATR; exit = stop or the open of the first bar from 15:15; no target; cost 0.10% round trip.');
say(`  ${data.size} stocks, ${days.length} usable sessions (${dayStr(days[0])} .. ${dayStr(days.at(-1))}), ${setups.length} stock-days.`);
say('  t = t-statistic of daily mean net return (days are the unit). "pess net" counts a trade as stopped when its entry bar also reached the stop.');
say();
const row = (label, tr) => { const s = summary(tr); return `  ${label.padEnd(26)} ${String(s.n).padStart(5)} trades  ${s.win.toFixed(0).padStart(3)}% win  gross ${s.gross.toFixed(3).padStart(7)}%  net ${s.net.toFixed(3).padStart(7)}%  R ${mean(tr.map((t) => t.r)).toFixed(2).padStart(6)}  total ${inr(s.total).padStart(13)}  +days ${String(s.posDays).padStart(2)}/${s.days}  t ${s.t.toFixed(2).padStart(6)}  pess net ${mean(tr.map((t) => t.pess)).toFixed(3).padStart(7)}%  (entry-bar ambiguity ${((tr.filter((t) => t.ambiguous).length / (tr.length || 1)) * 100).toFixed(0)}%)`; };
const cache = new Map();
for (const x of [10, 25, 50, 100]) {
  const tr = setups.map((s) => { const t = orbTrade(s.bars, s.at, s.atr, x); return t && { ...t, day: s.day, rv: s.rv, s }; }).filter(Boolean);
  cache.set(x, tr);
  say(`Stop = ${x}% of ATR`);
  say(row('all stocks', tr));
  say(row('relative volume >= 1', tr.filter((t) => t.rv != null && t.rv >= 1)));
  say(row('top 20 by relative volume', tr.filter((t) => top20.has(t.s))));
}
for (const x of [10, 50]) {
  say(); say(`Mean gross % per trade by relative volume, stop = ${x}% of ATR (should rise if the paper's effect is here)`);
  for (const [lo, hi, l] of [[0, 0.5, '< 0.5'], [0.5, 1, '0.5 - 1'], [1, 2, '1 - 2'], [2, 4, '2 - 4'], [4, 1e9, '4+']]) {
    const g = cache.get(x).filter((t) => t.rv != null && t.rv >= lo && t.rv < hi);
    say(`  ${l.padEnd(8)} ${String(g.length).padStart(5)} trades  gross ${mean(g.map((t) => t.gross)).toFixed(3).padStart(7)}%  mean R ${mean(g.map((t) => t.r)).toFixed(2).padStart(6)}`);
  }
}
say(); say('Diagnostic (not a pre-declared variant): stop = 50% of ATR, all stocks, by side');
say(row('long', cache.get(50).filter((t) => t.dir > 0))); say(row('short', cache.get(50).filter((t) => t.dir < 0)));
save();
