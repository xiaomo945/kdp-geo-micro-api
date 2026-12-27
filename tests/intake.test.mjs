import {createHandler} from '../src/worker.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const stages = ['none','indexPut','indexGet','emailPut','both','itemPut','badIndex','mailFail','emailGet']
for (const [i,stage] of stages.entries()) for (const [j,tier] of ['fast_track_49','featured_199','custom','sponsor'].entries()) {
 test(tier+' '+stage,async()=>{
  const kv=new Map(), mails=[], pending=[], logs=[]
  const worker=createHandler({fetchImpl:async(url,init)=>{
    if(String(url)!=='https://api.resend.com/emails')return new Response('',{status:404})
    mails.push(JSON.parse(init.body))
    return new Response('{}',{status:stage==='mailFail'?429:202})
  }})
  const fail=()=>{throw Error('INJECTED_WRITE_FAILURE')}
  const store={
    get:async k=>{
      if(k.startsWith('geolead:email:')&&stage==='emailGet')fail()
      if(k==='geolead:index:latest'){
        if(stage==='indexGet')fail()
        if(stage==='badIndex')return '{}'
      }
      return kv.get(k)||null
    },
    put:async(k,v)=>{
      if(k.startsWith('geolead:item:')&&stage==='itemPut')fail()
      if(k.startsWith('geolead:email:')&&['emailPut','both'].includes(stage))fail()
      if(k==='geolead:index:latest'&&['indexPut','both'].includes(stage))fail()
      kv.set(k,v)
    }
  }
  const saved=[console.log,console.warn,console.error]
  let r,body
  try {
    console.log=console.warn=console.error=x=>logs.push(String(x))
    const domain='sample'+i+j+'.ai'
    r=await worker.fetch(new Request('https://api.example.com/v1/public/geo-sprint-lead',{
      method:'POST',headers:{'Content-Type':'application/json','cf-connecting-ip':'192.0.2.'+(10+4*i+j)},
      body:JSON.stringify({domain,workEmail:'buyer@'+domain,packageTier:tier==='sponsor'?'custom':tier,billingPref:'corporate_card_link',sourcePage:tier==='sponsor'?'/advertise/':'/submit/',offerCode:tier==='sponsor'?'rate_3':null})
    }),{RATE_LIMIT_KV:store,LEAD_NOTIFY_EMAIL:'ops@example.invalid',RESEND_API_KEY:'offline-test-only'}, {waitUntil:x=>pending.push(x)})
    body=await r.json()
    await Promise.all(pending)
  }finally{[console.log,console.warn,console.error]=saved}
  const items=[...kv.keys()].filter(k=>k.startsWith('geolead:item:'))
  const admin=mails.filter(m=>m.to.includes('ops@example.invalid'))
  const founder=mails.filter(m=>!admin.includes(m))

  if(stage==='itemPut'){
    assert.equal(body.ok,false)
    assert.equal(r.status,503)
    assert.equal(items.length+mails.length,0)
    assert.doesNotMatch(JSON.stringify(body),/INJECTED/)
    return
  }
  assert.equal(r.status,201)
  assert.equal(body.ok,true)
  assert.deepEqual(items,['geolead:item:'+body.leadId])
  assert.equal(admin.length,tier==='custom'?0:1)
  if(admin.length)assert.ok(admin[0].subject.includes(body.leadId))
  const noHistory=tier!=='custom'&&tier!=='sponsor'&&['indexGet','badIndex'].includes(stage)
  const suppressed=stage==="emailGet"||tier==="sponsor"||noHistory||['emailPut','both'].includes(stage)
  assert.equal(founder.length,suppressed?0:1)
  assert.equal(body.receiptQueued,!suppressed)
  if(tier==='sponsor')assert.match(admin[0].subject,/AD INQUIRY/)
  const incidents=logs.filter(v=>v.includes('lead_aux_failed'))
  assert.equal(incidents.length,(noHistory||stage==='both')?2:['none','mailFail'].includes(stage)?0:1)
  for(const line of incidents){
    assert.equal(JSON.parse(line).leadId,body.leadId)
    assert.doesNotMatch(line,/INJECTED|@|sample|offline-test-only/)
  }
 })
}

test('deployment without persistent storage never acknowledges a lead',async()=>{
 const worker=(await import('../src/worker.mjs')).default
 const response=await worker.fetch(new Request('https://api.example.com/v1/public/geo-lead',{method:'POST',body:'{}'}),{})
 assert.equal(response.status,503)
 assert.equal((await response.json()).ok,false)
})
