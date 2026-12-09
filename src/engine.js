// All prices, volume and timestamps are supplied locally. A candle is one completed bar.
const DAY = 86_400_000;
const INDIA_OFFSET = 330 * 60_000;
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
const rounded = (x, places = 2) => Number(x.toFixed(places));

function sessionDay(time) {
  if (time.length === 10) return time;
  return new Date(Date.parse(time) + INDIA_OFFSET).toISOString().slice(0, 10);
}

function sessionLiquidity(candles, providedMove) {
  const sessions = [];
  for (const bar of candles) {
    const date = sessionDay(bar.time);
    let session = sessions.at(-1);
    if (session?.date !== date) {
      session = { date, open: bar.open, high: bar.high, low: bar.low, bars: 0, volume: 0, tradedValue: 0 };
      sessions.push(session);
    }
    session.high = Math.max(session.high, bar.high);
    session.low = Math.min(session.low, bar.low);
    session.close = bar.close;
    session.volume += bar.volume;
    session.tradedValue += (bar.high + bar.low + bar.close) / 3 * bar.volume;
    session.bars++;
  }
  const current = sessions.at(-1);
  const cutoff = Date.parse(current.date) - 50 * DAY;
  const completed = sessions.slice(0, -1).filter(s => Date.parse(s.date) >= cutoff);
  let averageDailyMove = 0;
  let liquidityBasis = 'Unavailable';
  if (providedMove !== undefined && providedMove !== null) {
    if (!Number.isFinite(providedMove) || providedMove <= 0) {
      throw new Error('Average daily move must be a positive number.');
    }
    averageDailyMove = providedMove;
    liquidityBasis = 'Provided daily move';
  } else if (completed.length) {
    averageDailyMove = mean(completed.map(s => s.high - s.low));
    liquidityBasis = 'Completed sessions';
  } else if (current.bars > 1) {
    // In the absence of completed sessions, use only the opening bar. This proxy
    // stays fixed as bars arrive. Square-root scaling approximates a full NSE day.
    const duration = (Date.parse(candles[1].time) - Date.parse(candles[0].time)) / 60_000;
    const intervalsPerDay = clamp(375 / duration, 1, 375);
    averageDailyMove = (candles[0].high - candles[0].low) * Math.sqrt(intervalsPerDay);
    liquidityBasis = 'Estimated from intraday bars';
  }
  const up = current.high - current.open;
  const down = current.open - current.low;
  const excursion = up > 2 * down ? up : down > 2 * up ? -down : 0;
  const referencePrice = sessions.at(-2)?.close ?? current.open;
  return {
    liquidityScore: averageDailyMove ? rounded(excursion / averageDailyMove, 4) : 0,
    liquidityDirection: !averageDailyMove || !excursion ? 'Neutral' : excursion > 0 ? 'Bullish' : 'Bearish',
    liquidityBasis: averageDailyMove > 0 ? liquidityBasis : 'Unavailable',
    averageDailyMove, completedSessions: completed.length,
    sessionOpen: current.open, sessionHigh: current.high, sessionLow: current.low,
    changePct: rounded(100 * (current.close / referencePrice - 1)),
    vwap: current.volume ? rounded(current.tradedValue / current.volume, 4) : null,
  };
}

function marketStructure(candles, ranges) {
  const pivots = [];
  const blocks = [];
  let swingHigh, swingLow;
  let structure = 0;
  for (let i = 4; i < candles.length; i++) {
    // A swing becomes observable only after its two right-side neighbors close.
    const center = candles[i - 2];
    const adjacent = [candles[i - 4], candles[i - 3], candles[i - 1], candles[i]];
    if (adjacent.every(bar => center.high > bar.high)) {
      swingHigh = { type: 'Resistance', price: center.high, time: center.time, broken: false, index: i - 2 };
      pivots.push(swingHigh);
    }
    if (adjacent.every(bar => center.low < bar.low)) {
      swingLow = { type: 'Support', price: center.low, time: center.time, broken: false, index: i - 2 };
      pivots.push(swingLow);
    }
    const bar = candles[i];
    let broken;
    if (swingHigh && !swingHigh.broken && bar.close > swingHigh.price) {
      broken = swingHigh;
      structure = 1;
    } else if (swingLow && !swingLow.broken && bar.close < swingLow.price) {
      broken = swingLow;
      structure = -1;
    }
    if (!broken) continue;
    broken.broken = true;
    const typicalRange = mean(ranges.slice(Math.max(i - 14, 0), i));
    if ((bar.close - bar.open) * structure < typicalRange * 0.8) continue;
    for (let j = i - 1; j >= Math.max(0, i - 12, broken.index); j--) {
      const origin = candles[j];
      if ((origin.close - origin.open) * structure >= 0) continue;
      blocks.push({ type: structure > 0 ? 'Bullish' : 'Bearish', low: origin.low,
        high: origin.high, time: origin.time, confirmedTime: bar.time, confirmedIndex: i });
      break;
    }
  }
  const last = candles.at(-1).close;
  // A wick can take resting liquidity even if price closes back inside the level.
  let futureHigh = -Infinity, futureLow = Infinity, highestClose = -Infinity, lowestClose = Infinity;
  const extremes = new Array(candles.length);
  for (let i = candles.length - 1; i >= 0; i--) {
    extremes[i] = { high: futureHigh, low: futureLow, highestClose, lowestClose };
    futureHigh = Math.max(candles[i].high, futureHigh);
    futureLow = Math.min(candles[i].low, futureLow);
    highestClose = Math.max(candles[i].close, highestClose);
    lowestClose = Math.min(candles[i].close, lowestClose);
  }
  const levels = [];
  let support = null, resistance = null;
  for (const p of pivots) {
    const isHigh = p.type === 'Resistance';
    const later = extremes[p.index];
    if (isHigh ? later.high >= p.price : later.low <= p.price) continue;
    if (isHigh && p.price >= last) resistance = Math.min(resistance ?? Infinity, p.price);
    if (!isHigh && p.price <= last) support = Math.max(support ?? -Infinity, p.price);
    levels.push({ type: p.type, price: p.price, time: p.time },
      { type: isHigh ? 'Buy-side liquidity' : 'Sell-side liquidity', price: p.price, time: p.time });
  }
  const orderBlocks = blocks.map(({ confirmedIndex, ...block }) => {
    const subsequent = extremes[confirmedIndex];
    const active = block.type === 'Bullish' ? subsequent.lowestClose >= block.low : subsequent.highestClose <= block.high;
    return { ...block, active };
  });
  return { support, resistance, levels, orderBlocks, structure };
}

export function analyzeCandles(candles, averageDailyMove) {
  if (!candles?.length) throw new Error('At least one candle is required.');
  const last = candles.at(-1);
  const previous = candles.at(-2) ?? last;
  const ranges = candles.map((c, i) => {
    const priorClose = candles[i - 1]?.close ?? c.open;
    return Math.max(c.high - c.low, Math.abs(c.high - priorClose), Math.abs(c.low - priorClose));
  });
  const atr = mean(ranges.slice(-14));
  const { structure, ...features } = marketStructure(candles, ranges);
  const lookback = candles[Math.max(0, candles.length - 11)];
  const momentumPct = 100 * (last.close / lookback.close - 1);
  const normalVolume = mean(candles.slice(-21, -1).map(c => c.volume));
  const volumeRatio = normalVolume ? last.volume / normalVolume : 1;
  const momentum = atr ? 25 * clamp((last.close - lookback.close) / (3 * atr), -1, 1) : 0;
  const volume = 10 * Math.sign(last.close - previous.close) * clamp(volumeRatio - 1, 0, 1);
  const components = { momentum: rounded(momentum), volume: rounded(volume), structure: 15 * structure };
  const score = Math.round(50 + momentum + volume + components.structure);
  return { ...features, ...sessionLiquidity(candles, averageDailyMove), score,
    signal: score >= 60 ? 'Bullish' : score <= 40 ? 'Bearish' : 'Neutral',
    price: last.close,
    volumeRatio: rounded(volumeRatio), momentumPct: rounded(momentumPct), atr: rounded(atr, 4), components };
}

export function rankStocks(dataset) {
  return dataset.map(stock => {
    const analysis = analyzeCandles(stock.candles, stock.averageDailyMove);
    const quote = stock.liveQuote;
    // Quote mode provides the entire session OHLC, so a mid-session connection
    // can rank current movement without inventing or modifying historical bars.
    const valid = quote && sessionDay(quote.time) === sessionDay(stock.candles.at(-1).time) &&
      [quote.price, quote.open, quote.high, quote.low, quote.previousClose].every(v => Number.isFinite(v) && v > 0) &&
      quote.high >= Math.max(quote.open, quote.price) && quote.low <= Math.min(quote.open, quote.price);
    if (valid) {
      const up = quote.high - quote.open, down = quote.open - quote.low;
      const excursion = up > 2 * down ? up : down > 2 * up ? -down : 0;
      analysis.price = quote.price;
      analysis.changePct = rounded(100 * (quote.price / quote.previousClose - 1));
      analysis.liquidityScore = analysis.averageDailyMove ? rounded(excursion / analysis.averageDailyMove, 4) : 0;
      analysis.liquidityDirection = !analysis.liquidityScore ? 'Neutral' : excursion > 0 ? 'Bullish' : 'Bearish';
      analysis.quoteTime = quote.time;
    }
    return { ...stock, ...analysis };
  })
    .sort((a, b) => Math.abs(b.liquidityScore) - Math.abs(a.liquidityScore) ||
      b.score - a.score || a.symbol.localeCompare(b.symbol))
    .map((stock, i) => ({ ...stock, rank: i + 1 }));
}

function csvRows(text) {
  const rows = [];
  let row = [], cell = '', quoted = false, closed = false;
  function endCell() {
    row.push(cell.trim());
    cell = '';
    closed = false;
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === ',') endCell();
    else if (char === '\r' || char === '\n') {
      endCell();
      if (row.some(Boolean)) rows.push(row);
      row = [];
      if (char === '\r' && text[i + 1] === '\n') i++;
    } else if (char === '"' && !cell && !closed) quoted = true;
    else if (char === '"' || (closed && char.trim())) throw new Error('Invalid quoting in CSV.');
    else cell += char;
  }
  if (quoted) throw new Error('Unclosed quoted CSV field.');
  endCell();
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function normalizeTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?(Z|[+-]\d\d:\d\d)?)?$/i.exec(value);
  if (!match) return null;
  const [, date, hh, mm, ss, fraction, offset] = match;
  const midnight = new Date(date);
  if (!Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== date) return null;
  if (!hh) return date;
  if (+hh > 23 || +mm > 59 || +(ss ?? 0) > 59) return null;
  const instant = new Date(date + 'T' + hh + ':' + mm + ':' + (ss ?? '00') +
    (fraction ? '.' + fraction : '') + (offset ?? '+05:30'));
  return Number.isFinite(+instant) ? instant.toISOString() : null;
}

export function parseCSV(text) {
  if (typeof text !== 'string') throw new Error('CSV input must be text.');
  const [header, ...rows] = csvRows(text.replace(/^\uFEFF/, ''));
  const columns = (header ?? []).map(h => {
    const key = h.toLowerCase();
    return ['timestamp', 'datetime', 'date'].includes(key) ? 'time' : key;
  });
  const required = ['symbol', 'time', 'open', 'high', 'low', 'close', 'volume'];
  const missing = required.filter(key => !columns.includes(key));
  if (missing.length) throw new Error('Missing CSV columns: ' + missing.join(', '));
  if (columns.length !== new Set(columns).size) throw new Error('Duplicate CSV column.');
  if (!rows.length) throw new Error('CSV contains no candles.');
  const stocks = new Map();
  for (const [i, cells] of rows.entries()) {
    const fail = reason => { throw new Error('CSV row ' + (i + 2) + ': ' + reason); };
    if (cells.length !== columns.length) fail('column count does not match the header.');
    const field = key => cells[columns.indexOf(key)];
    const symbol = field('symbol').toUpperCase();
    const sector = field('sector') || 'Unspecified';
    if (!symbol) fail('symbol is empty.');
    const time = normalizeTime(field('time'));
    if (!time) fail('use a valid ISO date or timestamp.');
    const candle = { time };
    for (const key of required.slice(2)) {
      const value = field(key);
      const amount = Number(value);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
          !Number.isFinite(amount) || (key === 'volume' ? amount < 0 : amount <= 0)) fail('invalid ' + key + '.');
      candle[key] = amount;
    }
    if (candle.high < Math.max(candle.open, candle.close, candle.low) ||
        candle.low > Math.min(candle.open, candle.close)) fail('high/low do not enclose open and close.');
    if (!stocks.has(symbol)) stocks.set(symbol, { symbol, sector, candles: [], times: new Set() });
    const stock = stocks.get(symbol);
    if (sector !== 'Unspecified' && stock.sector !== 'Unspecified' && sector !== stock.sector) fail('conflicting sector for ' + symbol + '.');
    if (sector !== 'Unspecified') stock.sector = sector;
    const instant = Date.parse(time);
    if (stock.times.has(instant)) fail('duplicate timestamp for ' + symbol + '.');
    stock.times.add(instant);
    stock.candles.push(candle);
  }
  return [...stocks.values()].map(({ times, candles, ...stock }) => ({
    ...stock, candles: candles.sort((a, b) => Date.parse(a.time) - Date.parse(b.time)),
  }));
}

const demoSymbols = [
  ['RELIANCE', 'Energy', 1384], ['HDFCBANK', 'Banking', 987],
  ['TCS', 'IT', 3341], ['BHARTIARTL', 'Telecom', 1927],
  ['ICICIBANK', 'Banking', 1310], ['INFY', 'IT', 1568],
  ['SBIN', 'Banking', 854], ['ITC', 'FMCG', 423],
  ['LT', 'Industrials', 3694], ['AXISBANK', 'Banking', 1186],
  ['KOTAKBANK', 'Banking', 2012], ['HINDUNILVR', 'FMCG', 2528],
  ['BAJFINANCE', 'Finance', 978], ['MARUTI', 'Auto', 13640],
  ['SUNPHARMA', 'Pharma', 1674], ['M&M', 'Auto', 3170],
  ['TATAMOTORS', 'Auto', 692], ['TATASTEEL', 'Metals', 156],
  ['JSWSTEEL', 'Metals', 1079], ['ADANIPORTS', 'Infrastructure', 1403],
  ['ONGC', 'Energy', 243], ['NTPC', 'Power', 342],
  ['POWERGRID', 'Power', 293], ['HCLTECH', 'IT', 1536],
  ['WIPRO', 'IT', 256], ['TECHM', 'IT', 1518],
  ['CIPLA', 'Pharma', 1511], ['DRREDDY', 'Pharma', 1298],
  ['ULTRACEMCO', 'Cement', 12072], ['ASIANPAINT', 'Consumer', 2590],
  ['HINDALCO', 'Metals', 762], ['BAJAJ-AUTO', 'Auto', 8965],
  ['FORTIS', 'Pharma', 848], ['ICICIGI', 'Insurance', 1924], ['UNOMINDA', 'Auto', 1184],
  ['FORCEMOT', 'Auto', 18415], ['TATAELXSI', 'IT', 3749], ['CROMPTON', 'Consumer', 294],
];

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function generateDemoData() {
  // Weekday sessions in a fixed synthetic history keep replay and exports reproducible.
  const end = Date.UTC(2026, 11, 4, 3, 45);
  const sessions = [];
  for (let timestamp = end - 50 * DAY; timestamp <= end; timestamp += DAY) {
    const day = new Date(timestamp).getUTCDay();
    if (day > 0 && day < 6) sessions.push(timestamp);
  }
  return demoSymbols.map(([symbol, sector, base], k) => {
    const random = seededRandom((k + 11) * 7297);
    const dailyRanges = [], candles = [];
    let last = base;
    for (const [s, start] of sessions.entries()) {
      const current = s === sessions.length - 1;
      const length = current ? 48 : 75;
      const drift = current ? (((k * 13 + 6) % 23) - 11) * 0.000049 : (random() - 0.5) * 0.00035;
      const phase = random() * Math.PI * 2;
      let high = -Infinity, low = Infinity;
      last = rounded(last * (1 + (random() - 0.5) * 0.003));
      for (let b = 0; b < length; b++) {
        const open = last;
        const wave = Math.sin(phase + b / 5) * 0.00038;
        const close = rounded(open * (1 + drift + wave + (random() - 0.5) * 0.0016));
        const barHigh = rounded(Math.max(open, close) * (1 + random() * 0.00055));
        const barLow = rounded(Math.min(open, close) * (1 - random() * 0.00055));
        const volume = Math.round((13000 + random() * 58000) * (1 + Math.abs(drift) * 1500)
          * (1 + Math.exp(-b / 7) + Math.exp(-(74 - b) / 7)));
        high = Math.max(high, barHigh);
        low = Math.min(low, barLow);
        if (s >= sessions.length - 2) {
          candles.push({ time: new Date(start + b * 300_000).toISOString(), open,
            high: barHigh, low: barLow, close, volume });
        }
        last = close;
      }
      if (!current) dailyRanges.push(high - low);
    }
    return { symbol, sector, candles, averageDailyMove: mean(dailyRanges) };
  });
}
