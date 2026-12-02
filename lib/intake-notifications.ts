import type { createAdminClient } from "./supabase/admin";
import { buildIntakeEmail, emailConfiguration, sendIntakeEmail, type EmailContent, type IntakeEmailInput } from "./intake-email";

type Admin = ReturnType<typeof createAdminClient>;
type Payload = { companyId:string; caseId:string; email:EmailContent; delivery?:{from:string;to:string[]}; first_attempt_at?:string; last_error?:string; provider_id?:string; review_required?:boolean };
type Event = {id:number;event_type:string;payload:Payload;processed_at:string|null};
export const EMAIL_PROVIDER = "intake_email";
export type NotificationStatus = "sent" | "pending" | "not_configured" | "review_required";

export async function deliverNotification(admin:Admin, event:Event):Promise<NotificationStatus> {
  if (event.processed_at) return "sent";
  const configuration = emailConfiguration();
  if (!configuration) return "not_configured";
  const age = event.payload.first_attempt_at ? Date.now()-Date.parse(event.payload.first_attempt_at) : 0;
  // Resend keeps idempotency keys for 24 hours. Do not automatically re-send an
  // uncertain request after that window: the first delivery might have succeeded.
  if (event.payload.review_required || age > 23*60*60*1000) {
    const {error}=await admin.from("webhook_events").update({payload:{...event.payload,review_required:true}}).eq("id",event.id).is("processed_at",null);
    if(error)throw error;
    return "review_required";
  }
  const payload:Payload={...event.payload,delivery:event.payload.delivery||{from:configuration.from,to:[configuration.to]},first_attempt_at:event.payload.first_attempt_at||new Date().toISOString()};
  // Persist the exact delivery request before contacting the provider. The CAS
  // prevents two workers from claiming the same row with different snapshots.
  const {data:claimed,error:claimError}=await admin.from("webhook_events").update({payload}).eq("id",event.id).eq("payload",JSON.stringify(event.payload)).is("processed_at",null).select("id").maybeSingle();
  if(claimError)throw claimError;
  if(!claimed)return "pending";
  try {
    const id=await sendIntakeEmail({...payload.email,...payload.delivery!},configuration.key,`nachos-intake/${payload.companyId}/${payload.caseId}`);
    const {error}=await admin.from("webhook_events").update({processed_at:new Date().toISOString(),payload:{...payload,provider_id:id}}).eq("provider",EMAIL_PROVIDER).eq("event_type",event.event_type).is("processed_at",null);
    if(error)throw error;
    return "sent";
  } catch(error) {
    // Keep the saved inquiry and pending email. Never return provider secrets or
    // customer details in public responses or logs.
    const reason=error instanceof Error && /^Email provider /.test(error.message)?error.message:"Email delivery not confirmed";
    const {error:recordError}=await admin.from("webhook_events").update({payload:{...payload,last_error:reason}}).eq("id",event.id).is("processed_at",null);
    if(recordError)throw recordError;
    return "pending";
  }
}

export async function notifyNewIntake(admin:Admin,companyId:string,input:IntakeEmailInput):Promise<NotificationStatus> {
  // This mailbox belongs only to Nacho's workspace, even if another tenant is
  // added to the same database later.
  const {data:company,error:companyError}=await admin.from("companies").select("id").eq("id",companyId).eq("slug",process.env.NACHOS_COMPANY_SLUG||"nachos-legacy").single();
  if(companyError||!company)throw new Error("Email workspace not configured");
  const eventType=`new_intake:${companyId}:${input.caseId}`;
  const {data:existing,error:readError}=await admin.from("webhook_events").select("id,event_type,payload,processed_at").eq("provider",EMAIL_PROVIDER).eq("event_type",eventType).order("id").limit(1).maybeSingle();
  if(readError)throw readError;
  if(existing)return deliverNotification(admin,existing as Event);
  const payload:Payload={companyId,caseId:input.caseId,email:buildIntakeEmail(input)};
  const {data:event,error}=await admin.from("webhook_events").insert({provider:EMAIL_PROVIDER,event_type:eventType,payload}).select("id,event_type,payload,processed_at").single();
  if(error||!event)throw error||new Error("Unable to queue intake email");
  return deliverNotification(admin,event as Event);
}

export async function retryIntakeEmails(admin:Admin,companyId:string,limit=10) {
  const {data, error}=await admin.from("webhook_events").select("id,event_type,payload,processed_at").eq("provider",EMAIL_PROVIDER).eq("payload->>companyId",companyId).is("processed_at",null).order("id").limit(limit);
  if(error)throw error;
  const results:NotificationStatus[]=[];
  const seen=new Set<string>();
  for(const event of (data||[]) as Event[]){if(seen.has(event.event_type))continue;seen.add(event.event_type);results.push(await deliverNotification(admin,event));}
  return {attempted:results.length,sent:results.filter(s=>s==="sent").length,pending:results.filter(s=>s==="pending").length,reviewRequired:results.filter(s=>s==="review_required").length,configured:Boolean(emailConfiguration())};
}
