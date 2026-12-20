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
let engine,url;
before(async () => {
  const socket = net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(done=>socket.close(done));
  url='http://127.0.0.1:'+port;
  engine=spawn(process.execPath,[fileURLToPath(new URL('../mac-engine.mjs',import.meta.url))],
    { env:{...process.env, NC_W2_KEY:'fixture-key',NC_MAC_ENGINE_PORT:String(port),NC_MAC_CACHE_DIR:path.join(root,'cache')},
      stdio:['ignore','pipe','inherit'] });
  await once(engine.stdout,'data');
});
after(async () => {
  if(engine?.exitCode===null) {engine.kill();await once(engine,'exit');}
  await fs.rm(root,{recursive:true,force:true});
});
test('Worker 2 browser handoff is single use and requires the correct native key and origin',async()=>{
  const nonce='a'.repeat(32), tokens={nonce,access_token:'test-access',refresh_token:'test-refresh'};
  const native={'x-w2-key':'fixture-key'};
  const post=(route,headers= native,body={nonce})=>fetch(url+'/auth-'+route,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post('start',{})).status,403);
  assert.equal((await post('start')).status,204);
  assert.equal((await fetch(url+'/login')).status,200);
  const js=await (await fetch(url+'/auth-page.js')).text();
  assert.doesNotMatch(js,/45110|noobchart:\/\/auth/);
  assert.match(js,/auth-handoff/);
  assert.equal((await post('handoff',{origin:'https://www.noobchart.com'},tokens)).status,403);
  assert.equal((await post('handoff',{origin:url},{...tokens,nonce:'b'.repeat(32)})).status,410);
  assert.equal((await post('handoff',{origin:url},tokens)).status,204);
  assert.equal((await post('take',{origin:url})).status,403);
  assert.deepEqual(await (await post('take')).json(),tokens);
  assert.equal((await post('take')).status,410);
  assert.equal((await fetch(url+'/login')).status,410);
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
