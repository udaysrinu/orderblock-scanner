// Replay: the board as it stood at a past instant, from the 5m candles backfill.js stores in data/history.
// No lookahead: an instant T sees only candles that had closed by T.
// Differs from live: no futures OI and no index quotes (neither is stored), price = close of the last
// finished 5m candle, previous close = the prior session's last candle.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from './board.js';
import { sessionPhase } from './plans.js';

const IST = 19800, BAR = 300;
export const istDay = (t) => Math.floor((t + IST) / 86400);
export const dayStr = (d) => new Date(d * 86400000).toISOString().slice(0, 10);

// candles -> { c, days: [{ day, a, b }] } with b exclusive
export function indexDays(c) {
  const days = [];
  c.forEach((k, j) => { const d = istDay(k.t); if (days.at(-1)?.day === d) days.at(-1).b = j + 1; else days.push({ day: d, a: j, b: j + 1 }); });
  return { c, days };
}

export function loadHistory(dir, stocks) {
  const hist = new Map();
  for (const { sym } of stocks) {
    const f = path.join(dir, `${sym}.json`);
    if (!fs.existsSync(f)) continue;
    const d = indexDays(JSON.parse(fs.readFileSync(f, 'utf8')));
    if (d.days.length > 4) hist.set(sym, d);
  }
  return hist;
}

// The live tool's window at instant T (epoch seconds): 4 prior sessions + today's finished candles.
export function windowAt(d, day, T) {
  const di = d.days.findIndex((x) => x.day === day);
  if (di < 4) return null;
  let end = d.days[di].a;
  while (end < d.days[di].b && d.c[end].t + BAR <= T) end++;
  if (end === d.days[di].a) return null;              // no finished candle yet today
  const win = d.c.slice(d.days[di - 4].a, end);
  assert(win.at(-1).t + BAR <= T, 'lookahead');
  const price = win.at(-1).c;
  return { win, end, dayEnd: d.days[di].b, todayStart: d.days[di].a - d.days[di - 4].a,
    quote: { price, prevPrice: price, prevClose: d.c[d.days[di].a - 1].c, ts: win.at(-1).t + BAR } };
}

export const replayDays = (hist) => [...new Set([...hist.values()].flatMap((d) => d.days.slice(4).map((x) => dayStr(x.day))))].sort();

// at = 'YYYY-MM-DDTHH:MM' (IST) -> { state, flow, stock(sym) } in the live server's shapes, or null.
export function replayAt(hist, stocks, at, names = new Map()) {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)$/.exec(at || '');
  if (!m) return null;
  const day = Date.parse(`${m[1]}T00:00:00Z`) / 86400000;
  const T = day * 86400 - IST + (Number(m[2]) * 60 + Number(m[3])) * 60;
  const wins = new Map();
  for (const { sym } of stocks) { const d = hist.get(sym); const w = d && windowAt(d, day, T); if (w) wins.set(sym, w); }
  if (!wins.size) return null;
  const keep = { analysis: new Map(), plans: new Map() };
  const { rows, bulls, bears } = buildBoard(stocks, (sym) => { const w = wins.get(sym); return w && { candles: w.win, quote: w.quote, oi: null, name: names.get(sym) }; }, T, keep);
  const flow = {};
  for (const [sym, w] of wins) {
    const today = w.win.slice(w.todayStart);
    flow[sym] = { t: today.map((k) => k.t + BAR), p: today.map((k) => +(((k.c - w.quote.prevClose) / w.quote.prevClose) * 100).toFixed(3)) };
  }
  const state = {
    ts: Date.now(), market: 'replay', replay: at, lastTick: T * 1000, asOf: T * 1000,
    counts: { total: rows.length, bull: bulls.length, bear: bears.length },
    oi: { mode: 'none' }, session: sessionPhase(T), signals: null, indices: {}, stocks: rows,
  };
  return { state, flow, wins, analysis: keep.analysis, plans: keep.plans };
}
