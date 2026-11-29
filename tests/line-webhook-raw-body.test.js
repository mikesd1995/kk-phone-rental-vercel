'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {Readable}=require('node:stream');
const api=require('../api/line-webhook.js');
const hook=require('../server/line-booking-webhook.js');

test('dedicated LINE endpoint disables body parsing',()=>{
 assert.deepEqual(api.config,{api:{bodyParser:false}});
});

test('dedicated endpoint preserves exact JSON bytes for LINE HMAC',async()=>{
 const exact=' { "events" : [ ] }\n';
 const req=Readable.from([Buffer.from(exact.slice(0,8)),Buffer.from(exact.slice(8))]);
 const raw=await api._test.readRawBody(req);
 assert.equal(raw.toString('utf8'),exact);
 const secret='secret';
 const sig=crypto.createHmac('sha256',secret).update(raw).digest('base64');
 assert.equal(hook._test.validSignature(raw,sig,secret),true);
 assert.equal(hook._test.validSignature(JSON.stringify(JSON.parse(exact)),sig,secret),false);
});

test('raw body helper prefers captured rawBody without reserialization',async()=>{
 const req=Readable.from([]);
 req.rawBody=Buffer.from('{"b":2, "a":1}\n');
 const raw=await api._test.readRawBody(req);
 assert.equal(raw.toString('utf8'),'{"b":2, "a":1}\n');
});


test('captured wire body wins over conflicting parsed or string body; no parsed-object fallback',()=>{
 const exact=Buffer.from(' { "events" : [] } ');
 assert.equal(hook._test.rawBody({rawBody:exact,body:'{"events":[1]}'}),exact);
 assert.equal(hook._test.rawBody({rawBody:exact,body:{events:[1]}}),exact);
 assert.equal(hook._test.rawBody({body:{events:[]}}),null);
 assert.equal(hook._test.rawBody({rawBody:{events:[]},body:'{"events":[]}'}),null);
 assert.equal(hook._test.validSignature(exact,['not-a-signature'],'secret'),false);
});
test('exact-byte authentication rejects a signature for UTF-8 replacement characters',()=>{
 const malformed=Buffer.concat([Buffer.from('{"events":[],"x":"'),Buffer.from([0xff]),Buffer.from('"}')]);
 const converted=Buffer.from(malformed.toString('utf8'));
 const sig=crypto.createHmac('sha256','secret').update(converted).digest('base64');
 assert.equal(hook._test.validSignature(malformed,sig,'secret'),false);
});
test('webhook rejects signed invalid UTF-8 or malformed envelopes without processing events',async t=>{
 const oldSecret=process.env.LINE_CHANNEL_SECRET,oldToken=process.env.LINE_CHANNEL_ACCESS_TOKEN;
 process.env.LINE_CHANNEL_SECRET='fixture-signature-secret';process.env.LINE_CHANNEL_ACCESS_TOKEN='fixture-token';
 t.after(()=>{if(oldSecret===undefined)delete process.env.LINE_CHANNEL_SECRET;else process.env.LINE_CHANNEL_SECRET=oldSecret;if(oldToken===undefined)delete process.env.LINE_CHANNEL_ACCESS_TOKEN;else process.env.LINE_CHANNEL_ACCESS_TOKEN=oldToken;});
 const bad=[Buffer.from('null'),Buffer.from('[]'),Buffer.from('{}'),Buffer.from('{"events":{}}'),Buffer.concat([Buffer.from('{"events":[],"x":"'),Buffer.from([0xff]),Buffer.from('"}')])];
 for(const rawBody of bad){
  const sig=crypto.createHmac('sha256',process.env.LINE_CHANNEL_SECRET).update(rawBody).digest('base64');
  const res={setHeader(){},end(x){this.body=x;}};
  await hook({method:'POST',rawBody,body:'{"events":[]}',headers:{'x-line-signature':sig}},res);
  assert.equal(res.statusCode,400);
 }
 const res={setHeader(){},end(x){this.body=x;}};
 const signed=crypto.createHmac('sha256',process.env.LINE_CHANNEL_SECRET).update('{"events":[]}').digest('base64');
 await hook({method:'POST',body:{events:[]},headers:{'x-line-signature':signed}},res);
 assert.equal(res.statusCode,401);
});
