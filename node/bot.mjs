// Meridian Options Desk — live bot for predicted-options-all-week-01.
//
// Idea: long premium only, small and directional. Short options can
// liquidate an entry to the scoring floor; long options cap the loss
// at the premium paid. We read the BTC/ETH trend from Hyperliquid
// candles, buy the near-the-money Deribit call in an uptrend or put in
// a downtrend (expiry at least a week past the race end, so theta over
// the race is gentle), and budget 0.5% of equity of premium per coin.
// Premium is spent in tranches. A position that doubles is sold; one
// that halves is cut. That asymmetry — many small defined losses, the
// occasional convex win — suits MPPM(gamma=10) far better than size.
//
// Contracts and quotes: Deribit public API. Orders: predicted.gg,
// asset_class "option", time_in_force "day", tagged mf1.<commit8>.<n>.

const API = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const POLL_MS = 600_000;
const PREMIUM_BUDGET = 0.005;   // fraction of equity per coin
const TRANCHES = 6;             // premium spent over this many ticks
const TAKE_MULTIPLE = 2.0;      // sell at 2x entry premium
const CUT_MULTIPLE = 0.5;       // cut at half entry premium
const LOCK_GAIN = 0.006;
const DEADLINE = Date.parse('2027-01-04T21:30:00Z');
const COINS = [
  { coin: 'BTC', step: 0.01 },
  { coin: 'ETH', step: 0.1 },
];

if (!KEY) throw new Error('CT_API_KEY is not set');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

let seq = Math.floor(Date.now() / 1000);
let fills = 0;
let startEquity = null;
let locked = false;
const chosen = new Map();       // coin -> {symbol, entryPremium}
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function venue(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function publicJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(20_000),
    headers: { accept: 'application/json', 'content-type': 'application/json' },
  });
  if (!res.ok) throw new Error(`${new URL(url).host} HTTP ${res.status}`);
  return res.json();
}

async function trendAndSpot(coin) {
  const end = Date.now();
  const rows = await publicJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: { coin, interval: '1h', startTime: end - 72 * 3_600_000, endTime: end },
    }),
  });
  const closes = rows.map((r) => Number(r.c)).filter((n) => n > 0);
  if (closes.length < 24) return { spot: closes[closes.length - 1] || 0, direction: 0 };
  const ema = (span) => {
    const k = 2 / (span + 1);
    let out = closes[0];
    for (const v of closes.slice(1)) out = v * k + out * (1 - k);
    return out;
  };
  const gap = (ema(10) - ema(30)) / closes[closes.length - 1];
  return { spot: closes[closes.length - 1], direction: Math.abs(gap) < 0.002 ? 0 : Math.sign(gap) };
}

// Pick the listed Deribit contract for this coin: expiry at least a
// week beyond the race end (gentle theta), strike nearest spot pushed
// 2% out of the money (cheaper premium, still real delta).
async function pickContract(coin, spot, direction) {
  const kind = direction > 0 ? 'call' : 'put';
  // USDC-settled contracts are listed under currency=USDC on Deribit.
  const doc = await publicJson(
    'https://www.deribit.com/api/v2/public/get_instruments?currency=USDC&kind=option&expired=false',
  );
  const wantStrike = spot * (direction > 0 ? 1.02 : 0.98);
  const usable = (doc.result || []).filter((i) =>
    i.option_type === kind
    && i.instrument_name.startsWith(`${coin}_USDC-`)
    && i.expiration_timestamp > DEADLINE + 7 * 86_400_000
    && i.expiration_timestamp < DEADLINE + 45 * 86_400_000
    && i.is_active);
  if (!usable.length) return null;
  usable.sort((a, b) => {
    const byExpiry = a.expiration_timestamp - b.expiration_timestamp;
    if (Math.abs(byExpiry) > 3 * 86_400_000) return byExpiry;
    return Math.abs(a.strike - wantStrike) - Math.abs(b.strike - wantStrike);
  });
  return usable[0].instrument_name;
}

async function deribitQuote(symbol) {
  const doc = await publicJson(
    `https://www.deribit.com/api/v2/public/ticker?instrument_name=${encodeURIComponent(symbol)}`,
  );
  const r = doc.result || {};
  const bid = Number(r.best_bid_price);
  const ask = Number(r.best_ask_price);
  const mark = Number(r.mark_price);
  if (!(mark > 0)) return null;
  return { bid, ask, mark, index: Number(r.index_price) || 0, iv: Number(r.mark_iv) || 0 };
}

async function place(symbol, side, qty) {
  seq += 1;
  const body = {
    client_order_id: `mf1.${COMMIT8}.${seq}`,
    symbol,
    asset_class: 'option',
    side,
    type: 'market',
    qty,
    time_in_force: 'day',
  };
  const accepted = await venue('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  fills += 1;
  log(side, symbol, 'qty', qty, accepted.order?.status || 'accepted');
}

const floorToStep = (qty, step) => Math.floor(qty / step + 1e-9) * step;

async function tick() {
  const [account, posDoc] = await Promise.all([venue('/v1/account'), venue('/v1/positions')]);
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('equity unavailable');
  if (startEquity === null) startEquity = Number(account.starting_cash) || equity;
  const positions = new Map((posDoc.items || []).map((p) => [p.symbol, { qty: Number(p.qty), qtyText: String(p.qty) }]));

  const shouldLock = fills >= 12 && equity >= startEquity * (1 + LOCK_GAIN);
  const nearEnd = Date.now() > DEADLINE - 1_800_000;

  for (const { coin, step } of COINS) {
    let pick = chosen.get(coin);
    if (!pick && !locked && !shouldLock && !nearEnd) {
      const { spot, direction } = await trendAndSpot(coin);
      if (!spot || direction === 0) { log(coin, 'no trend, standing aside'); continue; }
      const symbol = await pickContract(coin, spot, direction);
      if (!symbol) { log(coin, 'no suitable contract listed'); continue; }
      pick = { symbol, entryPremium: null };
      chosen.set(coin, pick);
      log(coin, direction > 0 ? 'uptrend, calls:' : 'downtrend, puts:', symbol);
    }
    if (!pick) continue;

    const held = positions.get(pick.symbol);
    const heldQty = held?.qty || 0;
    const quote = await deribitQuote(pick.symbol);
    if (!quote) { log(pick.symbol, 'no quote'); continue; }
    if (pick.entryPremium === null && heldQty > 0) pick.entryPremium = quote.mark;

    const exitReason = shouldLock ? 'profit lock'
      : nearEnd && heldQty > 0 ? 'deadline approach'
      : heldQty > 0 && pick.entryPremium && quote.mark >= pick.entryPremium * TAKE_MULTIPLE ? 'take profit'
      : heldQty > 0 && pick.entryPremium && quote.mark <= pick.entryPremium * CUT_MULTIPLE ? 'cut'
      : null;
    if (exitReason) {
      if (heldQty > 0) {
        try { await place(pick.symbol, 'sell', held.qtyText); log('exit', pick.symbol, exitReason); }
        catch (err) { log(pick.symbol, 'exit refused:', err.message); }
      }
      if (exitReason === 'cut' || exitReason === 'take profit') chosen.delete(coin);
      continue;
    }
    if (locked) continue;

    // Spend the premium budget in tranches; skip a quote whose spread
    // is wide enough that predicted.gg would refuse or surcharge it.
    const spread = quote.ask > 0 && quote.bid > 0 ? (quote.ask - quote.bid) / quote.mark : 1;
    if (spread > 0.08) { log(pick.symbol, 'spread too wide:', spread.toFixed(3)); continue; }
    // Do not pay panic prices for premium: when implied vol is extreme
    // the same delta costs far more and theta eats it faster.
    if (quote.iv > 95) { log(pick.symbol, 'implied vol too rich:', quote.iv.toFixed(0)); continue; }
    const spent = heldQty * (pick.entryPremium || quote.mark);
    const budget = PREMIUM_BUDGET * equity;
    if (spent >= budget) continue;
    const trancheUsd = Math.min(budget - spent, budget / TRANCHES);
    const qty = floorToStep(trancheUsd / quote.mark, step);
    if (qty < step) continue;
    try {
      await place(pick.symbol, 'buy', qty.toFixed(step === 0.1 ? 1 : 2));
      if (pick.entryPremium === null) pick.entryPremium = quote.mark;
    } catch (err) {
      log(pick.symbol, 'buy refused:', err.message);
    }
  }
  if (shouldLock || nearEnd) locked = true;
  log(`equity ${equity.toFixed(2)} fills ${fills}`);
}

log('Meridian Options Desk running, commit', COMMIT8);
for (;;) {
  try { await tick(); } catch (err) { log('tick error:', err.message); }
  if (Date.now() > DEADLINE + 300_000) break;
  await sleep(POLL_MS);
}
log('race over, exiting');
