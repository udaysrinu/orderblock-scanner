// "How a call is made": one stock at one instant, built up step by step on its own chart.
// Every number comes from /api/explain, which runs the same engine as the board.
import { setup, css, fmt } from './charts.js';
import { parseTrades } from './sim.js';

const IST = 19800;
const clock = (t) => { const m = Math.floor(((t + IST) % 86400) / 60); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const day = (t) => new Date((t + IST) * 1000).toISOString().slice(0, 10);
const rs = (n) => `₹${fmt(n)}`;
const sgn = (n, d = 1) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const X = { d: null, step: 0, k: 1, raf: null, timer: null, trades: null };

export async function renderExplain(el, ctx) {
  const days = await fetch('/api/replay/days').then((r) => r.json()).then((x) => x.days).catch(() => []);
  const at0 = ctx.at || (days.length ? `${days.at(-1)}T11:00` : '');
  el.innerHTML = `<div class="subpage ex">
    <h1>How a call is made</h1>
    <p class="lead">One stock, one moment, one step at a time. The chart adds each thing the tool looks at, in the order it looks, and the panel says what it found, with that stock's real numbers.</p>
    <form class="card sim-form" id="exForm">
      <label>Date<input name="date" type="date" min="${days[0] || ''}" max="${days.at(-1) || ''}" value="${at0.slice(0, 10)}"></label>
      <label>Time<input name="time" type="time" min="09:30" max="15:30" step="300" value="${at0.slice(11) || '11:00'}"></label>
      <label>Stock<select name="sym"><option value="">Pick one for me (a plan at its entry)</option>${ctx.symbols.map((s) => `<option>${esc(s)}</option>`).join('')}</select></label>
    </form>
    <div class="card ex-main">
      <div class="ex-chart"><h3 id="exTitle"></h3><canvas id="exCv" style="width:100%;height:440px;display:block"></canvas></div>
      <div class="ex-side">
        <div class="ex-nav"><button id="exPrev" class="sim-btn">◀ Back</button><button id="exPlay" class="sim-btn">▶ Play all</button><button id="exNext" class="sim-btn">Next ▶</button></div>
        <div class="ex-dots" id="exDots"></div>
        <div id="exText"></div>
      </div>
    </div>
  </div>`;
  const form = el.querySelector('#exForm');
  const load = async () => {
    stop(el);
    const at = form.date.value ? `${form.date.value}T${form.time.value || '11:00'}` : '';
    const r = await fetch(`/api/explain/${encodeURIComponent(form.sym.value)}${at ? `?at=${at}` : ''}`).catch(() => null);
    if (!r || !r.ok) { el.querySelector('#exText').innerHTML = '<p>No stored candles for that stock at that moment (weekend, holiday, before 09:20, or not downloaded yet).</p>'; return; }
    X.d = await r.json(); X.step = 0;
    if (!X.trades) X.trades = await fetch('/api/trades').then((x) => (x.ok ? x.text() : '')).then((t) => (t ? parseTrades(t) : [])).catch(() => []);
    go(el, 0);
  };
  form.oninput = load;
  el.querySelector('#exPrev').onclick = () => { stop(el); go(el, X.step - 1); };
  el.querySelector('#exNext').onclick = () => { stop(el); go(el, X.step + 1); };
  el.querySelector('#exPlay').onclick = () => {
    if (X.timer) return stop(el);
    el.querySelector('#exPlay').textContent = '❚❚ Pause';
    if (X.step >= steps(X.d).length - 1) go(el, 0);
    X.timer = setInterval(() => { if (X.step >= steps(X.d).length - 1) stop(el); else go(el, X.step + 1); }, 4500);
  };
  load();
}
function stop(el) { clearInterval(X.timer); X.timer = null; const b = el.querySelector('#exPlay'); if (b) b.textContent = '▶ Play all'; }

// The block the plan is built on: the live zone if there is one, else the most recent break.
function featured(d) {
  const z = d.analysis.zone;
  return d.blocks.find((b) => !b.mitigated && b.top === z.top && b.bot === z.bot) || [...d.blocks].sort((a, b) => b.bosI - a.bosI)[0] || null;
}

// Each step: [title, html]. Written from the data, so the words always match the chart.
function steps(d) {
  const a = d.analysis, p = d.plan, b = featured(d), c = d.candles, up = b?.dir === 'bull';
  const real = b && !b.mitigated && b.top === a.zone.top && b.bot === a.zone.bot;
  const out = [];
  out.push(['1 · The candles', `<p>Each bar is 5 minutes of trading in <b>${esc(d.sym)}</b>: green closed higher than it opened, red closed lower. The tool reads the last 5 sessions; the last ${c.length} bars are drawn, up to <b>${clock(d.asOf)}</b> on ${day(d.asOf)}.</p><p>Price now <b>${rs(a.price)}</b>, ${sgn(a.chg, 2)}% on the day. Nothing after this moment is used.</p>`]);
  out.push(['2 · Swing points', `<p>A <b>swing high</b> is a bar whose high beats the 3 bars on each side; a <b>swing low</b> is the mirror image. They mark where the price turned.</p><p>Found on this chart: ${d.swings.highs.length} swing highs (▽) and ${d.swings.lows.length} swing lows (△).</p>`]);
  if (b) {
    out.push(['3 · A break of structure', `<p>The tool waits for a candle to <b>close ${up ? 'above a swing high' : 'below a swing low'}</b>. That says the old ${up ? 'ceiling' : 'floor'} gave way.</p><p>Here the swing ${up ? 'high' : 'low'} at <b>${rs(b.bos)}</b> was broken by the candle at <b>${b.bosI >= 0 ? clock(c[Math.min(b.bosI, c.length - 1)].t) : 'an earlier session'}</b> (dashed line). Direction of the latest break: <b>${a.structure === 'bull' ? 'up' : a.structure === 'bear' ? 'down' : 'none'}</b>.</p>`]);
    out.push(['4 · The order block', `<p>It then walks back to the <b>last ${up ? 'red' : 'green'} candle before that move</b>. That candle's high-to-low range is the order block: the idea is that big ${up ? 'buying' : 'selling'} started there and will be defended if the price returns.</p><p>Zone: <b>${rs(b.bot)} – ${rs(b.top)}</b> (shaded). It is kept only if the move away was larger than 1.2 × the average bar range (${rs(a.atr)}), and it dies when a candle closes through it.</p>${real ? '' : `<p class="warn">This stock has no live zone on the plan's side right now, so the tool falls back to a zone built from the current price (${rs(a.zone.bot)} – ${rs(a.zone.top)}). The backtest does not count trades made on such a zone.</p>`}`]);
  } else out.push(['3 · No break yet', '<p>No candle has closed beyond a swing point in this window, so there is no order block. The tool builds a placeholder zone from the current price.</p>']);
  out.push([`${out.length + 1} · Average price and trend`, `<p>The <b>dashed blue line</b> is the day's volume-weighted average price (VWAP): what the average share cost today. The <b>grey line</b> is the average of the last 20 closes.</p><p>Price is <b>${sgn(a.dvwap, 2)}%</b> ${a.dvwap >= 0 ? 'above' : 'below'} VWAP (${rs(a.vwap)}). Today's volume per bar is <b>${a.rvol.toFixed(2)}×</b> the prior days'.</p>`]);
  const raw = a.parts.reduce((s, x) => s + x[1], 0), max = Math.max(...a.parts.map((x) => Math.abs(x[1])), 1);
  out.push([`${out.length + 1} · The score`, `<p>Each observation adds or removes points:</p><div class="ex-parts">${a.parts.map(([l, v]) => `<div><span>${esc(l)}</span><i><i class="${v >= 0 ? 'up' : 'dn'}" style="width:${(Math.abs(v) / max) * 50}%;${v >= 0 ? 'left:50%' : `right:50%`}"></i></i><b class="${v > 0 ? 'up' : v < 0 ? 'dn' : ''}">${sgn(v)}</b></div>`).join('')}</div>
    <p>Sum <b>${sgn(raw)}</b> × volume factor <b>${a.volMult.toFixed(2)}</b> = ${sgn(raw * a.volMult)}, squeezed onto a −100 to +100 scale: <b class="${a.score > 0 ? 'up' : a.score < 0 ? 'dn' : ''}">${sgn(a.score, 0)}</b>. That is the number in the ring. ${a.score >= 25 ? 'At +25 or more the stock is listed as bullish.' : a.score <= -25 ? 'At −25 or less the stock is listed as bearish.' : 'Between −25 and +25 the stock is neutral.'} The largest piece is usually the day's move, so the board mostly ranks what has already moved.</p>`]);
  if (p) {
    const buy = p.side === 'BUY', risk = Math.abs(p.entry - p.stop);
    out.push([`${out.length + 1} · The plan`, `<p>Setup chosen: <b>${esc(p.setup)}</b>. ${esc(p.reasons[0] || '')}.</p>
      <p><b>Entry ${rs(p.entry)}</b> · <b class="dn">stop ${rs(p.stop)}</b> · <b class="up">target 1 ${rs(p.t1)}</b> · <b class="up">target 2 ${rs(p.t2)}</b></p>
      <p>Risk per share is entry to stop: ${rs(risk)} (${((risk / p.entry) * 100).toFixed(2)}% of the price). Target 1 is 1.5 × that; target 2 is 3 × that or the second ${buy ? 'resistance' : 'support'} level, whichever is further. So the "R:R" of ${p.rr} / ${p.rr2} is set by the rule, not by the stock.</p>
      <p>State now: <b>${p.state}</b>. ${esc(p.action)}</p>`]);
    const all = [...p.reasons.slice(1).map((r) => [true, r]), ...p.warnings.filter((w) => w.startsWith('Missing: ')).map((w) => [false, w.slice(9)])];
    out.push([`${out.length + 1} · Confidence`, `<p>Confidence is a count of six yes/no checks, not a probability:</p><ul class="ex-checks">${all.map(([ok, l]) => `<li class="${ok ? 'up' : 'dn'}">${ok ? '✓' : '✗'} ${esc(l)}</li>`).join('')}</ul><p><b>${all.filter((x) => x[0]).length} of ${all.length}</b> pass = <b>${p.conf}%</b>.${d.at ? ' In replay the futures check always fails, because past open interest is not stored.' : ''} In the backtest, the 83% group won about half the time.</p>`]);
  }
  if (d.later.length) {
    const mine = (X.trades || []).filter((x) => x.sym === d.sym && x.date === day(d.asOf) && (!p || x.setup === p.setup));
    const t = mine.find((x) => x.time >= clock(d.asOf)) || mine[0], early = t && t.time < clock(d.asOf);
    out.push([`${out.length + 1} · What happened next`, `<p>The faded candles are the rest of that day. <b>The tool could not see them</b> when it made the plan.</p>${t
      ? `<p>The backtest's record: ${early ? 'this setup had already triggered earlier, at' : 'the plan triggered at'} <b>${t.time}</b> at ${rs(t.entry)} and ended <b>${esc(t.outcome)}</b> at ${t.exit_time} (${rs(t.exit)}). On ₹1,00,000 that was <b class="${t.r_net > 0 ? 'up' : 'dn'}">${t.r_net > 0 ? '+' : '−'}₹${fmt(Math.abs(100000 * (t.risk_pct / 100) * t.r_net), 0)}</b> after costs.</p>`
      : '<p>The backtest has no trade for this setup on this day: the price never came to the entry while new trades were allowed (09:30 to 14:30), or its zone was a placeholder.</p>'}`]);
  }
  return out;
}

function go(el, n) {
  const st = steps(X.d);
  X.step = Math.max(0, Math.min(st.length - 1, n));
  el.querySelector('#exTitle').textContent = `${X.d.sym} · ${X.d.name} · ${day(X.d.asOf)} ${clock(X.d.asOf)}${X.d.at ? ' (replay)' : ' (latest)'}`;
  el.querySelector('#exDots').innerHTML = st.map((s, i) => `<button class="${i === X.step ? 'on' : ''}" data-i="${i}" title="${esc(s[0])}"></button>`).join('');
  el.querySelectorAll('#exDots button').forEach((b) => (b.onclick = () => { stop(el); go(el, +b.dataset.i); }));
  el.querySelector('#exText').innerHTML = `<h3>${esc(st[X.step][0])}</h3>${st[X.step][1]}`;
  cancelAnimationFrame(X.raf);
  const t0 = performance.now(), cv = el.querySelector('#exCv'), name = st[X.step][0].replace(/^\d+ · /, '');
  const tick = (ts) => { X.k = Math.min(1, (ts - t0) / 900); draw(cv, X.d, name); if (X.k < 1) X.raf = requestAnimationFrame(tick); };
  X.raf = requestAnimationFrame(tick);
}

// Layers are cumulative; the newest one fades or draws in over `X.k` (0 to 1).
const ORDER = ['The candles', 'Swing points', 'A break of structure', 'The order block', 'Average price and trend', 'The score', 'The plan', 'Confidence', 'What happened next'];
function draw(cv, d, name) {
  const cur = name === 'No break yet' ? 2 : ORDER.indexOf(name), on = (n) => cur >= ORDER.indexOf(n), k = (n) => (ORDER.indexOf(n) === cur ? X.k : 1);
  const { ctx: g, w, h } = setup(cv);
  const c = d.candles, all = [...c, ...d.later], p = d.plan, b = featured(d);
  const lv = p ? [p.entry, p.stop, p.t1, p.t2] : [];
  const lo = Math.min(...all.map((x) => x.l), ...lv), hi = Math.max(...all.map((x) => x.h), ...lv), pad = (hi - lo) * 0.05;
  const L = 6, Rr = 74, top = 10, bot = 22, n = all.length, bw = (w - L - Rr) / n;
  const Xc = (i) => L + (i + 0.5) * bw, Y = (v) => top + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (h - top - bot);
  const G = css('--g'), R = css('--r'), TX = css('--tx'), TX3 = css('--tx3'), LINE = css('--line'), BLUE = css('--blue'), AMB = css('--amber');
  g.font = "500 10px 'JetBrains Mono'";
  // grid and price labels
  g.strokeStyle = LINE; g.fillStyle = TX3; g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) { const v = lo + ((hi - lo) * i) / 4; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - Rr, Y(v)); g.stroke(); g.fillText(fmt(v), w - Rr + 6, Y(v) + 3); }
  for (let i = 0; i < n; i += Math.ceil(n / 8)) g.fillText(clock(all[i].t), Xc(i) - 12, h - 6);
  const candle = (x, i, a) => { g.globalAlpha = a; g.fillStyle = g.strokeStyle = x.c >= x.o ? G : R; g.beginPath(); g.moveTo(Xc(i), Y(x.h)); g.lineTo(Xc(i), Y(x.l)); g.stroke(); g.fillRect(Xc(i) - Math.max(1, bw * 0.32), Y(Math.max(x.o, x.c)), Math.max(2, bw * 0.64), Math.max(1, Math.abs(Y(x.o) - Y(x.c)))); g.globalAlpha = 1; };
  // order block (under the candles)
  if (b && on('The order block')) {
    g.globalAlpha = 0.22 * k('The order block'); g.fillStyle = b.dir === 'bull' ? G : R;
    const x0 = Xc(Math.max(0, b.i)) - bw / 2; g.fillRect(x0, Y(b.top), w - Rr - x0, Math.max(2, Y(b.bot) - Y(b.top)));
    g.globalAlpha = k('The order block'); g.fillStyle = TX; g.fillText('order block', x0 + 4, Y(b.bot) + 12); g.globalAlpha = 1;
  }
  // candles: drawn left to right on the first step
  const shown = Math.ceil(c.length * k('The candles'));
  c.slice(0, shown).forEach((x, i) => candle(x, i, 1));
  if (on('What happened next')) d.later.slice(0, Math.ceil(d.later.length * k('What happened next'))).forEach((x, i) => candle(x, c.length + i, 0.38));
  // the "now" line: nothing to its right was known
  g.strokeStyle = AMB; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(Xc(c.length - 1) + bw / 2, top); g.lineTo(Xc(c.length - 1) + bw / 2, h - bot); g.stroke(); g.setLineDash([]);
  g.fillStyle = AMB; g.fillText(`now ${clock(d.asOf)}`, Math.min(Xc(c.length - 1) + bw / 2 + 4, w - Rr - 58), top + 9);
  // swing points
  if (on('Swing points')) {
    const a = (cur === 1 ? 1 : 0.4) * k('Swing points'), tri = (x, y, s) => { g.beginPath(); g.moveTo(x - 4, y - 6 * s); g.lineTo(x + 4, y - 6 * s); g.lineTo(x, y); g.closePath(); g.fill(); };
    g.globalAlpha = a; g.fillStyle = TX;
    for (const s of d.swings.highs) tri(Xc(s.i), Y(s.p) - 3, 1);
    for (const s of d.swings.lows) tri(Xc(s.i), Y(s.p) + 3, -1);
    g.globalAlpha = 1;
  }
  // break of structure: the level, from where it was set to the candle that closed through it
  if (b && on('A break of structure')) {
    const kk = k('A break of structure'), x1 = Xc(Math.max(0, Math.min(b.bosI, c.length - 1)));
    g.globalAlpha = kk; g.strokeStyle = TX; g.setLineDash([5, 4]); g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(L, Y(b.bos)); g.lineTo(L + (x1 - L) * kk, Y(b.bos)); g.stroke(); g.setLineDash([]);
    g.fillStyle = TX; g.beginPath(); g.arc(x1, Y(b.bos), 4, 0, 7); g.fill(); { const lb = `break ${b.dir === 'bull' ? '↑' : '↓'}`; g.fillText(lb, Math.max(L, x1 - g.measureText(lb).width - 8), Y(b.bos) + (b.dir === 'bull' ? -6 : 13)); }
    g.globalAlpha = 1; g.lineWidth = 1;
  }
  // averages
  if (on('Average price and trend')) {
    const line = (arr, col, dash) => { g.globalAlpha = k('Average price and trend'); g.strokeStyle = col; g.lineWidth = 1.4; g.setLineDash(dash); g.beginPath(); arr.forEach((v, i) => (i ? g.lineTo(Xc(i), Y(v)) : g.moveTo(Xc(i), Y(v)))); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; g.lineWidth = 1; };
    line(d.ema, TX3, []); line(d.vwap, BLUE, [5, 4]);
  }
  // plan levels, on the right
  if (p && on('The plan')) {
    const kk = k('The plan'), x0 = Xc(c.length - 1) - (w - Rr - L) * 0.18;
    const lvl = (v, col, label) => { g.globalAlpha = kk; g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, Y(v)); g.lineTo(w - Rr, Y(v)); g.stroke(); g.fillStyle = col; g.fillText(label, w - Rr - g.measureText(label).width - 4, Y(v) - 3); g.globalAlpha = 1; g.lineWidth = 1; };
    lvl(p.t2, G, 'target 2'); lvl(p.t1, G, 'target 1'); lvl(p.entry, TX, 'entry'); lvl(p.stop, R, 'stop');
  }
}
