// Simulation page: pick a starting amount and rules, see what following the triggered plans did.
// Layout follows the usual backtest report: setup bar, verdict, headline tiles, equity curve,
// breakdowns, trade list. All figures are after costs unless they say otherwise.
import { setup, css, fmt } from './charts.js';
import { parseTrades, filterTrades, simulate, simulateEach, metrics, breakdown } from './sim.js';

const SETUPS = ['ORB LONG', 'ORB SHORT', 'OB PULLBACK LONG', 'OB PULLBACK SHORT', 'VWAP PULLBACK LONG', 'VWAP PULLBACK SHORT'];
const rs = (n, sign) => `${n < 0 ? '−' : sign && n > 0 ? '+' : ''}₹${fmt(Math.abs(n), 0)}`;
const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'dn' : '');
let T = null, last = null;

export async function renderSim(el) {
  if (!T) {
    const r = await fetch('/api/trades').catch(() => null);
    if (!r || !r.ok) { el.innerHTML = '<div class="subpage"><h1>Simulation</h1><div class="card"><p>No backtest data yet. Run <b>node backfill.js</b> in the project folder, then reload.</p></div></div>'; return; }
    T = parseTrades(await r.text());
  }
  if (el.querySelector('#simForm')) return run(el);
  const days = [...new Set(T.map((t) => t.date))].sort();
  const saved = JSON.parse(localStorage.getItem('sim.form') || '{}');
  // saved values go into attributes, so escape them
  const v = (k, d) => String(saved[k] ?? d).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const savedSetups = Array.isArray(saved.setups) ? saved.setups : SETUPS;
  el.innerHTML = `<div class="subpage sim">
    <h1>Simulation</h1>
    <p class="lead">Start with an amount, choose which of the tool's triggered plans to take, and see what the account would have done over ${days.length} past sessions (${T.length.toLocaleString('en-IN')} plans). Entries, stops and targets are the tool's own; nothing here is a forecast.</p>
    <form class="card sim-form" id="simForm">
      <label>How the money is used<select name="mode">${[['each', 'The amount on every trade, each on its own'], ['account', 'One account shared across trades']].map(([k, l]) => `<option value="${k}" ${k === v('mode', 'each') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Amount (₹)<input name="capital" type="number" min="1000" step="1000" value="${v('capital', 100000)}"></label>
      <label>Risk per trade (% of balance)<input name="riskPct" type="number" min="0.1" max="10" step="0.1" value="${v('riskPct', 1)}"></label>
      <label>Leverage<select name="leverage">${[1, 2, 3, 4, 5].map((x) => `<option ${x == v('leverage', 5) ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label>Cost per round trip (% of trade value)<input name="costPct" type="number" min="0" max="1" step="0.01" value="${v('costPct', 0.1)}"></label>
      <label>From<input name="from" type="date" min="${days[0]}" max="${days.at(-1)}" value="${v('from', days[0])}"></label>
      <label>To<input name="to" type="date" min="${days[0]}" max="${days.at(-1)}" value="${v('to', days.at(-1))}"></label>
      <label>Minimum confidence<select name="minConf">${[50, 67, 83].map((x) => `<option value="${x}" ${x == v('minConf', 50) ? 'selected' : ''}>${x}% and above</option>`).join('')}</select></label>
      <label>Side<select name="side">${[['', 'Buy and sell'], ['BUY', 'Buy only'], ['SELL', 'Sell only']].map(([k, l]) => `<option value="${k}" ${k === v('side', '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Enter from<input name="timeFrom" type="time" min="09:30" max="14:30" step="300" value="${v('timeFrom', '09:30')}"></label>
      <label>Enter until<input name="timeTo" type="time" min="09:30" max="14:30" step="300" value="${v('timeTo', '14:30')}"></label>
      <label>Minimum stop distance (% of price)<input name="minStop" type="number" min="0" max="2" step="0.05" value="${v('minStop', 0)}"></label>
      <label>Market direction<select name="market">${[['', 'Any'], ['with', 'Only with the market']].map(([k, l]) => `<option value="${k}" ${k === v('market', '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Most positions open at once<input name="maxOpen" type="number" min="1" step="1" placeholder="no limit" value="${v('maxOpen', '')}"></label>
      <fieldset><legend>Setups</legend>${SETUPS.map((s) => `<label class="ck"><input type="checkbox" name="setup" value="${s}" ${savedSetups.includes(s) ? 'checked' : ''}>${s}</label>`).join('')}</fieldset>
    </form>
    <div id="simOut"></div>
  </div>`;
  el.querySelector('#simForm').oninput = () => run(el);
  run(el);
}

function run(el) {
  const form = el.querySelector('#simForm'), acct = ['riskPct', 'leverage', 'maxOpen'];
  for (const k of acct) form[k].disabled = false;            // disabled fields are left out of FormData
  const fd = new FormData(form);
  const g = (k) => fd.get(k), n = (k) => Number(fd.get(k));
  const f = { mode: g('mode'), capital: n('capital') || 100000, riskPct: n('riskPct') || 1, leverage: n('leverage') || 1, costPct: g('costPct') === '' ? null : n('costPct'),
    from: g('from'), to: g('to'), minConf: n('minConf'), side: g('side') || null, timeFrom: g('timeFrom'), timeTo: g('timeTo'),
    minStop: n('minStop'), market: g('market') || null, maxOpen: g('maxOpen') ? n('maxOpen') : '', setups: fd.getAll('setup') };
  localStorage.setItem('sim.form', JSON.stringify(f));
  const pool = filterTrades(T, f);
  const each = f.mode === 'each';
  for (const k of acct) form[k].disabled = each;              // only an account has these
  const res = each ? simulateEach(pool, { amount: f.capital, costPct: f.costPct }) : simulate(pool, { ...f, maxOpen: f.maxOpen || Infinity }), m = metrics(res);
  last = res;
  const out = el.querySelector('#simOut');
  if (!m.trades) { out.innerHTML = '<div class="card"><p>No trades match these rules.</p></div>'; return; }
  const tile = (label, big, sub, c = '') => `<div class="card"><span class="muted">${label}</span><div class="big ${c}">${big}</div><small class="muted">${sub}</small></div>`;
  const table = (title, rows) => `<div class="card"><h3>${title}</h3><table class="sig"><tr><th>${title.replace('By ', '')}</th><th>Trades</th><th>Won</th><th>Net</th></tr>${rows.map((r) => `<tr><td>${r.key}</td><td>${r.trades}</td><td>${r.winRate.toFixed(0)}%</td><td class="${cls(r.net)} mono">${rs(r.net, true)}</td></tr>`).join('')}</table></div>`;
  let cum = 0;
  const list = res.taken.map((t) => ({ ...t, cum: (cum += t.pnl) }));
  out.innerHTML = `
    <div class="card sim-verdict">${each
      ? `<b class="${cls(m.net)}">${rs(f.capital)} on each of ${m.trades.toLocaleString('en-IN')} trades ${m.net >= 0 ? 'made' : 'lost'} ${rs(Math.abs(m.net))} in total</b>: ${rs(m.expectancy, true)} a trade on average, which is ${((m.expectancy / f.capital) * 100).toFixed(3)}% of the amount.`
      : `<b class="${cls(m.net)}">${m.net >= 0 ? 'Made' : 'Lost'} ${rs(Math.abs(m.net))} (${m.netPct.toFixed(1)}%)</b> over ${m.days} sessions and ${m.trades.toLocaleString('en-IN')} trades.`}
      Before costs the trades ${m.gross >= 0 ? 'made' : 'lost'} ${rs(Math.abs(m.gross))}; costs took ${rs(m.costs)}.
      ${m.trades < 100 ? '<br><span class="warn">Fewer than 100 trades: too few to trust the result.</span>' : ''}
      <br><small class="muted">Past sessions only. Rules chosen after looking at the results usually stop working on new days: in the stored test, 1 of the 20 best filters from the first half of the sessions still made money in the second half (backtest/report.txt).</small></div>
    <div class="score-row sim-tiles">
      ${each ? tile('Total over all trades', rs(m.net, true), `${rs(m.expectancy, true)} a trade on average`, cls(m.net))
        : tile('Net profit', rs(m.net, true), `${rs(res.capital)} became ${rs(res.final)}`, cls(m.net))}
      ${tile('Win rate', `${m.winRate.toFixed(0)}%`, `average win ${rs(m.avgWin)}, average loss ${rs(m.avgLoss)}`)}
      ${tile('Profit factor', m.profitFactor == null ? '—' : m.profitFactor.toFixed(2), 'money won ÷ money lost; above 1 is profitable')}
      ${each ? tile('Largest fall', rs(m.maxDDRs), `in the running total, from a peak, at day ends; worst day ${rs(m.worstDay)}`, 'dn')
        : tile('Largest fall', `${m.maxDDPct.toFixed(0)}%`, `from a peak, measured at day ends; worst day ${rs(m.worstDay)}`, 'dn')}
      ${each ? tile('Trades taken', m.trades.toLocaleString('en-IN'), `all of them; at the busiest moment ${m.peakOpen} were open at once, needing ${rs(m.peakOpen * f.capital)}`)
        : tile('Trades taken', m.trades.toLocaleString('en-IN'), `${m.skipped.toLocaleString('en-IN')} skipped: no free margin or position limit`)}
      ${tile('Total costs', rs(m.costs), `${rs(m.expectancy, true)} a trade after costs`)}
    </div>
    <div class="card"><h3>${each ? 'Running total of profit, day by day' : 'Account balance, day by day'}</h3><canvas id="simEq" style="width:100%;height:240px;display:block"></canvas>
      <small class="muted">Dashed line = ${each ? 'zero' : 'the starting amount'}. Losing days: ${m.losingDays} of ${m.days}. Best day ${rs(m.bestDay, true)}, worst day ${rs(m.worstDay)}. Longest run of losing trades: ${m.worstStreak}. Largest win ${rs(m.largestWin)}, largest loss ${rs(m.largestLoss)}.</small></div>
    <div class="sim-3">
      ${table('By confidence', breakdown(res.taken, (t) => `${t.conf}%`, ['83%', '67%', '50%']))}
      ${table('By setup', breakdown(res.taken, (t) => t.setup))}
      ${table('By entry hour', breakdown(res.taken, (t) => `${t.time.slice(0, 2)}:00`))}
    </div>
    <div class="card"><h3>Trades <button id="simCsv" class="sim-btn">Download all ${m.trades.toLocaleString('en-IN')} as CSV</button></h3>
      <div class="sim-scroll"><table class="sig"><tr><th>Date</th><th>Time</th><th>Stock</th><th>Setup</th><th>Conf</th><th>Qty</th><th>Entry</th><th>Exit</th><th>Result</th><th>Net</th><th>Running total</th></tr>
      ${list.slice(-200).reverse().map((t) => `<tr><td>${t.date}</td><td>${t.time}→${t.exit_time}</td><td>${t.sym}</td><td>${t.side === 'BUY' ? 'Buy' : 'Sell'} · ${t.setup}</td><td>${t.conf}%</td><td>${t.qty}</td><td class="mono">${fmt(t.entry)}</td><td class="mono">${fmt(t.exit)}</td><td>${t.outcome}</td><td class="${cls(t.pnl)} mono">${rs(t.pnl, true)}</td><td class="${cls(t.cum)} mono">${rs(t.cum, true)}</td></tr>`).join('')}
      </table></div><small class="muted">${m.trades > 200 ? 'Latest 200 shown.' : ''} If a 5-minute candle touched both the stop and a target, the stop is counted.</small></div>`;
  drawEquity(out.querySelector('#simEq'), res);
  out.querySelector('#simCsv').onclick = () => {
    const cols = ['date', 'time', 'exit_time', 'sym', 'setup', 'side', 'conf', 'qty', 'entry', 'exit', 'outcome', 'gross', 'cost', 'pnl'];
    const csv = [cols.join(','), ...res.taken.map((t) => cols.map((c) => (typeof t[c] === 'number' ? Math.round(t[c] * 100) / 100 : t[c])).join(','))].join('\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: 'simulation-trades.csv' });
    a.click(); URL.revokeObjectURL(a.href);
  };
}

function drawEquity(cv, res) {
  const { ctx: g, w, h } = setup(cv);
  const pts = [res.capital, ...res.curve.map((d) => d.eq)];
  const lo = Math.min(...pts), hi = Math.max(...pts), pad = (hi - lo) * 0.08 || 1;
  const L = 64, B = 20, X = (i) => L + (i / (pts.length - 1 || 1)) * (w - L - 8), Y = (v) => 8 + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (h - B - 8);
  const col = css(res.final >= res.capital ? '--g' : '--r'), TX3 = css('--tx3');
  g.font = "500 10px 'JetBrains Mono'"; g.fillStyle = TX3; g.strokeStyle = css('--line');
  for (const v of [lo, (lo + hi) / 2, hi]) { g.fillText(`₹${fmt(v, 0)}`, 2, Y(v) + 3); g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - 8, Y(v)); g.stroke(); }
  g.setLineDash([4, 4]); g.strokeStyle = TX3; g.beginPath(); g.moveTo(L, Y(res.capital)); g.lineTo(w - 8, Y(res.capital)); g.stroke(); g.setLineDash([]);
  g.strokeStyle = col; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath(); pts.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)))); g.stroke();
  g.fillStyle = TX3; g.fillText(res.curve[0].date, L, h - 5); const e = res.curve.at(-1).date; g.fillText(e, w - 8 - g.measureText(e).width, h - 5);
}
