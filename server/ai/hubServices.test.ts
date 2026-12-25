import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TtlCache,
  computeQuoteDelta,
  createIpRateLimiter,
  isValidMarketSymbol,
} from './hubServices.ts';

test('TtlCache caches values until expiry', () => {
  const cache = new TtlCache<string>(1000, 2);
  cache.set('a', 'one', 100);
  assert.equal(cache.get('a', 500), 'one');
  assert.equal(cache.get('a', 1200), null);
});

test('createIpRateLimiter blocks requests beyond window limit', () => {
  const limiter = createIpRateLimiter({ windowMs: 1000, maxRequests: 2 });
  assert.equal(limiter.check('1.2.3.4', 100).allowed, true);
  assert.equal(limiter.check('1.2.3.4', 200).allowed, true);
  const blocked = limiter.check('1.2.3.4', 300);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  assert.equal(limiter.check('1.2.3.4', 1200).allowed, true);
});

test('isValidMarketSymbol validates exchange tickers safely', () => {
  assert.equal(isValidMarketSymbol('^NSEI'), true);
  assert.equal(isValidMarketSymbol('RELIANCE.NS'), true);
  assert.equal(isValidMarketSymbol('INR=X'), true);
  assert.equal(isValidMarketSymbol('https://evil.com'), false);
  assert.equal(isValidMarketSymbol('../etc/passwd'), false);
});

test('computeQuoteDelta computes exact signed changes and percentages', () => {
  assert.deepEqual(computeQuoteDelta(25500, 25000), { change: 500, changePercent: 2 });
  assert.deepEqual(computeQuoteDelta(95, 100), { change: -5, changePercent: -5 });
  assert.deepEqual(computeQuoteDelta(100, 0), { change: 0, changePercent: 0 });
});
