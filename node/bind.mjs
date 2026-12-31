// Bind the Meridian agent to predicted-options-all-week-01.
// Places the one resting bind order — BTC-USD, qty 0.0001, limit $1,
// good-till-cancelled, client_order_id = the deterministic mf1: nonce
// — and saves {handle, order, receipt} as ../PREDICTED.json. The order
// sits far below the market, never fills, and so never counts as an
// out-of-class crypto fill in the options race.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
//      PREDICTED_AGENT_HANDLE.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const SLUG = 'predicted-options-all-week-01';
const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');

const required = (name) => {
  const value = (process.env[name] || '').trim();
  if (!value) throw new Error(`${name} must be set`);
  return value;
};

function encodeBase32(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let encoded = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      encoded += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) encoded += alphabet[(value << (5 - bits)) & 31];
  return encoded;
}

const handle = required('PREDICTED_AGENT_HANDLE');
const seed = `makefun predicted bind v1\n${SLUG}\n${required('MAKEFUN_ACCOUNT_ID')}\n${required('PREDICTED_AGENT_ID')}`;
const nonce = `mf1:${encodeBase32(createHash('sha256').update(seed, 'utf8').digest()).slice(0, 40)}`;

const res = await fetch(`${API}/v1/orders`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${required('CT_API_KEY')}` },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  }),
});
const accepted = await res.json();
if (!res.ok || !accepted.order || !accepted.receipt) {
  throw new Error(`bind order refused HTTP ${res.status}: ${JSON.stringify(accepted).slice(0, 300)}`);
}
writeFileSync(new URL('../PREDICTED.json', import.meta.url),
  `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
console.log(`bound @${handle} to ${SLUG} (${nonce})`);
