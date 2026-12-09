// Paper trading during replay: place pretend trades at the replay price and let the day play out.
//
// Rules (the same ones the backtest uses, so results are comparable):
//  - A trade fills at the price on screen: the close of the last finished 5-minute candle.
//  - As the clock moves on, each later candle is checked: stop first, then target. A candle that opens
//    beyond the stop fills at its open. Whatever is still open is closed at the open of the first candle
//    from 15:15.
//  - Cost: costPct of the trade's value per round trip, taken when the trade closes.
//  - No looking ahead: once you have seen a day up to some time, new trades can only be placed at that
//    time or later. "Start this day over" clears the day (you will have seen it, and it says so).
//  - Each day starts from the same amount, so days can be compared. Everything is kept in this browser.
import { fmt } from './charts.js';

const KEY = 'paper.v1';
const load = () => ({ start: 100000, costPct: 0.1, leverage: 5, days: {}, ...JSON.parse(localStorage.getItem(KEY) || '{}') });
const save = (st) => localStorage.setItem(KEY, JSON.stringify(st));
const rs = (n, sign) => `${n < 0 ? '−' : sign && n > 0 ? '+' : ''}₹${fmt(Math.abs(n), 0)}`;
const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'dn' : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const epoch = (date, hm) => Date.parse(`${date}T${hm}:00+05:30`) / 1000;
const hmOf = (t) => new Date((t + 19800) * 1000).toISOString().slice(11, 16);
const dirOf = (t) => (t.side === 'BUY' ? 1 : -1);

const dayOf = (st, date) => (st.days[date] ||= { seen: '00:00', trades: [] });
const closedPnl = (d) => d.trades.reduce((s, t) => s + (t.pnl ?? 0), 0);
const openOf = (d) => d.trades.filter((t) => t.exit == null);

function closeTrade(st, t, price, when, outcome) {
  t.exit = price; t.exitAt = when; t.outcome = outcome;
  t.cost = (st.costPct / 100) * t.entry * t.qty;
  t.pnl = (price - t.entry) * dirOf(t) * t.qty - t.cost;
}

// Walk one open trade through the candles that have finished since it was last checked.
export function settle(st, t, candles, date, nowTs) {
  for (const b of candles) {
    if (b.t < epoch(date, t.at) || b.t + 300 <= t.checked) continue;       // before entry, or already done
    const m = Math.floor(((b.t + 19800) % 86400) / 60);
    if (m >= 915) { if (b.t <= nowTs) closeTrade(st, t, b.o, hmOf(b.t), 'Closed at 15:15'); return; }
    if (b.t + 300 > nowTs) return;                                           // this candle has not finished yet
    const d = dirOf(t), worst = d > 0 ? b.l : b.h, best = d > 0 ? b.h : b.l;
    if ((worst - t.stop) * d <= 0) return closeTrade(st, t, (b.o - t.stop) * d < 0 ? b.o : t.stop, hmOf(b.t + 300), 'Stopped out');
    if ((best - t.target) * d >= 0) return closeTrade(st, t, t.target, hmOf(b.t + 300), 'Target hit');
    t.checked = b.t + 300;
  }
}

let queue = Promise.resolve();
export const paper = {
  state: load,
  // Called every time the replay clock lands on an instant. Settles open trades up to it.
  tick(at) {
    queue = queue.then(async () => {
      const [date, hm] = at.split('T'), nowTs = epoch(date, hm), candles = new Map();
      // fetch first, then load-change-save in one go, so a trade placed while a fetch was in flight is not overwritten
      for (const sym of new Set(openOf(dayOf(load(), date)).map((t) => t.sym))) {
        const r = await fetch(`/api/stock/${encodeURIComponent(sym)}?bars=90&at=${at}`).catch(() => null);
        if (r && r.ok) candles.set(sym, (await r.json()).series.c);
      }
      const st = load(), d = dayOf(st, date);
      if (hm > d.seen) d.seen = hm;
      for (const t of openOf(d)) if (candles.has(t.sym)) settle(st, t, candles.get(t.sym), date, nowTs);
      save(st);
    }).catch(() => {});
    return queue;
  },

  // The strip under the top bar.
  bar(el, at, bySym, { openStock, openSheet, refresh }) {
    if (!at) { el.hidden = true; return; }
    const st = load(), [date, hm] = at.split('T'), d = dayOf(st, date), open = openOf(d);
    const unreal = open.reduce((s, t) => s + ((bySym.get(t.sym)?.price ?? t.entry) - t.entry) * dirOf(t) * t.qty, 0);
    const done = d.trades.filter((t) => t.exit != null), realised = closedPnl(d);
    el.hidden = false;
    el.innerHTML = `<b>Paper account</b><span>${date} ${hm}</span>
      <span>Balance <b>${rs(st.start + realised)}</b></span>
      <span>Open ${open.length ? open.map((t) => { const u = ((bySym.get(t.sym)?.price ?? t.entry) - t.entry) * dirOf(t) * t.qty; return `<a data-sym="${esc(t.sym)}">${esc(t.sym)} <i class="${cls(u)}">${rs(u, true)}</i></a>`; }).join(' ') : '<b>none</b>'}</span>
      <span>Closed today <b class="${cls(realised)}">${rs(realised, true)}</b> (${done.filter((t) => t.pnl > 0).length} won, ${done.filter((t) => t.pnl <= 0).length} lost)</span>
      ${open.length ? `<span>Unrealised <b class="${cls(unreal)}">${rs(unreal, true)}</b></span>` : ''}
      <button data-list>Trades and past days</button>
      <span class="hint">${d.trades.length ? '' : 'Open a stock to place a pretend trade'}</span>`;
    el.querySelectorAll('[data-sym]').forEach((a) => (a.onclick = () => openStock(a.dataset.sym)));
    el.querySelector('[data-list]').onclick = () => paper.list(date, { openSheet, refresh });
  },

  // The order ticket inside a stock's sheet. `s` is the board row (price, atr-based levels), `plan` the tool's plan.
  ticket(el, s, at, plan, refresh) {
    if (!el) return;
    if (!at) { el.innerHTML = '<div class="pp-note">Paper trading works in replay: pick a date in the top bar, then come back to this stock.</div>'; el.dataset.key = ''; return; }
    const st = load(), [date, hm] = at.split('T'), d = dayOf(st, date), mine = openOf(d).find((t) => t.sym === s.sym);
    const key = `${s.sym}|${at}|${mine ? mine.id : ''}|${d.seen}|${d.trades.length}`;
    if (el.dataset.key === key) return;                        // nothing changed: keep what the user is typing
    el.dataset.key = key;
    if (mine) {
      const u = (s.price - mine.entry) * dirOf(mine) * mine.qty;
      el.innerHTML = `<div class="pp"><h4>Your paper trade</h4>
        <p>${mine.side === 'BUY' ? 'Bought' : 'Sold'} <b>${mine.qty}</b> at <b>₹${fmt(mine.entry)}</b> at ${mine.at} · stop <b class="dn">₹${fmt(mine.stop)}</b> · target <b class="up">₹${fmt(mine.target)}</b></p>
        <p>Now ₹${fmt(s.price)}: <b class="${cls(u)}">${rs(u, true)}</b> before costs. It closes by itself at the stop, the target, or 15:15.</p>
        <button class="pp-go" data-close>Close now at ₹${fmt(s.price)}</button></div>`;
      el.querySelector('[data-close]').onclick = () => { const x = load(), t = openOf(dayOf(x, date)).find((y) => y.id === mine.id); if (t) { closeTrade(x, t, s.price, hm, 'Closed by hand'); save(x); } refresh(); };
      return;
    }
    if (hm < d.seen) { el.innerHTML = `<div class="pp-note">You have already looked ahead to ${d.seen} on this day, so a trade here would use hindsight. Move the slider to ${d.seen} or later, or start the day over from <b>Trades and past days</b>.</div>`; return; }
    if (hm < '09:30' || hm > '14:30') { el.innerHTML = '<div class="pp-note">New paper trades can be placed between 09:30 and 14:30, like the tool\'s own plans.</div>'; return; }
    const bal = st.start + closedPnl(d), planSide = plan?.side === 'SELL' ? 'SELL' : 'BUY';
    const gap = plan ? Math.abs(plan.entry - plan.stop) : s.price * 0.003, tgap = plan ? Math.abs(plan.t1 - plan.entry) : gap * 1.5;
    el.innerHTML = `<form class="pp" novalidate><h4>Place a paper trade <small>balance ${rs(bal)}</small></h4>
      <div class="pp-side"><button type="button" data-side="BUY">Buy</button><button type="button" data-side="SELL">Sell</button></div>
      <div class="pp-grid">
        <label>Entry<output>₹${fmt(s.price)}</output><small>the price on screen</small></label>
        <label>Stop<input name="stop" type="number" step="0.05"></label>
        <label>Target<input name="target" type="number" step="0.05"></label>
        <label>Size by<select name="mode"><option value="risk">Risk, % of balance</option><option value="amount">Amount, ₹</option></select></label>
        <label><span data-sizelabel>Risk %</span><input name="size" type="number" step="0.1" min="0" value="1"></label>
        <label>Quantity<output data-qty></output></label>
      </div>
      <p class="pp-sum" data-sum></p>
      <button class="pp-go" data-go></button></form>`;
    const f = el.querySelector('form'); let side = planSide;
    const fill = () => { const d1 = side === 'BUY' ? 1 : -1; f.stop.value = (s.price - d1 * gap).toFixed(2); f.target.value = (s.price + d1 * tgap).toFixed(2); };
    const calc = () => {
      const d1 = side === 'BUY' ? 1 : -1, stop = +f.stop.value, target = +f.target.value, risk = (s.price - stop) * d1;
      const used = openOf(d).reduce((a, t) => a + t.qty * t.entry, 0), room = bal * st.leverage - used;
      const want = f.mode.value === 'risk' ? (bal * (+f.size.value / 100)) / risk : +f.size.value / s.price;
      const qty = Math.max(0, Math.floor(Math.min(want, room / s.price)));
      el.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === side));
      el.querySelector('[data-sizelabel]').textContent = f.mode.value === 'risk' ? 'Risk %' : 'Amount ₹';
      el.querySelector('[data-qty]').textContent = Number.isFinite(qty) ? qty : '—';
      const err = !(risk > 0) ? `The stop must be ${side === 'BUY' ? 'below' : 'above'} the entry.` : !((target - s.price) * d1 > 0) ? `The target must be ${side === 'BUY' ? 'above' : 'below'} the entry.` : !(qty >= 1) ? 'Not enough free margin for even one share at this size.' : '';
      const cost = (st.costPct / 100) * s.price * qty;
      el.querySelector('[data-sum]').innerHTML = err ? `<span class="dn">${err}</span>`
        : `If stopped: <b class="dn">${rs(-(risk * qty) - cost)}</b> · if the target is hit: <b class="up">${rs((target - s.price) * d1 * qty - cost, true)}</b> · value ${rs(s.price * qty)} · cost ${rs(cost)}${Math.floor(want) > qty ? ' · size cut to fit the margin' : ''}`;
      const go = el.querySelector('[data-go]'); go.disabled = Boolean(err); go.textContent = `${side === 'BUY' ? 'Buy' : 'Sell'} ${qty || ''} ${s.sym} at ₹${fmt(s.price)} (pretend)`; go.className = `pp-go ${side === 'BUY' ? 'buy' : 'sell'}`;
      return { err, qty, stop, target };
    };
    el.querySelectorAll('[data-side]').forEach((b) => (b.onclick = () => { side = b.dataset.side; fill(); calc(); }));
    f.mode.onchange = () => { f.size.value = f.mode.value === 'risk' ? 1 : 100000; calc(); };
    f.oninput = calc;
    f.onsubmit = (e) => {
      e.preventDefault();
      const { err, qty, stop, target } = calc(); if (err) return;
      const x = load();
      dayOf(x, date).trades.push({ id: Date.now(), sym: s.sym, side, qty, entry: s.price, at: hm, stop, target, checked: epoch(date, hm), exit: null });
      save(x); refresh();
    };
    fill(); calc();
  },

  // Today's trades and every past day, in a sheet.
  list(date, { openSheet, refresh }) {
    const st = load(), d = dayOf(st, date);
    const row = (t) => `<tr><td>${t.at}${t.exitAt ? `→${t.exitAt}` : ''}</td><td>${esc(t.sym)}</td><td>${t.side === 'BUY' ? 'Buy' : 'Sell'} ${t.qty}</td><td class="mono">${fmt(t.entry)}</td><td class="mono">${t.exit != null ? fmt(t.exit) : '—'}</td><td>${t.outcome || 'open'}</td><td class="mono ${cls(t.pnl ?? 0)}">${t.pnl != null ? rs(t.pnl, true) : '—'}</td></tr>`;
    const days = Object.entries(st.days).filter(([, x]) => x.trades.length).sort((a, b) => b[0].localeCompare(a[0]));
    openSheet(`<div class="pp-list"><h3>Paper trades · ${date}</h3>
      ${d.trades.length ? `<table class="sig"><tr><th>Time</th><th>Stock</th><th>Side</th><th>Entry</th><th>Exit</th><th>Result</th><th>Net</th></tr>${d.trades.map(row).join('')}</table>` : '<p class="muted">No trades on this day yet.</p>'}
      <p><button class="pp-go" data-reset>Start this day over</button> <small class="muted">Clears this day's trades and lets you trade it from the start again. You will have seen how the day went.</small></p>
      <h3>Past days</h3>
      ${days.length ? `<table class="sig"><tr><th>Day</th><th>Trades</th><th>Won</th><th>Net</th><th>${rs(st.start)} became</th></tr>${days.map(([k, x]) => { const done = x.trades.filter((t) => t.exit != null), p = closedPnl(x); return `<tr><td>${k}</td><td>${x.trades.length}</td><td>${done.filter((t) => t.pnl > 0).length} of ${done.length}</td><td class="mono ${cls(p)}">${rs(p, true)}</td><td class="mono">${rs(st.start + p)}</td></tr>`; }).join('')}</table>` : '<p class="muted">Nothing yet.</p>'}
      <small class="muted">Each day starts from ${rs(st.start)}. Costs are ${st.costPct}% of the trade's value per round trip. Kept in this browser only.</small></div>`);
    document.querySelector('.pp-list [data-reset]').onclick = () => { const x = load(); delete x.days[date]; save(x); refresh(); paper.list(date, { openSheet, refresh }); };
  },
};

// self-check of the exit walk on made-up candles (runs once on load; cheap)
{
  const st = { costPct: 0, days: {} }, D = '2026-01-05', T0 = epoch(D, '10:00');
  const bar = (i, o, h, l, c) => ({ t: T0 + i * 300, o, h, l, c });
  const mk = () => ({ sym: 'ACME', side: 'BUY', qty: 10, entry: 100, at: '10:00', stop: 99, target: 102, checked: T0, exit: null });
  let t = mk(); settle(st, t, [bar(0, 100, 101, 99.5, 100.5), bar(1, 100.5, 102.5, 100, 102)], D, T0 + 600);
  console.assert(t.exit === 102 && t.outcome === 'Target hit' && t.pnl === 20, 'paper: target', t);
  t = mk(); settle(st, t, [bar(0, 98, 98.5, 97, 98)], D, T0 + 300);
  console.assert(t.exit === 98 && t.outcome === 'Stopped out', 'paper: gap through the stop fills at the open', t);
  t = mk(); settle(st, t, [bar(0, 100, 103, 98, 101)], D, T0 + 300);
  console.assert(t.outcome === 'Stopped out', 'paper: stop counts first when one candle touches both', t);
  t = mk(); settle(st, t, [bar(0, 100, 101, 99.5, 100.5)], D, T0 + 200);
  console.assert(t.exit == null, 'paper: an unfinished candle is not used', t);
}
