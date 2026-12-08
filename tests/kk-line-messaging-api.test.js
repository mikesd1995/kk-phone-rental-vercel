'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Line=require('../server/kk-line-messaging-api.js');

const BOT_ID='U'+'b'.repeat(32);

test('getBotUserId performs one authenticated read of the fixed provider identity endpoint',async()=>{
 const calls=[];
 const id=await Line.getBotUserId('synthetic-token',async(url,options)=>{
  calls.push({url,options});
  return new Response(JSON.stringify({userId:BOT_ID,basicId:'@synthetic',displayName:'Test Bot'}));
 });
 assert.equal(id,BOT_ID);
 assert.equal(calls.length,1);
 const {url,options}=calls[0];
 assert.equal(url,'https://api.line.me/v2/bot/info');
 assert.equal(options.method,'GET');
 assert.equal(options.redirect,'error');
 assert.deepEqual(options.headers,{Authorization:'Bearer synthetic-token'});
 assert.equal(options.body,undefined);
 assert.equal(options.signal.aborted,false);
});

test('getBotUserId treats every unavailable provider identity as unverified without retry',async()=>{
 let calls=0,unexpectedBodyReads=0;
 const denyBody=async()=>{unexpectedBodyReads++;return {userId:BOT_ID};};
 const unverified=[
  ()=>({ok:false,status:401,json:denyBody}),
  ()=>({ok:true,redirected:true,json:denyBody}),
  ()=>new Response('{invalid json'),
  ()=>new Response(JSON.stringify({basicId:'@synthetic'})),
  ()=>new Response(JSON.stringify({userId:'C'+'b'.repeat(32)})),
  ()=>new Response(JSON.stringify({userId:'U'+'B'.repeat(32)})),
  ()=>new Response(JSON.stringify({userId:123})),
  ()=>{throw Error('Synthetic provider failure');}
 ];
 for(const outcome of unverified){
  assert.equal(await Line.getBotUserId('synthetic-token',async()=>{calls++;return outcome();}),'');
 }
 assert.equal(await Line.getBotUserId('',async()=>{calls++;return denyBody();}),'');
 assert.equal(calls,unverified.length);
 assert.equal(unexpectedBodyReads,0);
});

test('getProfile returns display name for LINE user',async()=>{
 let seen;
 const p=await Line.getProfile('U12345678901234567890123456789012','token',async(url,opt)=>{
  seen={url,opt};
  return{ok:true,status:200,text:async()=>JSON.stringify({displayName:'Mint',userId:'U123',pictureUrl:'https://example.com/p.jpg'})};
 });
 assert.match(seen.url,/\/v2\/bot\/profile\/U123/);
 assert.equal(seen.opt.headers.Authorization,'Bearer token');
 assert.equal(p.display_name,'Mint');
});

test('getProfile treats unavailable profile as soft miss',async()=>{
 const p=await Line.getProfile('U12345678901234567890123456789012','token',async()=>({ok:false,status:404,text:async()=>''}));
 assert.equal(p,null);
});

test('pushText always sends retry key and returns provider identity',async()=>{
 let seen;
 const r=await Line.pushText({to:'U12345678901234567890123456789012',text:'hello'},{token:'token',retryKey:'123e4567-e89b-12d3-a456-426614174000',fetchImpl:async(url,opt)=>{
  seen={url,opt};
  return{ok:true,status:200,headers:{get:n=>n.toLowerCase()==='x-line-request-id'?'req-1':''},text:async()=>JSON.stringify({sentMessages:[{id:'msg-1'}]})};
 }});
 assert.match(seen.url,/\/v2\/bot\/message\/push$/);
 assert.equal(seen.opt.headers['X-Line-Retry-Key'],'123e4567-e89b-12d3-a456-426614174000');
 assert.deepEqual(JSON.parse(seen.opt.body),{to:'U12345678901234567890123456789012',messages:[{type:'text',text:'hello'}]});
 assert.equal(r.external_message_id,'msg-1');assert.equal(r.provider_request_id,'req-1');
});

test('pushText fails closed on provider rejection',async()=>{
 await assert.rejects(()=>Line.pushText({to:'U12345678901234567890123456789012',text:'hello'},{token:'token',retryKey:'123e4567-e89b-42d3-a456-426614174000',fetchImpl:async()=>({ok:false,status:401,headers:{get:()=>''},text:async()=>'unauthorized'})}),err=>err&&err.code==='LINE_PUSH_FAILED'&&err.status===401);
});

test('missing sentMessages ID cannot be treated as confirmed provider receipt',async()=>{
 const r=await Line.pushText({to:'U12345678901234567890123456789012',text:'hello'},{
  token:'token',retryKey:'123e4567-e89b-42d3-a456-426614174000',
  fetchImpl:async()=>({ok:true,status:200,headers:{get:()=>''},text:async()=>JSON.stringify({sentMessages:[]})})
 });
 assert.equal(r.provider_confirmed,false);
 assert.equal(r.external_message_id,'');
});

test('genuine provider message ID is required to mark delivery confirmed',async()=>{
 const r=await Line.pushText({to:'U12345678901234567890123456789012',text:'hello'},{
  token:'token',retryKey:'123e4567-e89b-42d3-a456-426614174000',
  fetchImpl:async()=>({ok:true,status:200,headers:{get:()=>''},text:async()=>JSON.stringify({sentMessages:[{id:'msg-verified-2'}]})})
 });
 assert.equal(r.provider_confirmed,true);
 assert.equal(r.external_message_id,'msg-verified-2');
});

test('pushText fails closed without a pre-reserved retry UUID',async()=>{
 let calls=0;
 const options={token:'token',fetchImpl:async()=>{calls++;throw Error('network called')}};
 await assert.rejects(()=>Line.pushText({to:'U12345678901234567890123456789012',text:'hello'},options),e=>e&&e.code==='LINE_RETRY_KEY_REQUIRED');
 await assert.rejects(()=>Line.pushText({to:'U12345678901234567890123456789012',text:'hello'},{...options,retryKey:'not-a-uuid'}),e=>e&&e.code==='LINE_RETRY_KEY_REQUIRED');
 assert.equal(calls,0);
});
