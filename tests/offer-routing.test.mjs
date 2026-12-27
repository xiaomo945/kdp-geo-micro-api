import test from 'node:test'
import assert from 'node:assert/strict'
import {createHandler} from '../src/worker.mjs'
let seq=0
async function collect(body,subjectFlag){
 const id=++seq
 const store=new Map(),mail=[],tasks=[]
 const worker=createHandler({fetchImpl:async(url,init)=>{
   if(String(url)==='https://api.resend.com/emails'){mail.push(JSON.parse(init.body));return new Response('{}',{status:200})}
   return new Response('offline',{status:404})
 }})
 const response=await worker.fetch(new Request('https://api.example.org/v1/public/geo-sprint-lead',{
 method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.'+id},
 body:JSON.stringify({billingPref:'corporate_card_link',sourcePage:'/advertise/',...body,workEmail:'owner@sample'+id+'.invalid',domain:'sample'+id+'.invalid'})
 }),{SPONSOR_INQUIRY_SUBJECT:subjectFlag,ENABLE_FOUNDER_RECEIPT:'true',LEAD_NOTIFY_EMAIL:'sales@example.org',RESEND_API_KEY:'mock',RATE_LIMIT_KV:{get:async k=>store.get(k)??null,put:async(k,v)=>store.set(k,v)}},{waitUntil:t=>tasks.push(t)})
 const reply=await response.json()
 await Promise.all(tasks)
 assert.equal(response.status,201,reply.error)
 const latest=JSON.parse(store.get('geolead:item:'+reply.leadId))
 const index=JSON.parse(store.get("geolead:index:latest"))
 return {summary:index[0],reply,latest,mail,admin:mail.find(x=>x.to.includes('sales@example.org'))}
}


const tiers=['fast_track_49','featured_199','featured_199','custom','fast_track_49','featured_199','growth_499_qtr','custom','fast_track_49','custom','custom','custom']
for (const [i,packageTier] of tiers.entries()) test('preserve inquiry '+i,async()=>{
 const offerCode='rate_'+i
 const {summary,admin,reply,latest}=await collect({packageTier,offerCode,note:'private text'})
 assert.equal(summary.offerCode,offerCode)
 assert.equal(summary.offerReview,'catalog_inquiry')
 assert.equal(summary.leadId,latest.leadId)
 assert(!JSON.stringify(summary).includes('private text'))
 assert.equal(reply.offerCode,undefined)
 assert(admin.text.includes('Offer Code: '+offerCode))
})
for(const [name,input] of Object.entries({
 tier:{packageTier:'custom'},
 code:{note:'[Selected: Tier 3 Monthly ($199/mo)] test'},
 source:{sourcePage:'/submit/'},
 lookalike:{sourcePage:'/advertiser-faq'},
 alias:{note:'[Selected: Growth Exposure Pack ($199/mo)] test'},
 newsletter:{note:'[Newsletter Sponsor $199/issue] test'},
 multiple:{note:'[Selected: Tier 2 Monthly ($99/mo)] [Selected: Tier 3 Monthly ($199/mo)] test'},
}))test('conflicting '+name,async()=>{
 const {admin,summary,latest}=await collect({packageTier:'featured_199',offerCode:'rate_1',...input})
 assert.equal(latest.offerCode,'rate_1')
 assert.equal(summary.offerReview,'conflict')
 assert.equal(summary.offerCode,null)
 assert.match(admin.text,/HOLD/)
 assert.doesNotMatch(admin.text,/Validated Offer:/)
})
test('legacy sponsor requires full review',async()=>{
 const {summary,admin}=await collect({packageTier:'featured_199',note:'[Selected: Tier 2 Monthly ($99/mo)]'})
 assert.equal(summary.offerReview,'manual')
 assert.equal(summary.offerCode,null)
 assert.match(admin.text,/manual review/)
})
test('free submission stays outside sponsorship',async()=>{
 const {summary,admin}=await collect({packageTier:'custom',sourcePage:'/submit/'})
 assert.equal(summary.offerReview,undefined)
 assert.equal(admin,undefined)
})
for (const [offerCode,packageTier,note] of [
 ['newsletter_199_issue','featured_199','[Newsletter Sponsor $199/issue]'],
 ['newsletter_699_4x','custom','[Newsletter 4-Issue Flight $699]'],
 ['newsletter_1990_12x','custom','[Newsletter 12-Issue Flight $1,990]'],
 ['geo_sprint_1500','geo_sprint_1500',''],
 ['rate_0','fast_track_49','[Selected: Tier 1 Mention ($49/mo)]'],
 ['rate_2','featured_199','[Selected: Growth Exposure Pack ($199/mo)]'],
])test('catalog alias '+offerCode,async()=>{
 const {summary,admin}=await collect({offerCode,packageTier,note,sourcePage:'/advertise?src=test'})
 assert.equal(summary.offerReview,'catalog_inquiry')
 assert.equal(summary.offerCode,offerCode)
 assert(admin.text.includes('Validated Offer:'))
})

for(const [offerCode,packageTier,note] of [
 ['agency_5_month','custom','[Selected: Agency 5-Slot Pack ($196/mo)]'],
 ['agency_10_month','custom','[Selected: Agency 10-Slot Pack ($343/mo)]'],
 ['research_999_qtr','custom','[Selected: Co-Research Challenger ($999/qtr)]'],
 ['challenger_499_qtr','growth_499_qtr','[Selected: Verified Challenger Pack ($499/qtr)]'],
 ['premier_1999_qtr','premier_1999_qtr','[Selected: Sitewide Premier ($1,999/qtr)]'],
 ['newsletter_199_issue','featured_199','[Newsletter Sponsor $199/issue] [Selected: Q1 2027 Jan Week 2 (Jan 12) - $199]'],
 ['newsletter_699_4x','custom','[Newsletter 4-Issue Flight $699] [Selected: Newsletter 4-Issue ($699)]'],
 ['newsletter_1990_12x','custom','[Newsletter 12-Issue Flight $1,990] [Selected: Newsletter 12-Issue ($1,990)]'],
]){
 test('desk '+offerCode,async()=>{
  const body={packageTier,offerCode,note}
  const {summary,admin}=await collect(body)
  assert.equal(summary.offerReview,'catalog_inquiry')
  assert.equal(summary.offerCode,offerCode)
  assert(admin.text.includes('Offer Code: '+offerCode))
  const other=await collect({...body,note:note+' [Selected: another offer]'})
  assert.equal(other.summary.offerReview,'conflict')
  assert.match(other.admin.text,/HOLD/)
 })
}
for(const [offerCode,packageTier,note] of [
 ['rate_6','growth_499_qtr','[Selected: Verified Challenger Pack ($499/qtr)]'],
 ['rate_7','custom','[Selected: Co-Research Challenger ($999/qtr)]'],
 ['newsletter_199_issue','featured_199','[Newsletter Sponsor $199/issue] [Selected: Newsletter 4-Issue ($699)]'],
 ['newsletter_699_4x','custom','[Newsletter Sponsor $199/issue] [Selected: Newsletter 4-Issue ($699)]'],
])test('crossed selection '+note,async()=>{
 const {summary,admin}=await collect({offerCode,packageTier,note})
 assert.equal(summary.offerReview,'conflict')
 assert.match(admin.text,/HOLD/)
})

const expectedRates=['49/mo','99/mo','199/mo','399/mo','129/qtr','269/qtr','499/qtr','999/qtr','499/yr','990/yr','1,990/yr','3,990/yr']
for (const [i,amount] of expectedRates.entries()) test('admin preview matches '+amount, async()=>{
 const body={offerCode:'rate_'+i,packageTier:tiers[i],note:'not-for-subject'}
 const legacy=await collect(body)
 const modern=await collect(body,'true')
 for(const {admin} of [legacy,modern]){
  const preview=admin.text.split('\n')[0]
  assert(preview.includes('($'+amount+')'))
  assert.match(preview,/INQUIRY ONLY.*No payment verified/)
  assert(!admin.subject.includes(body.note))
 }
 assert(legacy.admin.subject.includes(' '+tiers[i]+']'))
 assert(modern.admin.subject.startsWith('[NEW AD INQUIRY] INQUIRY ONLY | Tier '))
 assert(modern.admin.subject.includes('($'+amount+')'))
 assert(!modern.admin.subject.includes(tiers[i]))
})
test('unverified inquiries do not suggest a price',async()=>{
 for(const item of [{offerCode:'rate_1',note:'[Selected: Tier 3 Monthly ($199/mo)]'},{note:'[Selected: Tier 3 Monthly ($199/mo)]'}]){
  const {admin}=await collect({...item,packageTier:'featured_199'},'true')
  assert.match(admin.subject,/HOLD/)
  assert.doesNotMatch(admin.subject,/featured_199|\$/)
  assert.doesNotMatch(admin.text,/Validated Offer:/)
 }
})
