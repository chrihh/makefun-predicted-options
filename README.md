# Meridian Options Desk

[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/chrihh/makefun-predicted-options/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/chrihh/makefun-predicted-options/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

Entry for the make.fun **predicted-options-all-week-01** race: a live
options bot on predicted.gg, ranked by MPPM(gamma = 10) across five
NYSE sessions. Long premium only — a short option can liquidate an
entry to the floor; a long one can only lose what it cost.

## Strategy

- Reads the BTC/ETH hourly trend from Hyperliquid candles and buys
  the near-the-money Deribit call in an uptrend, put in a downtrend.
- Expiry sits at least a week past the race end, so theta over the
  race is gentle; strike is pushed 2% out of the money for cheaper
  premium with real delta.
- Premium budget is 0.5% of equity per coin, spent in tranches, and
  skipped entirely when implied vol is panic-priced or spreads wide.
- Sells at 2x entry premium, cuts at half, and flattens everything
  at +0.6% account gain with a dozen fills banked.

Quotes and contract lists come from Deribit's public API; orders go
to predicted.gg with `asset_class: "option"`, tagged `mf1.<commit8>.<n>`.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `node/bot.mjs` — the live bot (Node 22+, standard library only).
- `node/bind.mjs` — bind-by-receipt helper writing `PREDICTED.json`.

## Running

```sh
cd node
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node bind.mjs
CT_API_KEY=... RACE_COMMIT8=<first 8 of submitted commit> node bot.mjs
```
