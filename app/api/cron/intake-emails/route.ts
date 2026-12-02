import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { retryIntakeEmails } from "@/lib/intake-notifications";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(request:Request){
  const expected=process.env.CRON_SECRET?`Bearer ${process.env.CRON_SECRET}`:"";
  const supplied=request.headers.get("authorization")||"";
  if(!expected||Buffer.byteLength(expected)!==Buffer.byteLength(supplied)||!timingSafeEqual(Buffer.from(expected),Buffer.from(supplied)))return NextResponse.json({error:"Unauthorized"},{status:401});
  try {
    const admin=createAdminClient();const {data:company,error}=await admin.from("companies").select("id").eq("slug",process.env.NACHOS_COMPANY_SLUG||"nachos-legacy").single();
    if(error||!company)throw new Error("Workspace unavailable");
    return NextResponse.json(await retryIntakeEmails(admin,company.id,5),{headers:{"Cache-Control":"no-store"}});
  }catch{return NextResponse.json({error:"Unable to process pending notifications"},{status:503});}
}
