import test from "node:test";
import assert from "node:assert/strict";
import { Intake, saveIntake } from "../lib/intake";
import { buildIntakeEmail, emailConfiguration, type IntakeEmailInput } from "../lib/intake-email";
import { notifyNewIntake, retryIntakeEmails } from "../lib/intake-notifications";
import { createClient } from "@supabase/supabase-js";

const input:IntakeEmailInput={caseId:"00000000-0000-4000-8000-000000000004",caseNumber:"NL-TEST",receivedAt:"2026-12-02T15:00:00Z",body:Intake.parse({submissionId:"00000000-0000-4000-8000-000000000001",name:"Cliente de prueba",email:"client@example.com",phone:"+14845550111",vehicle:{year:2022,make:"Honda",model:"Accord",raw:"Honda Accord 2022",vin:"TEST-VIN"},intakeType:"collision",preferredLanguage:"es",description:"Daño trasero\nNecesita evaluación.",damageArea:"Paragolpes",drivable:false,vehicleLocation:"Lansdowne",insuranceCompany:"GEICO",hasClaim:false,claimNumber:"CLAIM-TEST",photos:[{url:"https://example.com/photo.jpg"}],attribution:{source:"instagram",medium:"form",landing:"/bio",referrer:"https://example.com/",campaign:"test",utm_source:"instagram",utm_medium:"social",utm_campaign:"bio"}})};
const envKeys=["INTAKE_EMAIL_ENABLED","INTAKE_EMAIL_FROM","INTAKE_EMAIL_TO","RESEND_API_KEY","CRM_PUBLIC_URL"];
function configured(){process.env.INTAKE_EMAIL_ENABLED="true";process.env.INTAKE_EMAIL_FROM="Nacho CRM <alerts@example.com>";process.env.RESEND_API_KEY="test-only-key";delete process.env.INTAKE_EMAIL_TO;}
function snapshot(){return Object.fromEntries(envKeys.map(key=>[key,process.env[key]]));}
function restore(env:ReturnType<typeof snapshot>){for(const key of envKeys){if(env[key]===undefined)delete process.env[key];else process.env[key]=env[key];}}

// Query stub exercises persistence and failure recovery without a real mailbox.
function database(){
 const rows:Record<string,any[]>={companies:[{id:"company",slug:"nachos-legacy"}],webhook_events:[],collision_cases:[{id:input.caseId,company_id:"company",created_at:input.receivedAt}]};
 let providerAcknowledgementWriteFails=false;
 const client={
  rpc:async()=>({data:{caseId:input.caseId,caseNumber:input.caseNumber,duplicate:false},error:null}),
  failAcknowledgement(){providerAcknowledgementWriteFails=true;},
  rows,
  from(table:string){
   let operation="read",payload:any,filters:((row:any)=>boolean)[]=[],maximum=Infinity;
   const query:any={
    select(){return query;},order(){return query;},limit(value:number){maximum=value;return query;},
    eq(key:string,value:any){filters.push(row=>{const actual=key.includes("->>")?String(row.payload[key.split("->>")[1]]):row[key];return key==="payload"?JSON.stringify(actual)===String(value):typeof value==="object"?JSON.stringify(actual)===JSON.stringify(value):actual===value;});return query;},
    is(key:string,value:any){filters.push(row=>row[key]===value);return query;},
    insert(value:any){operation="insert";payload=value;return query;},update(value:any){operation="update";payload=value;return query;},
    run(){
     if(operation==="insert"){const row={id:rows[table].length+1,processed_at:null,...structuredClone(payload)};rows[table].push(row);return{data:[row],error:null};}
     const found=rows[table].filter(row=>filters.every(filter=>filter(row))).slice(0,maximum);
     if(operation==="update"){
      if(providerAcknowledgementWriteFails&&payload.processed_at){providerAcknowledgementWriteFails=false;return{data:null,error:new Error("Temporary acknowledgement write failure")};}
      for(const row of found)Object.assign(row,structuredClone(payload));
     }
     return{data:structuredClone(found),error:null};
    },
    async single(){const result=query.run();return{...result,data:result.data?.[0]||null};},
    async maybeSingle(){return query.single();},
    then(resolve:any,reject:any){return Promise.resolve(query.run()).then(resolve,reject);}
   };return query;
  }
 };
 return client;
}

test("email contains all inquiry fields, contact actions, photos and a text attachment",()=>{
 const email=buildIntakeEmail(input);
 assert.match(email.subject,/Nueva consulta desde la web/);
 for(const value of ["Cliente de prueba","client@example.com","+14845550111","Honda","Accord","2022","TEST-VIN","Daño trasero","Paragolpes","Lansdowne","GEICO","CLAIM-TEST","instagram","https://example.com/photo.jpg","NL-TEST"]){assert(email.text.includes(value),value);assert(email.html.includes(value),value);}
 assert.match(email.text,/¿Puede circular\?: No/);assert.match(email.text,/¿Tiene un reclamo abierto\?: No/);
 assert.match(email.html,/href="tel:\+14845550111"/);assert.match(email.html,/href="sms:\+14845550111"/);assert.match(email.html,/collision-center\?case=/);
 assert.equal(email.reply_to,"client@example.com");assert.equal(Buffer.from(email.attachments[0].content,"base64").toString("utf8"),email.text);
});
test("HTML and subject escape customer input and unsafe photo links are not rendered",()=>{
 const malicious=structuredClone(input);malicious.body.name='Name\r\nBcc: hidden@example.com';malicious.body.description='<script>alert("test")</script>';malicious.body.photos=[{url:"javascript:alert(1)"},{url:"https://user:password@example.com/photo"}];
 const email=buildIntakeEmail(malicious);assert(!/[\r\n]/.test(email.subject));assert(!email.html.includes("<script>"));assert(email.html.includes("&lt;script&gt;"));assert(!email.html.includes("javascript:"));assert(!email.html.includes("user:password"));
});
test("manual intake is labelled accurately and a missing email never creates a reply-to",()=>{
 const manual=structuredClone(input);manual.body.attribution={source:"call",medium:"manual"};manual.body.email="";
 const email=buildIntakeEmail(manual);assert.match(email.subject,/Nueva consulta registrada en el CRM/);assert.equal(email.reply_to,undefined);assert(!email.html.includes('href="mailto:'));
});
test("notification queue, retries and provider idempotency",async t=>{
 const originalFetch=globalThis.fetch;const env=snapshot();
 try{
  await t.test("missing configuration queues the full notice without sending or losing the inquiry",async()=>{
   delete process.env.RESEND_API_KEY;process.env.INTAKE_EMAIL_ENABLED="true";const db=database();globalThis.fetch=async()=>{throw new Error("Must not send");};
   const saved=await saveIntake(db as any,"company",input.body);assert.equal(saved.caseId,input.caseId);assert.equal(saved.emailNotification,"not_configured");assert.equal(db.rows.webhook_events.length,1);assert(db.rows.webhook_events[0].payload.email.text.includes("Daño trasero"));
  });
  await t.test("provider failure remains pending; retry sends the exact body once and duplicates are skipped",async()=>{
   configured();const db=database();const requests:{body:string;key:string}[]=[];
   globalThis.fetch=async(_url,options)=>{requests.push({body:String(options?.body),key:(options?.headers as Record<string,string>)["Idempotency-Key"]});return requests.length===1?new Response("unavailable",{status:503}):new Response(JSON.stringify({id:"email-id"}));};
   assert.equal(await notifyNewIntake(db as any,"company",input),"pending");
   const result=await retryIntakeEmails(db as any,"company");assert.equal(result.sent,1);assert.equal(requests.length,2);assert.deepEqual(requests[0],requests[1]);
   assert.equal(await notifyNewIntake(db as any,"company",input),"sent");assert.equal(requests.length,2);assert(db.rows.webhook_events[0].processed_at);
   const payload=JSON.parse(requests[0].body);assert.deepEqual(payload.to,["contact@nachoslegacybodyshop.com"]);assert.equal(payload.reply_to,"client@example.com");
  });
  await t.test("PostgREST claim filter serializes the JSON snapshot using the real Supabase client",async()=>{
   configured();const payload={companyId:"company",caseId:input.caseId,email:buildIntakeEmail(input)};let jsonFilter="";
   const supabase=createClient("https://example.supabase.co","test-key",{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:async(url,options)=>{
    const requestUrl=new URL(String(url));
    if(requestUrl.pathname.endsWith("/companies"))return new Response(JSON.stringify({id:"company"}),{headers:{"Content-Type":"application/json"}});
    if(options?.method==="PATCH"){jsonFilter=requestUrl.searchParams.get("payload")||"";return new Response("null",{headers:{"Content-Type":"application/json"}});}
    return new Response(JSON.stringify({id:1,event_type:`new_intake:company:${input.caseId}`,payload,processed_at:null}),{headers:{"Content-Type":"application/json"}});
   }}});
   assert.equal(await notifyNewIntake(supabase,"company",input),"pending");assert.equal(jsonFilter,`eq.${JSON.stringify(payload)}`);
  });
  await t.test("provider acceptance followed by database failure retries with the same idempotency key",async()=>{
   configured();const db=database();db.failAcknowledgement();const requests:string[]=[];
   globalThis.fetch=async(_url,options)=>{requests.push(JSON.stringify(options));return new Response(JSON.stringify({id:"same-email-id"}));};
   assert.equal(await notifyNewIntake(db as any,"company",input),"pending");assert.equal(await notifyNewIntake(db as any,"company",input),"sent");assert.equal(requests[0],requests[1]);
  });
  await t.test("uncertain delivery older than provider dedupe window requires review instead of sending twice",async()=>{
   configured();const db=database();globalThis.fetch=async()=>new Response("unavailable",{status:503});await notifyNewIntake(db as any,"company",input);
   db.rows.webhook_events[0].payload.first_attempt_at=new Date(Date.now()-25*60*60*1000).toISOString();globalThis.fetch=async()=>{throw new Error("Must not send again");};
   assert.equal(await notifyNewIntake(db as any,"company",input),"review_required");assert(db.rows.webhook_events[0].payload.review_required);
  });
  await t.test("another company cannot send its customer details to Nacho",async()=>{
   configured();const db=database();await assert.rejects(()=>notifyNewIntake(db as any,"other-company",input));assert.equal(db.rows.webhook_events.length,0);
  });
  await t.test("notification persistence failure cannot turn a saved inquiry into a failed submission",async()=>{
   const db=database();db.from=()=>{throw new Error("Database temporarily unavailable");};const saved=await saveIntake(db as any,"company",input.body);assert.equal(saved.caseId,input.caseId);assert.equal(saved.emailNotification,"pending");
  });
  await t.test("configuration requires explicit activation, a sender and a valid fixed recipient",()=>{
   configured();assert(emailConfiguration());delete process.env.INTAKE_EMAIL_FROM;assert.equal(emailConfiguration(),null);configured();process.env.INTAKE_EMAIL_TO="not-an-email";assert.equal(emailConfiguration(),null);configured();process.env.INTAKE_EMAIL_ENABLED="false";assert.equal(emailConfiguration(),null);
  });
 }finally{globalThis.fetch=originalFetch;restore(env);}
});
test("email retry cron fails closed without its private token",async()=>{
 const token=process.env.CRON_SECRET;delete process.env.CRON_SECRET;
 try{const {GET}=await import("../app/api/cron/intake-emails/route");const response=await GET(new Request("https://crm.example.com/api/cron/intake-emails"));assert.equal(response.status,401);}finally{if(token!==undefined)process.env.CRON_SECRET=token;}
});
