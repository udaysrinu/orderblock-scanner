// One board: every stock analysed, planned and ranked. Used by the live server and by replay, so a
// past instant is built by exactly the same code as the live screen.
import { analyze, profile } from './engine.js';
import { buildPlan } from './plans.js';

export const CONTENDERS = 24;

// get(sym) -> { candles, quote: { price, prevClose, prevPrice }, oi, name, lot } or null.
// keep = { analysis, plans } maps; the live server passes its own so a stock keeps its last analysis.
export function buildBoard(stocks, get, now, keep = { analysis: new Map(), plans: new Map() }) {
  const rows = [];
  for (const { sym, sector } of stocks) {
    const src = get(sym);
    const q = src?.quote;
    if (!q) continue;
    const o = src.oi;
    const a = analyze(sym, src.candles, q, o);
    if (a) keep.analysis.set(sym, a);
    const prev = keep.analysis.get(sym);
    const pl = prev ? buildPlan(prev, src.candles, q, o, now) : null;
    if (pl) keep.plans.set(sym, pl);
    rows.push({
      ...(pl ? { plan: (({ setup, side, state, entry, stop, t1, t2, rr, conf, action }) => ({ setup, side, state, entry, stop, t1, t2, rr, conf, action }))(pl.plan) } : {}),
      sym, sector, name: src.name || sym,
      price: q.price, prev: q.prevClose, chg: ((q.price - q.prevClose) / q.prevClose) * 100,
      tickDir: Math.sign(q.price - (q.prevPrice ?? q.price)),
      ...(o && o.oi != null ? { oi: o.oi, prevOI: o.prevOI, dOI: o.dOI, dOIpct: o.dOIpct, buildup: o.buildup, fut: o.fut, futChg: o.futChg, lot: src.lot } : {}),
      ...(prev ? {
        score: prev.score, bias: prev.bias, tag: prev.tag, pattern: prev.pattern, rule: prev.rule,
        zone: prev.zone, R: prev.R, S: prev.S, rr: prev.rr, stop: prev.stop, target: prev.target,
        vwap: prev.vwap, dvwap: prev.dvwap, rvol: prev.rvol, structure: prev.structure,
        dayHigh: prev.dayHigh, dayLow: prev.dayLow,
      } : { score: 0, bias: 'neutral' }),
    });
  }
  // Rank each side by conviction.
  const bulls = rows.filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
  const bears = rows.filter((r) => r.score < 0).sort((a, b) => a.score - b.score);
  for (const r of rows) { r.status = 'HERD'; r.rank = null; r.side = null; }
  bulls.forEach((r, i) => { r.rank = i + 1; r.side = 'bull'; r.status = i === 0 ? 'TOP' : i < CONTENDERS ? 'CONTENDER' : 'HERD'; });
  bears.forEach((r, i) => { r.rank = i + 1; r.side = 'bear'; r.status = i === 0 ? 'TOP' : i < CONTENDERS ? 'CONTENDER' : 'HERD'; });
  for (const r of [...bulls.slice(0, CONTENDERS), ...bears.slice(0, CONTENDERS)]) {
    const cs = get(r.sym)?.candles;
    if (cs) r.profile = profile(cs.slice(-75), 20);
  }
  return { rows, bulls, bears };
}
