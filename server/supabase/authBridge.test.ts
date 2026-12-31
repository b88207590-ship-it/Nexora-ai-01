import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractAuthError,
  maskPhoneNumber,
  normalizeOtpCode,
  normalizePhoneNumber,
  parseCookieValue,
} from './authBridge.ts';

describe('supabase authBridge Phone OTP helpers', () => {
  it('normalizes Indian and international phone numbers to E.164 format', () => {
    assert.equal(normalizePhoneNumber('9876543210'), '+919876543210');
    assert.equal(normalizePhoneNumber('098765 43210'), '+919876543210');
    assert.equal(normalizePhoneNumber('+91 98765-43210'), '+919876543210');
    assert.equal(normalizePhoneNumber('+1 (415) 555-2671'), '+14155552671');
    assert.equal(normalizePhoneNumber('12345'), '');
    assert.equal(normalizePhoneNumber('not-a-phone'), '');
    assert.equal(normalizePhoneNumber(''), '');
  });

  it('validates numeric OTP codes of 4 to 8 digits', () => {
    assert.equal(normalizeOtpCode('123456'), '123456');
    assert.equal(normalizeOtpCode(' 0042 '), '0042');
    assert.equal(normalizeOtpCode('123'), '');
    assert.equal(normalizeOtpCode('123456789'), '');
    assert.equal(normalizeOtpCode('12ab56'), '');
  });

  it('masks E.164 phone numbers cleanly for fallback display', () => {
    assert.equal(maskPhoneNumber('+919876543210'), '+91******3210');
    assert.equal(maskPhoneNumber(''), '');
  });

  it('extracts readable auth error messages from GoTrue JSON', () => {
    assert.equal(
      extractAuthError(400, JSON.stringify({ msg: 'Token has expired or is invalid' })),
      'Token has expired or is invalid',
    );
    assert.equal(
      extractAuthError(422, JSON.stringify({ error_description: 'Phone provider disabled' })),
      'Phone provider disabled',
    );
    assert.equal(extractAuthError(500, 'not-json'), 'Sign-in failed (HTTP 500).');
  });

  it('parses cookies safely without crashing on malformed encodings', () => {
    assert.equal(parseCookieValue('a=1; nexora_sb_rt=abc%2Bdef; c=3', 'nexora_sb_rt'), 'abc+def');
    assert.equal(parseCookieValue('bad=%E0%A4%A', 'bad'), '');
  });
});
