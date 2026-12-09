import os from 'node:os';
import { MarketFeed } from './market-feed.mjs';

const DAY = 86400000, IST = 19800000;
const ROOT = 'https://apiconnect.angelone.in';
const MASTER = 'https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json';
const routes = { login: '/rest/auth/angelbroking/user/v1/loginByPassword', candles: '/rest/secure/angelbroking/historical/v1/getCandleData' };
export class AngelError extends Error {
  constructor(message, status = 502, code = 'UPSTREAM_ERROR') { super(message); this.name = 'AngelError'; this.status = status; this.code = code; }
}
export const indiaDate = timestamp => new Date(timestamp + IST).toISOString().slice(0, 10);
const apiDate = timestamp => new Date(timestamp + IST).toISOString().slice(0, 16).replace('T', ' ');
const validSymbol = value => typeof value === 'string' && /^[A-Z0-9&_.-]{1,40}$/.test(value);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function parseCandles(raw, now = Date.now(), intervalMs = 300000) {
  if (!Array.isArray(raw)) throw new AngelError('SmartAPI returned malformed candle data.');
  const unique = new Map();
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) throw new AngelError('SmartAPI returned malformed candle data.');
    let time = String(row[0]).replace(' ', 'T');
    if (!/(Z|[+-]\d\d:?\d\d)$/.test(time)) time += '+05:30';
    const timestamp = Date.parse(time), [open, high, low, close, volume] = row.slice(1, 6).map(Number);
    if (!Number.isFinite(timestamp) || ![open, high, low, close, volume].every(Number.isFinite) ||
      low <= 0 || low > Math.min(open, close) || high < Math.max(open, close) || low > high || volume < 0) {
      throw new AngelError('SmartAPI returned invalid candle values.');
    }
    // The final historical API row may be the still-forming interval. Never treat it as completed.
    if (timestamp + intervalMs > now) continue;
    unique.set(timestamp, { time: new Date(timestamp).toISOString(), open, high, low, close, volume });
  }
  return [...unique].sort((a, b) => a[0] - b[0]).map(([, candle]) => candle);
}

export class AngelClient {
  #session = null; #abort = new AbortController(); #master = null; #masterAt = 0;
  #daily = new Map(); #queue = Promise.resolve(); #lastHistoryAt = -Infinity; #loginBusy = false; #generation = 0;
  #feed; #streamState = 'disconnected';
  constructor({ baseUrl = ROOT, masterUrl = MASTER, fetchImpl = globalThis.fetch, now = Date.now,
    delay = sleep, historySpacingMs = 1600, timeoutMs = 15000, WebSocketImpl, websocketUrl } = {}) {
    this.baseUrl = baseUrl; this.masterUrl = masterUrl; this.fetchImpl = fetchImpl; this.now = now;
    this.delay = delay; this.historySpacingMs = historySpacingMs; this.timeoutMs = timeoutMs;
    this.#feed = new MarketFeed({ WebSocketImpl, url: websocketUrl, now });
  }
  #requireSession() {
    if (this.#session && this.#session.expiresAt <= this.now()) { this.disconnect(); throw new AngelError('SmartAPI session expired. Sign in again.', 401, 'SESSION_EXPIRED'); }
    if (!this.#session) throw new AngelError('Connect your Angel One account first.', 401, 'NOT_CONNECTED');
    return this.#session;
  }
  status() {
    if (this.#session && this.#session.expiresAt <= this.now()) this.disconnect();
    return { connected: !!this.#session, clientCode: this.#session ? '••••' + this.#session.clientCode.slice(-3) : null,
      expiresAt: this.#session ? new Date(this.#session.expiresAt).toISOString() : null, streamState: this.#streamState };
  }
  async #json(url, options = {}) {
    try {
      const response = await this.fetchImpl(url, { ...options, signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(this.timeoutMs)]) });
      if (response.status === 429) throw new AngelError('SmartAPI rate limit reached. Wait before trying again.', 429, 'RATE_LIMIT');
      if (response.status === 401) throw new AngelError('SmartAPI authorization failed. Check credentials or sign in again.', 401, 'AUTH_FAILED');
      if (response.status === 403) {
        let body; try { body = await response.json(); } catch { /* Gateway responses may be HTML. */ }
        const code = body?.errorcode ?? body?.errorCode;
        if (['AG8001', 'AG8002', 'AG8003', 'AB1010', 'AB1011'].includes(code)) throw new AngelError('SmartAPI session is invalid or expired. Sign in again.', 401, 'AUTH_FAILED');
        throw new AngelError('SmartAPI denied API access (HTTP 403). Check your API app permissions and registered public IP; the provider may also be limiting historical requests. Wait before retrying.', 403, 'ACCESS_DENIED');
      }
      if (!response.ok) throw new AngelError('SmartAPI service is temporarily unavailable.', 502, 'UPSTREAM_UNAVAILABLE');
      try { return await response.json(); } catch { throw new AngelError('SmartAPI returned an unreadable response.', 502, 'INVALID_RESPONSE'); }
    } catch (error) {
      if (error instanceof AngelError) throw error;
      if (this.#abort.signal.aborted) throw new AngelError('SmartAPI operation cancelled.', 409, 'CANCELLED');
      throw new AngelError('SmartAPI request timed out or could not connect. Try again.', 504, 'UPSTREAM_TIMEOUT');
    }
  }
  #headers(session) {
    return { Accept: 'application/json', 'Content-Type': 'application/json', 'X-UserType': 'USER', 'X-SourceID': 'WEB',
      'X-ClientLocalIP': session.localIp, 'X-ClientPublicIP': session.publicIp, 'X-MACAddress': session.mac,
      'X-PrivateKey': session.apiKey, ...(session.jwtToken ? { Authorization: `Bearer ${session.jwtToken}` } : {}) };
  }
  async #post(route, data, session) {
    let body;
    try { body = await this.#json(this.baseUrl + route, { method: 'POST', headers: this.#headers(session), body: JSON.stringify(data) }); }
    catch (error) { if (error.code === 'AUTH_FAILED' && this.#session === session) this.disconnect(); throw error; }
    if (!body || body.status !== true) {
      const code = body?.errorcode ?? body?.errorCode;
      if (code === 'AB1021') throw new AngelError('SmartAPI rate limit reached. Wait before trying again.', 429, 'RATE_LIMIT');
      const auth = ['AG8001', 'AG8002', 'AG8003', 'AB1010', 'AB1011', 'AB1007', 'AB1050'].includes(code);
      if (auth && this.#session === session) this.disconnect();
      throw new AngelError(auth ? 'SmartAPI authentication failed or expired. Check your login and current TOTP.' : 'SmartAPI rejected the request. Check API access and try again.', auth ? 401 : 502, auth ? 'AUTH_FAILED' : 'UPSTREAM_REJECTED');
    }
    return body.data;
  }
  async login({ apiKey, clientCode, password, totp, publicIp } = {}) {
    if (this.#loginBusy) throw new AngelError('A sign-in is already in progress.', 409, 'BUSY');
    if (![apiKey, clientCode, password].every(v => typeof v === 'string' && v.trim().length && v.length < 256) ||
      !/^\d{6}$/.test(totp ?? '') || !/^[A-Za-z0-9]{2,30}$/.test(clientCode ?? '') ||
      !/^[A-Za-z0-9_-]{5,128}$/.test(apiKey ?? '')) throw new AngelError('Enter your API key, client code, PIN/password and current six-digit TOTP.', 400, 'INVALID_LOGIN');
    if (publicIp !== undefined && (typeof publicIp !== 'string' || !/^[\da-fA-F:.]{3,45}$/.test(publicIp))) throw new AngelError('Invalid public IP address.', 400, 'INVALID_LOGIN');
    this.#loginBusy = true; this.disconnect(); const generation = this.#generation;
    try {
      const network = Object.values(os.networkInterfaces()).flat().find(n => n.family === 'IPv4' && !n.internal);
      if (!publicIp) {
        const result = await this.#json('https://api.ipify.org?format=json');
        if (typeof result?.ip !== 'string' || !/^[\da-fA-F:.]{3,45}$/.test(result.ip)) throw new AngelError('Could not discover public IP. Enter it in advanced settings.');
        publicIp = result.ip;
      }
      const candidate = { apiKey: apiKey.trim(), clientCode: clientCode.toUpperCase(), localIp: network?.address ?? '127.0.0.1', publicIp, mac: network?.mac ?? '00:00:00:00:00:00' };
      const result = await this.#post(routes.login, { clientcode: candidate.clientCode, password, totp }, candidate);
      if (![result?.jwtToken, result?.feedToken].every(v => typeof v === 'string' && v.length)) throw new AngelError('SmartAPI did not return the required session tokens.');
      if (generation !== this.#generation) throw new AngelError('Sign-in was cancelled.', 409, 'CANCELLED');
      const midnight = Date.parse(indiaDate(this.now()) + 'T00:00:00+05:30') + DAY;
      let tokenExpiry = midnight;
      try { const payload = JSON.parse(Buffer.from(result.jwtToken.split('.')[1], 'base64url')); if (Number.isFinite(payload.exp)) tokenExpiry = Math.min(midnight, payload.exp * 1000); } catch { /* Opaque tokens still expire at the next IST midnight. */ }
      if (tokenExpiry <= this.now()) throw new AngelError('SmartAPI returned an expired session. Sign in again.', 401, 'SESSION_EXPIRED');
      this.#session = { ...candidate, jwtToken: result.jwtToken, feedToken: result.feedToken, expiresAt: tokenExpiry };
      return this.status();
    } finally { this.#loginBusy = false; }
  }
  disconnect() {
    this.#generation++; this.#abort.abort(); this.#abort = new AbortController(); this.#session = null;
    this.#daily.clear(); this.stopStream();
    return this.status();
  }
  async instruments() {
    if (this.#master && this.now() - this.#masterAt < DAY) return this.#master;
    const raw = await this.#json(this.masterUrl);
    if (!Array.isArray(raw)) throw new AngelError('SmartAPI instrument master is unavailable.');
    const fno = new Set(raw.filter(i => i.exch_seg === 'NFO' && i.instrumenttype === 'FUTSTK').map(i => i.name));
    this.#master = raw.filter(i => i.exch_seg === 'NSE' && typeof i.symbol === 'string' && i.symbol.endsWith('-EQ') && /^\d+$/.test(String(i.token)))
      .map(i => ({ symbol: i.symbol.slice(0, -3), tradingSymbol: i.symbol, token: String(i.token), exchange: 'NSE', sector: 'Unclassified', fno: fno.has(i.name) }))
      .filter(i => validSymbol(i.symbol)).sort((a, b) => a.symbol.localeCompare(b.symbol));
    this.#masterAt = this.now(); return this.#master;
  }
  async resolveSymbols(symbols) {
    if (!Array.isArray(symbols) || !symbols.length || symbols.length > 500 || !symbols.every(validSymbol)) throw new AngelError('Select between 1 and 500 valid NSE equity symbols.', 400, 'INVALID_SYMBOLS');
    const lookup = new Map((await this.instruments()).map(i => [i.symbol, i]));
    const unique = [...new Set(symbols)]; const missing = unique.filter(s => !lookup.has(s));
    if (missing.length) throw new AngelError('Some requested NSE equity symbols were not found in the instrument master.', 400, 'UNKNOWN_SYMBOLS');
    return unique.map(s => lookup.get(s));
  }
  async #history(instrument, interval, from, to) {
    const session = this.#requireSession(), generation = this.#generation;
    const run = async () => {
      const remaining = this.historySpacingMs - (this.now() - this.#lastHistoryAt);
      if (remaining > 0) await this.delay(remaining);
      if (generation !== this.#generation) throw new AngelError('Data load cancelled.', 409, 'CANCELLED');
      this.#requireSession(); this.#lastHistoryAt = this.now();
      const raw = await this.#post(routes.candles, { exchange: 'NSE', symboltoken: instrument.token, interval, fromdate: from, todate: to }, session);
      return parseCandles(raw ?? [], this.now(), interval === 'ONE_DAY' ? 0 : 300000);
    };
    const result = this.#queue.then(run, run); this.#queue = result.catch(() => {}); return result;
  }
  async getDataset(symbols, { onProgress = () => {} } = {}) {
    this.#requireSession(); const instruments = await this.resolveSymbols(symbols), dataset = [], warnings = [], failures = [];
    const today = indiaDate(this.now()), fromDaily = indiaDate(this.now() - 50 * DAY), nowDate = apiDate(this.now());
    for (let index = 0; index < instruments.length; index++) {
      const instrument = instruments[index]; onProgress({ completed: index, total: instruments.length, symbol: instrument.symbol });
      try {
      let daily = this.#daily.get(instrument.token);
      if (!daily || daily.date !== today) {
        const candles = await this.#history(instrument, 'ONE_DAY', fromDaily + ' 00:00', nowDate);
        daily = { date: today, candles }; this.#daily.set(instrument.token, daily);
      }
      const allBars = await this.#history(instrument, 'FIVE_MINUTE', indiaDate(this.now() - 7 * DAY) + ' 09:15', nowDate);
      const dates = [...new Set(allBars.map(c => indiaDate(Date.parse(c.time))))].slice(-2);
      const candles = allBars.filter(c => dates.includes(indiaDate(Date.parse(c.time))));
      if (!candles.length) { warnings.push(`${instrument.symbol}: no completed five-minute candles in the past seven days.`); failures.push({ symbol: instrument.symbol, error: 'No completed five-minute candles in the past seven days.' }); continue; }
      const lastDay = dates.at(-1), baseline = daily.candles.filter(c => {
        const date = indiaDate(Date.parse(c.time)); return date < lastDay && date >= indiaDate(Date.parse(lastDay + 'T00:00:00+05:30') - 50 * DAY);
      });
      const averageDailyMove = baseline.reduce((sum, c) => sum + c.high - c.low, 0) / baseline.length;
      if (!Number.isFinite(averageDailyMove) || averageDailyMove <= 0) { warnings.push(`${instrument.symbol}: no valid prior daily range baseline; intraday estimate will be used.`); }
      dataset.push({ ...instrument, candles, ...(Number.isFinite(averageDailyMove) && averageDailyMove > 0 ? { averageDailyMove } : {}),
        baselineSessions: baseline.length, baselineDate: lastDay, candleInterval: 'FIVE_MINUTE' });
      } catch (error) {
        if ([401, 403, 409, 429].includes(error.status)) throw error;
        failures.push({ symbol: instrument.symbol, error: error.message });
        warnings.push(`${instrument.symbol}: historical data could not be loaded.`);
      }
    }
    onProgress({ completed: instruments.length, total: instruments.length, symbol: null });
    if (!dataset.length) throw new AngelError('No completed candles were returned for the selected symbols.', 502, 'NO_DATA');
    return { dataset, instruments: instruments.filter(i => dataset.some(s => s.symbol === i.symbol)), asOf: new Date(this.now()).toISOString(), warnings, failures };
  }
  async startStream(instruments, onTick, onState = () => {}) {
    const session = this.#requireSession();
    if (!Array.isArray(instruments) || !instruments.length || instruments.length > 500 || !instruments.every(i => /^\d+$/.test(i.token) && i.exchange === 'NSE')) throw new AngelError('Invalid stream instruments.', 400, 'INVALID_SYMBOLS');
    await this.#feed.start(session, instruments, onTick, state => { this.#streamState = state.state; onState(state); });
  }
  stopStream() { this.#feed.stop(); this.#streamState = 'disconnected'; }
}
