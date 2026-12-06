// OrderUnlock server: live NSE feed -> order block engine -> SSE stream (1s).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allStocks, INDICES } from './lib/universe.js';
import { Feed } from './lib/feed.js';
import { seriesFor, analyze, pivots, orderBlocks, vwap, ema } from './lib/engine.js';
import { buildPlan } from './lib/plans.js';
import { buildBoard } from './lib/board.js';
import { loadHistory, replayAt, replayDays } from './lib/replay.js';
import { OpenInterest } from './lib/oi.js';
import { sessionPhase, replayORB } from './lib/plans.js';
import { SignalTracker } from './lib/signals.js';
import { Logos } from './lib/logos.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// minimal .env loader (UPSTOX_API_KEY, UPSTOX_API_SECRET, UPSTOX_REDIRECT_URI, PORT)
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}
const PORT = Number(process.env.PORT) || 4173;

const stocks = allStocks();
const sectorOf = new Map(stocks.map((s) => [s.sym, s.sector]));
const feed = new Feed([...stocks.map((s) => s.sym), ...Object.values(INDICES)]);
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
const signals = new SignalTracker(DATA);
const logos = new Logos(path.join(DATA, 'logos'));
const plans = new Map(); // sym -> { story, plan }
const oi = new OpenInterest(stocks.map((s) => s.sym), {
  apiKey: process.env.UPSTOX_API_KEY, apiSecret: process.env.UPSTOX_API_SECRET,
  redirectUri: process.env.UPSTOX_REDIRECT_URI || `http://localhost:${PORT}/auth/upstox/callback`,
  tokenFile: path.join(ROOT, '.upstox-token.json'),
});

// ---- market clock (IST) -------------------------------------------------
function marketStatus(now = new Date()) {
  const ist = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60000);
  const d = ist.getDay(), m = ist.getHours() * 60 + ist.getMinutes();
  if (d === 0 || d === 6) return 'closed';
  if (m >= 555 && m < 930) return 'open';
  if (m >= 540 && m < 555) return 'pre-open';
  return 'closed';
}

// ---- state -------------------------------------------------------------
let state = { ts: 0, stocks: [] };
const analysis = new Map();

const downsample = (arr, step) => arr.filter((_, i) => i % step === 0 || i === arr.length - 1);

function rebuild() {
  const { rows, bulls, bears } = buildBoard(stocks, (sym) => ({
    candles: feed.candles.get(sym), quote: feed.quotes.get(sym), oi: oi.data.get(sym),
    name: feed.names.get(sym), lot: oi.contracts.get(sym)?.lot,
  }), undefined, { analysis, plans });

  signals.update(rows);

  const idx = {};
  for (const [name, y] of Object.entries(INDICES)) {
    const q = feed.quotes.get(y);
    if (q) idx[name] = { price: q.price, chg: ((q.price - q.prevClose) / q.prevClose) * 100 };
  }
  state = {
    ts: Date.now(), market: marketStatus(), lastTick: feed.lastTick,
    asOf: Math.max(0, ...rows.map((r) => feed.quotes.get(r.sym).ts)) * 1000,
    counts: { total: rows.length, bull: bulls.length, bear: bears.length },
    oi: oi.status(), session: sessionPhase(), signals: signals.summary(),
    indices: idx, stocks: rows,
  };
}

function flowPayload() {
  const out = {};
  for (const { sym } of stocks) {
    const q = feed.quotes.get(sym);
    if (!q || !q.closes.length) continue;
    const t = downsample(q.times, 3), c = downsample(q.closes, 3);
    out[sym] = { t, p: c.map((v) => +(((v - q.prevClose) / q.prevClose) * 100).toFixed(3)) };
  }
  return out;
}

// ---- replay (past instants) ----------------------------------------------
// ponytail: history is read once per server start; restart after running backfill.js to see new days
let hist = null;
const history = () => (hist ??= loadHistory(path.join(DATA, 'history'), stocks));
const replays = new Map();   // at -> result; a small most-recent cache so scrubbing back and forth is instant
function replay(at) {
  if (replays.has(at)) { const r = replays.get(at); replays.delete(at); replays.set(at, r); return r; }
  const r = replayAt(history(), stocks, at, feed.names);
  replays.set(at, r);
  if (replays.size > 24) replays.delete(replays.keys().next().value);
  return r;
}

// ---- explain: everything behind one stock's call at one instant, for the step-by-step page
function explain(sym, at) {
  let win, quote, o = null, later = [], now;
  if (at) {
    const rp = replay(at); if (!rp) return null;
    // no stock named: pick one whose plan is at its entry, else the strongest score
    sym ||= [...rp.state.stocks].sort((x, y) => (y.plan?.state === 'TRIGGERED') - (x.plan?.state === 'TRIGGERED') || (y.plan?.conf ?? 0) - (x.plan?.conf ?? 0) || Math.abs(y.score) - Math.abs(x.score))[0]?.sym;
    const w = rp.wins.get(sym); if (!w) return null;
    win = w.win; quote = w.quote; now = w.quote.ts; later = history().get(sym).c.slice(w.end, w.dayEnd);
  } else {
    sym ||= [...state.stocks].sort((x, y) => Math.abs(y.score) - Math.abs(x.score))[0]?.sym;
    win = feed.candles.get(sym); quote = feed.quotes.get(sym); o = oi.data.get(sym);
  }
  const a = win && quote && analyze(sym, win, quote, o); if (!a) return null;
  const pl = buildPlan(a, win, quote, o, now);
  const piv = pivots(win), obs = orderBlocks(win, piv, a.atr), off = Math.max(0, win.length - 105);
  const cut = (l) => l.filter((p) => p.i >= off).map((p) => ({ i: p.i - off, p: p.p }));
  return {
    sym, name: feed.names.get(sym) || sym, sector: sectorOf.get(sym), at: at || null, asOf: win.at(-1).t + 300,
    candles: win.slice(off), later, vwap: vwap(win).slice(off), ema: ema(win.map((k) => k.c), 20).slice(off),
    swings: { highs: cut(piv.highs), lows: cut(piv.lows) },
    blocks: obs.map((b) => ({ dir: b.dir, i: b.i - off, bosI: b.bosI - off, bos: b.bos, top: b.top, bot: b.bot, mitigated: b.mitigated })),
    analysis: a, plan: pl?.plan || null, story: pl?.story || [],
  };
}

// ---- http ---------------------------------------------------------------
// A malformed %-escape makes decodeURIComponent throw, which would take the whole server down.
// Decode safely and accept only symbols from the stock list; anything else becomes '' (a 404 below).
const dec = (raw) => { try { const v = decodeURIComponent(raw); return v === '' || sectorOf.has(v) ? v : '\u0000'; } catch { return '\u0000'; } };
const clients = new Set();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

function json(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    res.write(`event: flow\ndata: ${JSON.stringify(flowPayload())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  const at = url.searchParams.get('at');
  const rp = at ? replay(at) : null;
  if (at && !rp) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"no stored candles for that instant; run node backfill.js"}'); }
  if (url.pathname === '/api/replay/days') return json(res, { days: replayDays(history()) });
  // the backtest's triggered plans and its run summary, for the Simulation page
  const bt = { '/api/trades': ['trades.csv', 'text/csv'], '/api/backtest': ['summary.json', 'application/json'] }[url.pathname];
  if (bt) return fs.readFile(path.join(ROOT, 'backtest', bt[0]), (err, buf) => { res.writeHead(err ? 404 : 200, { 'Content-Type': bt[1], 'Cache-Control': 'no-store' }); res.end(err ? '' : buf); });
  if (url.pathname.startsWith('/api/explain')) {
    const x = explain(dec(url.pathname.slice(13)) || null, at);
    if (!x) { res.writeHead(404); return res.end('{}'); }
    return json(res, x);
  }
  if (url.pathname === '/api/state') return json(res, rp ? rp.state : state);
  if (url.pathname.startsWith('/logo/')) {
    const sym = decodeURIComponent(url.pathname.slice(6)).toUpperCase();
    logos.get(sym).then(({ type, body }) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' }); res.end(body); });
    return;
  }
  if (url.pathname === '/api/oi/status') return json(res, oi.status());
  if (url.pathname === '/api/signals') {
    const replay = [];
    for (const { sym, sector } of stocks) {
      const a = analysis.get(sym), rp = a && replayORB(feed.candles.get(sym), a.atr);
      if (rp && rp.side) replay.push({ sym, sector, ...rp });
    }
    const done = replay.filter((x) => !/RUNNING/.test(x.outcome));
    const wins = done.filter((x) => x.r > 0).length;
    return json(res, {
      summary: signals.summary(), list: signals.list, session: sessionPhase(),
      plans: state.stocks.filter((r) => r.plan).map((r) => ({ sym: r.sym, sector: r.sector, price: r.price, chg: r.chg, score: r.score, ...r.plan })),
      replay: replay.sort((x, y) => y.r - x.r),
      replaySummary: { trades: replay.length, closed: done.length, wins, losses: done.length - wins, winRate: done.length ? Math.round((wins / done.length) * 100) : null, totalR: +replay.reduce((t, x) => t + x.r, 0).toFixed(2), avgR: replay.length ? +(replay.reduce((t, x) => t + x.r, 0) / replay.length).toFixed(2) : 0 },
    });
  }
  if (url.pathname === '/auth/upstox') {
    if (!oi.configured) { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('Add UPSTOX_API_KEY and UPSTOX_API_SECRET to .env, then restart.'); }
    res.writeHead(302, { Location: oi.authUrl() }); return res.end();
  }
  if (url.pathname === '/auth/upstox/callback') {
    const code = url.searchParams.get('code');
    oi.exchangeCode(code || '')
      .then(() => { res.writeHead(302, { Location: '/?upstox=connected' }); res.end(); })
      .catch((e) => { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end(`Upstox login failed: ${e.message}`); });
    return;
  }
  if (url.pathname === '/auth/upstox/logout') { oi.logout(); res.writeHead(302, { Location: '/' }); return res.end(); }
  if (url.pathname === '/api/flow') return json(res, rp ? rp.flow : flowPayload());
  if (url.pathname.startsWith('/api/stock/')) {
    const sym = dec(url.pathname.slice(11));
    if (rp) {
      const w = rp.wins.get(sym), a = rp.analysis.get(sym);
      if (!w) { res.writeHead(404); return res.end('{}'); }
      const today = w.win.slice(w.todayStart);
      return json(res, {
        sym, name: feed.names.get(sym) || sym, sector: sectorOf.get(sym),
        analysis: a || null, plan: rp.plans.get(sym) || null,
        replay: a ? replayORB(w.win, a.atr) : null,
        series: seriesFor(w.win, Number(url.searchParams.get('bars')) || 75),
        intraday: { t: today.map((k) => k.t + 300), c: today.map((k) => k.c), prev: w.quote.prevClose },
      });
    }
    const cs = feed.candles.get(sym), q = feed.quotes.get(sym);
    if (!cs || !q) { res.writeHead(404); return res.end('{}'); }
    return json(res, {
      sym, name: feed.names.get(sym) || sym, sector: sectorOf.get(sym),
      analysis: analysis.get(sym) || null,
      plan: plans.get(sym) || null,
      replay: analysis.get(sym) ? replayORB(cs, analysis.get(sym).atr) : null,
      series: seriesFor(cs, Number(url.searchParams.get('bars')) || 75),
      intraday: { t: q.times, c: q.closes, prev: q.prevClose },
    });
  }
  let file = path.join(ROOT, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(path.join(ROOT, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { // SPA fallback
      return fs.readFile(path.join(ROOT, 'public', 'index.html'), (e2, b2) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(b2); });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

(async () => {
  console.log('OrderUnlock: loading NSE universe…');
  const boot = await feed.bootstrap();
  console.log(`Live symbols: ${boot.live}. Dropped: ${boot.dropped.join(', ') || 'none'}`);
  feed.runSpark();
  feed.runCandles();
  oi.run().catch((e) => console.warn('OI feed stopped:', e.message));
  rebuild();
  setInterval(() => { rebuild(); broadcast('state', state); }, 1000);
  setInterval(() => broadcast('flow', flowPayload()), 15000);
  server.listen(PORT, () => console.log(`OrderUnlock running → http://localhost:${PORT}`));
})();
