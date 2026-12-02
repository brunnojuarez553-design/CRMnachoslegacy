import { z } from "zod";
import type { Intake } from "./intake";

export type IntakeEmailInput = {
  caseId: string;
  caseNumber: string;
  receivedAt: string;
  body: z.infer<typeof Intake>;
};
export type EmailContent = {
  subject: string;
  html: string;
  text: string;
  reply_to?: string;
  attachments: { filename: string; content: string }[];
};

const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]!));
const present = (value: unknown) => value === undefined || value === null || value === "" ? "No informado" : String(value);
const yesNo = (value?: boolean) => value === undefined ? "No informado" : value ? "Sí" : "No";
const cleanHeader = (value: string) => value.replace(/[\r\n\t]+/g, " ").trim();
function httpsUrl(value: string | undefined) {
  try { const url = new URL(value || ""); return url.protocol === "https:" && !url.username && !url.password ? url.href : null; } catch { return null; }
}

export function emailConfiguration() {
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.INTAKE_EMAIL_FROM?.trim();
  const to = process.env.INTAKE_EMAIL_TO?.trim() || "contact@nachoslegacybodyshop.com";
  if (process.env.INTAKE_EMAIL_ENABLED !== "true" || !key || !from || /[\r\n]/.test(from) || !z.string().email().safeParse(to).success) return null;
  return { key, from, to };
}

export function buildIntakeEmail(input: IntakeEmailInput): EmailContent {
  const { body, caseId, caseNumber } = input;
  const attribution = body.attribution || {};
  const manual = attribution.medium === "manual";
  const heading = manual ? "Nueva consulta registrada en el CRM" : "Nueva consulta desde la web";
  const car = [body.vehicle.year, body.vehicle.make, body.vehicle.model].filter(Boolean).join(" ") || body.vehicle.raw || "Vehículo no informado";
  const services = { collision: "Reparación de colisión", body_paint: "Carrocería y pintura", insurance: "Consulta de seguro" };
  const date = new Intl.DateTimeFormat("es-US", {dateStyle:"long", timeStyle:"short",timeZone:"America/New_York"}).format(new Date(input.receivedAt));
  const sections: [string, [string, unknown][]][] = [
    ["Datos del cliente", [["Nombre",body.name],["Teléfono",body.phone],["Correo electrónico",body.email],["Idioma preferido",body.preferredLanguage === "es" ? "Español" : "Inglés"]]],
    ["Vehículo", [["Vehículo",car],["Datos tal como los escribió el cliente",body.vehicle.raw],["Año",body.vehicle.year],["Marca",body.vehicle.make],["Modelo",body.vehicle.model],["VIN",body.vehicle.vin]]],
    ["Consulta y daños", [["Servicio solicitado",services[body.intakeType]],["Descripción completa",body.description],["Zona del daño",body.damageArea],["¿Puede circular?",yesNo(body.drivable)],["Ubicación del vehículo",body.vehicleLocation]]],
    ["Seguro", [["Aseguradora",body.insuranceCompany],["¿Tiene un reclamo abierto?",yesNo(body.hasClaim)],["Número de reclamo / claim",body.claimNumber]]],
    ["Origen de la consulta", [["Fecha y hora (Pennsylvania)",date],["Número de caso",caseNumber],["Fuente",attribution.source || (manual ? "Carga manual" : "Sitio web")],["Medio",attribution.medium],["Página de entrada",attribution.landing],["Referencia",attribution.referrer],["Campaña",attribution.campaign],["UTM source",attribution.utm_source],["UTM medium",attribution.utm_medium],["UTM campaign",attribution.utm_campaign],["Identificador del envío",body.submissionId]]],
  ];
  const root = httpsUrl(process.env.CRM_PUBLIC_URL) || "https://www.nachoslegacy.online/";
  const crm = new URL("/collision-center", root); crm.searchParams.set("case",caseId);
  const phone = /^\+[1-9]\d{6,14}$/.test(body.phone || "") ? body.phone : null;
  const email = z.string().email().safeParse(body.email).success ? body.email : undefined;
  const button = (label: string, url: string) => `<a href="${escapeHtml(url)}" style="display:inline-block;margin:0 8px 10px 0;padding:12px 17px;background:#bb2728;border-radius:6px;color:#fff;text-decoration:none;font-weight:700;font-size:14px">${label}</a>`;
  const actions = [phone && button("Llamar al cliente",`tel:${phone}`), phone && button("Enviar SMS",`sms:${phone}`), email && button("Escribir al cliente",`mailto:${email}`), button("Ver consulta en el CRM",crm.href)].filter(Boolean).join("");
  const photos = body.photos.map((photo,i) => ({ url:httpsUrl(photo.url),label:`Foto ${i+1}`})).filter(photo=>photo.url);
  const text = [heading,"Nacho’s Legacy Body Shop",...sections.flatMap(([title,rows])=>["",title,...rows.map(([label,value])=>`${label}: ${present(value)}`)]),"","Fotos proporcionadas por el cliente",...(photos.length ? photos.map(photo=>`${photo.label}: ${photo.url}`) : ["No se adjuntaron fotos."]),"",`Ver consulta en el CRM: ${crm.href}`].join("\n");
  const content = sections.map(([title,rows])=>`<h2 style="font-size:17px;margin:26px 0 10px;color:#252525">${title}</h2><table role="presentation" style="width:100%;border-collapse:collapse">${rows.map(([label,value])=>`<tr><td style="width:35%;vertical-align:top;padding:9px 10px 9px 0;border-bottom:1px solid #eee;color:#656565;font-size:13px">${escapeHtml(label)}</td><td style="padding:9px 0;border-bottom:1px solid #eee;font-size:14px;color:#202020;white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(present(value))}</td></tr>`).join("")}</table>`).join("");
  const photoHtml = photos.length ? photos.map(photo=>`<p style="margin:10px 0"><a href="${escapeHtml(photo.url)}" style="color:#a72223;font-weight:600">Abrir ${photo.label.toLowerCase()}</a></p>`).join("") : "<p>No se adjuntaron fotos.</p>";
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f3f3f3;font-family:Arial,Helvetica,sans-serif;color:#202020"><div style="display:none;max-height:0;overflow:hidden">${escapeHtml(body.name)} · ${escapeHtml(car)} · ${escapeHtml(services[body.intakeType])}</div><table role="presentation" style="width:100%;border-collapse:collapse"><tr><td style="padding:24px 12px"><table role="presentation" style="width:100%;max-width:680px;margin:auto;border-collapse:collapse;background:#fff"><tr><td style="background:#141414;color:#fff;padding:28px 24px;border-top:4px solid #bb2728"><p style="font-size:11px;letter-spacing:2px;color:#ddd;margin:0 0 12px">NACHO’S LEGACY BODY SHOP</p><h1 style="font-size:26px;line-height:1.25;margin:0">${heading}</h1><p style="margin:12px 0 0;font-size:14px">${escapeHtml(body.name)} · ${escapeHtml(car)}</p></td></tr><tr><td style="padding:24px"><p style="font-size:15px;line-height:1.6;margin-top:0">Recibiste una nueva consulta. Estos son todos los datos proporcionados para que puedas contactar al cliente.</p>${actions}${content}<h2 style="font-size:17px;margin:26px 0 10px">Fotos del vehículo (${photos.length})</h2>${photoHtml}<p style="font-size:12px;color:#656565;line-height:1.6;margin-top:24px">La consulta ya está guardada en el CRM. También adjuntamos una copia de texto con toda la información. Si el cliente dejó su correo, podés responder directamente a este mensaje.</p></td></tr><tr><td style="padding:18px 24px;background:#f8f8f8;color:#777;font-size:11px">Aviso automático de una consulta nueva · Nacho’s Legacy Body Shop</td></tr></table></td></tr></table></body></html>`;
  return {subject:cleanHeader(`${heading}: ${body.name} · ${car}`).slice(0,240),html,text,...(email ? {reply_to:email} : {}),attachments:[{filename:`consulta-${caseId}.txt`,content:Buffer.from(text,"utf8").toString("base64")}]};
}

export async function sendIntakeEmail(message: EmailContent & {from:string;to:string[]}, key: string, idempotencyKey: string) {
  const response = await fetch("https://api.resend.com/emails", {method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json","Idempotency-Key":idempotencyKey},body:JSON.stringify(message),signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error(`Email provider returned HTTP ${response.status}`);
  const result = await response.json() as {id?:string};
  if (!result.id) throw new Error("Email provider did not acknowledge the message");
  return result.id;
}
