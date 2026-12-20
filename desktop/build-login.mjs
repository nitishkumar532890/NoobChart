import {createRequire} from 'node:module';
import * as fs from 'node:fs';
import {fileURLToPath} from 'node:url';
const {build} = createRequire(import.meta.url)('esbuild');
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const outdir='desktop/login-assets';
fs.mkdirSync(outdir+'/brand',{recursive:true});
for(const f of ['login.html','signup.html','auth/callback.html','design-tokens.css','home.css','shadcn.css','auth-layout.css','auth-ink.webp','brand/favicon.png','brand/favicon.svg','brand/noobchart-logo.png','brand/logo-mark.svg']){
  const dest=outdir+'/'+f.replace('auth/','auth-');
  if(f.endsWith('.html')) fs.writeFileSync(dest,fs.readFileSync('public/'+f,'utf8').replace(/.*src="\/auth-ui\.js.*\n/,''));
  else fs.copyFileSync('public/'+f,dest);
}
await build({entryPoints:['auth-page.js','auth-callback.js'],bundle:true,format:'esm',minify:true,outdir,
 nodePaths:(process.env.NODE_PATH||'').split(':').filter(Boolean),
 plugins:[{name:'worker2-login',setup(b){
   b.onLoad({filter:/google-popup\.mjs$/},({path})=>{
     const source=fs.readFileSync(path,'utf8');
     const from=source.indexOf('export async function completeDesktopHandoff');
     const to=source.indexOf('function loadGsiScript()',from);
     if(from<0 || to<0) throw Error('Check updated login flow');
     return {contents:source.slice(0,from)+`
       export async function completeDesktopHandoff(session) {
         const nonce=getDesktopHandoffNonce();
         if(!session?.access_token||!session?.refresh_token) return false;
         const res=await fetch('/auth-handoff',{method:'POST',headers:{'Content-Type':'application/json'},
           body:JSON.stringify({nonce,access_token:session.access_token,refresh_token:session.refresh_token})});
         clearDesktopHandoffNonce(); clearExternalBrowserSessionOnly();
         document.body.replaceChildren();
         const msg=document.createElement('h2');
         msg.style.cssText='font:500 18px system-ui;text-align:center;padding:15vh 1rem';
         msg.textContent=res.ok?'Return to NoobChart Worker 2 to finish signing in. You can close this tab.':'Link expired. Start sign-in again in NoobChart Worker 2.';
         document.body.append(msg);
         return true;
       }
     `+source.slice(to).replace("button.addEventListener('click', fallbackOAuth);","button.addEventListener('click', fallbackOAuth); return;")};
   });
   b.onLoad({filter:/supabase-sync\.js$/},({path})=>({contents:fs.readFileSync(path,'utf8').replace('persistSession: true','persistSession: false').replace('autoRefreshToken: true','autoRefreshToken: false')}));
 }}]});
