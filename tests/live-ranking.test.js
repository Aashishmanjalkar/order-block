import test from 'node:test';
import assert from 'node:assert/strict';
import {rankStocks} from '../src/engine.js';

test('live quote drives price and liquidity without modifying completed chart candles',()=>{
  const candles=[{time:'2026-12-04T09:15:00+05:30',open:100,high:101,low:99,close:100,volume:10}];
  const stock={symbol:'TEST',sector:'Test',candles,averageDailyMove:5,liveQuote:{time:'2026-12-04T10:00:00+05:30',price:109,open:100,high:110,low:99,previousClose:98}};
  const [row]=rankStocks([stock]);assert.equal(row.price,109);assert.equal(row.liquidityScore,2);assert.equal(row.liquidityDirection,'Bullish');assert.equal(candles.length,1);assert.equal(candles[0].close,100);
  stock.liveQuote.time='2026-12-05T10:00:00+05:30';assert.equal(rankStocks([stock])[0].price,100);
  stock.liveQuote.time='2026-12-04T10:00:00+05:30';stock.liveQuote.high=NaN;assert.equal(rankStocks([stock])[0].price,100);
});
