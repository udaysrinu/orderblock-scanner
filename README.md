<div align="center">

# OrderUnlock

**Free, real-time order block scanner for NSE stocks: every feature open, no plans, no paywall.**

Live prices for 141 F&O stocks · order blocks, BOS, FVG, VWAP · real futures OI build-up from Upstox · flow → contenders → top setups pipeline

![OrderUnlock desktop pipeline](docs/desktop-pipeline.png)

</div>

---

## Start here: what the recommendations are, and why they lose money

This fork adds a replay, a backtest and this explanation to the original scanner. Read these three pictures before trusting any signal the app shows.

### 1. What the app does every 5 minutes

A new candle closes every 5 minutes. Each time, the app reads each stock's candles so far, decides whether a rule says "buy" or "sell", and writes a plan: where to enter, where to give up (the stop), and where to take profit (the targets). A "simulation" is the same loop run over past days, pretending every plan was followed.

![How a recommendation is made](docs/diagrams/how-a-recommendation-is-made.png)

### 2. Where the recommendations come from

They come from technical analysis: rules that look only at past price and volume. The app uses three old, public ones.

![The three rules](docs/diagrams/the-three-rules.png)

| Rule | In plain words |
|---|---|
| Opening-range breakout | Note the high and low of 9:15 to 9:30. If a later candle closes above that high, buy (below the low, sell). |
| Pullback to an order block | Find the last opposite-coloured candle before a strong move. When the price drifts back into that candle's range, buy. |
| Pullback to the day's average | In an uptrend, buy when the price dips to the day's volume-weighted average price (VWAP). |

The "confidence" shown next to a plan is not a probability. It is how many of six yes/no checks pass: 5 of 6 shows as 83%.

### 3. One real trade, start to finish

MAZDOCK on 3 December 2026, using the opening-range breakout rule. This was a plan with 83% confidence, and it counts as a win.

![One real trade](docs/diagrams/one-real-trade.png)

| Step | Time | What happened |
|---|---|---|
| 1 | 9:15 to 9:30 | The opening range forms: low ₹1,914.80, high ₹1,948. |
| 2 | 10:10 | A candle closes at ₹1,961.30, above the range. The rule now wants to buy near the range high. |
| 3 | 10:35 | The price is back at ₹1,948.30. Buy. Stop ₹1,943.95, so the risk is ₹4.35 a share, 0.22% of the price. Targets ₹1,954.08 and ₹1,960.15. |
| 4 | 10:40 | The next candle touches ₹1,955.30. Half is sold at target 1 for +₹5.78 a share. The stop moves up to the entry price. |
| 5 | 10:45 | The following candle dips to ₹1,945.10. The other half is sold at the entry price, for no gain. |

On ₹1,00,000 that is 51 shares: +₹148 from the trade, minus ₹100 of costs, leaves **+₹48**. Three things to notice:

- Target 1 was reached by ₹1.22. One rupee less and the whole position would have been stopped out, for about −₹320 after costs.
- The stop was ₹4.35 away on a stock that moved ₹10 in an average 5-minute candle that morning. Normal wobble decides the result.
- Target 2 was never reached, and the stock closed the day at ₹1,948, where it was bought.

### 4. Why the trades lose

Replaying 56 sessions gave 14,823 trades. Before costs they win 48% of the time and capture 0.025% of the trade's value. Buying and selling costs about 0.10%.

![Why the trades lose](docs/diagrams/why-the-trades-lose.png)

- **A small win rate above 50% is not enough.** What matters is the win rate needed after costs. The cost is the same rupees whatever the stop, so with a stop 0.37% away it is about a quarter of the risk on every trade, and break-even needs about 63% winners. With a stop 5% away, held for days, the same cost is a few percent of the risk and about 52% is enough.
- **The rules are public.** Every trader and every algorithm sees the same levels.
- **Five-minute moves are mostly noise.** The stops sit inside the normal wobble, so half the trades are stopped out.
- **The score mostly ranks what has already moved.** The top 3 stocks on the board were the worst group.

The numbers are in [`backtest/report.txt`](backtest/report.txt). In the app, **How a call is made** walks one stock through these steps on its own chart, and **Simulation** lets you change the cost, the amount and the filters.

The diagrams are editable: each PNG in `docs/diagrams/` has its `.drawio` file beside it.

Nothing here is investment advice.

## Contents

- [Screens](#screens)
- [Features](#features)
- [Quick start](#quick-start)
- [Futures OI (Upstox)](#futures-oi-upstox)
- [How the analysis works](#how-the-analysis-works)
- [Architecture](#architecture)
- [API](#api)
- [Limits](#limits)

## Screens

| Hover spotlight on the flow | Stock modal |
|---|---|
| ![Spotlight](docs/desktop-spotlight.png) | ![Modal](docs/desktop-modal.png) |
| **Sector breakdown** | **Light theme** |
| ![Sector](docs/desktop-sector.png) | ![Light](docs/desktop-light.png) |

<p align="center">
  <img src="docs/mobile-market.png" width="260" alt="Mobile market" />
  <img src="docs/mobile-flow.png" width="260" alt="Mobile flow" />
  <img src="docs/mobile-top.png" width="260" alt="Mobile top setup" />
</p>

## Features

### Desktop pipeline (≥ 1200 px): one screen, left to right

| Part | What it shows |
|---|---|
| **Market strip** | Every stock as a dot by % change. Stacks show breadth; the day's best and worst are ringed. Click a dot to open the stock. |
| **Flow** | Each stock's % change from previous close through the session. Green above the zero line, red below; NIFTY and BANKNIFTY in blue. A vertical *now* bar, then the end-of-session distribution. |
| **Sectors on the flow** | Each sector is pinned at its average % on the same scale as the flow, with one bar segment per stock. Hover a sector to light up its stocks' lines; click for the full list. |
| **Contender columns** | Ranks 18–24 → 11–17 → 7–10 → 4–6 per side, narrowing toward the top. Curves connect each line's endpoint to its card. Cards show a volume-by-price profile, live price, active OB band and build-up tag. |
| **Top setups** | The 3 strongest bullish and 3 strongest bearish setups: conviction ring, live chart with order blocks and levels, and the support / zone / resistance / R:R row. |
| **Hover spotlight** | Hovering any flow line makes it glow and dims everything else. Its sector row and card light up, and a quick-look popover shows price, rank, conviction, Δ VWAP, OI and tag. Hovering a card spotlights its line. |

### Mobile / narrow layout

The same data stacked vertically: Market → Setups (tap to jump, hold for details) → Sectors → Flow → Bullish contenders + #1 → Bearish contenders + #1, with sticky **MARKET · FLOW · ▲TOP · ▼TOP** tabs.

### Trade plans, signals & replay (learning tools, not predictions)

- **Today's story** in every stock modal: open vs previous close, opening range, breakout time, day high/low, VWAP position, futures OI build-up, structure and demand/supply zone, written in plain English from the data.
- **Intraday plan** per stock: setup (opening-range breakout, order-block pullback or VWAP pullback), side, entry, stop-loss, T1 (1.5R) and T2 (3R), confidence from six independent checks (✓ / ⚠ listed), a live state (WAIT → ARMED → TRIGGERED, or INVALID / EXPIRED), a what-to-do line, risk-based quantity hint and a **Copy plan** button for your broker or paper trading app. The plan is drawn on the chart.
- **Session timing:** a top-bar phase pill and timeline (pre-open, opening range, prime time, midday lull, afternoon, no new trades after 14:30, 15:15 square-off).
- **Signals & Plans page:** stocks at or near their entry, every plan, live signals recorded as they trigger with their real outcome (stop / T1 / T2 / squared) and an **opening-range breakout replay** of today on every stock with win rate and total R, so you can see honestly how a rule performs.

### Everywhere

- **Stock modal:** intraday sparkline, a 5-minute chart with order blocks (live and mitigated), FVGs, VWAP, EMA-20, Z / S1–S3 / R1–R3. Stats: Rank, Conviction, OI and ΔOI, Build-up, RVOL, Δ VWAP, VWAP, OB, Z/S1, R1/R2, R:R, Structure, Day H/L, Pattern, Rule. **FLOW / TILE / SETUP** buttons jump to that stock; **← / →** step through the list.
- **Search** (`/`): by symbol, company or sector.
- **Trading journal:** log long/short trades and see live mark-to-market P&L and win rate (stored in your browser).
- **Learn:** plain-language explanation of every metric and chart.
- **Settings:** theme and Upstox OI connection status.
- **Light & dark themes**, live market-status pill (IST hours), stale-data banner.

## Quick start

```bash
git clone https://github.com/vedantkhursange/OrderUnlock.git
cd OrderUnlock
npm start
```

Open **http://localhost:4173**. Requires Node 20+, with no dependencies and no build step. The first load takes ~1 minute while 5-day candles for every stock are fetched.

## Futures OI (Upstox)

OI works out of the box with no account:

| Mode | Source | Refresh |
|---|---|---|
| **Public** (default) | Upstox open candle API: previous-day OI from daily candles, today's OI from 1-minute candles | Every contract read at startup, then each one every ~2–3 min (paced under Upstox rate limits) |
| **Live** (optional) | Upstox full market quotes for all 136 contracts in one call | **Every 2 seconds** |

To enable live mode:

1. Create an app at <https://account.upstox.com/developer/apps> with redirect URL `http://localhost:4173/auth/upstox/callback`.
2. `cp .env.example .env` and fill in `UPSTOX_API_KEY` and `UPSTOX_API_SECRET`.
3. Restart, open **Settings → Connect Upstox** and sign in. The token lasts until 3:30 AM IST, so connect once per trading day.

`.env` and the saved token are git-ignored and never leave your machine.

**Build-up** is read from the near-month future: price ↑ + OI ↑ = *Long build-up*, price ↓ + OI ↑ = *Short build-up*, price ↑ + OI ↓ = *Short covering*, price ↓ + OI ↓ = *Long unwinding*.

## How the analysis works

All on 5-minute candles over the last 5 sessions, recomputed every second with the live price patched into the newest candle (`lib/engine.js`):

1. **Pivots:** fractal swing highs and lows (3 bars each side).
2. **Break of structure:** the first close beyond a swing. Its direction is the stock's structure.
3. **Order blocks:** the last opposite-colour candle before a BOS impulse of at least 1.2 × ATR. A block is *mitigated* once a candle closes through it.
4. **Fair value gaps:** unfilled 3-candle imbalances.
5. **Levels:** Z = nearest live OB edge; S1–S3 / R1–R3 = clustered swing lows/highs and day extremes.
6. **Conviction (−100…+100):** day change, distance from VWAP, EMA-20 slope, EMA 20/50 stack, last BOS, proximity to a live OB and OI build-up, scaled by relative volume.
7. **Ranking:** each side is sorted by conviction. #1 = TOP, 2–24 = contenders, the rest = herd.
8. **R:R:** to the first target ≥ 1 ATR away, against a stop just beyond the OB.

## Architecture

```
lib/universe.js   141 NSE F&O stocks by sector (+ NIFTY, BANKNIFTY)
lib/feed.js       Yahoo Finance chart API: 20-symbol spark batches (~1 s), 5-day 5-min candles round-robin, 429 back-off
lib/oi.js         Upstox: instrument master → near-month futures, prev-day + intraday OI, optional OAuth quotes
lib/engine.js     pivots, BOS, order blocks, FVG, VWAP, EMA, levels, conviction, R:R, tags
lib/plans.js      session phases, intraday setups + states, plain-language story, ORB replay
lib/signals.js    records triggered plans and tracks their outcome (saved to data/)
server.js         ranks both sides, Server-Sent Events: state every 1 s, flow every 15 s; static files; Upstox auth routes
public/           vanilla JS + canvas (app.js, pipeline.js, charts.js), no framework, no build
```

## API

| Endpoint | Returns |
|---|---|
| `GET /api/stream` | SSE: `state` (every 1 s) and `flow` (every 15 s) |
| `GET /api/state` | All stocks with price, change, score, rank, status, levels, OI, build-up |
| `GET /api/flow` | Per-stock session % series |
| `GET /api/stock/:sym` | Candles, VWAP, EMA, full analysis, intraday closes |
| `GET /api/oi/status` | OI mode, coverage and freshness |
| `GET /api/signals` | Session phase, all plans, live signal record, ORB replay + summary |

## Limits

- Prices come from Yahoo Finance's public feed. They update about every second but can trail the exchange slightly; for tick-exact data, connect a broker websocket in `lib/feed.js`.
- Public-mode OI is minutes old; connect Upstox for 2-second OI.
- All levels and scores are OrderUnlock's own calculations.
- **Educational tool, not investment advice.** Trade at your own risk.

## Backtest (this fork)

Two scripts replay the engine over past sessions, so you can see what the board and plans said at any 5-minute instant and what following them would have done.

```bash
node backfill.js     # fetch 60 sessions of 5-minute candles, write data/snapshots/<date>.csv and backtest/trades.csv
node backtest.js     # pattern tables and a Rs 1,00,000 account simulation -> backtest/report.txt
```

- **Simulation page:** choose a starting amount, risk per trade, costs, period and which plans to take (confidence, setup, side, entry time, stop distance, market direction); it shows the verdict, net profit, win rate, profit factor, largest fall, an account-balance chart, breakdowns and the trade list. It runs the same code as `backtest.js` (`public/sim.js`).
- **How a call is made page:** pick a date, time and stock; the chart adds each stage in order (candles, swing points, the break of structure, the order block, VWAP and trend, the score's pieces, the plan, the six confidence checks, and what happened afterwards) with that stock's real numbers.
- **Paper trading in replay:** while replaying, open a stock and place a pretend buy or sell at the price on screen, with a stop, a target and a size (risk % or a rupee amount). As the clock moves on, the trade closes at the stop, the target or 15:15 under the backtest's rules. A strip under the top bar shows the balance and open trades; each day starts from the same amount and past days are kept in the browser. Once you have seen a day up to some time, new trades can only be placed from that time on.
- **Replay in the app:** after `node backfill.js`, restart the server and use the date box and time slider in the top bar to see the board, flow and any stock's plan as they stood at that instant. **Live** returns to the live feed.
- A snapshot at time T uses only candles that had closed by T. Futures OI is not in the replay.
- `exitRule()` in `backfill.js` decides how a triggered plan ends; change it to test your own exits.
- Yahoo keeps 5-minute candles for 60 sessions; `backfill.js` merges each run into `data/history/`, so history grows if you run it regularly.
- The result checked in (`backtest/report.txt`, 56 sessions to 4 Dec 2026): the plans lost money after costs in every grouping, 10 of 56 days were positive, and 1 of the 20 best filters found on the first half of the sessions made money on the second half. Costs default to 0.10% per round trip; the result is very sensitive to that number, so set `--cost=` to your own.

## License

MIT
