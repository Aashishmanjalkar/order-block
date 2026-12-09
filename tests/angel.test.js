import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { AngelClient, parseCandles } from '../lib/angel.mjs';
import { decodeQuote, MarketFeed } from '../lib/market-feed.mjs';

const NOW = Date.parse('2026-12-04T10:00:00+05:30');
const login = { apiKey: 'fixture-api-key', clientCode: 'AB1234', password: 'fixture-pin', totp: '123456', publicIp: '203.0.113.1' };
const master = [{ exch_seg: 'NSE', symbol: 'SBIN-EQ', token: '3045', name: 'SBIN' },
  { exch_seg: 'NFO', symbol: 'SBIN31DEC26FUT', token: '5000', name: 'SBIN', instrumenttype: 'FUTSTK' },
  { exch_seg: 'BSE', symbol: 'SBIN', token: '500112', name: 'SBIN' }];
const daily = [['2026-12-02T00:00:00+05:30', 100, 110, 90, 102, 1000],
  ['2026-12-03T00:00:00+05:30', 102, 115, 95, 110, 1000],
  ['2026-12-04T00:00:00+05:30', 110, 160, 80, 140, 2000]];
const intraday = [['2026-12-03T15:20:00+05:30', 108, 111, 107, 110, 100],
  ['2026-12-04T09:15:00+05:30', 110, 113, 109, 112, 100],
  ['2026-12-04T09:55:00+05:30', 112, 115, 111, 114, 150],
  ['2026-12-04T10:00:00+05:30', 114, 116, 113, 115, 50]];

async function fixture(t, respond) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : null; requests.push({ path: req.url, headers: req.headers, body });
    const result = await respond(req.url, body, requests.length);
    res.writeHead(result.status ?? 200, { 'Content-Type': result.contentType ?? 'application/json' });
    res.end(result.raw ?? JSON.stringify(result.body));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { requests, client: new AngelClient({ baseUrl, masterUrl: baseUrl + '/master', now: () => NOW, historySpacingMs: 0 }), baseUrl };
}
function normal(path, body) {
  if (path.endsWith('loginByPassword')) return { body: { status: true, data: { jwtToken: 'fixture.jwt.token', feedToken: 'fixture-feed-secret' } } };
  if (path === '/master') return { body: master };
  if (path.endsWith('getCandleData')) return { body: { status: true, data: body.interval === 'ONE_DAY' ? daily : intraday } };
  return { status: 501, body: { status: false } };
}

test('Angel login uses official headers and server-only tokens; history keeps completed bars separate from daily baseline', async t => {
  const { client, requests } = await fixture(t, normal);
  const status = await client.login(login);
  assert.equal(status.connected, true); assert.equal(status.clientCode, '••••234');
  assert(!JSON.stringify(client).includes('fixture.jwt'));
  assert(!JSON.stringify(status).includes('fixture-feed-secret'));
  assert.equal(requests[0].headers['x-privatekey'], login.apiKey);
  assert.equal(requests[0].headers.authorization, undefined);
  assert.deepEqual(requests[0].body, { clientcode: 'AB1234', password: 'fixture-pin', totp: '123456' });
  const catalog = await client.instruments(); assert.equal(catalog.length, 1); assert.equal(catalog[0].fno, true);
  const progress = []; const result = await client.getDataset(['SBIN'], { onProgress: p => progress.push(p) });
  assert.equal(result.dataset[0].averageDailyMove, 20);
  assert.equal(result.dataset[0].baselineSessions, 2);
  assert.equal(result.dataset[0].candles.length, 3);
  assert(result.dataset[0].candles.every(c => new Date(c.time).getUTCHours() > 0));
  assert.equal(result.dataset[0].candles.at(-1).time, '2026-12-04T04:25:00.000Z');
  assert.equal(progress.at(-1).completed, 1);
  const history = requests.filter(r => r.path.endsWith('getCandleData'));
  assert.equal(history[0].headers.authorization, 'Bearer fixture.jwt.token');
  await client.getDataset(['SBIN']);
  assert.equal(requests.filter(r => r.body?.interval === 'ONE_DAY').length, 1, 'daily range cached during the session');
  client.disconnect(); assert.equal(client.status().connected, false);
  await assert.rejects(client.getDataset(['SBIN']), /Connect your Angel One/);
});

test('Angel handles provider throttles and invalid HTML without relaying upstream secrets', async t => {
  let fail = 'rate'; const { client } = await fixture(t, (path, body) => {
    if (path.endsWith('loginByPassword')) return normal(path, body);
    return fail === 'rate' ? { status: 429, body: { message: 'fixture-secret' } } : { raw: '<html>fixture-secret</html>', contentType: 'text/html' };
  });
  await client.login(login);
  await assert.rejects(client.instruments(), e => e.status === 429 && e.code === 'RATE_LIMIT' && !e.message.includes('fixture-secret'));
  fail = 'html';
  await assert.rejects(client.instruments(), e => e.code === 'INVALID_RESPONSE' && !e.message.includes('fixture-secret'));
});

test('Angel rejects bad credentials before any request and sanitizes rejected login messages', async t => {
  const { client, requests } = await fixture(t, () => ({ body: { status: false, errorcode: 'AB1007', message: 'fixture-secret' } }));
  await assert.rejects(client.login({ ...login, totp: 'bad' }), e => e.status === 400);
  assert.equal(requests.length, 0);
  await assert.rejects(client.login(login), e => e.status === 401 && !e.message.includes('fixture-secret'));
  assert.equal(client.status().connected, false);
});

test('Angel history queue enforces spacing across backfill requests and expiry clears session', async t => {
  const { baseUrl } = await fixture(t, normal); let now = NOW; const waits = [];
  const client = new AngelClient({ baseUrl, masterUrl: baseUrl + '/master', now: () => now, historySpacingMs: 1600,
    delay: async ms => { waits.push(ms); now += ms; } });
  await client.login(login); await client.getDataset(['SBIN']);
  assert.deepEqual(waits, [1600]);
  now = Date.parse('2026-12-05T00:00:00+05:30');
  assert.equal(client.status().connected, false);
});

test('Angel validates requested symbols before requests and reports missing symbols safely', async t => {
  const { client, requests } = await fixture(t, normal);
  await assert.rejects(client.resolveSymbols(['http://example.com']), e => e.status === 400);
  assert.equal(requests.length, 0);
  await assert.rejects(client.resolveSymbols(['MISSING']), e => e.code === 'UNKNOWN_SYMBOLS');
  assert.deepEqual(await client.resolveSymbols(['SBIN', 'SBIN']), [await client.resolveSymbols(['SBIN']).then(xs => xs[0])]);
});

test('SmartAPI quote decoder checks packet shape and converts integer paise to prices', () => {
  const packet = Buffer.alloc(123); packet[0] = 2; packet[1] = 1; packet.write('3045', 2, 'ascii');
  for (const [offset, value] of [[27, 1], [35, NOW], [43, 85325], [67, 123456], [91, 85000], [99, 85500], [107, 84900], [115, 84800]]) packet.writeBigInt64LE(BigInt(value), offset);
  const quote = decodeQuote(packet); assert.equal(quote.price, 853.25); assert.equal(quote.volume, 123456);
  assert.equal(quote.token, '3045'); assert.equal(quote.time, new Date(NOW).toISOString());
  assert.equal(quote.previousClose, 848); assert.equal(decodeQuote(Buffer.alloc(12)), null);
  packet[0] = 3; assert.equal(decodeQuote(packet), null);
});

test('SmartAPI completed candle parser normalizes local time, deduplicates, and rejects malformed bars', () => {
  const rows = [intraday[0], [...intraday[1]], [...intraday[1]]]; rows[1][0] = '2026-12-04 09:15:00';
  assert.equal(parseCandles(rows, NOW).length, 2);
  assert.throws(() => parseCandles([['2026-12-04T09:15:00+05:30', 100, 99, 90, 101, 2]], NOW), /invalid candle/);
});

test('SmartAPI actual WebSocket fixture receives auth headers and read-only subscription, decodes quotes, and stops', async t => {
  const { WebSocketServer } = await import('ws');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(server, 'listening');
  t.after(() => new Promise(resolve => { for (const s of server.clients) s.terminate(); server.close(resolve); }));
  const requests = [], states = [], ticks = [];
  const packet = Buffer.alloc(123); packet[0] = 2; packet[1] = 1; packet.write('3045', 2);
  packet.writeBigInt64LE(BigInt(NOW), 35); packet.writeBigInt64LE(85325n, 43);
  const received = new Promise(resolve => server.on('connection', (socket, req) => {
    assert.equal(req.headers['x-api-key'], 'fixture-api-key');
    assert.equal(req.headers.authorization, 'fixture.jwt.token');
    socket.on('message', message => { requests.push(JSON.parse(message.toString())); socket.send(packet); resolve(); });
  }));
  const feed = new MarketFeed({ url: `ws://127.0.0.1:${server.address().port}`, now: () => NOW }); t.after(() => feed.stop());
  let complete; const ticked = new Promise(resolve => { complete = resolve; });
  await feed.start({ apiKey: login.apiKey, clientCode: login.clientCode, jwtToken: 'fixture.jwt.token', feedToken: 'fixture-feed-secret', expiresAt: NOW + 10000 },
    [{ token: '3045', symbol: 'SBIN' }], tick => { ticks.push(tick); complete(); }, state => states.push(state.state));
  await received; await ticked;
  assert.deepEqual(requests[0].params, { mode: 2, tokenList: [{ exchangeType: 1, tokens: ['3045'] }] });
  assert.equal(requests[0].action, 1); assert.equal(ticks[0].symbol, 'SBIN'); assert.equal(ticks[0].price, 853.25);
  assert.deepEqual(states, ['connecting', 'connected', 'live']); feed.stop();
});

test('Angel supports partial historical failures without replacing missing prices with synthetic data', async t => {
  const second = { exch_seg: 'NSE', symbol: 'INFY-EQ', token: '1594', name: 'INFY' };
  const { client } = await fixture(t, (path, body) => {
    if (path === '/master') return { body: [...master, second] };
    if (body?.symboltoken === '1594') return { status: 503, body: { message: 'unavailable' } };
    return normal(path, body);
  });
  await client.login(login); const result = await client.getDataset(['SBIN', 'INFY']);
  assert.deepEqual(result.dataset.map(s => s.symbol), ['SBIN']);
  assert.deepEqual(result.failures.map(s => s.symbol), ['INFY']);
  assert(result.warnings.some(s => s.includes('INFY')));
});

test('Angel disconnect cancels queued work before a new session can consume its result', async t => {
  const { baseUrl, requests } = await fixture(t, normal); let release;
  const client = new AngelClient({ baseUrl, masterUrl: baseUrl + '/master', now: () => NOW,
    historySpacingMs: 1000, delay: () => new Promise(resolve => { release = resolve; }) });
  await client.login(login);
  const pending = client.getDataset(['SBIN']);
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  client.disconnect(); release();
  await assert.rejects(pending, error => error.code === 'CANCELLED');
  assert.equal(requests.filter(r => r.path.endsWith('getCandleData')).length, 1);
});

test('historical HTTP 403 preserves login and returns a safe access error', async t => {
  const { client } = await fixture(t, (path, body) => path.endsWith('getCandleData')
    ? { status: 403, raw: '<html>private provider response</html>', contentType: 'text/html' }
    : normal(path, body));
  await client.login(login);
  await assert.rejects(client.getDataset(['SBIN']), error => error.code === 'ACCESS_DENIED' && !error.message.includes('private provider'));
  assert.equal(client.status().connected, true);
  client.disconnect();
});

test('historical camel-case token errors invalidate login', async t => {
  const { client } = await fixture(t, (path, body) => path.endsWith('getCandleData')
    ? { body: { success: false, errorCode: 'AG8001', message: 'private token detail' } }
    : normal(path, body));
  await client.login(login);
  await assert.rejects(client.getDataset(['SBIN']), error => error.code === 'AUTH_FAILED');
  assert.equal(client.status().connected, false);
});
