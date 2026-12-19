'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Growth = require('../server/kk-growth-store');
const Studio = require('../server/kk-growth-admin-studio');
const Bot = require('../server/kk-telegram-growth-bot');

const url = 'https://fixture.supabase.co';
const at = '2026-12-18T00:05:00.000Z';
const response = rows => ({ ok:true, status:200, text: async () => JSON.stringify(rows) });
function draft(extra={}) {
  return { id:randomUUID(), kind:'promo_x', status:'pending', dedup_key:'promo:synthetic',
    event_id:'EVT-TEST', event_name:'Synthetic', caption_text:'Synthetic', meta:{}, updated_at:at,
    queue_revision:randomUUID(), ...extra };
}
function client(fetchImpl, origin=url) {
  return Growth.createGrowthStore({ url:origin, serviceKey:'synthetic', fetchImpl });
}

test('service credentials cannot follow redirects or leave the approved Supabase origin shape', async () => {
  let calls = 0;
  const wire = async (address, init) => {
    calls++;
    assert.equal(init.redirect, 'error');
    return { ...response([]), redirected:true };
  };
  for (const origin of ['http://fixture.supabase.co','https://fixture.supabase.co/path','https://fixture.supabase.co.user.invalid',
    'https://fixture.supabase.co:444','https://a@fixture.supabase.co','https://fixture.supabase.co?x','https://fixture.supabase.co#x']) {
    await assert.rejects(client(wire,origin).listQueue(), {code:'GROWTH_STORE_CONFIG_REQUIRED'});
  }
  assert.equal(calls,0);
  await assert.rejects(client(wire).listQueue(),{code:'GROWTH_STORE_HTTP_ERROR'});
  assert.equal(calls,1);
});

test('selected-row queries reject malformed, wrong, duplicate, empty and non-versioned data', async () => {
  const row = draft({telegram_chat_id:'123',telegram_message_id:77});
  for (const data of [null,{},[null],[row,row],[{...row,id:randomUUID()}],[{...row,queue_revision:undefined}],[{...row,meta:[]} ]]) {
    await assert.rejects(client(async()=>response(data)).getById(row.id));
  }
  const c = client(async()=>response([row,row]));
  await assert.rejects(c.findByTelegramMessage('123',77), {code:'GROWTH_ROW_MISMATCH'});
  await assert.rejects(client(async()=>response([])).getPauseState(), {code:'GROWTH_PAUSE_UNVERIFIED'});
  for (const meta of [{},{paused:'false'},{paused:1},{paused:null}]) {
    const control = draft({ status:'skipped', dedup_key:Growth.CONTROL_PAUSE_KEY, meta });
    await assert.rejects(client(async()=>response([control])).getPauseState(),{code:'GROWTH_PAUSE_UNVERIFIED'});
  }
});

test('transport failures discard provider body, header values, URL and raw exception', async () => {
  let read = false;
  const errors = [async()=>{ throw new Error('synthetic-private-value'); },
    async()=>({ ok:false,status:403,text:async()=>{ read=true; return 'synthetic-private-value'; } }),
    async()=>({ ok:true,status:200,text:async()=>'<html>synthetic-private-value</html>' })];
  for (const wire of errors) {
    await assert.rejects(client(wire).listQueue(),err=>{
      assert.doesNotMatch(String(err)+JSON.stringify(err),/synthetic-private-value/);
      return true;
    });
  }
  assert.equal(read,false);
});

test('no wall clock age, malformed timestamps or lost acknowledgement can unlock an earlier effect', async () => {
  for (const meta of [{executing_lock:randomUUID(),executing_locked_at:'1970-01-01T00:00:00Z'},
    {executing_lock:'bad',executing_locked_at:'?'},{executing_lock:''},
    {lifecycle_state:'UNCONFIRMED'},{ambiguous_outcome:true},{lifecycle_state:'NEEDS_REVIEW'}]) {
    let writes=0;
    const row=draft({meta});
    const c=client(async (_,opts)=>{ if (opts.method !== 'GET') writes++; return response([row]); });
    const view=await c.getById(row.id);
    assert.equal(await c.claimForExecution(row.id,['pending'],{},view),null);
    assert.equal(Studio.sanitizeQueueItem(view).can_approve_publish,false);
    await assert.rejects(c.updateById(row.id,{status:'skipped'},view),{code:'GROWTH_NOT_LOCK_OWNER'});
    assert.equal(writes,0);
  }
});

test('a copied or mutated earlier row does not confer update or execution rights', async () => {
  let calls=0;
  const row=draft();
  const c=client(async()=>{ calls++; return response([row]); });
  const r=await c.getById(row.id);
  for (const wrong of [null,undefined,{...r},row]) {
    await assert.rejects(c.updateById(row.id,{status:'skipped'},wrong),{code:'GROWTH_SNAPSHOT_REQUIRED'});
  }
  r.meta.kind='edited';
  await assert.rejects(c.claimForExecution(row.id,['pending'],{},r),{code:'GROWTH_SNAPSHOT_REQUIRED'});
  assert.equal(calls,1);
});

test('write response and separate readback must match exactly before any claim is exposed', async () => {
  for (const mode of ['extra','unchanged','wrong_content','missing','stale','wrong_lock']) {
    let calls=0;
    const row=draft();
    const c=client(async(_,opts)=>{
      if (++calls===1) return response([row]);
      if (calls===3) return response(mode==='missing'?[]:[row]);
      const change=JSON.parse(opts.body);
      const after={ ...row,...change,queue_revision:randomUUID() };
      if (mode==='extra') return response([after,after]);
      if (mode==='unchanged') after.queue_revision=row.queue_revision;
      if (mode==='wrong_content') after.caption_text='wrong';
      if (mode==='wrong_lock') after.meta.executing_lock=randomUUID();
      return response([after]);
    });
    const before=await c.getById(row.id);
    await assert.rejects(c.claimForExecution(row.id,['pending'],{},before));
    assert.ok(calls===2||calls===3);
  }
});

test('admin actions require exactly the item version reviewed, with no unsigned fallback execution', async () => {
  const item=draft();
  let effects=0;
  const store={getById:async()=>item,getPauseState:async()=>({paused:false}),
    updateById:async()=>{ effects++; return item; }};
  const options={store,publishXFn:async()=>{effects++;}};
  const revision=Studio.sanitizeQueueItem(item).review_revision;
  for (const action of ['studioApprovePublish','studioUpdateDraft','studioScheduleItem','studioRejectItem','studioRetryItem']) {
    for (const expected_revision of [undefined,null,'bad',revision+'x']) {
      const result=await Studio.handleAdminAction({action,id:item.id,expected_revision,confirm_publish:true},options);
      assert.equal(result.body.error_code,'REVIEW_REVISION_REQUIRED');
    }
  }
  const valid={action:'studioApprovePublish',id:item.id,expected_revision:revision,confirm_publish:true};
  assert.equal((await Studio.handleAdminAction(valid,options)).body.error_code,'ITEM_LOCKED_OR_INVALID_STATE');
  item.queue_revision=randomUUID();
  assert.equal((await Studio.handleAdminAction(valid,options)).body.error_code,'REVIEW_REVISION_REQUIRED');
  assert.equal(effects,0);
});

test('X receipt requires a confirmed numeric post on the exact approved account', () => {
  const ok={ok:true,post_id:'123',post_url:'https://x.com/KK_PhoneRental/status/123'};
  assert.equal(Growth.validXReceipt(ok),true);
  for (const x of [{ok:false},{post_id:'456'},{post_id:123},{post_url:ok.post_url+'?tracking=1'},
    {post_url:'https://x.com/other/status/123'},{post_url:'https://evil.invalid/status/123'}]) {
    assert.equal(Growth.validXReceipt({...ok,...x}),false);
  }
});

function syntheticExecution() {
  const item=draft({kind:'scan_event',dedup_key:'scan:synthetic',event_date:'2026-12-23',venue:'Test Hall',
    telegram_message_id:10,telegram_chat_id:'7777'});
  const calls={created:0,saves:0};
  let claim;
  const store={
    async getById() { return structuredClone(item); },
    async getPauseState() { return {paused:false}; },
    ownsClaim(row) { return Boolean(claim && row===claim); },
    async claimForExecution(id,sts,info,expected) {
      assert.equal(expected.queue_revision,item.queue_revision);
      if (!sts.includes(item.status) || Growth.isHeld(item)) return null;
      const lock=randomUUID();
      item.queue_revision=randomUUID();
      item.meta={...info,executing_lock:lock};
      claim = {...structuredClone(item),_claim_lock_id:lock};
      return claim;
    },
    async updateById(id,patch,expected) {
      calls.saves++;
      assert.equal(expected.queue_revision,item.queue_revision);
      assert.equal(expected._claim_lock_id,item.meta.executing_lock);
      Object.assign(item,patch,{queue_revision:randomUUID()});
      return structuredClone(item);
    }
  };
  const eventId='EVT-20261223-TEST';
  const opts={store,env:{ KK_OWNER_TELEGRAM_CHAT_ID:'7777' },now:new Date(at),
    tg:{answerCallbackQuery:async()=>{},editMessageReplyMarkup:async()=>{},sendMessage:async()=>{ throw new Error('transport'); }},
    createEventFn:async()=>{ calls.created++; return {ok:true,event_id:eventId}; },
    readValuesBatchFn:async()=>[[['event_id','event_name','event_date','venue','poster_url','status','is_public'],
      ...(calls.created?[[eventId,item.event_name,item.event_date,item.venue,'','open','TRUE']]:[])],[['booking_id','booking_status','event_id']]]};
  const run=()=>Bot.handleTelegramUpdate({callback_query:{id:randomUUID(),data:'s:approve:'+item.id,
    message:{chat:{id:7777},message_id:10}}},opts);
  return {item,opts,calls,run};
}

test('notification loss after a verified GAS receipt never reopens the event',async()=>{
  const {item,run,calls}=syntheticExecution();
  const result=await run();
  assert.equal(result.ok,true);
  assert.equal(result.readback_verified,true);
  assert.equal(result.notification_confirmed,false);
  assert.equal(item.status,'published');
  assert.deepEqual(calls,{created:1,saves:1});
});

test('persistence ambiguity never triggers a second status transition after the external call', async()=>{
  for(const disposition of ['empty','throw','committed_then_lost']) {
    const {item,run,opts,calls}=syntheticExecution();
    opts.tg.sendMessage=async()=>({message_id:9});
    opts.store.updateById=async(id,patch)=>{
      calls.saves++;
      if(disposition==='empty') return null;
      if(disposition==='committed_then_lost') Object.assign(item,patch);
      throw new Error('uncertain');
    };
    assert.equal((await run()).reconciliation_required,true);
    assert.ok(Growth.isHeld(item)||item.status==='published');
    await run();
    assert.deepEqual(calls,{created:1,saves:1});
  }
});

test('missing event acknowledgement or missing actual readback never records publication',async()=>{
  for (const failure of ['id','readback']) {
    const {run,opts,item}=syntheticExecution();
    if (failure==='id') opts.createEventFn=async()=>({ok:true});
    else opts.readValuesBatchFn=async()=>[[['event_id','event_name','event_date']],[['booking_id','booking_status','event_id']]];
    const result=await run();
    assert.equal(result.ok,false);
    assert.equal(item.meta.lifecycle_state,'UNCONFIRMED');
    assert.equal(Studio.sanitizeQueueItem(item).can_retry,false);
  }
});

test('unknown Drive mutation blocks event creation, a second upload and all success claims', async () => {
  for (const result of [
    {ok:false, mutation_outcome_uncertain:true}, {ok:false}, undefined,
    {ok:true, mutation_outcome_uncertain:true, file_id:'fixture123456',poster_url:'https://drive.google.com/thumbnail?id=fixture123456'},
    {ok:true,file_id:'different12345',poster_url:'https://drive.google.com/thumbnail?id=fixture123456'},
    new Error('upstream response lost')
  ]) {
    const {item,opts,calls,run}=syntheticExecution();
    item.poster_url='https://poster.example.com/f.jpg';
    let uploads=0;
    opts.mirrorPosterFn=async()=>{uploads++; if(result instanceof Error) throw result; return result;};
    const outcome=await run();
    assert.equal(outcome.ok,false);
    assert.equal(outcome.reconciliation_required,true);
    assert.equal(item.error_message,'GAS_POSTER_UPLOAD_UNCONFIRMED');
    assert.equal(item.meta.lifecycle_state,'UNCONFIRMED');
    await run();
    assert.equal(uploads,1);
    assert.equal(calls.created,0);
  }
});

test('a pre-upload download failure is distinguishable from a lost mutation reply', async () => {
  const opts={env:{KK_ADMIN_API_KEY:'synthetic',KK_ADMIN_SCRIPT_URL:'https://gas.invalid'},
    loadPosterBufferFn:async()=>({buf:Buffer.from('test'),mime:'image/png'})};
  const source={posterUrl:'https://poster.example.com/f.jpg'};
  let attempts=0;
  const noWrite=await Bot.mirrorPosterToDriveViaGas(source,{...opts,
    loadPosterBufferFn:async()=>null,fetchImpl:async()=>{attempts++;}});
  assert.equal(noWrite.upload_dispatched,false);
  assert.equal(attempts,0);
  for(const result of [null,{}, {ok:false},{ok:true,mutation_outcome_uncertain:true},new Error('timeout')]){
    const reply=await Bot.mirrorPosterToDriveViaGas(source,{...opts,fetchImpl:async()=>{
      attempts++;
      if(result instanceof Error) throw result;
      return {ok:true,status:200,json:async()=>result};
    }});
    assert.equal(reply.upload_dispatched,true);
    assert.equal(reply.mutation_outcome_uncertain,true);
    assert.equal(reply.ok,false);
  }
  assert.equal(attempts,5);
});
