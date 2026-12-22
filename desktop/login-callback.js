// Local browser only. Exchange the one-time code once in the same browser tab.
import { supabase } from '../chart/supabase-sync.js';
import { completeDesktopHandoff, getDesktopHandoffNonce } from '../google-popup.mjs';

async function finish(){
  const params=new URLSearchParams(location.search);
  const code=params.get('code'), nonce=getDesktopHandoffNonce();
  if(!nonce||params.get('error')||!code)throw Error('cancelled');
  const {data,error}=await supabase.auth.exchangeCodeForSession(code);
  if(error||!data?.session||!await completeDesktopHandoff(data.session))throw Error('incomplete');
}
finish().catch(()=>{
  history.replaceState(null,'','/auth/callback');
  document.querySelector('[data-cb-spin]').hidden=true;
  document.querySelector('[data-cb-err]').hidden=false;
  document.querySelector('[data-cb-msg]').textContent='Google sign-in did not finish. Retry in this browser tab or start a new sign-in in NoobChart.';
  document.querySelector('[data-cb-fallback]').href='/login?desktop_handoff='+encodeURIComponent(getDesktopHandoffNonce())+'&next=/chart';
});
