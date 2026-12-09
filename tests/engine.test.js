import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCandles, generateDemoData, parseCSV, rankStocks } from '../src/engine.js';

const header = 'symbol,sector,time,open,high,low,close,volume';
const baseTime = Date.UTC(2026, 11, 4, 3, 45);
const bar = (index, open, high, low, close, volume = 100) => ({
  time: new Date(baseTime + index * 300000).toISOString(), open, high, low, close, volume,
});

test('CSV groups sorted candles by symbol and normalizes quoted fields and local time', () => {
  const data = parseCSV('\uFEFF' + header.toUpperCase() + '\r\n' + [
    'abc,"Finance, Retail",2026-12-04 09:20,10,13,9,12,200',
    'xyz,,2026-12-01,15,16,14,15,0',
    'ABC,"Finance, Retail",2026-12-04 09:15,10,11,9,10,100',
  ].join('\r\n'));
  assert.equal(data[0].sector, 'Finance, Retail');
  assert.equal(data[0].symbol, 'ABC');
  assert.deepEqual(data[0].candles.map(c => c.time), [
    '2026-12-04T03:45:00.000Z', '2026-12-04T03:50:00.000Z',
  ]);
  assert.equal(data[1].sector, 'Unspecified');
  assert.deepEqual(data[1].candles[0], { time: '2026-12-01', open: 15, high: 16, low: 14, close: 15, volume: 0 });
});

test('CSV rejects missing, inconsistent and ambiguous market data', () => {
  const row = 'ABC,Banking,2026-12-04,10,12,8,10,50';
  for (const [csv, error] of [
    ['time,close\n2026-12-04,10', /Missing/],
    [header, /no candles/],
    [header + '\n' + row + '\n' + row, /duplicate timestamp/],
    [header + '\n' + row.replace('12-04', '02-30'), /valid ISO/],
    [header + '\n' + row.replace(',12,', ',9,'), /high\/low/],
    [header + '\n' + row.replace(',10,12,', ',,12,'), /invalid open/],
    [header + '\n' + row.replace(',50', ',-20'), /invalid volume/],
    [header + '\n' + row + ',extra', /column count/],
    [header + '\n"ABC', /Unclosed/],
  ]) assert.throws(() => parseCSV(csv), error);
});

test('dominant excursion must strictly exceed twice its opposite and preserves direction', () => {
  assert.equal(analyzeCandles([bar(0, 100, 110, 95, 102)], 5).liquidityScore, 0);
  assert.equal(analyzeCandles([bar(0, 100, 111, 95, 102)], 5).liquidityScore, 2.2);
  assert.equal(analyzeCandles([bar(0, 100, 102, 92, 101)], 5).liquidityScore, -1.6);
  assert.equal(analyzeCandles([bar(0, 100, 100, 100, 100)], 5).liquidityDirection, 'Neutral');
  assert.throws(() => analyzeCandles([bar(0, 100, 100, 100, 100)], -1), /positive number/);
});

test('only preceding sessions in the 50-day window enter the fixed daily range', () => {
  const earlier = { ...bar(0, 100, 140, 70, 120), time: '2026-09-01' };
  const yesterday = { ...bar(0, 100, 104, 98, 101), time: '2026-12-03' };
  const today = bar(0, 105, 112, 104, 110, 100);
  const end = bar(1, 110, 114, 106, 108, 300);
  const start = analyzeCandles([earlier, yesterday, today]);
  const latest = analyzeCandles([earlier, yesterday, today, end]);
  assert.equal(start.averageDailyMove, 6);
  assert.equal(latest.averageDailyMove, 6);
  assert.equal(latest.liquidityBasis, 'Completed sessions');
  assert.equal(latest.completedSessions, 1);
  assert.equal(latest.liquidityScore, 1.5);
  assert.equal(latest.changePct, 6.93);
  const expectedVwap = ((112 + 104 + 110) / 3 * 100 + (114 + 106 + 108) / 3 * 300) / 400;
  assert.ok(Math.abs(latest.vwap - expectedVwap) < 0.0001);
});

test('same-day fallback is identified as estimated and remains fixed after the second bar', () => {
  const candles = [bar(0, 10, 11, 9, 10), bar(1, 10, 13, 10, 12), bar(2, 12, 25, 10, 20)];
  assert.equal(analyzeCandles(candles).liquidityBasis, 'Estimated from intraday bars');
  assert.equal(analyzeCandles(candles.slice(0, 2)).averageDailyMove, analyzeCandles(candles).averageDailyMove);
  assert.equal(analyzeCandles(candles.slice(0, 1)).liquidityBasis, 'Unavailable');
});

test('confirmed pivots mark unswept liquidity and displacement creates a fixed order block', () => {
  const candles = [bar(0, 101, 103, 100, 102), bar(1, 102, 104, 101, 103),
    bar(2, 103, 106, 102, 105), bar(3, 105, 105.5, 102, 103), bar(4, 103, 104, 101, 102)];
  assert.equal(analyzeCandles(candles.slice(0, 4)).resistance, null);
  const prior = analyzeCandles(candles);
  assert.equal(prior.resistance, 106);
  assert.ok(prior.levels.some(x => x.type === 'Buy-side liquidity' && x.price === 106));
  const breakout = bar(5, 102, 111, 101.5, 110);
  candles.push(breakout);
  const [block] = analyzeCandles(candles).orderBlocks;
  assert.deepEqual(block, { type: 'Bullish', low: 101, high: 104, time: candles[4].time,
    confirmedTime: breakout.time, active: true });
  assert.equal(analyzeCandles(candles).resistance, null);
  candles.push(bar(6, 110, 111, 99, 102));
  assert.equal(analyzeCandles(candles).orderBlocks[0].active, true);
  candles.push(bar(7, 102, 103, 96, 99));
  assert.deepEqual(analyzeCandles(candles).orderBlocks[0], { ...block, active: false });
});

test('synthetic history is deterministic, internally consistent and ranked by excursion magnitude', () => {
  const data = generateDemoData();
  assert.deepEqual(data, generateDemoData());
  assert.ok(data.length >= 24);
  const ranked = rankStocks(data);
  for (const [i, stock] of ranked.entries()) {
    assert.equal(stock.rank, i + 1);
    assert.ok(stock.candles.length >= 80);
    assert.ok(stock.score >= 0 && stock.score <= 100);
    if (i) assert.ok(Math.abs(stock.liquidityScore) <= Math.abs(ranked[i - 1].liquidityScore));
    for (const c of stock.candles) {
      assert.ok(c.low > 0 && c.low <= Math.min(c.open, c.close));
      assert.ok(c.high >= Math.max(c.open, c.close) && c.volume >= 0);
    }
  }
  assert.ok(ranked.some(s => s.liquidityScore < 0));
  assert.ok(ranked.some(s => s.liquidityScore > 0));
  assert.ok(ranked.some(s => s.liquidityScore === 0));
  assert.ok(!('rank' in data[0]));
});
