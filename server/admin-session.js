'use strict';

const crypto=require('crypto');
const fs=require('fs');
const path=require('path');
const zlib=require('zlib');
const {isIP}=require('node:net');
const {getSiteOrigin}=require('./site-origin');

const COOKIE_NAME='__Host-kk_admin_session';
const SESSION_TTL_SECONDS=8*60*60;
const FAILURE_WINDOW_MS=15*60*1000;
const FAILURE_LIMIT=5;
const BLOCK_MS=15*60*1000;
const MAX_AUTH_BODY_BYTES=4096;
const AUTHORIZED_REQUEST=Symbol.for('kk-phone-rental.admin.authorized-request.v1');
const authorizedRequests=new WeakSet();
const MAX_ATTEMPT_KEYS=5000;
const attempts=new Map();
let nextSweepAt=0;
const ADMIN_ROOT=path.resolve(process.cwd(),'admin');
let ADMIN_REAL_ROOT=ADMIN_ROOT;
try{ ADMIN_REAL_ROOT=fs.realpathSync(ADMIN_ROOT); }catch(_){ }
const TYPES={
  '.css':'text/css; charset=utf-8',
  '.js':'application/javascript; charset=utf-8',
  '.html':'text/html; charset=utf-8',
  '.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml',
  '.png':'image/png',
  '.jpg':'image/jpeg',
  '.jpeg':'image/jpeg',
  '.webp':'image/webp',
  '.ico':'image/x-icon',
  '.woff':'font/woff',
  '.woff2':'font/woff2'
};
let cachedAdminHtml='';
let cachedAdminOrigin='';
let cachedAdminHtmlEncoded=null;
const ASSET_MEMORY_CACHE=new Map();
const MAX_ASSET_MEMORY_ENTRIES=48;
const COMPRESSIBLE_EXTS=new Set(['.css','.js','.html','.json','.svg']);
let cachedSigningFingerprint='';
let cachedSigningKey=null;

function negotiatedEncoding(req){
  const accept=String(req&&req.headers&&req.headers['accept-encoding']||'').toLowerCase();
  if(!accept) return '';
  const weights=new Map();
  accept.split(',').forEach(part=>{
    const segs=part.trim().split(';').map(s=>s.trim()).filter(Boolean);
    if(!segs.length) return;
    const coding=segs[0];
    let q=1;
    for(let i=1;i<segs.length;i++){
      const m=segs[i].match(/^q\s*=\s*(\d(?:\.\d+)?)$/);
      if(m){ q=Number(m[1]); break; }
    }
    if(Number.isFinite(q)) weights.set(coding,q);
  });
  const allowed=coding=>weights.has(coding)&&weights.get(coding)>0;
  if(allowed('br')) return 'br';
  if(allowed('gzip')) return 'gzip';
  return '';
}

function compressPayload(buf){
  const raw=Buffer.isBuffer(buf)?buf:Buffer.from(String(buf||''),'utf8');
  let br=null;
  let gzip=null;
  if(raw.length>=1024){
    try{
      const c=zlib.brotliCompressSync(raw,{params:{[zlib.constants.BROTLI_PARAM_QUALITY]:4}});
      if(c && c.length<raw.length) br=c;
    }catch(_){ br=null; }
    try{
      const g=zlib.gzipSync(raw,{level:6});
      if(g && g.length<raw.length) gzip=g;
    }catch(_){ gzip=null; }
  }
  return {raw,br,gzip};
}

function withSiteOrigin(html,origin){
  // Only dnsHost-validated HTTPS origins reach these protected HTML pages.
  return html.replace('<head>','<head>\n  <meta name="kk-site-origin" content="'+origin+'">');
}

function readCachedAsset(file){
  let stat;
  try{ stat=fs.statSync(file); }catch(_){ return null; }
  if(!stat.isFile()) return null;
  const baseName=path.basename(file);
  const siteOrigin=(baseName==='operations-dashboard.html'||baseName==='ops-hub.html')?getSiteOrigin():'';
  const existing=ASSET_MEMORY_CACHE.get(file);
  if(existing && existing.siteOrigin===siteOrigin && existing.mtimeMs===stat.mtimeMs && existing.size===stat.size){
    return existing;
  }
  const raw=siteOrigin ? Buffer.from(withSiteOrigin(fs.readFileSync(file,'utf8'),siteOrigin)) : fs.readFileSync(file);
  const ext=path.extname(file).toLowerCase();
  const compressible=COMPRESSIBLE_EXTS.has(ext);
  const encoded=compressible?compressPayload(raw):{raw,br:null,gzip:null};
  const entry={
    siteOrigin,
    mtimeMs:stat.mtimeMs,
    size:stat.size,
    contentType:contentType(file),
    compressible,
    raw:encoded.raw,
    br:encoded.br,
    gzip:encoded.gzip
  };
  if(!existing && ASSET_MEMORY_CACHE.size>=MAX_ASSET_MEMORY_ENTRIES){
    ASSET_MEMORY_CACHE.delete(ASSET_MEMORY_CACHE.keys().next().value);
  }
  ASSET_MEMORY_CACHE.set(file,entry);
  return entry;
}

function sendEncodedBuffer(req,res,entry){
  const enc=entry.compressible?negotiatedEncoding(req):'';
  const payload=(enc==='br'&&entry.br)?entry.br:((enc==='gzip'&&entry.gzip)?entry.gzip:entry.raw);
  const usedEnc=(enc==='br'&&entry.br)?'br':((enc==='gzip'&&entry.gzip)?'gzip':'');
  res.statusCode=200;
  res.setHeader('Content-Type',entry.contentType);
  if(entry.compressible) res.setHeader('Vary','Accept-Encoding');
  if(usedEnc) res.setHeader('Content-Encoding',usedEnc);
  res.setHeader('Content-Length',String(payload.length));
  if(req.method==='HEAD') return res.end();
  return res.end(payload);
}

function signingKey(){
  const sessionSecret=String(process.env.KK_ADMIN_SESSION_SECRET||'').trim();
  const pin=String(process.env.KK_ADMIN_PIN||'').trim();
  const material=sessionSecret||pin;
  if(!material) return null;
  const kind=sessionSecret?'secret':'pin';
  const fingerprint=kind+':'+crypto.createHash('sha256').update(material).digest('hex');
  if(fingerprint===cachedSigningFingerprint&&cachedSigningKey) return cachedSigningKey;

  let key;
  if(sessionSecret){
    key=crypto.createHash('sha256').update('kk-admin-session-secret-v2\0').update(sessionSecret).digest();
  }else{
    // Backward-compatible rollout when a dedicated session secret is not yet
    // provisioned. A slow KDF materially raises the cost of offline guessing
    // compared with using a human-entered PIN directly as an HMAC key.
    key=crypto.scryptSync(pin,'kk-phone-rental-admin-session-v2',32,{
      N:16384,r:8,p:1,maxmem:64*1024*1024
    });
  }
  cachedSigningFingerprint=fingerprint;
  cachedSigningKey=key;
  return key;
}

function safeEqual(a,b){
  const aa=crypto.createHash('sha256').update(String(a||''),'utf8').digest();
  const bb=crypto.createHash('sha256').update(String(b||''),'utf8').digest();
  return crypto.timingSafeEqual(aa,bb);
}

function signExpiry(exp,nonce){
  const key=signingKey();
  if(!key||!nonce) return '';
  return crypto.createHmac('sha256',key).update(`kk-admin:v2:${exp}:${nonce}`).digest('hex');
}

function issueToken(nowMs=Date.now()){
  const exp=Math.floor(nowMs/1000)+SESSION_TTL_SECONDS;
  const nonce=crypto.randomBytes(16).toString('base64url');
  return `v2.${exp}.${nonce}.${signExpiry(exp,nonce)}`;
}

function verifyToken(token,nowMs=Date.now()){
  const parts=String(token||'').trim().split('.');
  if(parts.length!==4||parts[0]!=='v2') return false;
  const exp=Number(parts[1]);
  const nonce=String(parts[2]||'');
  if(!Number.isInteger(exp)||!/^[A-Za-z0-9_-]{22}$/.test(nonce)) return false;
  const now=Math.floor(nowMs/1000);
  if(exp<=now||exp>now+SESSION_TTL_SECONDS+60) return false;
  const expected=signExpiry(exp,nonce);
  return !!expected&&safeEqual(parts[3],expected);
}

function parseCookies(req){
  const header=String(req&&req.headers&&req.headers.cookie||'');
  const out={};
  header.split(';').forEach(part=>{
    const i=part.indexOf('=');
    if(i<0) return;
    const key=part.slice(0,i).trim();
    const value=part.slice(i+1).trim();
    if(key) out[key]=value;
  });
  return out;
}

function hasValidSession(req){
  return verifyToken(parseCookies(req)[COOKIE_NAME]);
}

function markAuthorizedRequest(req){
  if(!req || (typeof req!=='object' && typeof req!=='function')) return false;
  try{
    authorizedRequests.add(req);
    return true;
  }catch(_){
    try{
      Object.defineProperty(req,AUTHORIZED_REQUEST,{value:true,configurable:false,enumerable:false,writable:false});
      return true;
    }catch(__){
      try{ req[AUTHORIZED_REQUEST]=true; return true; }catch(___){ return false; }
    }
  }
}

function isAuthorizedRequest(req){
  if(!req || (typeof req!=='object' && typeof req!=='function')) return false;
  try{ if(authorizedRequests.has(req)) return true; }catch(_){ }
  return !!req[AUTHORIZED_REQUEST];
}

function legacyPin(req){
  return String(req&&req.headers&&req.headers['x-admin-pin']||'').trim();
}

function hasValidLegacyPin(req){
  // Legacy callers consume a synchronous boolean. Never return a truthy
  // Promise or bypass a shared lock via an unmetered raw-header comparison.
  if(pinStoreMode()!=='memory') return false;
  const expected=String(process.env.KK_ADMIN_PIN||'').trim();
  const provided=legacyPin(req);
  if(!expected||!provided) return false;
  const now=Date.now();
  if(!rateState(req,now,'legacy-api').allowed) return false;
  if(!safeEqual(provided,expected)){
    recordFailure(req,now,'legacy-api');
    return false;
  }
  clearFailures(req,'legacy-api');
  return true;
}

function normalizedIp(value){
  if(typeof value!=='string'||value.length>64||value.includes('%')) return '';
  const ip=value.trim();
  const family=isIP(ip);
  if(family===4) return ip;
  if(family!==6) return '';
  // Compress equivalent IPv6 spellings and collapse IPv4-mapped clients.
  const canonical=new URL('https://['+ip+']/').hostname.slice(1,-1);
  const mapped=/^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  return mapped ? mapped.slice(1).flatMap(s=>{
    const n=parseInt(s,16);
    return [n>>>8,n&255];
  }).join('.') : canonical;
}

function clientIp(req){
  const h=req?.headers||{};
  // The edge must overwrite its trusted headers. Never key by a caller's
  // leftmost X-Forwarded-For value when a verified peer is present.
  const edge=h['x-vercel-forwarded-for'];
  const xff=h['x-forwarded-for'];
  return normalizedIp(typeof edge==='string' ? edge.split(',',1)[0] : '') ||
    normalizedIp(h['x-real-ip']) || normalizedIp(req?.socket?.remoteAddress) ||
    normalizedIp(typeof xff==='string' ? xff.slice(xff.lastIndexOf(',')+1) : '') || 'unknown';
}

function clientKey(req,scope='login'){
  return scope+':'+clientIp(req);
}

function cleanEntry(entry,now){
  if(!entry) return null;
  if(entry.blockedUntil&&entry.blockedUntil<=now) return null;
  if(!entry.blockedUntil&&now-entry.firstFailureAt>=FAILURE_WINDOW_MS) return null;
  return entry;
}

function rateState(req,now=Date.now(),scope='login'){
  const key=clientKey(req,scope);
  const entry=cleanEntry(attempts.get(key),now);
  if(!entry){
    attempts.delete(key);
    if(attempts.size>=MAX_ATTEMPT_KEYS && now>=nextSweepAt){
      for(const [k,v] of attempts) if(!cleanEntry(v,now)) attempts.delete(k);
      nextSweepAt=now+1000;
    }
    // Key churn must not displace an existing lockout or grant unlimited
    // guesses to an untracked client when memory is full.
    if(attempts.size>=MAX_ATTEMPT_KEYS) return {allowed:false,key,retryAfter:1};
    return {allowed:true,key,retryAfter:0};
  }
  if(entry.blockedUntil>now){
    return {allowed:false,key,retryAfter:Math.max(1,Math.ceil((entry.blockedUntil-now)/1000))};
  }
  return {allowed:true,key,retryAfter:0};
}

function recordFailure(req,now=Date.now(),scope='login'){
  const state=rateState(req,now,scope);
  if(!state.allowed) return state;
  const entry=attempts.get(state.key)||{count:0,firstFailureAt:now,blockedUntil:0};
  entry.count+=1;
  if(entry.count>=FAILURE_LIMIT) entry.blockedUntil=now+BLOCK_MS;
  attempts.set(state.key,entry);
  return rateState(req,now,scope);
}

function clearFailures(req,scope='login'){ attempts.delete(clientKey(req,scope)); }

function pinStoreMode(){
  const mode=String(process.env.KK_ADMIN_PIN_RATE_STORE||'').trim().toLowerCase();
  if(mode) return mode;
  // A half-configured durable store must not silently revert to per-instance limits.
  return process.env.KK_ADMIN_PIN_RATE_URL||process.env.KK_ADMIN_PIN_RATE_TOKEN ? 'invalid' : 'memory';
}

// Atomic server-side decision. A correct attempt cannot clear a live lock.
// The fixed window begins on the first failure, the lock starts on failure five.
// The return value is 0 for an unblocked attempt or the remaining whole seconds.
const PIN_ATTEMPT_LUA=[
  "local count = tonumber(redis.call('GET', KEYS[1]) or '0')",
  "if not count or count < 0 then return -1 end",
  "if count >= tonumber(ARGV[2]) then",
  "  local ttl = redis.call('PTTL', KEYS[1])",
  "  if ttl < 0 then return -1 end",
  "  return math.max(1, math.ceil(ttl / 1000))",
  "end",
  "if ARGV[1] == '1' then redis.call('DEL', KEYS[1]); return 0 end",
  "count = redis.call('INCR', KEYS[1])",
  "if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[3]) end",
  "if count >= tonumber(ARGV[2]) then",
  "  redis.call('PEXPIRE', KEYS[1], ARGV[4])",
  "  return math.ceil(tonumber(ARGV[4]) / 1000)",
  "end",
  "return 0"
].join('\n');

// One request per attempt, no read-then-write window and no local fallback
// on a configured store error. A Supabase adapter must implement this same
// transaction under a per-key lock with a service-only scalar RPC.
async function persistentPinAttempt(mode,key,matched){
  const url=String(process.env.KK_ADMIN_PIN_RATE_URL||'').trim().replace(/\/+$/,'');
  const token=String(process.env.KK_ADMIN_PIN_RATE_TOKEN||'').trim();
  const kv=mode==='kv';
  const trusted=kv ? /^https:\/\/[a-z0-9-]+\.(?:upstash\.io|kv\.vercel-storage\.com)$/ :
    /^https:\/\/[a-z0-9-]+\.supabase\.co$/;
  if((!kv&&mode!=='supabase')||!trusted.test(url)||!token) throw new Error('PIN_STORE_CONFIG');
  const digest=crypto.createHmac('sha256',token).update('kk:admin:pin:v1\0').update(key).digest('hex');
  const bucket='kk:admin:pin:v1:'+digest;
  const headers={'Content-Type':'application/json',Accept:'application/json'};
  if(!kv) headers.apikey=token;
  if(kv||!token.startsWith('sb_secret_')) headers.Authorization='Bearer '+token;
  const body=kv
    ? ['EVAL',PIN_ATTEMPT_LUA,'1',bucket,matched?'1':'0',String(FAILURE_LIMIT),String(FAILURE_WINDOW_MS),String(BLOCK_MS)]
    : {p_key:bucket,p_matched:matched,p_limit:FAILURE_LIMIT,p_window_ms:FAILURE_WINDOW_MS,p_block_ms:BLOCK_MS};
  const target=kv ? url : url+'/rest/v1/rpc/kk_admin_pin_attempt_v1';
  const response=await fetch(target,{
    method:'POST',headers,body:JSON.stringify(body),redirect:'error',cache:'no-store',
    signal:AbortSignal.timeout(2500)
  });
  if(!response.ok||response.status!==200||response.redirected) throw new Error('PIN_STORE_HTTP');
  const payload=await response.json();
  const retryAfter=kv ? payload?.result : payload;
  if(payload?.error!=null||!Number.isSafeInteger(retryAfter)||retryAfter<0||retryAfter>BLOCK_MS/1000){
    throw new Error('PIN_STORE_RESPONSE');
  }
  return {allowed:retryAfter===0,retryAfter};
}

function memoryPinAttempt(req,matched){
  const now=Date.now();
  if(!matched) return recordFailure(req,now);
  const state=rateState(req,now);
  if(state.allowed) clearFailures(req);
  return state;
}

function sessionCookie(token){
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}`;
}

function clearSessionCookie(){
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

function noStore(res){
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma','no-cache');
  res.setHeader('X-Content-Type-Options','nosniff');
}

function hardenAdminResponse(res){
  noStore(res);
  res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()');
}

function json(res,status,body){
  noStore(res);
  res.statusCode=status;
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function sameOrigin(req){
  const origin=String(req&&req.headers&&req.headers.origin||'').trim();
  if(!origin) return true;
  const host=String(req&&req.headers&&(req.headers['x-forwarded-host']||req.headers.host)||'').split(',')[0].trim();
  const forwardedProto=String(req&&req.headers&&req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase();
  if(!host) return false;
  try{
    const parsed=new URL(origin);
    if(parsed.host!==host) return false;
    if(forwardedProto&&parsed.protocol!==`${forwardedProto}:`) return false;
    return true;
  }catch(_){ return false; }
}

function bodySize(value){
  try{ return Buffer.byteLength(typeof value==='string'?value:JSON.stringify(value),'utf8'); }
  catch(_){ return MAX_AUTH_BODY_BYTES+1; }
}

async function bodyOf(req){
  if(req.body&&typeof req.body==='object'){
    if(bodySize(req.body)>MAX_AUTH_BODY_BYTES) throw new Error('request_too_large');
    return req.body;
  }
  if(typeof req.body==='string'&&req.body.trim()){
    if(bodySize(req.body)>MAX_AUTH_BODY_BYTES) throw new Error('request_too_large');
    try{ return JSON.parse(req.body); }catch(_){ return {}; }
  }
  let raw='';
  for await(const chunk of req){
    raw+=chunk;
    if(Buffer.byteLength(raw,'utf8')>MAX_AUTH_BODY_BYTES) throw new Error('request_too_large');
  }
  if(!raw) return {};
  try{ return JSON.parse(raw); }catch(_){ return {}; }
}

function ownQueryValue(req,key){
  try{
    const desc=req&&Object.getOwnPropertyDescriptor(req,'query');
    const query=desc&&Object.prototype.hasOwnProperty.call(desc,'value') ? desc.value : null;
    if(!query||typeof query!=='object'||!Object.prototype.hasOwnProperty.call(query,key)) return '';
    const value=query[key];
    return Array.isArray(value)?String(value[0]||''):String(value||'');
  }catch(_){ return ''; }
}

function requestUrl(req){
  try{ return new URL(String(req&&req.url||'/'),'http://localhost'); }
  catch(_){ return new URL('/','http://localhost'); }
}

function gateMode(req){
  const u=requestUrl(req);
  const param=String(u.searchParams.get('__kk_gate')||'').trim().toLowerCase();
  if(param) return param;
  const own=String(ownQueryValue(req,'__kk_gate')||'').trim().toLowerCase();
  if(own) return own;
  const path=String(u.pathname||'').replace(/\/+$/,'');
  if(path==='/api/kk-admin-auth') return 'auth';
  if(path==='/api/kk-admin-make-verify') return 'make-verify';
  if(path==='/api/kk-admin-make-health') return 'make-health';
  if(path==='/admin/app') return 'app';
  if(path.startsWith('/admin/') && path!=='/admin') return 'asset';
  return '';
}

function queryPath(req){
  const u=requestUrl(req);
  const fromUrl=String(u.searchParams.get('path')||'');
  if(fromUrl) return fromUrl;
  const own=ownQueryValue(req,'path');
  if(own) return own;
  const path=String(u.pathname||'');
  if(path.startsWith('/admin/') && path!=='/admin/app' && path!=='/admin/app/'){
    return path.slice('/admin/'.length);
  }
  return '';
}

function cleanRelative(input){
  let decoded=String(input||'');
  try{ decoded=decodeURIComponent(decoded); }catch(_){ return ''; }
  decoded=decoded.replace(/^\/+/, '');
  if(!decoded||decoded.includes('\0')||decoded.includes('\\')) return '';
  const normalized=path.posix.normalize(decoded);
  if(normalized==='.'||normalized==='..'||normalized.startsWith('../')||path.posix.isAbsolute(normalized)) return '';
  return normalized;
}

function resolveAdminFile(rel){
  const file=path.resolve(ADMIN_ROOT,rel);
  if(file===ADMIN_ROOT||!file.startsWith(ADMIN_ROOT+path.sep)) return '';
  let real;
  try{ real=fs.realpathSync(file); }
  catch(_){ return ''; }
  if(real===ADMIN_REAL_ROOT||!real.startsWith(ADMIN_REAL_ROOT+path.sep)) return '';
  let stat;
  try{ stat=fs.statSync(real); }
  catch(_){ return ''; }
  return stat.isFile()?real:'';
}

function contentType(file){ return TYPES[path.extname(file).toLowerCase()]||'application/octet-stream'; }

function redirect(res,to){
  hardenAdminResponse(res);
  res.statusCode=307;
  res.setHeader('Location',to);
  return res.end();
}

function loadAdminHtml(){
  const siteOrigin=getSiteOrigin();
  if(cachedAdminHtml && cachedAdminOrigin===siteOrigin) return cachedAdminHtml;
  const file=path.join(ADMIN_ROOT,'index.html');
  const source=fs.readFileSync(file,'utf8');
  const scriptMarker='<script src="/admin/snapshot-health.js?v=resilience-1"></script>';
  const loginMarker='<section id="loginPanel" class="card login-card">';
  if(!source.includes(scriptMarker)) throw new Error('Admin bootstrap marker not found');
  if(!source.includes(loginMarker)) throw new Error('Admin login compatibility marker not found');
  cachedAdminOrigin=siteOrigin;
  cachedAdminHtml=withSiteOrigin(source,siteOrigin)
    .replace(loginMarker,'<section id="loginPanel" class="card login-card hidden" aria-hidden="true">')
    .replace(scriptMarker,'<script src="/admin/session-bridge.js?v=auth-gate-4"></script>\n  '+scriptMarker);
  const encoded=compressPayload(cachedAdminHtml);
  cachedAdminHtmlEncoded={contentType:'text/html; charset=utf-8',compressible:true,raw:encoded.raw,br:encoded.br,gzip:encoded.gzip};
  return cachedAdminHtml;
}

async function handleAuth(req,res){
  hardenAdminResponse(res);
  if(req.method==='GET') return json(res,200,{ok:true,authenticated:hasValidSession(req)});
  if(req.method!=='POST'){
    res.setHeader('Allow','GET, POST');
    return json(res,405,{ok:false,error:'Method not allowed'});
  }
  if(!sameOrigin(req)) return json(res,403,{ok:false,error:'Request rejected'});

  let payload;
  try{ payload=await bodyOf(req); }
  catch(_){ return json(res,413,{ok:false,error:'Request rejected'}); }

  if(String(payload?.action||'').toLowerCase()==='logout'){
    res.setHeader('Set-Cookie',clearSessionCookie());
    return json(res,200,{ok:true,authenticated:false});
  }

  const expected=String(process.env.KK_ADMIN_PIN||'').trim();
  if(!expected) return json(res,503,{ok:false,error:'Admin access is unavailable'});
  const provided=String(payload?.pin||'').trim();
  const matched=safeEqual(provided,expected);
  const mode=pinStoreMode();
  let rate;
  try{
    rate=mode==='memory' ? memoryPinAttempt(req,matched) :
      await persistentPinAttempt(mode,clientKey(req),matched);
  }catch(_){
    return json(res,503,{ok:false,error:'Admin access is unavailable'});
  }
  if(!rate.allowed){
    res.setHeader('Retry-After',String(rate.retryAfter));
    return json(res,429,{ok:false,error:'ลองใหม่ภายหลัง'});
  }
  if(!matched) return json(res,401,{ok:false,error:'PIN ไม่ถูกต้อง'});
  res.setHeader('Set-Cookie',sessionCookie(issueToken()));
  return json(res,200,{ok:true,authenticated:true});
}

function handleApp(req,res){
  hardenAdminResponse(res);
  if(req.method!=='GET'&&req.method!=='HEAD'){
    res.statusCode=405;
    res.setHeader('Allow','GET, HEAD');
    return res.end('Method not allowed');
  }
  if(!hasValidSession(req)) return redirect(res,'/admin');

  let html;
  try{ html=loadAdminHtml(); }
  catch(_){ res.statusCode=500; return res.end('Admin workspace unavailable'); }
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  if(cachedAdminHtmlEncoded) return sendEncodedBuffer(req,res,cachedAdminHtmlEncoded);
  res.statusCode=200;
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.method==='HEAD') return res.end();
  return res.end(html);
}

function handleAsset(req,res){
  hardenAdminResponse(res);
  if(req.method!=='GET'&&req.method!=='HEAD'){
    res.statusCode=405;
    res.setHeader('Allow','GET, HEAD');
    return res.end('Method not allowed');
  }
  if(!hasValidSession(req)) return redirect(res,'/admin');

  const rel=cleanRelative(queryPath(req));
  if(!rel){ res.statusCode=404; return res.end('Not found'); }
  if(rel==='index.html') return redirect(res,'/admin/app');
  const file=resolveAdminFile(rel);
  if(!file){ res.statusCode=404; return res.end('Not found'); }
  const entry=readCachedAsset(file);
  if(!entry){ res.statusCode=404; return res.end('Not found'); }
  return sendEncodedBuffer(req,res,entry);
}

async function handleGate(req,res,mode){
  const m=String(mode||gateMode(req)||'').toLowerCase();
  if(m==='auth') return handleAuth(req,res);
  if(m==='app') return handleApp(req,res);
  if(m==='asset') return handleAsset(req,res);
  hardenAdminResponse(res);
  res.statusCode=404;
  return res.end('Not found');
}

function authorizeApi(req,res){
  noStore(res);
  if(req.method==='OPTIONS') return true;
  const expected=String(process.env.KK_ADMIN_PIN||'').trim();
  if(!expected){ json(res,503,{ok:false,error:'Admin access is unavailable'}); return false; }

  if(hasValidSession(req)){
    markAuthorizedRequest(req);
    // Preserve trusted legacy downstream compatibility when the runtime permits
    // request-header replacement, but never depend on that mutation for signed sessions.
    try{ req.headers=Object.assign({},req.headers||{}, {'x-admin-pin':expected}); }catch(_){ }
    return true;
  }
  const provided=legacyPin(req);
  if(!provided||pinStoreMode()!=='memory'){
    json(res,401,{ok:false,error:'Unauthorized'});
    return false;
  }

  if(hasValidLegacyPin(req)){
    markAuthorizedRequest(req);
    return true;
  }
  const next=rateState(req,Date.now(),'legacy-api');
  if(!next.allowed) res.setHeader('Retry-After',String(next.retryAfter));
  json(res,next.allowed?401:429,{ok:false,error:'Unauthorized'});
  return false;
}

module.exports={
  COOKIE_NAME,
  SESSION_TTL_SECONDS,
  gateMode,
  handleGate,
  authorizeApi,
  sameOrigin,
  hasValidSession,
  hasValidLegacyPin,
  markAuthorizedRequest,
  isAuthorizedRequest,
  noStore,
  _test:{
    attempts,
    MAX_ATTEMPT_KEYS,
    clientIp,
    clientKey,
    signingKey,
    signExpiry,
    safeEqual,
    issueToken,
    verifyToken,
    parseCookies,
    rateState,
    recordFailure,
    clearFailures,
    sessionCookie,
    clearSessionCookie,
    sameOrigin,
    bodyOf,
    bodySize,
    cleanRelative,
    resolveAdminFile,
    contentType,
    queryPath,
    loadAdminHtml,
    ADMIN_ROOT,
    ADMIN_REAL_ROOT
  }
};
