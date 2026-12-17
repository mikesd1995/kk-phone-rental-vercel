// KK Phone Rental — Admin signed-session bridge
(function(){
  'use strict';

  const SENTINEL='__SESSION__';
  const AUTH_URL='/api/kk-admin-auth';
  const nativeFetch=window.fetch.bind(window);
  let sessionCheck=null;
  let redirecting=false;

  // This script is injected only into an already-authenticated /admin/app
  // response. Expose that fact in-memory so Admin bootstrap never depends on
  // sessionStorage being available (Safari/iOS privacy modes can reject access).
  window.KK_ADMIN_SIGNED_SESSION=true;

  function revealAuthenticatedShell(){
    const login=document.getElementById('loginPanel');
    const app=document.getElementById('appPanel');
    if(login){
      login.classList.add('hidden');
      login.setAttribute('aria-hidden','true');
    }
    if(app) app.classList.remove('hidden');
  }

  function showBootstrapFailure(){
    const box=document.getElementById('snapshotStatus');
    if(!box) return;
    box.hidden=false;
    box.className='card snapshot-status snapshot-bad';
    box.textContent='Admin UI โหลดไม่ครบ แต่ session ยังเข้าได้ กรุณากด Refresh หน้านี้อีกครั้ง';
  }

  // Never keep the real Admin PIN in browser storage. The legacy Admin UI only
  // needs a non-empty marker so it can run its existing post-load initialization.
  try{ sessionStorage.setItem('kk_admin_pin',SENTINEL); }catch(_){ }
  revealAuthenticatedShell();

  let bootFinished=false;
  window.addEventListener('DOMContentLoaded',function(){ setTimeout(function(){ bootFinished=true; }, 2500); });
  window.addEventListener('error',function(){ if(!bootFinished) showBootstrapFailure(); });
  window.addEventListener('unhandledrejection',function(){ if(!bootFinished) showBootstrapFailure(); });

  function clearBrowserMarker(){
    try{ sessionStorage.removeItem('kk_admin_pin'); }catch(_){ }
  }

  function redirectToGate(){
    if(redirecting) return;
    redirecting=true;
    clearBrowserMarker();
    location.replace('/admin');
  }

  function protectedApiUrl(input){
    try{
      const raw=typeof input==='string' ? input : (input && input.url)||'';
      const url=new URL(raw,location.origin);
      if(url.origin!==location.origin) return null;
      if(url.pathname==='/api/kk-admin' || url.pathname==='/api/kk-admin-guard' || url.pathname==='/api/kk-rental-dashboard' || (url.pathname==='/api/kk-telegram-growth' && url.searchParams.get('mode')==='admin')) return url;
    }catch(_){ }
    return null;
  }

  async function sessionStillValid(){
    if(sessionCheck) return sessionCheck;
    sessionCheck=(async()=>{
      try{
        const res=await nativeFetch(AUTH_URL,{
          method:'GET',
          credentials:'same-origin',
          cache:'no-store'
        });
        const data=await res.json().catch(()=>({}));
        return !!(res.ok && data.authenticated===true);
      }catch(_){
        // Authentication state is uncertain. Fail closed rather than leaving a
        // potentially expired Admin workspace active.
        return false;
      }finally{
        sessionCheck=null;
      }
    })();
    return sessionCheck;
  }

  async function logout(){
    clearBrowserMarker();
    try{
      await nativeFetch(AUTH_URL,{
        method:'POST',
        credentials:'same-origin',
        cache:'no-store',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'logout'})
      });
    }catch(_){ }
    redirectToGate();
  }

  // Handle the existing legacy logout button before admin.js receives the click.
  document.addEventListener('click',function(ev){
    const target=ev.target && ev.target.closest ? ev.target.closest('#logoutBtn') : null;
    if(!target) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    logout();
  },true);

  // Signed-session Admin requests must always carry same-origin credentials.
  // A protected API can legitimately return 401/403 for a downstream reason;
  // only redirect to the PIN gate after the auth endpoint confirms that the
  // signed session itself is no longer valid. This prevents /admin <-> /admin/app
  // refresh loops while preserving fail-closed session expiry behavior.
  window.fetch=async function(input,init){
    const protectedUrl=protectedApiUrl(input);
    const requestInit=protectedUrl
      ? Object.assign({},init||{}, {credentials:'same-origin'})
      : init;
    const response=await nativeFetch(input,requestInit);

    if(protectedUrl && (response.status===401 || response.status===403)){
      const valid=await sessionStillValid();
      if(!valid) redirectToGate();
    }
    return response;
  };
})();