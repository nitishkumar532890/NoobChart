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
await build({entryPoints:{'auth-page':'auth-page.js','auth-callback':'desktop/login-callback.js'},bundle:true,format:'esm',supported:{'template-literal':false},minify:true,outdir,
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
         history.replaceState(null,'','/auth/callback');
         document.body.replaceChildren();
         const msg=document.createElement('h2');
         msg.style.cssText='font:500 18px system-ui;text-align:center;padding:15vh 1rem';
         msg.textContent=res.ok?'Return to NoobChart Worker 2 to finish signing in. You can close this tab.':'Link expired. Start sign-in again in NoobChart Worker 2.';
         document.body.append(msg);
         return true;
       }
     `+source.slice(to).replace("button.addEventListener('click', fallbackOAuth);","button.addEventListener('click', fallbackOAuth); return;")};
   });
   b.onLoad({filter:/supabase-sync\.js$/},({path})=>{
     // Keep only the PKCE verifier across navigation. Do not persist the session in the browser.
     // The web workspace subscribes to SIGNED_IN and reloads on account change.
     // That reload aborts the browser POST. Bundle the auth client only.
     const source=fs.readFileSync(path,'utf8');
     const start=source.indexOf('export const SUPABASE_URL');
     const end=source.indexOf('if (typeof globalThis',start);
     if(start<0||end<0)throw Error('Check auth client boundaries');
     const contents=("import {createClient} from '@supabase/supabase-js';"+source.slice(start,end))
       .replace('persistSession: true',`flowType:'pkce',
         persistSession:true,
         storage:(()=>{
           const memory=new Map();
           const verifier=k=>k.endsWith('-code-verifier');
           return {
             getItem:k=>verifier(k)?sessionStorage.getItem(k):memory.get(k)??null,
             setItem:(k,v)=>{if(verifier(k))sessionStorage.setItem(k,v);else memory.set(k,v)},
             removeItem:k=>{if(verifier(k))sessionStorage.removeItem(k);else memory.delete(k)}
           };
         })()`)
       .replace('detectSessionInUrl: true','detectSessionInUrl: false')
       .replace('autoRefreshToken: true','autoRefreshToken: false');
     if(!contents.includes("flowType:'pkce'"))throw Error('Check desktop PKCE configuration');
     return {contents};
   });
 }}]});
