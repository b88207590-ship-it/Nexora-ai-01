import test from 'node:test';
import assert from 'node:assert/strict';
import { detectEmailTypo, isValidEmailFormat } from './supabaseSession';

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
