// Swing rules on daily bars: monthly momentum (the Zerodha Varsity / Nifty200 Momentum 30 idea) and a 55/20-day
// breakout trend rule. Rules fixed before running. node research/swing.js   (downloads daily candles once to data/daily)
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { yahooSymbol } from '../lib/universe.js';
import { ROOT, stocks, mean, sd, reporter, inr } from './lib.js';

const DIR = path.join(ROOT, 'data', 'daily'), SIDE = 0.0015;          // cost: 0.15% of traded value per side
const { say, save } = reporter('swing');
fs.mkdirSync(DIR, { recursive: true });

// ---- data: about 11 years of daily candles with adjusted close, cached
const failed = [];
async function daily(sym) {
  const f = path.join(DIR, `${sym.replace('^', '_')}.json`);
  if (!fs.existsSync(f)) {
    const now = Math.floor(Date.now() / 1000);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol(sym))}?period1=${now - 11 * 365.25 * 86400 | 0}&period2=${now}&interval=1d&events=div,split`;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
    if (!res.ok) { failed.push(`${sym} ${res.status}`); return null; }
    const r = (await res.json()).chart?.result?.[0], adj = r?.indicators?.adjclose?.[0]?.adjclose, q = r?.indicators?.quote?.[0];
    if (!r?.timestamp || !adj) { failed.push(`${sym} no data`); return null; }
    const rows = r.timestamp.map((t, i) => ({ d: new Date((t + 19800) * 1000).toISOString().slice(0, 10), c: q.close[i], a: adj[i] })).filter((k) => k.c != null && k.a != null && k.a > 0);
    fs.writeFileSync(f, JSON.stringify(rows));
  }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
const D = new Map();
const names = [...stocks, '^NSEI'];
for (let i = 0; i < names.length; i += 4) {
  await Promise.all(names.slice(i, i + 4).map(async (s) => { const r = await daily(s).catch((e) => { failed.push(`${s} ${e.message}`); return null; }); if (r && r.length) D.set(s, r); }));
  await new Promise((r) => setTimeout(r, 200));
}
const nifty = D.get('^NSEI');
assert(nifty, 'no Nifty data');

// ---- month ends from the Nifty calendar (complete months only), and each stock's adjusted close on them
const lastOf = new Map(); for (const k of nifty) lastOf.set(k.d.slice(0, 7), k.d);
const months = [...lastOf.keys()].sort().slice(0, -1);               // drop the current, unfinished month
const px = new Map();                                                // sym -> [adjusted close at each month end | null]
for (const [s, rows] of D) {
  const m = new Map(); for (const k of rows) m.set(k.d.slice(0, 7), k.a);   // last bar of the month wins
  px.set(s, months.map((mo) => m.get(mo) ?? null));
}
const P = (s, i) => (i >= 0 ? px.get(s)[i] : null);

// ---- monthly momentum: rank on the return from `look` months ago to 1 month ago, hold the top N for a month
function momentum(look, topN, start, end = months.length - 1) {
  let w = new Map(), eq = 1, peak = 1, dd = 0; const rets = [], turn = [];
  for (let i = start; i < end; i++) {
    const elig = stocks.filter((s) => px.has(s) && P(s, i - 12) && P(s, i - look) && P(s, i - 1) && P(s, i));   // 13 months of history
    const pick = topN ? elig.map((s) => [s, P(s, i - 1) / P(s, i - look) - 1]).sort((a, b) => b[1] - a[1]).slice(0, topN).map((x) => x[0]) : elig;
    const nw = new Map(pick.map((s) => [s, 1 / pick.length]));
    let traded = 0; for (const s of new Set([...w.keys(), ...nw.keys()])) traded += Math.abs((nw.get(s) || 0) - (w.get(s) || 0));
    const gross = pick.reduce((a, s) => a + (1 / pick.length) * ((P(s, i + 1) ?? P(s, i)) / P(s, i) - 1), 0);
    const r = (1 - traded * SIDE) * (1 + gross) - 1;
    rets.push({ mo: months[i + 1], r }); turn.push(traded / 2);
    eq *= 1 + r; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    w = new Map(pick.map((s) => [s, ((1 / pick.length) * ((P(s, i + 1) ?? P(s, i)) / P(s, i))) / (1 + gross)]));        // weights after the month's drift
  }
  return { rets, eq, dd, turn: mean(turn), n: start };
}
const stat = (rets, eq, dd) => {
  const r = rets.map((x) => x.r), yrs = r.length / 12, by = new Map();
  for (const x of rets) by.set(x.mo.slice(0, 4), (by.get(x.mo.slice(0, 4)) ?? 1) * (1 + x.r));
  const full = [...by].filter(([y]) => rets.filter((x) => x.mo.startsWith(y)).length === 12).map(([y, v]) => [y, (v - 1) * 100]).sort((a, b) => b[1] - a[1]);
  return { cagr: (eq ** (1 / yrs) - 1) * 100, vol: sd(r) * Math.sqrt(12) * 100, sharpe: (mean(r) * 12) / (sd(r) * Math.sqrt(12)), dd: dd * 100, pos: (r.filter((v) => v > 0).length / r.length) * 100, best: full[0], worst: full.at(-1), eq };
};
const line = (label, o, extra = '') => { const s = stat(o.rets, o.eq, o.dd); say(`  ${label.padEnd(30)} CAGR ${s.cagr.toFixed(1).padStart(5)}%  vol ${s.vol.toFixed(1).padStart(5)}%  Sharpe ${s.sharpe.toFixed(2)}  max fall ${s.dd.toFixed(0).padStart(3)}%  months up ${s.pos.toFixed(0)}%  best yr ${s.best ? `${s.best[0]} ${s.best[1].toFixed(0)}%` : '-'}  worst yr ${s.worst ? `${s.worst[0]} ${s.worst[1].toFixed(0)}%` : '-'}  Rs 1,00,000 -> ${inr(100000 * s.eq)}${extra}`); };
const nif = (start, end = months.length - 1) => { const ix = months.map((mo) => nifty.findLast((k) => k.d.startsWith(mo)).a); let eq = 1, peak = 1, dd = 0; const rets = []; for (let i = start; i < end; i++) { const r = ix[i + 1] / ix[i] - 1; rets.push({ mo: months[i + 1], r }); eq *= 1 + r; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); } return { rets, eq, dd, turn: 0 }; };

// self-check: with one stock that doubles every month and one that is flat, top-1 momentum holds the doubler
{
  const save_ = new Map(px); px.clear(); const m = months.length;
  px.set(stocks[0], months.map((_, i) => 2 ** i)); px.set(stocks[1], months.map(() => 1));
  const t = momentum(12, 1, 12, 15);
  assert(Math.abs(t.rets[1].r - 1) < 1e-9 && Math.abs(t.rets[0].r - ((1 - SIDE) * 2 - 1)) < 1e-9, JSON.stringify(t.rets));
  px.clear(); for (const [k, v] of save_) px.set(k, v);
}

const start = months.findIndex((_, i) => i >= 12 && stocks.filter((s) => px.has(s) && P(s, i - 12) && P(s, i - 1) && P(s, i)).length >= 60);
const base = momentum(12, 15, start);
say('Monthly momentum on daily bars (fixed rule): on the last trading day of each month, rank stocks by their return from');
say('12 months ago to 1 month ago, buy the top 15 at equal weight, hold one month. Cost 0.15% of traded value per side.');
say(`  ${D.size - 1} of ${stocks.length} stocks downloaded${failed.length ? ` (failed: ${failed.join(', ')})` : ''}; ${base.rets.length} months tested, ${base.rets[0].mo} .. ${base.rets.at(-1).mo}.`);
say();
line('Momentum 12-1, top 15', base, `  turnover ${(base.turn * 100).toFixed(0)}%/month`);
{ const e = momentum(12, 0, start); line('Equal weight, all eligible', e, `  turnover ${(e.turn * 100).toFixed(0)}%/month`); }
line('Nifty 50 (price, no dividends)', nif(start));
say(); say('Robustness (declared in advance, nothing else was tried)');
line('Momentum 6-1, top 15', momentum(6, 15, start)); line('Momentum 12-1, top 10', momentum(12, 10, start)); line('Momentum 12-1, top 30', momentum(12, 30, start));
say(); say('Last 3 years only');
const s3 = months.length - 1 - 36;
line('Momentum 12-1, top 15', momentum(12, 15, s3)); line('Equal weight, all eligible', momentum(12, 0, s3)); line('Nifty 50 (price, no dividends)', nif(s3));

// ---- trend rule: buy a 55-session closing high, sell a 20-session closing low; Rs 1,00,000 a trade
const tr = [];
for (const s of stocks) {
  const rows = D.get(s); if (!rows) continue;
  const a = rows.map((k) => k.a); let inAt = -1;
  for (let i = 55; i < a.length; i++) {
    if (inAt < 0 && a[i] >= Math.max(...a.slice(i - 54, i + 1))) inAt = i;
    else if (inAt >= 0 && (a[i] <= Math.min(...a.slice(i - 19, i + 1)) || i === a.length - 1)) { tr.push({ net: (a[i] / a[inAt] - 1) * 100 - 2 * SIDE * 100, hold: i - inAt, open: i === a.length - 1 && a[i] > Math.min(...a.slice(i - 19, i + 1)), year: rows[inAt].d.slice(0, 4) }); inAt = -1; }
  }
}
const win = tr.filter((t) => t.net > 0), loss = tr.filter((t) => t.net <= 0);
say(); say('Trend rule (fixed): buy when the close is the highest of the last 55 sessions, sell when it is the lowest of the last 20.');
say(`  ${tr.length} trades (${tr.filter((t) => t.open).length} still open, marked at the last close)  ${((win.length / tr.length) * 100).toFixed(0)}% win  average win ${mean(win.map((t) => t.net)).toFixed(1)}%  average loss ${mean(loss.map((t) => t.net)).toFixed(1)}%  mean net ${mean(tr.map((t) => t.net)).toFixed(2)}% a trade  average hold ${mean(tr.map((t) => t.hold)).toFixed(0)} sessions  total on Rs 1,00,000 a trade ${inr(tr.reduce((x, t) => x + t.net, 0) * 1000)}`);
const yr = new Map(); for (const t of tr) { if (!yr.has(t.year)) yr.set(t.year, []); yr.get(t.year).push(t.net); }
say(`  mean net % by entry year: ${[...yr].sort().map(([y, l]) => `${y} ${mean(l).toFixed(1)}% (${l.length})`).join('  ')}`);
say(`  for scale: the Nifty 50 rose ${((nifty.at(-1).a / nifty[0].a) ** (252 / nifty.length) * 100 - 100).toFixed(1)}% a year over the same ${(nifty.length / 252).toFixed(1)} years; an average ${mean(tr.map((t) => t.hold)).toFixed(0)}-session hold at that rate is ${(((nifty.at(-1).a / nifty[0].a) ** (mean(tr.map((t) => t.hold)) / nifty.length) - 1) * 100).toFixed(1)}%.`);

// ---- survivorship
const firsts = stocks.filter((s) => D.has(s)).map((s) => D.get(s)[0].d), cut = nifty[0].d.slice(0, 4);
const short = firsts.filter((d) => d > `${Number(cut) + 1}-01-01`).length, five = firsts.filter((d) => d > nifty[nifty.length - 1260].d).length;
say(); say('Survivorship warning');
say(`  The ${stocks.length} symbols are today's F&O list. A stock that fell out of F&O, was merged or collapsed in the last 11 years is not here,`);
say('  so every long-only number above is too good, the equal-weight benchmark included. The momentum-minus-equal-weight gap is less affected');
say('  than the levels, because both sides use the same survivors.');
say(`  ${short} of ${firsts.length} stocks start after ${Number(cut) + 1}-01-01 (listed later), and ${five} have under 5 years. Eligible stocks at the first test month: ${stocks.filter((s) => px.has(s) && P(s, start - 12) && P(s, start)).length}.`);
save();
