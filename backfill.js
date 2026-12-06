// Back-dated capture: replays the live engine over stored 5-minute candles and writes what the
// board and every stock's plan looked like at each 5-minute instant of each past session.
//
//   node backfill.js                 fetch/merge history, write snapshots + trades, print a scorecard
//   node backfill.js --offline       use the stored history only
//   node backfill.js --cost=0.10     round-trip cost as % of the entry price (default 0.10: brokerage, STT,
//                                    exchange fees, GST and stamp duty come to about 0.08% on a Rs 1 lakh
//                                    intraday trade, plus a little slippage)
//   node backfill.js --stocks=10     first N stocks only (quick test)
//
// Files (data/ is git-ignored; backtest/ is kept in the repo):
//   data/history/SYM.json            5m candles, merged on every run (Yahoo keeps only 60 sessions)
//   data/snapshots/YYYY-MM-DD.csv    one row per stock per instant: score, rank, zone, plan
//   backtest/trades.csv              every plan that TRIGGERED, and how exitRule() says it ended
//                                    (then: node backtest.js  for the Rs 1 lakh simulation and the pattern tables)
//
// No lookahead: a snapshot at time T sees only candles that had closed by T (asserted below).
// Differences from the live screen: no futures OI (not stored historically), the price is the close
// of the last finished 5m candle, and "previous close" is the prior session's last candle.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allStocks, yahooSymbol } from './lib/universe.js';
import { analyze } from './lib/engine.js';
import { indexDays, windowAt, dayStr } from './lib/replay.js';
import { buildPlan, istMin } from './lib/plans.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HIST = path.join(ROOT, 'data', 'history'), OUT = path.join(ROOT, 'data', 'snapshots');
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] ?? d;
const OFFLINE = process.argv.includes('--offline');
const COST = Number(arg('cost', 0.10)) / 100;
const IST = 19800, BAR = 300;
const hhmm = (t) => { const m = istMin(t); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const r2 = (n) => (n == null || Number.isNaN(n) ? '' : Math.round(n * 100) / 100);
const r4 = (n) => Math.round(n * 1e4) / 1e4;

// ---- history: fetch 60 sessions of 5m candles and merge with what is already stored
async function history(sym) {
  const file = path.join(HIST, `${sym}.json`);
  const have = new Map((fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []).map((k) => [k.t, k]));
  if (!OFFLINE) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol(sym))}?range=60d&interval=5m`;
    const res = await fetch(url, { headers: { 'User-Agent': 'OrderUnlock/0.1', Accept: 'application/json' } });
    if (!res.ok) throw new Error(`${res.status} ${sym}`);
    const r = (await res.json()).chart?.result?.[0];
    const q = r?.indicators?.quote?.[0];
    (r?.timestamp || []).forEach((t, i) => {
      if (q.close[i] == null || q.open[i] == null) return;
      have.set(t, { t, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] || 0 });
    });
    fs.writeFileSync(file, JSON.stringify([...have.values()].sort((a, b) => a.t - b.t)));
  }
  return [...have.values()].sort((a, b) => a.t - b.t);
}

// ---- THE EXIT RULE. This decides what a triggered plan is worth, so it is the part to change when
// you test your own ideas. `tr` = { side, entry, stop, t1, t2, risk }, `bars` = the 5m candles after the
// trigger, same day. Returns { outcome, exit, t, r } with r in multiples of the risk (R).
// Default = the tool's own rule: stop = -1R; at T1 book half and move the stop to entry; the rest
// exits at T2, back at entry, or at the open of the first candle from 15:15. If one candle touches both
// stop and target, count the stop. A candle that opens beyond the stop fills at its open, not at the stop.
// `t` in the result is when the exit is known: the end of that candle (its start, for the square-off).
export function exitRule(tr, bars) {
  const dir = tr.side === 'BUY' ? 1 : -1;
  const R = (px) => ((px - tr.entry) * dir) / tr.risk;
  const done = (outcome, exit, t) => ({ outcome, exit, t, r: half ? R(tr.t1) / 2 + R(exit) / 2 : R(exit) });
  let stop = tr.stop, half = false, last = null;
  for (const b of bars) {
    if (istMin(b.t) >= 915) return done(half ? 'T1 then squared off' : 'SQUARED OFF', b.o, b.t);
    last = b;
    const worst = dir > 0 ? b.l : b.h, best = dir > 0 ? b.h : b.l;
    if ((worst - stop) * dir <= 0) return done(half ? 'T1 then breakeven' : 'STOP', (b.o - stop) * dir < 0 ? b.o : stop, b.t + BAR);
    if (!half && (best - tr.t1) * dir >= 0) { half = true; stop = tr.entry; }
    if (half && (best - tr.t2) * dir >= 0) return done('T2', tr.t2, b.t + BAR);
  }
  return last ? done(half ? 'T1 then squared off' : 'SQUARED OFF', last.c, last.t + BAR) : null;
}

// ---- replay
const stocks = allStocks().slice(0, Number(arg('stocks', 1e9)));
fs.mkdirSync(HIST, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
const data = new Map(); // sym -> { c: candles, days: [{ day, a, b }] }  (b exclusive)
for (let i = 0; i < stocks.length; i += 4) {
  await Promise.all(stocks.slice(i, i + 4).map(async ({ sym }) => {
    try {
      const c = await history(sym);
      const d = indexDays(c);
      if (d.days.length > 4) data.set(sym, d);
    } catch (e) { console.warn('skip', e.message); }
  }));
  if (!OFFLINE) await new Promise((r) => setTimeout(r, 150));
}
const allDays = [...new Set([...data.values()].flatMap((d) => d.days.slice(4).map((x) => x.day)))].sort((a, b) => a - b);
console.log(`${data.size} stocks, ${allDays.length} sessions to replay: ${dayStr(allDays[0])} .. ${dayStr(allDays.at(-1))}`);

const HEAD = 'time,sym,sector,price,chg,score,bias,side,rank,structure,vwap,rvol,zone_bot,zone_top,setup,plan_side,state,entry,stop,t1,t2,conf';
const trades = [];
const count = { instants: 0, scanned: 0, triggeredRows: 0 };   // how much work the loop did, for the page
for (const day of allDays) {
  const lines = [HEAD], seen = new Set();
  for (let m = 560; m <= 930; m += 5) {            // 09:20 .. 15:30 IST, every finished 5m candle
    const T = day * 86400 - IST + m * 60;
    const rows = [];
    for (const { sym, sector } of stocks) {
      const d = data.get(sym); if (!d) continue;
      const w = windowAt(d, day, T); if (!w) continue; // the live tool's window, candles closed by T only
      const { win, quote, end } = w;
      const a = analyze(sym, win, quote, null); if (!a) continue;
      const p = buildPlan(a, win, quote, null, T)?.plan;
      rows.push({ sym, sector, a, p, price: quote.price, end, d, dayEnd: w.dayEnd });
    }
    if (rows.length) count.instants++;
    count.scanned += rows.length;
    const rank = (list) => list.forEach((r, i) => { r.rank = i + 1; });
    rank(rows.filter((r) => r.a.score > 0).sort((x, y) => y.a.score - x.a.score));
    rank(rows.filter((r) => r.a.score < 0).sort((x, y) => x.a.score - y.a.score));
    const breadth = rows.length ? Math.round((rows.filter((r) => r.a.chg > 0).length / rows.length) * 100) : 50; // % of stocks up on the day
    for (const { sym, sector, a, p, price, rank: rk, end, d, dayEnd } of rows) {
      lines.push([hhmm(T), sym, sector, r2(price), r2(a.chg), a.score, a.bias, a.score > 0 ? 'bull' : a.score < 0 ? 'bear' : '', rk ?? '',
        a.structure, r2(a.vwap), r2(a.rvol), r2(a.zone.bot), r2(a.zone.top),
        p?.setup ?? '', p?.side ?? '', p?.state ?? '', p?.entry ?? '', p?.stop ?? '', p?.t1 ?? '', p?.t2 ?? '', p?.conf ?? ''].join(','));
      // a trade = the first time a plan triggers (same filter the live tracker uses: confidence >= 50)
      if (p?.state === 'TRIGGERED') count.triggeredRows++;
      if (!p || p.state !== 'TRIGGERED' || p.conf < 50 || seen.has(sym + p.setup)) continue;
      // With no live order block the engine builds the zone from the current price, so a pullback plan is
      // "triggered" by construction on every bar. That is not a setup; skip it.
      if (p.kind === 'pullback' && p.entry === r2(price)) continue;
      seen.add(sym + p.setup);
      const tr = { date: dayStr(day), time: hhmm(T), sym, sector, setup: p.setup, side: p.side, conf: p.conf, score: a.score, rank: rk ?? '',
        entry: price, stop: p.stop, t1: p.t1, t2: p.t2, risk: Math.abs(price - p.stop) || p.riskPerShare,
        chg: a.chg, rvol: a.rvol, breadth };
      const x = exitRule(tr, d.c.slice(end, dayEnd));
      if (x) trades.push({ ...tr, ...x, exitTime: hhmm(x.t), net: x.r - (COST * price) / tr.risk });
    }
  }
  fs.writeFileSync(path.join(OUT, `${dayStr(day)}.csv`), lines.join('\n') + '\n');
}
fs.mkdirSync(path.join(ROOT, 'backtest'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'backtest', 'trades.csv'),
  ['date,time,sym,sector,setup,side,conf,score,rank,entry,stop,t1,t2,exit_time,exit,outcome,r,r_net,risk_pct,day_chg,rvol,breadth',
    ...trades.map((t) => [t.date, t.time, t.sym, t.sector, t.setup, t.side, t.conf, t.score, t.rank, r2(t.entry), t.stop, t.t1, t.t2, t.exitTime, r2(t.exit), t.outcome, r4(t.r), r4(t.net), r4((t.risk / t.entry) * 100), r2(t.chg), r2(t.rvol), t.breadth].join(','))].join('\n') + '\n');

fs.writeFileSync(path.join(ROOT, 'backtest', 'summary.json'), JSON.stringify({ stocks: data.size, sessions: allDays.length, from: dayStr(allDays[0]), to: dayStr(allDays.at(-1)), ...count, trades: trades.length, costPct: COST * 100 }, null, 1) + '\n');

// ---- scorecard
const card = (label, list) => {
  if (!list.length) return;
  const wins = list.filter((t) => t.r > 0).length, sum = (k) => list.reduce((s, t) => s + t[k], 0);
  console.log(`${label.padEnd(22)} ${String(list.length).padStart(5)} trades  ${String(Math.round((wins / list.length) * 100)).padStart(3)}% win  ` +
    `avg ${(sum('r') / list.length).toFixed(2).padStart(6)}R  total ${sum('r').toFixed(1).padStart(7)}R  after costs ${sum('net').toFixed(1).padStart(7)}R`);
};
console.log(`\nTriggered plans, exit rule as coded, cost ${(COST * 100).toFixed(2)}% of entry per round trip`);
card('ALL', trades);
for (const s of [...new Set(trades.map((t) => t.setup))].sort()) card(s, trades.filter((t) => t.setup === s));
for (const c of [...new Set(trades.map((t) => t.conf))].sort((a, b) => a - b)) card(`confidence ${c}%`, trades.filter((t) => t.conf === c));
console.log(`\nsnapshots: ${OUT}/<date>.csv   trades: backtest/trades.csv   next: node backtest.js`);
