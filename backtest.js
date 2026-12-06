// Reads backtest/trades.csv (written by backfill.js) and answers two questions:
//   1. When are the tool's triggered plans right, and when are they wrong?  (tables, strongest first)
//   2. What would Rs 1,00,000 have become if you had taken them?           (account simulation)
//
//   node backtest.js                  prints the report and saves it to backtest/report.txt
//   node backtest.js --capital=100000 --risk=1 --leverage=5
//
// R = one unit of risk = the distance from entry to stop. "net" is after the round-trip cost that
// backfill.js was run with. Rupee figures in the tables assume Rs 1,000 risked on every trade.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => Number((process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] ?? d);
const CAPITAL = arg('capital', 100000), RISK = arg('risk', 1) / 100, LEV = arg('leverage', 5);

const [head, ...rows] = fs.readFileSync(path.join(ROOT, 'backtest', 'trades.csv'), 'utf8').trim().split('\n');
const cols = head.split(',');
const NUM = new Set(['conf', 'score', 'rank', 'entry', 'stop', 't1', 't2', 'exit', 'r', 'r_net', 'risk_pct', 'day_chg', 'rvol', 'breadth']);
const T = rows.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], NUM.has(cols[i]) ? Number(v) : v])));
const out = [];
const say = (s = '') => { console.log(s); out.push(s); };
const inr = (n) => `${n < 0 ? '-' : ''}Rs ${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;

// ---- the factors a trade can be grouped by; each returns a bucket label, listed strongest first
const dir = (t) => (t.side === 'BUY' ? 1 : -1);
const bucket = (v, edges, labels) => labels[edges.findIndex((e) => v >= e)];
const F = {
  'Confidence (the tool\'s own % score)': [(t) => `${t.conf}%`, ['83%', '67%', '50%']],
  'Conviction score (absolute)': [(t) => bucket(Math.abs(t.score), [75, 50, 25, 0], ['75-100', '50-74', '25-49', 'under 25']), ['75-100', '50-74', '25-49', 'under 25']],
  'Rank on the board': [(t) => bucket(-t.rank, [-3, -10, -24, -1e9], ['top 3', '4-10', '11-24', '25 and lower']), ['top 3', '4-10', '11-24', '25 and lower']],
  'Setup': [(t) => t.setup, null],
  'Entry time': [(t) => (t.time < '10:00' ? '09:30-10:00' : t.time < '11:00' ? '10:00-11:00' : t.time < '12:30' ? '11:00-12:30' : '12:30-14:30'), ['09:30-10:00', '10:00-11:00', '11:00-12:30', '12:30-14:30']],
  'Stop distance (% of price)': [(t) => bucket(t.risk_pct, [0.4, 0.25, 0.15, 0], ['0.40%+', '0.25-0.39%', '0.15-0.24%', 'under 0.15%']), ['0.40%+', '0.25-0.39%', '0.15-0.24%', 'under 0.15%']],
  'Trade vs the stock\'s own day': [(t) => (t.day_chg * dir(t) > 0 ? 'with the day\'s move' : 'against the day\'s move'), null],
  'Trade vs the market (share of stocks up)': [(t) => { const b = t.breadth * dir(t) + (dir(t) < 0 ? 100 : 0); return b >= 60 ? 'with the market' : b <= 40 ? 'against the market' : 'mixed market'; }, ['with the market', 'mixed market', 'against the market']],
  'Volume vs normal': [(t) => bucket(t.rvol, [2, 1.2, 0.8, 0], ['2x+', '1.2-2x', '0.8-1.2x', 'under 0.8x']), ['2x+', '1.2-2x', '0.8-1.2x', 'under 0.8x']],
};
const stats = (list) => {
  const n = list.length, sum = (k) => list.reduce((s, t) => s + t[k], 0);
  return { n, win: n ? Math.round((list.filter((t) => t.r > 0).length / n) * 100) : 0, avg: n ? sum('r') / n : 0, net: n ? sum('r_net') / n : 0 };
};
const line = (label, list) => {
  const s = stats(list);
  say(`  ${label.padEnd(24)} ${String(s.n).padStart(6)} trades  ${String(s.win).padStart(3)}% win  before costs ${s.avg.toFixed(2).padStart(6)}R  ` +
    `after costs ${s.net.toFixed(2).padStart(6)}R = ${inr(s.net * 1000).padStart(9)} a trade`);
};

const days = [...new Set(T.map((t) => t.date))].sort();
say(`OrderUnlock plans replayed: ${T.length} triggered trades, ${days.length} sessions, ${days[0]} to ${days.at(-1)}`);
say('Exit rule: stop = -1R; half off at target 1 and stop to entry; rest at target 2, entry, or 15:15.');
say();
line('ALL TRADES', T);
for (const [name, [fn, order]] of Object.entries(F)) {
  say(); say(name);
  for (const k of order || [...new Set(T.map(fn))].sort()) line(k, T.filter((t) => fn(t) === k));
}

// ---- is any pattern real? Find the best 1- or 2-factor filter on the FIRST half of the sessions,
// then score the same filter on the SECOND half, which it has never seen.
const cut = days[Math.floor(days.length / 2)];
const A = T.filter((t) => t.date < cut), B = T.filter((t) => t.date >= cut);
const single = Object.entries(F).flatMap(([name, [fn]]) => [...new Set(T.map(fn))].map((k) => ({ label: `${name.split(' (')[0]} = ${k}`, f: (t) => fn(t) === k })));
const cands = [...single];
for (let i = 0; i < single.length; i++) for (let j = i + 1; j < single.length; j++) {
  if (single[i].label.split(' = ')[0] === single[j].label.split(' = ')[0]) continue;
  cands.push({ label: `${single[i].label}  AND  ${single[j].label}`, f: (t) => single[i].f(t) && single[j].f(t) });
}
const scored = cands.map((c) => ({ ...c, a: stats(A.filter(c.f)), b: stats(B.filter(c.f)) })).filter((c) => c.a.n >= 150).sort((x, y) => y.a.net - x.a.net);
say(); say(`Best filters found on the first ${days.indexOf(cut)} sessions, then checked on the last ${days.length - days.indexOf(cut)} (after costs, R per trade)`);
for (const c of scored.slice(0, 8)) say(`  found ${c.a.net.toFixed(2).padStart(6)}R on ${String(c.a.n).padStart(4)}  ->  later ${c.b.net.toFixed(2).padStart(6)}R on ${String(c.b.n).padStart(4)}   ${c.label}`);
const held = scored.slice(0, 20).filter((c) => c.b.net > 0).length;
say(`  Of the 20 best filters on the first half, ${held} still made money on the second half.`);
say('Worst filters (the same way):');
for (const c of scored.slice(-4)) say(`  found ${c.a.net.toFixed(2).padStart(6)}R on ${String(c.a.n).padStart(4)}  ->  later ${c.b.net.toFixed(2).padStart(6)}R on ${String(c.b.n).padStart(4)}   ${c.label}`);

// ---- Rs 1 lakh account. Each trade risks RISK of the current balance; the position may not need more
// margin than is free (LEV x the balance in total). When several plans trigger at the same instant,
// the highest confidence goes first, then the highest conviction. Positions free their margin on exit.
function account(label, list) {
  let eq = CAPITAL, peak = CAPITAL, dd = 0, taken = 0, wins = 0, worstDay = 0, bestDay = 0;
  const order = [...list].sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time) || y.conf - x.conf || Math.abs(y.score) - Math.abs(x.score));
  let open = [], day = null, dayStart = eq;
  const close = (until) => { open = open.filter((p) => { if (p.exit > until) return true; eq += p.pnl; return false; }); };
  const endDay = () => { close('99'); const d = eq - dayStart; worstDay = Math.min(worstDay, d); bestDay = Math.max(bestDay, d); peak = Math.max(peak, eq); dd = Math.max(dd, (peak - eq) / peak); };
  for (const t of order) {
    if (t.date !== day) { if (day) endDay(); day = t.date; dayStart = eq; }
    close(t.time);
    const riskPerShare = (t.risk_pct / 100) * t.entry;
    const free = eq * LEV - open.reduce((s, p) => s + p.value, 0);
    const qty = Math.floor(Math.min((eq * RISK) / riskPerShare, free / t.entry));
    if (qty < 1 || eq <= 0) continue;
    const pnl = qty * riskPerShare * t.r_net;
    open.push({ exit: t.exit_time, value: qty * t.entry, pnl }); taken++; if (pnl > 0) wins++;
  }
  endDay();
  say(`  ${label.padEnd(46)} ${String(taken).padStart(5)} trades taken, ${String(taken ? Math.round((wins / taken) * 100) : 0).padStart(2)}% won  ` +
    `${inr(CAPITAL)} -> ${inr(eq).padStart(12)}  (${((eq / CAPITAL - 1) * 100).toFixed(0)}%)  worst fall ${(dd * 100).toFixed(0)}%  worst day ${inr(worstDay)}  best day ${inr(bestDay)}`);
}
say(); say(`Account: ${inr(CAPITAL)}, ${(RISK * 100).toFixed(1)}% of the balance risked per trade, up to ${LEV}x intraday leverage, costs included`);
account('every triggered plan, best confidence first', T);
account('only 83% confidence', T.filter((t) => t.conf === 83));
account('only board rank 1-3', T.filter((t) => t.rank <= 3));
if (scored[0]) account(`best first-half filter, traded on the 2nd half only`, B.filter(scored[0].f));

fs.writeFileSync(path.join(ROOT, 'backtest', 'report.txt'), out.join('\n') + '\n');
