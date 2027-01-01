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
  assert.equal(events.length,1);
  assert.equal(events[0].leadId,reply.leadId);
  assert.equal(events[0].event, !queue?'lead_receipt_skipped':status===0?'lead_resend_error':status===429?'lead_resend_non_2xx':'lead_resend_accepted');
  assert.doesNotMatch(JSON.stringify(events),/@|mock-not-live|private_address|receipt\d\.ai/);
  if(tier==='custom')assert.match(reply.message,/No payment required/);
  if(queue)for(const text of [mails[0].text,mails[0].html]){
    assert.doesNotMatch(text,/4-hour express|#1 Category|5-placement/);
    if(tier==='custom'){
      assert.match(text,/24-48 hours/);
      assert.ok(text.includes(`https://useaitools.me/submit/?lead=${encodeURIComponent(reply.leadId)}&amp;d=receipt`) || text.includes(`https://useaitools.me/submit/?lead=${encodeURIComponent(reply.leadId)}&d=receipt`));
      assert.match(text,/\$49 One-Time 24-48h Review or \$99 30-Day Category Top-3 Featured, fixed term, self-serve checkout/);
      assert.doesNotMatch(text,/PayPal|Permanent|Lifetime|Forever|Perpetual|Creem|SEO Backlink|\u2014|\u2013/i);
    }
    else {assert.match(text,/not a payment confirmation/);assert.doesNotMatch(text,/Reply |prefer to remain|Optional priority upgrade/)}
  }
 });
}
