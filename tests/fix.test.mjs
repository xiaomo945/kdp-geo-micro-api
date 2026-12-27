import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHandler} from '../src/worker.mjs'
for(const width of [360,1280]){
 const file='fix'+width+'.json'
 const req=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{workEmail:'tester@example.invalid',domain:'fresh.invalid',packageTier:'custom',billingPref:'corporate_card_link',sourcePage:'/submit/',note:'[1-CLICK OTO: $19 Self-Serve GEO Fix Pack + 72h Review | Tool: fresh.invalid]'}
 for(const kind of ['inquiry','free','wrong page','other note']){
 test(width+' '+kind,async()=>{
 const mails=[],kv=new Map(),pending=[]
 const worker=createHandler({fetchImpl:async(u,r)=>{
 if(String(u)==='https://api.resend.com/emails'){mails.push(JSON.parse(r.body));return new Response('{}',{status:202})}
 return new Response('mock',{status:404})
 }})
 const body={...req}
 if(kind==='free')body.note='[Free] Tool'
 if(kind==='wrong page')body.sourcePage='/advertise/'
 if(kind==='other note')body.note='Customer asked '+body.note
 const response=await worker.fetch(new Request('https://demo.invalid/v1/public/geo-sprint-lead',{method:'POST',headers:{'Content-Type':'application/json','cf-connecting-ip':'192.0.2.'+((width===360?50:60)+['inquiry','free','wrong page','other note'].indexOf(kind))},body:JSON.stringify(body)}),{RESEND_API_KEY:'mock',LEAD_NOTIFY_EMAIL:'desk@example.invalid',SEND_FREE_ADMIN_EMAIL:'false',RATE_LIMIT_KV:{get:async k=>kv.get(k)||null,put:async(k,v)=>kv.set(k,v)}},{waitUntil:p=>pending.push(p)})
 await Promise.all(pending)
 const result=await response.json()
 assert.equal(response.status,201);assert.ok(result.leadId)
 const admin=mails.filter(m=>String(m.to)==='desk@example.invalid')
 assert.equal(admin.length,kind==='inquiry'?1:0)
 if(kind==='inquiry'){
  assert.match(admin[0].text,/NEVER auto-invoice/);assert.ok(admin[0].text.includes(result.leadId))
  assert.equal(mails.length,1);assert.equal(result.receiptQueued,false);assert.equal(result.submittedDomainsCount24h,0)
  assert.equal([...kv.keys()].filter(k=>k.startsWith('geolead:email:')).length,0)
  assert.match(result.message,/Inquiry received/)
 }
 })
 }
}
