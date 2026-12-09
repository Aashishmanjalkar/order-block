import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { generateTotp, credentialsFromEnv } from '../lib/env-login.mjs';
import { createApp } from '../server.mjs';

const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
test('TOTP matches RFC 6238 SHA-1 vectors reduced to six digits', () => {
  for (const [seconds, expected] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
    assert.equal(generateTotp(secret, seconds * 1000), expected);
  }
  assert.throws(() => generateTotp('123456'), /Invalid TOTP/);
});

test('environment login is opt-in, validates settings, and generates a current code', () => {
  assert.equal(credentialsFromEnv({}), null);
  assert.throws(() => credentialsFromEnv({ ANGEL_AUTO_LOGIN: 'true' }), /incomplete/);
  const env = { ANGEL_AUTO_LOGIN: 'true', ANGEL_API_KEY: 'fixture-key', ANGEL_CLIENT_CODE: 'TEST123', ANGEL_MPIN: '0123', ANGEL_TOTP_SECRET: secret };
  assert.deepEqual(credentialsFromEnv(env, 59000), { apiKey: 'fixture-key', clientCode: 'TEST123', password: '0123', totp: '287082' });
  assert.notEqual(credentialsFromEnv(env, 59000).totp, credentialsFromEnv(env, 90000).totp);
});

test('server attempts environment login once when listening', async () => {
  let connected = false, calls = 0;
  const client = { status: () => ({ connected }), disconnect: () => { connected = false; }, login: async credentials => {
    calls++; assert.equal(credentials.password, 'fixture-pin'); connected = true;
  } };
  const server = createApp({ client, startupLogin: () => ({ password: 'fixture-pin' }) });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    assert.equal(calls, 1);
    assert.equal(connected, true);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('failed automatic login leaves server running for manual login', async () => {
  const client = { status: () => ({ connected: false }), disconnect() {}, login: async () => { throw new Error('fixture-secret'); } };
  const server = createApp({ client, startupLogin: () => ({ password: 'fixture-pin' }) });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try { assert.equal(server.listening, true); }
  finally { await new Promise(resolve => server.close(resolve)); }
});
