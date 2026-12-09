// Intraday momentum at stock level (Gao, Han, Li, Zhou): does the morning's direction predict the last half hour?
// Fixed rule: signal = sign(09:40 bar close - previous session's last close); trade that way from the 15:00 bar's
// open to the last bar's close. Cost 0.10% round trip. node research/lasthalfhour.js
import { loadIntraday, relVol, summary, reporter, inr, dayStr } from './lib.js';

const COST = 0.10, { say, save } = reporter('lasthalfhour');
const trades = [];
for (const [, d] of loadIntraday()) {
  for (let di = 1; di < d.days.length; di++) {
    const x = d.days[di], am = x.at.get(580), pm = x.at.get(900), last = d.c[x.b - 1], prev = d.c[x.a - 1].c;
    if (!am || !pm || last.t <= pm.t) continue;                       // needs the 09:40 bar, the 15:00 bar and a later close
    const dir = Math.sign(am.c - prev); if (!dir) continue;
    const gross = (dir * (last.c - pm.o) / pm.o) * 100;
    trades.push({ day: x.day, gross, net: gross - COST, rv: di >= 14 ? relVol(d, di) : null });
  }
}
const days = [...new Set(trades.map((t) => t.day))].sort((a, b) => a - b);
say('Last-half-hour momentum, stock level (Gao, Han, Li, Zhou), fixed rule:');
say('  signal = sign(09:40 bar close - previous close); hold from the 15:00 bar open to the last bar close; cost 0.10%.');
say(`  ${days.length} sessions (${dayStr(days[0])} .. ${dayStr(days.at(-1))}). t = t-statistic of daily mean net return.`);
say();
const row = (label, tr) => { const s = summary(tr); say(`  ${label.padEnd(28)} ${String(s.n).padStart(5)} trades  ${s.win.toFixed(0).padStart(3)}% win  gross ${s.gross.toFixed(3).padStart(7)}%  net ${s.net.toFixed(3).padStart(7)}%  total ${inr(s.total).padStart(13)}  +days ${String(s.posDays).padStart(2)}/${s.days}  t ${s.t.toFixed(2).padStart(6)}`); };
row('all stock-days', trades);
row('relative volume >= 1', trades.filter((t) => t.rv != null && t.rv >= 1));
row('relative volume < 1', trades.filter((t) => t.rv != null && t.rv < 1));
say('  (relative volume needs 14 prior sessions, so the two split rows cover fewer sessions than the first row)');
save();
