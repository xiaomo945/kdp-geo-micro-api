import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../src/worker.mjs';
import fs from 'node:fs';
const fallback={domain:'agency.example.com',workEmail:'agent@example.invalid',note:'[Selected: Multi-tool quote only] 4 tools, January',packageTier:'custom',billingPref:'corporate_card_link',sourcePage:'/advertise/',auditSummary:null};
const load=w=>fs.existsSync('request'+w+'.json')?JSON.parse(fs.readFileSync('request'+w+'.json')):fallback;
for(const [i,[name,request,kind]] of [
 ['mobile',load(360),'advertise_inquiry'],
 ['desktop',load(1280),'advertise_inquiry'],
 ['free with same note',{...fallback,sourcePage:'/submit/'},null],
 ['unknown offer',{...fallback,note:'[Selected: Multi-tool quote only fake]'},null],
 ['quoted prefix in middle',{...fallback,note:'Hello '+fallback.note},null],
 ['ordinary free',{...fallback,sourcePage:'/submit/',note:'Free tool'},null],
 ['old agency',{...fallback,note:'[Selected: Co-Research ($999/qtr) / Agency]'},'advertise_inquiry'],
 ['paid tier',{...fallback,packageTier:'fast_track_49',note:'Tier 1'},'paid_tier']
].entries())test(name,async()=>{
 const mails=[],tasks=[],kv=new Map();
 const handler=createHandler({fetchImpl:async(url,req)=>{
 if(String(url)!=='https://api.resend.com/emails')return new Response('mock',{status:404});
 mails.push(JSON.parse(req.body));return new Response('{}',{status:202});
 }});
 const r=await handler.fetch(new Request('https://api.example.com/v1/public/geo-sprint-lead',{method:'POST',headers:{'Content-Type':'application/json','cf-connecting-ip':'192.0.2.'+(i+1)},body:JSON.stringify(request)}),{RESEND_API_KEY:'fake',LEAD_NOTIFY_EMAIL:'desk@example.invalid',SEND_FREE_ADMIN_EMAIL:'false',RATE_LIMIT_KV:{get:async k=>kv.get(k)||null,put:async(k,v)=>kv.set(k,v)}},{waitUntil:p=>tasks.push(p)});
 await Promise.all(tasks);
 const response=await r.json();
 assert.equal(r.status,201,JSON.stringify(response));assert.ok(response.leadId);
 const desk=mails.filter(m=>String(m.to)==='desk@example.invalid');
 assert.equal(desk.length,kind?1:0);
 if(!kind)return;
 assert.ok(desk[0].text.includes('Classification: '+kind));
 assert.ok(desk[0].text.includes(response.leadId));
 if(i<2){
 assert.equal(mails.length,1);assert.equal(response.receiptQueued,false);
 assert.match(desk[0].subject,/AD INQUIRY custom/);
 assert.match(desk[0].text,/Multi-tool quote only/);
 assert.match(desk[0].text,/NEVER auto-invoice/);
 }
});
