import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  extractAuthError,
  generatePkcePair,
  parseCookieValue,
} from './authBridge.ts';

describe('supabase authBridge helpers', () => {
  it('generates valid S256 PKCE verifier, challenge, and CSRF state', () => {
    const pair = generatePkcePair();
    assert.ok(pair.verifier.length >= 32);
    assert.ok(pair.state.length >= 16);
    const expected = crypto.createHash('sha256').update(pair.verifier).digest('base64url');
    assert.equal(pair.challenge, expected);
  });

  it('extracts readable auth error messages from GoTrue JSON', () => {
    assert.equal(
      extractAuthError(400, JSON.stringify({ msg: 'Invalid login credentials' })),
      'Invalid login credentials',
    );
    assert.equal(
      extractAuthError(422, JSON.stringify({ error_description: 'User already registered' })),
      'User already registered',
    );
    assert.equal(extractAuthError(500, 'not-json'), 'Sign-in failed (HTTP 500).');
  });

  it('parses cookies safely without crashing on malformed encodings', () => {
    assert.equal(parseCookieValue('a=1; nexora_sb_rt=abc%2Bdef; c=3', 'nexora_sb_rt'), 'abc+def');
    assert.equal(parseCookieValue('bad=%E0%A4%A', 'bad'), '');
  });
});
