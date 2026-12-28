import assert from 'node:assert/strict';
import {createHandler} from '../src/worker.mjs';
globalThis.fetch=async()=>{throw Error('offline')};
async function submit(body,preview=true){
 const calls=[],kv=new Map();
 const handler=createHandler({fetchImpl:async(url,init)=>{
 assert(String(url).includes('api.resend.com')); calls.push(JSON.parse(init.body)); return Response.json({id:'mock'});
 }});
 const env={SPONSOR_SELECTION_PREVIEW:preview?"true":undefined,ENABLE_FOUNDER_RECEIPT:'false',RESEND_API_KEY:'mock',LEAD_NOTIFY_EMAIL:'qa@example.com',RATE_LIMIT_KV:{get:async k=>kv.get(k)??null,put:async(k,v)=>kv.set(k,v)}};
 const r=await handler.fetch(new Request('https://api.example.com/v1/public/geo-sprint-lead',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workEmail:'buyer@example.org',domain:'example.org',billingPref:'corporate_card_link',sourcePage:'/advertise/',...body})}),env);
 assert.equal(r.status,201);
 return calls;
}
const checks=[["growth_499_qtr", "[Selected: Tier 3 Quarterly ($499/qtr)]"], ["fast_track_49", "[Selected: Tier 1 Annual ($499/yr)]"], ["growth_499_qtr", "[Selected: Verified Challenger GEO & TCO Pack - Standard ($499/qtr)]"], ["growth_499_qtr", "[Selected: Verified Challenger Pack ($499/qtr)]"]];
for(const [packageTier,note] of checks){
 const [legacy]=await submit({packageTier,note},false);
 assert(legacy.subject.startsWith('[NEW PAID LEAD '+packageTier+'] example.org ('));
 assert(legacy.text.startsWith('HOLD | Inquiry only.'));
 assert(legacy.text.includes(note.slice(11,-1)));
 const calls=await submit({packageTier,note:note+' Arbitrary input'});
 assert.equal(calls.length,1);
 assert(calls[0].subject.startsWith('[NEW PAID LEAD '+packageTier+'] Inquiry only: '));
 assert(calls[0].subject.includes(note.slice(11,-1)));
 assert(!calls[0].subject.includes('Arbitrary input'));
 assert(calls[0].text.includes('Payment has not been verified'));
}
const [unknown]=await submit({packageTier:'growth_499_qtr',note:'[Selected: FALSE RECEIPT]'});
assert(unknown.subject.includes('Check selection manually'));
assert(!unknown.subject.includes('FALSE'));
const [mismatch]=await submit({packageTier:'growth_499_qtr',note:'[Selected: Tier 3 Quarterly ($499/qtr)]',offerCode:'rate_8'});
assert(mismatch.subject.includes('Check selection against offer code'));
assert.deepEqual(await submit({sourcePage:'/submit/',packageTier:'custom',note:checks[0][1]}),[]);
console.log('Pass: '+checks.length+' price paths, unknown, conflict, free');
