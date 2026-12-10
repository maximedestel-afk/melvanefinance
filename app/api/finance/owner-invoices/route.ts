import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/queries";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BUCKET = "owner-invoices";

async function requireAdmin() {
  const profile = await getCurrentProfile();
  if (!profile) return { error: NextResponse.json({ error: "Non authentifié." }, { status: 401 }) };
  if (profile.role !== "admin") return { error: NextResponse.json({ error: "Réservé aux administrateurs." }, { status: 403 }) };
  return { error: null };
}

/** Registre des factures Facturation clients déjà générées — une ligne par
 * (bien, année, mois), mise à jour (pas dupliquée) si régénérée, pour
 * savoir quel bien a déjà été facturé sur la période et si c'est payé. */

export async function GET(request: Request) {
  const { error } = await requireAdmin();
  if (error) return error;

  const searchParams = new URL(request.url).searchParams;
  const year = Number.parseInt(searchParams.get("year") ?? "", 10);
  const months = searchParams.get("months") ?? "";
  if (!Number.isInteger(year) || !months) {
    return NextResponse.json({ error: "Paramètres 'year' et 'months' requis." }, { status: 400 });
  }

  const supabase = createAdminClient();
  const { data, error: dbError } = await supabase
    .from("owner_invoices")
    .select("*")
    .eq("year", year)
    .eq("months", months);
  if (dbError) return NextResponse.json({ error: dbError.message }, { status: 500 });

  return NextResponse.json({ invoices: data ?? [] }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}

export async function POST(request: Request) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await request.json();
  const propertyReference = typeof body.propertyReference === "string" ? body.propertyReference : null;
  const year = typeof body.year === "number" ? body.year : null;
  const months = typeof body.months === "string" ? body.months : null;
  const invoiceRef = typeof body.invoiceRef === "string" ? body.invoiceRef : null;
  const issueDate = typeof body.issueDate === "string" ? body.issueDate : null;
  const chargesCents = typeof body.chargesCents === "number" ? body.chargesCents : null;
  const refundsCents = typeof body.refundsCents === "number" ? body.refundsCents : null;
  const totalCents = typeof body.totalCents === "number" ? body.totalCents : null;
  const vatRatePercent = typeof body.vatRatePercent === "number" ? body.vatRatePercent : null;
  const stripeLink = typeof body.stripeLink === "string" && body.stripeLink.trim() ? body.stripeLink.trim() : null;
  const htmlContent = typeof body.htmlContent === "string" && body.htmlContent.trim() ? body.htmlContent : null;
  if (
    !propertyReference ||
    year === null ||
    !months ||
    !invoiceRef ||
    !issueDate ||
    chargesCents === null ||
    refundsCents === null ||
    totalCents === null ||
    vatRatePercent === null
  ) {
    return NextResponse.json({ error: "Paramètres manquants ou invalides." }, { status: 400 });
  }

  const supabase = createAdminClient();

  // On préserve paid/paid_at d'une éventuelle facture déjà enregistrée pour
  // ce bien/cette période (régénérer la facture ne doit pas la "dé-payer").
  const { data: existing, error: lookupError } = await supabase
    .from("owner_invoices")
    .select("id, paid, paid_at, file_path")
    .eq("property_reference", propertyReference)
    .eq("year", year)
    .eq("months", months)
    .maybeSingle();
  if (lookupError) return NextResponse.json({ error: lookupError.message }, { status: 500 });

  // Snapshot HTML de la facture telle que générée (lignes incluses, lien
  // Stripe, montants figés) — chemin déterministe par bien/période, écrasé
  // si la facture est régénérée (pas d'historique de versions).
  let filePath = existing?.file_path ?? null;
  if (htmlContent) {
    filePath = `${year}/${months}/${propertyReference}.html`;
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(filePath, htmlContent, {
      contentType: "text/html; charset=utf-8",
      upsert: true,
    });
    if (uploadError) return NextResponse.json({ error: `Upload échoué : ${uploadError.message}` }, { status: 500 });
  }

  const row = {
    ...(existing ? { id: existing.id } : {}),
    property_reference: propertyReference,
    year,
    months,
    invoice_ref: invoiceRef,
    issue_date: issueDate,
    charges_cents: chargesCents,
    refunds_cents: refundsCents,
    total_cents: totalCents,
    vat_rate_percent: vatRatePercent,
    stripe_link: stripeLink,
    file_path: filePath,
    paid: existing?.paid ?? false,
    paid_at: existing?.paid_at ?? null,
    updated_at: new Date().toISOString(),
  };

  const { data: saved, error: dbError } = await supabase
    .from("owner_invoices")
    .upsert(row, { onConflict: "property_reference,year,months" })
    .select("*")
    .single();
  if (dbError) return NextResponse.json({ error: dbError.message }, { status: 500 });

  return NextResponse.json({ invoice: saved });
}

export async function PUT(request: Request) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await request.json();
  const id = typeof body.id === "string" ? body.id : null;
  const paid = typeof body.paid === "boolean" ? body.paid : null;
  if (!id || paid === null) {
    return NextResponse.json({ error: "id ou paid invalide." }, { status: 400 });
  }

  const supabase = createAdminClient();
  const { data: updated, error: dbError } = await supabase
    .from("owner_invoices")
    .update({ paid, paid_at: paid ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single();
  if (dbError) return NextResponse.json({ error: dbError.message }, { status: 500 });

  return NextResponse.json({ invoice: updated });
}
