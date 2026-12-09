import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {AngelClient,AngelError} from './lib/angel.mjs';
import {loadEnvFile} from 'node:process';
import {credentialsFromEnv} from './lib/env-login.mjs';

export function createApp({client=new AngelClient(),root=path.dirname(fileURLToPath(import.meta.url)),startupLogin=null}={}) {
  const peers=new Set();
  let dataset=[],asOf=null,loading=false,progress='',failures=[],stream='disconnected',message='Not connected',lastTickAt=null,generation=0,loginBusy=false;
  let loginTimes=[],loadError=false;
  const status=()=>({...client.status(),loading,progress,stream,message,loadedSymbols:dataset.length,lastTickAt,failures,error:loadError});
  const emit=(event,value)=>{for(const res of peers)res.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`)};
  const payload=()=>({dataset,asOf,source:'Angel One',failures});
  const json=(res,code,value)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value))};
  const server=http.createServer(async(req,res)=>{
    try {
      const host=req.headers.host||'';
      if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))return json(res,403,{error:'Only local connections are allowed.'});
      if(req.headers.origin&&req.headers.origin!==`http://${host}`)return json(res,403,{error:'Cross-origin requests are not allowed.'});
      const url=new URL(req.url,`http://${host}`);
      if(url.pathname.startsWith('/api/')) {
        if(req.method==='POST'&&(req.headers['x-ob-request']!=='1'||!req.headers['content-type']?.startsWith('application/json')))return json(res,403,{error:'A same-origin application request is required.'});
        let body={};
        if(req.method==='POST') {let raw='',size=0;for await(const chunk of req){size+=chunk.length;if(size>16384)return json(res,413,{error:'Request is too large.'});raw+=chunk;}try{body=JSON.parse(raw||'{}')}catch{return json(res,400,{error:'Invalid JSON.'})}if(!body||typeof body!=='object'||Array.isArray(body))return json(res,400,{error:'Expected an object.'});}
        const route=url.pathname.slice('/api/angel'.length);
        if(!url.pathname.startsWith('/api/angel/'))return json(res,404,{error:'Unknown endpoint.'});
        if(req.method==='GET'&&route==='/status')return json(res,200,status());
        if(req.method==='GET'&&route==='/instruments') {
          if(!client.status().connected)return json(res,401,{error:'Connect Angel One first.'});
          return json(res,200,{instruments:await client.instruments()});
        }
        if(req.method==='GET'&&route==='/data')return json(res,200,payload());
        if(req.method==='GET'&&route==='/events') {
          if(peers.size>=12)return json(res,429,{error:'Too many browser connections.'});
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Content-Type-Options':'nosniff'});peers.add(res);res.write(`event: status\ndata: ${JSON.stringify(status())}\n\n`);
          const timer=setInterval(()=>res.write(': keepalive\n\n'),20000);req.on('close',()=>{clearInterval(timer);peers.delete(res)});return;
        }
        if(req.method==='POST'&&route==='/login') {
          if(loading||loginBusy)return json(res,409,{error:'A connection request is already running.'});
          if(client.status().connected)return json(res,409,{error:'Disconnect the current session before signing in again.'});
          for(const key of ['apiKey','clientCode','password','totp'])if(typeof body[key]!=='string'||!body[key].trim()||body[key].length>256)return json(res,400,{error:`Enter a valid ${key}.`});
          if(!/^\d{6}$/.test(body.totp))return json(res,400,{error:'Enter the current six-digit TOTP.'});
          loginTimes=loginTimes.filter(t=>Date.now()-t<60000);if(loginTimes.length>=5)return json(res,429,{error:'Wait a minute before trying to sign in again.'});loginTimes.push(Date.now());
          const gen=++generation;loginBusy=true;
          try{await client.login(body);if(gen!==generation){client.disconnect();return json(res,409,{error:'Connection was cancelled.'})}loadError=false;message='Connected. Load symbols to start market data.';stream='disconnected';emit('status',status());return json(res,200,status());}finally{loginBusy=false;body={};}
        }
        if(req.method==='POST'&&route==='/disconnect') {generation++;loadError=false;client.disconnect();loading=false;progress='';stream='disconnected';message='Disconnected. The last real-data snapshot is retained until you select another source.';emit('status',status());return json(res,200,status());}
        if(req.method==='POST'&&route==='/load') {
          if(!client.status().connected)return json(res,401,{error:'Connect Angel One first.'});
          if(loading)return json(res,409,{error:'Historical data is already loading.'});
          if(!Array.isArray(body.symbols)||!body.symbols.length||body.symbols.length>500||body.symbols.some(s=>typeof s!=='string'||! /^[A-Z0-9&._-]{1,30}$/i.test(s)))return json(res,400,{error:'Enter 1–250 NSE stock symbols.'});
          const symbols=[...new Set(body.symbols.map(s=>s.toUpperCase()))],gen=++generation;
          loadError=false;client.stopStream();stream='disconnected';loading=true;progress='Resolving NSE instruments…';message='Loading historical candles. Keep this server running.';emit('status',status());json(res,202,{loading:true});
          (async()=>{try{
            const result=await client.getDataset(symbols,{onProgress:p=>{if(gen===generation){progress=typeof p==='string'?p:`${p.completed} / ${p.total} stocks processed${p.symbol ? ` ? loading ${p.symbol}` : ''}`;emit('status',status())}}});
            if(gen!==generation)return;
            if(!result.dataset.length)throw new Error('No candles returned.');
            dataset=result.dataset;asOf=result.asOf;failures=result.failures??result.warnings??[];loading=false;progress='';message=`Loaded ${dataset.length} stocks. Charts use completed historical bars; live quotes update prices and liquidity.`;emit('dataset',payload());emit('status',status());
            await client.startStream(result.instruments,tick=>{if(gen!==generation)return;lastTickAt=tick.time;const stock=dataset.find(s=>s.symbol===tick.symbol);if(stock)stock.liveQuote=tick;emit('quote',tick);},state=>{if(gen!==generation)return;stream=typeof state==='string'?state:state.state??state.status??'error';if(state.message)message=state.message;emit('status',status())});
          }catch(error){if(gen!==generation)return;loading=false;progress='';loadError=true;message=error instanceof AngelError?error.message:'Market data could not be loaded. Check your session, symbols, and network, then retry.';emit('status',{...status(),error:true});}})();return;
        }
        return json(res,404,{error:'Unknown endpoint.'});
      }
      if(req.method!=='GET')return json(res,405,{error:'Method not allowed.'});
      const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
      if(!['index.html','src/app.js','src/engine.js','src/styles.css','src/angel-ui.js'].includes(name)){res.writeHead(404);return res.end('Not found');}
      const data=await readFile(path.join(root,name));res.writeHead(200,{'Content-Type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(data);
    }catch(error){const code=Number.isInteger(error.status)?error.status:502;json(res,code,{error:code===401?'Angel One session expired or login was rejected. Sign in with a fresh TOTP.':code===429?'Angel One rate limit reached. Wait and retry.':code===504?'Angel One timed out. Please retry.':'Angel One request failed. Check your credentials and network, then retry.'});}
  });
  server.once('listening',async()=>{
    if(!startupLogin)return;
    const gen=++generation;loginBusy=true;
    try {
      const credentials=startupLogin();
      if(!credentials)return;
      message='Connecting Angel One using local environment settings.';emit('status',status());
      await client.login(credentials);
      if(gen!==generation){client.disconnect();return;}
      message='Connected automatically. Load symbols to start market data.';stream='disconnected';
      emit('status',status());
    } catch {
      if(gen!==generation)return;
      message='Automatic Angel One login failed. Check your .env settings and system clock, or use the login form.';
      emit('status',{...status(),error:true});
    } finally {loginBusy=false;}
  });
  server.on('close',()=>{generation++;client.disconnect();for(const res of peers)res.end();peers.clear()});
  return server;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {loadEnvFile(fileURLToPath(new URL('.env',import.meta.url)));}
  catch(error) {if(error.code!=='ENOENT'){console.error('Could not read local .env configuration.');process.exit(1);}}
  const server=createApp({startupLogin:()=>credentialsFromEnv()});const port=Number(process.env.PORT||5173);
  server.listen(port,'127.0.0.1',()=>console.log(`OrderBlock workbench: http://127.0.0.1:${port}`));
  server.on('error',error=>{console.error(error.code==='EADDRINUSE'?`Port ${port} is in use. Stop the old server or set PORT.`:'Server failed to start.');process.exitCode=1});
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{server.close();server.closeAllConnections();});
}
