import assert from 'node:assert/strict';
import test from 'node:test';
import {createHandler} from '../src/worker.mjs';
const cases = [
 ['disabled', 'custom', 200, 'false'],
 ['blank key', 'custom', 200, 'true'],
 ['success', 'custom', 202, 'true'],
 ['rate limited', 'custom', 429, 'true'],
 ['network error', 'custom', 0, 'true'],
 ['paid', 'fast_track_49', 200, 'true']
];
for(const [i,[name,tier,status,enabled]] of cases.entries()){
 test('receipt state: '+name, async()=>{
  const events=[], mails=[], deferred=[], kv=new Map();
  const worker=createHandler({fetchImpl:async(url,req)=>{
   if(String(url)!=='https://api.resend.com/emails')return new Response('not available',{status:404});
   mails.push(JSON.parse(req.body));
   if(!status)throw new Error('private_address@hidden.net');
   return new Response('{}',{status});
  }});
  const before=[console.log,console.warn];
  console.log=console.warn=x=>{try{const e=JSON.parse(x);if(e.event?.startsWith('lead_'))events.push(e)}catch{}};
  let reply;
  try{
   const r=await worker.fetch(new Request('https://api.example.com/v1/public/geo-sprint-lead',{
    method:'POST',headers:{'Content-Type':'application/json','cf-connecting-ip':'203.0.113.'+(161+i)},
    body:JSON.stringify({domain:'receipt'+i+'.ai',workEmail:'buyer@receipt'+i+'.ai',packageTier:tier,billingPref:'corporate_card_link',sourcePage:'/submit/'})
   }),{ENABLE_FOUNDER_RECEIPT:enabled,RESEND_API_KEY:name==='blank key'?'   ':'mock-not-live',RATE_LIMIT_KV:{get:async k=>kv.get(k)||null,put:async(k,v)=>kv.set(k,v)}},{waitUntil:p=>deferred.push(p)});
   reply=await r.json();
   assert.equal(r.status,201);
   await Promise.all(deferred);
  }finally{[console.log,console.warn]=before}
  const queue=i>=2;
  assert.equal(reply.receiptQueued,queue);
  assert.equal(mails.length,Number(queue));
  const receipts=events.filter(e=>e.channel==='founder_receipt');
  assert.equal(events.length,tier==='custom'?1:2);
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].leadId,reply.leadId);
  assert.equal(receipts[0].event, !queue?'lead_receipt_skipped':status===0?'lead_resend_error':status===429?'lead_resend_non_2xx':'lead_resend_accepted');
  if(tier!=='custom') assert.ok(events.some(e=>e.event==='lead_admin_alert_skipped' && e.reason==='missing_destination'));
  assert.doesNotMatch(JSON.stringify(events),/@|mock-not-live|private_address|receipt\d\.ai/);
  if(tier==='custom')assert.match(reply.message,/No payment required/);
  if(queue)for(const text of [mails[0].text,mails[0].html]){
    assert.doesNotMatch(text,/4-hour express|#1 Category|5-placement/);
    if(tier==='custom')assert.match(text,/24-48 hours/);
    else {assert.match(text,/not a payment confirmation/);assert.doesNotMatch(text,/Reply |prefer to remain/)}
  }
 });
}
const alertCases = [
 ['missing destination','fast_track_49','/submit/','',false,true,'missing_destination'],
 ['missing transport','featured_199','/submit/','',true,false,'missing_transport'],
 ['advertiser','custom','/advertise/','rate_1',false,true,'missing_destination'],
 ['free form','custom','/submit/','',false,true,null],
 ['configured','featured_199','/submit/','',true,true,'accepted']
];
for (const [i,[name,tier,sourcePage,offerCode,destination,transport,expected]] of alertCases.entries()){
 test('independent admin notification: '+name,async()=>{
  const events=[],kv=new Map(),deferred=[],sent=[];
  const worker=createHandler({fetchImpl:async(url,req)=>{
   if(String(url)!=='https://api.resend.com/emails')return new Response('',{status:404});
   sent.push(JSON.parse(req.body));
   return new Response('{}',{status:202});
  }});
  const old=[console.log,console.warn];
  console.log=console.warn=s=>{try{events.push(JSON.parse(s))}catch{}};
  try{
   const res=await worker.fetch(new Request('https://api.example.com/v1/public/geo-sprint-lead',{
    method:'POST',headers:{'Content-Type':'application/json','cf-connecting-ip':'203.0.113.'+(210+i)},
    body:JSON.stringify({domain:'sample'+i+'.example.com',workEmail:'test@example.com',packageTier:tier,sourcePage,offerCode,billingPref:'corporate_card_link'})
   }),{RESEND_API_KEY:transport?'fake-key':' ',LEAD_NOTIFY_EMAIL:destination?'staff@example.com':' ',ENABLE_FOUNDER_RECEIPT:'false',RATE_LIMIT_KV:{get:async k=>kv.get(k)||null,put:async(k,v)=>kv.set(k,v)}},{waitUntil:p=>deferred.push(p)});
   await Promise.all(deferred);
   assert.equal(res.status,201);
   const data=await res.json();
   const admin=events.filter(e=>e.channel==='admin_alert');
   assert.equal(admin.length,expected?1:0);
   assert.equal(sent.length,expected==='accepted'?1:0);
   if(expected){
    assert.equal(admin[0].leadId,data.leadId);
    assert.equal(admin[0].event,expected==='accepted'?'lead_resend_accepted':'lead_admin_alert_skipped');
    if(expected!=='accepted')assert.equal(admin[0].reason,expected);
    assert.doesNotMatch(JSON.stringify(admin),/@|example.com|fake-key/);
   }
  }finally{[console.log,console.warn]=old}
 });
}
