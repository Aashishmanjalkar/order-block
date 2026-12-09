// Explicit local-only SmartAPI stand-in for browser QA. Never contacts Angel One.
import http from 'node:http';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {AngelClient} from '../../lib/angel.mjs';
import {createApp} from '../../server.mjs';
const now=Date.parse('2026-12-04T10:00:00+05:30');
const provider=http.createServer(async(req,res)=>{
  let raw='';for await(const b of req)raw+=b;const body=JSON.parse(raw||'{}');let data;
  if(req.url==='/master')data=[{exch_seg:'NSE',symbol:'SBIN-EQ',token:'3045',name:'SBIN'}];
  else if(req.url.endsWith('loginByPassword'))data={status:true,data:{jwtToken:'fixture.jwt',feedToken:'fixture.feed'}};
  else if(req.url.endsWith('getCandleData'))data={status:true,data:body.interval==='ONE_DAY'?
    [['2026-12-03T00:00:00+05:30',100,110,90,105,1000]]:
    [['2026-12-03T15:25:00+05:30',103,106,102,105,100],['2026-12-04T09:15:00+05:30',105,108,104,107,100],['2026-12-04T09:20:00+05:30',107,110,106,109,100]]};
  else {res.writeHead(501);return res.end();}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));
});provider.listen(0,'127.0.0.1');await once(provider,'listening');
const ws=new WebSocketServer({host:'127.0.0.1',port:0});await once(ws,'listening');
ws.on('connection',s=>{let timer;s.on('message',data=>{if(data.toString()==='ping')return s.send('pong');if(timer)return;timer=setInterval(()=>{const p=Buffer.alloc(123);p[0]=2;p[1]=1;p.write('3045',2);for(const [offset,value]of [[35,now],[43,10900],[67,250],[91,10500],[99,11000],[107,10400],[115,10500]])p.writeBigInt64LE(BigInt(value),offset);s.send(p)},1000);});s.on('close',()=>clearInterval(timer));});
const base=`http://127.0.0.1:${provider.address().port}`;
const client=new AngelClient({baseUrl:base,masterUrl:base+'/master',websocketUrl:`ws://127.0.0.1:${ws.address().port}`,now:()=>now,historySpacingMs:0});
const app=createApp({client});app.listen(5174,'127.0.0.1',()=>console.log('LOCAL FIXTURE ONLY: http://127.0.0.1:5174'));
process.on('SIGINT',()=>{client.disconnect();app.closeAllConnections();app.close();provider.closeAllConnections();provider.close();for(const s of ws.clients)s.terminate();ws.close();});
