import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nc-worker2-test-'));
let engine, url, handoffPort;
before(async () => {
  const socket = net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(done=>socket.close(done));
  const hSocket = net.createServer().listen(0,'127.0.0.1');
  await once(hSocket,'listening');
  handoffPort=hSocket.address().port;
  await new Promise(done=>hSocket.close(done));
  url='http://127.0.0.1:'+port;
  engine=spawn(process.execPath,[fileURLToPath(new URL('../mac-engine.mjs',import.meta.url))],
    { env:{...process.env, NC_W2_KEY:'fixture-key',NC_MAC_ENGINE_PORT:String(port),NC_HANDOFF_PORT:String(handoffPort),NC_MAC_CACHE_DIR:path.join(root,'cache')},
      stdio:['ignore','pipe','inherit'] });
  await once(engine.stdout,'data');
});
after(async () => {
  if(engine?.exitCode===null) {engine.kill();await once(engine,'exit');}
  await fs.rm(root,{recursive:true,force:true});
});
test('Worker 2 browser handoff accepts noobchart.com origin, is single use, and closes ephemeral port after take',async()=>{
  const nonce='a'.repeat(32), tokens={nonce,access_token:'test-access',refresh_token:'test-refresh'};
  const native={'x-w2-key':'fixture-key','content-type':'application/json'};
  const post=(targetUrl,route,headers=native,body={nonce})=>fetch(targetUrl+'/auth-'+route,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post(url,'start',{})).status,403);
  assert.equal((await post(url,'start')).status,204);
  const hUrl='http://127.0.0.1:'+handoffPort;
  await new Promise(r=>setTimeout(r,40));
  const preflight=await fetch(hUrl+'/auth-handoff',{method:'OPTIONS',headers:{origin:'https://www.noobchart.com','access-control-request-method':'POST','access-control-request-private-network':'true'}});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('access-control-allow-origin'),'https://www.noobchart.com');
  assert.equal(preflight.headers.get('access-control-allow-private-network'),'true');
  assert.equal((await post(hUrl,'handoff',{origin:'https://evil.example','content-type':'application/json'},tokens)).status,403);
  assert.equal((await post(hUrl,'handoff',{origin:'https://www.noobchart.com','content-type':'application/json'},{...tokens,nonce:'b'.repeat(32)})).status,410);
  const okRes=await post(hUrl,'handoff',{origin:'https://www.noobchart.com','content-type':'application/json'},tokens);
  assert.equal(okRes.status,200);
  assert.equal((await post(url,'take',{origin:'https://www.noobchart.com'})).status,403);
  assert.deepEqual(await (await post(url,'take')).json(),tokens);
  assert.equal((await post(url,'take')).status,410);
  assert.equal((await fetch(url+'/login')).status,410);
  await new Promise(r=>setTimeout(r,40));
  await assert.rejects(()=>fetch(hUrl+'/auth-handoff',{method:'OPTIONS'}));
});

test('browser login is isolated from cloud workspace reloads and uses the code flow',async()=>{
  const path=new URL('../login-assets/',import.meta.url);
  for(const file of ['auth-page.js','auth-callback.js']){
    const source=await fs.readFile(new URL(file,path),'utf8');
    assert.doesNotMatch(source,/__ncCloudStorage|location\.reload\(/);
    assert.match(source,/flowType:"pkce"/);
  }
});
test('removed broker endpoints are unavailable and the FXCM relay requires the native app',async()=>{
  assert.equal((await fetch(url+'/mt5/status')).status,404);
  assert.equal((await fetch(url+'/fxcm?op=symbols')).status,403);
});
