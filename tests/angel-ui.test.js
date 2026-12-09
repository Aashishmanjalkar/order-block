import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = (await readFile(new URL('../src/angel-ui.js', import.meta.url), 'utf8')).replace('export function mountAngel', 'function mountAngel');
function setup(initial) {
  const nodes = new Map(), calls = [], streams = [];
  const node = key => {
    if (!nodes.has(key)) nodes.set(key, {
      textContent: '', value: '', classList: { toggle() {} },
      setAttribute() {}, prepend() {}, append() {}, addEventListener() {},
      querySelector: node, elements: { symbols: { value: 'SBIN', focus() {}, addEventListener() {} } },
    });
    return nodes.get(key);
  };
  const context = vm.createContext({
    document: { createElement: node, querySelector: node, body: node('body') },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => url.endsWith('/status') ? initial : url.endsWith('/load') ? { loading: true } : { dataset: [] } };
    },
    setInterval() { return 1; }, clearInterval() {},
    EventSource: class { constructor() { this.handlers = {}; streams.push(this); } addEventListener(type, fn) { this.handlers[type] = fn; } close() {} },
  });
  vm.runInContext(source + '\nmountAngel();', context);
  return { calls, streams, flush: () => new Promise(resolve => setImmediate(resolve)) };
}

test('connected empty account automatically loads starter stocks once', async () => {
  const app = setup({ connected: true, loading: false, loadedSymbols: 0 });
  await app.flush();
  const loads = app.calls.filter(call => call.url.endsWith('/load'));
  assert.equal(loads.length, 1);
  assert.deepEqual(JSON.parse(loads[0].options.body).symbols, ['SBIN', 'RELIANCE', 'HDFCBANK', 'ICICIBANK', 'INFY', 'TCS']);
  app.streams[0].handlers.status({ data: JSON.stringify({ connected: true, loading: false, loadedSymbols: 0 }) });
  await app.flush();
  assert.equal(app.calls.filter(call => call.url.endsWith('/load')).length, 1);
});

for (const state of [
  { connected: false },
  { connected: true, loading: true, loadedSymbols: 0 },
  { connected: true, loading: false, loadedSymbols: 6 },
]) test(`startup does not replace data or duplicate a pending load: ${JSON.stringify(state)}`, async () => {
  const app = setup(state);
  await app.flush();
  assert.equal(app.calls.filter(call => call.url.endsWith('/load')).length, 0);
});
