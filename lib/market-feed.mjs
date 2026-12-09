// SmartAPI WebSocket 2 quote mode. Layout follows the official smartapi-python SDK.
export function decodeQuote(packet) {
  const b = Buffer.isBuffer(packet) ? packet : Buffer.from(packet);
  if (b.length < 123 || b[0] !== 2 || b[1] !== 1) return null;
  const integer = offset => { const n = Number(b.readBigInt64LE(offset)); return Number.isSafeInteger(n) ? n : NaN; };
  const token = b.subarray(2, 27).toString('ascii').split('\0')[0];
  const timestamp = integer(35), price = integer(43) / 100;
  if (!/^\d+$/.test(token) || !Number.isFinite(timestamp) || timestamp < 1_000_000_000_000 || !Number.isFinite(price) || price <= 0) return null;
  return { token, time: new Date(timestamp).toISOString(), price, volume: integer(67),
    open: integer(91) / 100, high: integer(99) / 100, low: integer(107) / 100, previousClose: integer(115) / 100 };
}

export class MarketFeed {
  #socket; #heartbeat; #retry; #stopped = true; #attempt = 0; #lastPong = 0; #generation = 0;
  constructor({ WebSocketImpl, url = 'wss://smartapisocket.angelone.in/smart-stream', now = Date.now } = {}) {
    this.WebSocketImpl = WebSocketImpl; this.url = url; this.now = now;
  }
  async start(session, instruments, onTick = () => {}, onState = () => {}) {
    this.stop(); this.#stopped = false; const generation = ++this.#generation;
    const Socket = this.WebSocketImpl ?? (await import('ws')).default;
    if (this.#stopped || generation !== this.#generation) return;
    const symbols = new Map(instruments.map(i => [i.token, i.symbol]));
    const connect = () => {
      if (this.#stopped || generation !== this.#generation) return;
      if (session.expiresAt <= this.now()) { this.stop(); onState({ state: 'expired', message: 'SmartAPI session expired. Sign in again.' }); return; }
      onState({ state: this.#attempt ? 'reconnecting' : 'connecting' });
      const socket = this.#socket = new Socket(this.url, { handshakeTimeout: 15000, headers: {
        Authorization: session.jwtToken, 'x-api-key': session.apiKey,
        'x-client-code': session.clientCode, 'x-feed-token': session.feedToken,
      } });
      let accepted = false, lastQuoteAt = 0, stale = false;
      socket.on('open', () => {
        if (generation !== this.#generation || this.#stopped) { socket.close(); return; }
        accepted = true; this.#attempt = 0; this.#lastPong = this.now();
        socket.send(JSON.stringify({ correlationID: 'obquotes', action: 1, params: { mode: 2,
          tokenList: [{ exchangeType: 1, tokens: instruments.map(i => i.token) }] } }));
        onState({ state: 'connected', message: 'Subscribed; waiting for exchange quotes.' });
        this.#heartbeat = setInterval(() => {
          if (socket.readyState !== 1) return;
          if (this.now() - this.#lastPong > 35000) { socket.terminate(); return; }
          if (lastQuoteAt && this.now() - lastQuoteAt > 30000 && !stale) { stale = true; onState({ state: 'stale', message: 'No recent quotes. Prices may be stale or the market may be closed.' }); }
          socket.send('ping');
        }, 10000); this.#heartbeat.unref?.();
      });
      socket.on('message', (data, isBinary) => {
        if (generation !== this.#generation || this.#stopped) return;
        if (!isBinary) {
          if (data.toString() === 'pong') { this.#lastPong = this.now(); return; }
          // Do not relay arbitrary upstream text: it can include account or token details.
          try { const error = JSON.parse(data.toString()); if (error.errorCode || error.errorcode) {
            onState({ state: 'error', message: 'SmartAPI rejected a stream subscription. Check your API permissions and session.' });
          } } catch { /* Ignore unrelated control messages. */ }
          return;
        }
        try { const quote = decodeQuote(data); if (quote && symbols.has(quote.token)) {
          const oldQuote = this.now() - Date.parse(quote.time) > 30000;
          if (oldQuote) { if (!stale) onState({ state: 'stale', message: 'Received an older exchange quote; market may be closed.' }); }
          else if (!lastQuoteAt || stale) onState({ state: 'live', message: 'Receiving live exchange quotes.' });
          lastQuoteAt = this.now(); stale = oldQuote;
          onTick({ ...quote, symbol: symbols.get(quote.token) });
        } }
        catch { onState({ state: 'error', message: 'An invalid market-data packet was ignored.' }); }
      });
      socket.on('error', () => { if (generation === this.#generation && !this.#stopped) onState({ state: 'error', message: 'Market-data connection failed; reconnecting.' }); });
      socket.on('close', () => {
        clearInterval(this.#heartbeat);
        if (this.#stopped || generation !== this.#generation) return;
        this.#attempt++; const delay = Math.min(30000, 1000 * 2 ** Math.min(this.#attempt, 5));
        onState({ state: 'reconnecting', message: accepted ? 'Feed interrupted; quotes may be stale.' : 'Feed unavailable; retrying connection.' });
        this.#retry = setTimeout(connect, delay); this.#retry.unref?.();
      });
    };
    connect();
  }
  stop() {
    this.#stopped = true; this.#generation++; clearInterval(this.#heartbeat); clearTimeout(this.#retry);
    if (this.#socket) { this.#socket.removeAllListeners(); this.#socket.on('error', () => {}); this.#socket.terminate(); this.#socket = null; }
  }
}
