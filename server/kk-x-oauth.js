'use strict';

function text(v){return String(v==null?'':v).trim();}
function clientConfig(env=process.env){
  const clientId=text(env.KK_X_CLIENT_ID), clientSecret=text(env.KK_X_CLIENT_SECRET);
  if(!clientId||!clientSecret) return null;
  return {clientId,clientSecret};
}
function config(env=process.env){
  const c=clientConfig(env);
  if(!c) return null;
  const accessToken=text(env.KK_X_USER_ACCESS_TOKEN), refreshToken=text(env.KK_X_REFRESH_TOKEN);
  if(!accessToken||!refreshToken) return null;
  return {clientId:c.clientId,clientSecret:c.clientSecret,accessToken,refreshToken};
}
async function refreshAccessToken({env=process.env,fetchImpl=fetch,refreshToken:overrideRefreshToken}={}){
  const client=clientConfig(env);
  const refreshToken=text(overrideRefreshToken||env.KK_X_REFRESH_TOKEN);
  if(!client||!refreshToken) throw Object.assign(new Error('X OAuth configuration incomplete'),{code:'X_OAUTH_CONFIG_INCOMPLETE'});
  const body=new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken,client_id:client.clientId});
  const basic=Buffer.from(client.clientId+':'+client.clientSecret).toString('base64');
  const r=await fetchImpl('https://api.x.com/2/oauth2/token',{method:'POST',headers:{Authorization:'Basic '+basic,'Content-Type':'application/x-www-form-urlencoded'},body:body.toString()});
  const payload=await r.json().catch(()=>({}));
  if(!r.ok||!payload.access_token) throw Object.assign(new Error('X OAuth refresh failed'),{code:'X_OAUTH_REFRESH_FAILED',status:r.status});
  return {accessToken:payload.access_token,refreshToken:payload.refresh_token||refreshToken,expiresIn:Number(payload.expires_in||7200),scope:text(payload.scope)};
}
module.exports={clientConfig,config,refreshAccessToken};
