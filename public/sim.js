// Account simulation over the triggered plans in backtest/trades.csv. Pure functions with no browser
// or Node dependencies: backtest.js (Node) and the Simulation page (browser) both import this file.

const NUM = new Set(['conf', 'score', 'rank', 'entry', 'stop', 't1', 't2', 'exit', 'r', 'r_net', 'risk_pct', 'day_chg', 'rvol', 'breadth']);
export function parseTrades(csv) {
  const [head, ...rows] = csv.trim().split('\n');
  const cols = head.split(',');
  return rows.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], NUM.has(cols[i]) ? Number(v) : v])));
}

const dir = (t) => (t.side === 'BUY' ? 1 : -1);
// "with the market" = buying when at least 60% of stocks are up on the day, or selling when at most 40% are
export const withMarket = (t) => (dir(t) > 0 ? t.breadth >= 60 : t.breadth <= 40);

// f: { from, to, minConf, setups: [names] | null, side: 'BUY'|'SELL'|null, timeFrom, timeTo, minStop, market: 'with'|null }
export function filterTrades(T, f = {}) {
  return T.filter((t) => (!f.from || t.date >= f.from) && (!f.to || t.date <= f.to)
    && t.conf >= (f.minConf || 0) && (!f.setups || f.setups.includes(t.setup)) && (!f.side || t.side === f.side)
    && (!f.timeFrom || t.time >= f.timeFrom) && (!f.timeTo || t.time <= f.timeTo)
    && t.risk_pct >= (f.minStop || 0) && (f.market !== 'with' || withMarket(t)));
}

// One account. Each trade risks riskPct of the current balance; open positions together may not exceed
// leverage x the balance (and maxOpen positions). Trades that do not fit in full are skipped and counted.
// When several plans trigger at the same instant the highest confidence goes first, then the highest
// conviction. A position's profit reaches the balance when it exits.
// costPct: round-trip cost as % of the entry value; null = the cost already in the file (r - r_net).
export function simulate(trades, { capital = 100000, riskPct = 1, leverage = 5, costPct = null, maxOpen = Infinity } = {}) {
  let eq = capital, peak = capital, maxDD = 0, skipped = 0, costs = 0, day = null, dayStart = capital, open = [];
  const order = [...trades].sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time) || y.conf - x.conf || Math.abs(y.score) - Math.abs(x.score));
  const curve = [], taken = [];
  const close = (until) => { open = open.filter((p) => { if (p.exit > until) return true; eq += p.pnl; return false; }); };
  const endDay = () => { close('99'); peak = Math.max(peak, eq); maxDD = Math.max(maxDD, (peak - eq) / peak); curve.push({ date: day, eq, pnl: eq - dayStart }); };
  for (const t of order) {
    if (t.date !== day) { if (day) endDay(); day = t.date; dayStart = eq; }
    close(t.time);
    const rps = (t.risk_pct / 100) * t.entry;                   // rupees at risk per share
    const free = eq * leverage - open.reduce((s, p) => s + p.value, 0);
    // size by risk, capped at what the whole account could carry; take it only if that full size fits
    // in the free margin (no leftover-sized scraps of a position)
    const qty = Math.floor(Math.min((eq * riskPct) / 100 / rps, (eq * leverage) / t.entry));
    if (qty < 1 || eq <= 0 || qty * t.entry > free || open.length >= maxOpen) { skipped++; continue; }
    const gross = qty * rps * t.r;
    const cost = costPct == null ? qty * rps * (t.r - t.r_net) : (costPct / 100) * t.entry * qty;
    open.push({ exit: t.exit_time, value: qty * t.entry, pnl: gross - cost });
    taken.push({ ...t, qty, gross, cost, pnl: gross - cost }); costs += cost;
  }
  if (day) endDay();
  return { capital, final: eq, curve, taken, skipped, costs, maxDD };
}

// The same amount put into every trade on its own: every trade is taken, nothing is shared or skipped,
// no leverage. Profit = amount x the trade's % move (r x stop distance) minus the round-trip cost.
// The curve is the running total of those profits by day, starting from 0.
export function simulateEach(trades, { amount = 100000, costPct = null } = {}) {
  const order = [...trades].sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
  const taken = [], curve = [];
  let cum = 0, peak = 0, maxDDRs = 0, costs = 0, day = null, dayPnl = 0;
  const endDay = () => { peak = Math.max(peak, cum); maxDDRs = Math.max(maxDDRs, peak - cum); curve.push({ date: day, eq: cum, pnl: dayPnl }); };
  for (const t of order) {
    if (t.date !== day) { if (day) endDay(); day = t.date; dayPnl = 0; }
    const gross = amount * (t.risk_pct / 100) * t.r;
    const cost = amount * (costPct == null ? (t.risk_pct / 100) * (t.r - t.r_net) : costPct / 100);
    taken.push({ ...t, qty: Math.floor(amount / t.entry), gross, cost, pnl: gross - cost });
    cum += gross - cost; dayPnl += gross - cost; costs += cost;
  }
  if (day) endDay();
  // most trades open at the same moment = how much money this would really need
  let open = 0, peakOpen = 0;
  const ev = taken.flatMap((t) => [[t.date + t.time, 1], [t.date + t.exit_time + '~', -1]]).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
  for (const [, d] of ev) { open += d; peakOpen = Math.max(peakOpen, open); }
  return { mode: 'each', amount, capital: 0, final: cum, curve, taken, skipped: 0, costs, maxDD: 0, maxDDRs, peakOpen };
}

// The conventional report numbers, from a simulate() result.
export function metrics(res) {
  const t = res.taken, wins = t.filter((x) => x.pnl > 0), losses = t.filter((x) => x.pnl <= 0);
  const sum = (l) => l.reduce((s, x) => s + x.pnl, 0);
  let streak = 0, worstStreak = 0;
  for (const x of t) { streak = x.pnl <= 0 ? streak + 1 : 0; worstStreak = Math.max(worstStreak, streak); }
  const dayPnl = res.curve.map((d) => d.pnl);
  return {
    net: res.final - res.capital, netPct: res.capital ? (res.final / res.capital - 1) * 100 : null,
    maxDDRs: res.maxDDRs ?? null, peakOpen: res.peakOpen ?? null,
    gross: t.reduce((s, x) => s + x.gross, 0), costs: res.costs,
    trades: t.length, skipped: res.skipped, winRate: t.length ? (wins.length / t.length) * 100 : 0,
    grossProfit: sum(wins), grossLoss: -sum(losses), profitFactor: losses.length && sum(losses) ? sum(wins) / -sum(losses) : null,
    avgWin: wins.length ? sum(wins) / wins.length : 0, avgLoss: losses.length ? sum(losses) / losses.length : 0,
    expectancy: t.length ? sum(t) / t.length : 0,
    largestWin: Math.max(0, ...t.map((x) => x.pnl)), largestLoss: Math.min(0, ...t.map((x) => x.pnl)),
    maxDDPct: res.maxDD * 100, worstStreak,
    bestDay: Math.max(0, ...dayPnl), worstDay: Math.min(0, ...dayPnl), days: res.curve.length,
    losingDays: dayPnl.filter((p) => p < 0).length,
  };
}

// Group taken trades by a key -> [{ key, trades, winRate, net }]
export function breakdown(taken, keyFn, order) {
  const g = new Map();
  for (const t of taken) { const k = keyFn(t); if (!g.has(k)) g.set(k, []); g.get(k).push(t); }
  const rows = [...g].map(([key, l]) => ({ key, trades: l.length, winRate: (l.filter((x) => x.pnl > 0).length / l.length) * 100, net: l.reduce((s, x) => s + x.pnl, 0) }));
  return order ? rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)) : rows.sort((a, b) => String(a.key).localeCompare(String(b.key)));
}
