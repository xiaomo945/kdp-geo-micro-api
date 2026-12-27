import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../src/worker.mjs';
for(const tier of ['fast_track_49','featured_199'])for(const method of ['corporate_card_link','corporate_bank_invoice']){
 test(tier+' '+method,async()=>{
  const mails=[],kv=new Map(),tasks=[];
  const worker=createHandler({fetchImpl:async(u,r)=>{
    if(String(u)!=='https://api.resend.com/emails')return new Response('',{status:404});
    mails.push(JSON.parse(r.body));return new Response('{}',{status:202});
  }});
  const run=async(domain,email,plan)=>{
    const resp=await worker.fetch(new Request('https://demo.invalid/v1/public/geo-sprint-lead',{method:'POST',headers:{'Content-Type':'application/json','cf-connecting-ip':'192.0.2.25'},body:JSON.stringify({domain,workEmail:email,packageTier:plan,billingPref:method,sourcePage:'/submit/',note:'Trial'})}),{RESEND_API_KEY:'mock',LEAD_NOTIFY_EMAIL:'desk@example.invalid',RATE_LIMIT_KV:{get:async k=>kv.get(k)||null,put:async(k,v)=>kv.set(k,v)}},{waitUntil:p=>tasks.push(p)});
    await Promise.all(tasks);assert.equal(resp.status,201);return await resp.json();
  };
  await run('other.ai','other@other.test','custom');mails.length=0;
  const result=await run('fresh.ai','buyer@fresh.test',tier);
  assert.equal(result.submittedDomainsCount24h,1);assert.equal(result.receiptMode,'single');
  assert.equal(mails.length,2);
  const admin=mails.find(m=>String(m.to)==='desk@example.invalid');
  assert.match(admin.text,/INQUIRY ONLY/);assert.ok(admin.subject.includes(tier));
  const buyer=mails.find(m=>String(m.to)==='buyer@fresh.test');
  for(const body of [buyer.text,buyer.html]){
    assert.ok(body.includes(result.leadId));assert.ok(body.includes(tier==='fast_track_49'?'$49':'$199'));
    assert.ok(body.includes(method==='corporate_card_link'?'card link':'bank transfer'));
    assert.match(body,/not a payment confirmation/);assert.doesNotMatch(body,/other.ai|Studio Batch|Live 3.5s|free editorial/);
  }
 });
}
