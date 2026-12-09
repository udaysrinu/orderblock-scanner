// Shared helpers for the research scripts: load stored 5-minute candles, relative volume, stats, output.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allStocks } from '../lib/universe.js';
import { indexDays, dayStr } from '../lib/replay.js';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const stocks = allStocks().map((s) => s.sym);
export const mod = (t) => Math.floor(((t + 19800) % 86400) / 60);   // minute of the IST day; 09:15 = 555
export { dayStr };

// sym -> { c, days: [{ day, a, b, at: Map(minute -> candle) }] }
export function loadIntraday() {
  const out = new Map();
  for (const sym of stocks) {
    const f = path.join(ROOT, 'data', 'history', `${sym}.json`);
    if (!fs.existsSync(f)) continue;
    const d = indexDays(JSON.parse(fs.readFileSync(f, 'utf8')));
    for (const x of d.days) x.at = new Map(d.c.slice(x.a, x.b).map((k) => [mod(k.t), k]));
    out.set(sym, d);
  }
  return out;
}

// Volume of the 09:20 and 09:25 bars today over their average on the prior 14 sessions (known at 09:30).
export function relVol(d, di) {
  const ov = (x) => (x.at.has(560) && x.at.has(565) ? x.at.get(560).v + x.at.get(565).v : null);
  const today = ov(d.days[di]), prior = d.days.slice(Math.max(0, di - 14), di).map(ov).filter((v) => v != null);
  if (today == null || prior.length < 5) return null;
  const avg = prior.reduce((s, v) => s + v, 0) / prior.length;
  return avg > 0 ? today / avg : null;
}

export const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
export const sd = (a) => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)) : 0; };
export const tstat = (a) => (a.length > 1 && sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : 0);

// trades: [{ day, gross, net }] in % of price. The t-statistic is on DAILY mean net returns: days are the independent unit.
export function summary(trades) {
  const byDay = new Map();
  for (const t of trades) { if (!byDay.has(t.day)) byDay.set(t.day, []); byDay.get(t.day).push(t.net); }
  const daily = [...byDay.values()].map(mean);
  return { n: trades.length, win: trades.length ? (trades.filter((t) => t.gross > 0).length / trades.length) * 100 : 0,
    gross: mean(trades.map((t) => t.gross)), net: mean(trades.map((t) => t.net)), total: trades.reduce((s, t) => s + t.net, 0) * 1000,
    days: daily.length, posDays: daily.filter((v) => v > 0).length, t: tstat(daily) };
}

export function reporter(name) {
  const lines = [];
  return { say: (s = '') => { console.log(s); lines.push(s); }, save: () => fs.writeFileSync(path.join(ROOT, 'research', `${name}.txt`), lines.join('\n') + '\n') };
}
export const inr = (n) => `${n < 0 ? '-' : ''}Rs ${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
