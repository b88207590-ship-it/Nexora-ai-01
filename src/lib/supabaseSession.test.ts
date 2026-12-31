import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectEmailTypo,
  formatPhoneDisplay,
  formatPhoneForOtp,
  isValidEmailFormat,
  isValidOtpCode,
} from './supabaseSession';

test('formatPhoneForOtp normalizes Indian and E.164 numbers and rejects invalid inputs', () => {
  assert.equal(formatPhoneForOtp('9876543210'), '+919876543210');
  assert.equal(formatPhoneForOtp('098765 43210'), '+919876543210');
  assert.equal(formatPhoneForOtp('+91 98765 43210'), '+919876543210');
  assert.equal(formatPhoneForOtp('+44 7911 123456'), '+447911123456');
  assert.equal(formatPhoneForOtp('12345'), '');
  assert.equal(formatPhoneForOtp('abc'), '');
});

test('isValidOtpCode accepts 4–8 digit numeric OTP codes only', () => {
  assert.equal(isValidOtpCode('123456'), true);
  assert.equal(isValidOtpCode(' 9988 '), true);
  assert.equal(isValidOtpCode('12a456'), false);
  assert.equal(isValidOtpCode('123'), false);
  assert.equal(isValidOtpCode('123456789'), false);
});

test('formatPhoneDisplay renders Indian mobile numbers cleanly', () => {
  assert.equal(formatPhoneDisplay('+919876543210'), '+91 98765 43210');
  assert.equal(formatPhoneDisplay('+14155552671'), '+14155552671');
  assert.equal(formatPhoneDisplay(''), '');
});

test('isValidEmailFormat accepts standard addresses and rejects malformed ones', () => {
  assert.equal(isValidEmailFormat('user@gmail.com'), true);
  assert.equal(isValidEmailFormat('  hello.world+1@example.co.in  '), true);
  assert.equal(isValidEmailFormat(''), false);
  assert.equal(isValidEmailFormat('user@'), false);
  assert.equal(isValidEmailFormat('user@domain'), false);
  assert.equal(isValidEmailFormat('not an email'), false);
});

test('detectEmailTypo suggests common domain corrections', () => {
  assert.equal(detectEmailTypo('b88207590@gmil.com'), 'b88207590@gmail.com');
  assert.equal(detectEmailTypo('USER@gmial.com'), 'user@gmail.com');
  assert.equal(detectEmailTypo('person@yaho.com'), 'person@yahoo.com');
  assert.equal(detectEmailTypo('person@gmail.com'), null);
  assert.equal(detectEmailTypo('invalid'), null);
});
