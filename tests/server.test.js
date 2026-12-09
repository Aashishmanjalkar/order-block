import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server.mjs';

test('local API enforces request boundaries and does not expose server files',async()=>{
  let connected=false,disconnected=0;
  const client={status:()=>({connected}),login:async()=>{connected=true},disconnect:()=>{connected=false;disconnected++},instruments:async()=>[{symbol:'SBIN',fno:true},{symbol:'OTHER',fno:false}],stopStream(){},getDataset:async()=>({dataset:[{symbol:'SBIN',candles:[]}],instruments:[],asOf:'2026-12-04T10:00:00Z',warnings:['Fixture only']}),startStream:async()=>{}};
  const server=createApp({client});server.listen(0,'127.0.0.1');await once(server,'listening');const base=`http://127.0.0.1:${server.address().port}`;
  const post=(route,body,extra={})=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-OB-Request':'1',...extra},body:JSON.stringify(body)});
  try{
    assert.equal((await fetch(base+'/server.mjs')).status,404);
    assert.equal((await fetch(base+'/.env')).status,404);
    assert.equal((await fetch(base+'/api/angel/status',{headers:{Origin:'https://evil.example'}})).status,403);
    assert.equal((await post('/api/angel/login',{}, {'X-OB-Request':'0'})).status,403);
    assert.equal((await post('/api/angel/load',{symbols:['SBIN']})).status,401);
    assert.equal((await fetch(base+'/api/angel/instruments')).status,401);
    assert.equal((await post('/api/angel/login',{apiKey:'test-key',clientCode:'TEST123',password:'1234',totp:'123456'})).status,200);
    const catalog=await (await fetch(base+'/api/angel/instruments')).json();
    assert.deepEqual(catalog.instruments,[{symbol:'SBIN',fno:true},{symbol:'OTHER',fno:false}]);
    assert.equal((await post('/api/angel/load',{symbols:Array(501).fill('SBIN')})).status,400);
    assert.equal((await post('/api/angel/load',{symbols:['../../etc/passwd']})).status,400);
    assert.equal((await post('/api/angel/load',{symbols:['SBIN']})).status,202);
    await new Promise(r=>setTimeout(r,20));
    const data=await (await fetch(base+'/api/angel/data')).json();assert.equal(data.dataset[0].symbol,'SBIN');assert.deepEqual(data.failures,['Fixture only']);
    const state=await (await fetch(base+'/api/angel/status')).json();assert.equal(state.loading,false);assert.equal(state.loadedSymbols,1);assert.equal(JSON.stringify(state).includes('test-key'),false);
    assert.equal((await post('/api/angel/disconnect',{})).status,200);assert.equal(connected,false);assert.equal(disconnected,1);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('background load reports safe errors and persists failure status', async () => {
  const { AngelError } = await import('../lib/angel.mjs');
  const client = { status: () => ({ connected: true }), disconnect() {}, stopStream() {},
    getDataset: async () => { throw new AngelError('SmartAPI denied API access (HTTP 403).', 403, 'ACCESS_DENIED'); } };
  const server = createApp({ client });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(base + '/api/angel/load', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OB-Request': '1' }, body: JSON.stringify({ symbols: ['SBIN'] }) });
    assert.equal(response.status, 202);
    const status = await (await fetch(base + '/api/angel/status')).json();
    assert.equal(status.error, true);
    assert.equal(status.loading, false);
    assert.equal(status.connected, true);
    assert.equal(status.message, 'SmartAPI denied API access (HTTP 403).');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
