import { NextResponse } from "next/server";
import { requireWorkspace } from "@/lib/internal-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { emailConfiguration } from "@/lib/intake-email";
import { EMAIL_PROVIDER, retryIntakeEmails } from "@/lib/intake-notifications";
import { apiError } from "@/lib/api";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(){try{
  const {company}=await requireWorkspace();const admin=createAdminClient();
  const {data,error}=await admin.from("webhook_events").select("payload").eq("provider",EMAIL_PROVIDER).eq("payload->>companyId",company.id).is("processed_at",null);
  if(error)throw error;
  const rows=data||[];
  return NextResponse.json({configured:Boolean(emailConfiguration()),recipient:process.env.INTAKE_EMAIL_TO||"contact@nachoslegacybodyshop.com",pending:rows.length,reviewRequired:rows.filter(row=>row.payload.review_required).length},{headers:{"Cache-Control":"no-store"}});
}catch(error){return apiError(error);}}
export async function POST(){try{
  const {company}=await requireWorkspace();const result=await retryIntakeEmails(createAdminClient(),company.id,5);
  return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}});
}catch(error){return apiError(error);}}
