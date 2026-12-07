import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/queries";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// TEMPORAIRE — recherche un propriétaire par nom (property_owner.last_name/
// first_name) pour retrouver son bien et sa config actuelle (rent_type,
// commission_percent, rent_amount, lease_start_date), avant de simuler ce
// qu'il aurait touché sous un autre modèle.
export async function GET(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Non authentifié." }, { status: 401 });
  if (profile.role !== "admin") return NextResponse.json({ error: "Réservé aux administrateurs." }, { status: 403 });

  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase();
  if (!q) return NextResponse.json({ error: "Paramètre 'q' requis." }, { status: 400 });

  const supabase = createAdminClient();
  const [{ data: owners, error: ownersError }, { data: properties, error: propertiesError }] = await Promise.all([
    supabase
      .from("property_owner")
      .select(
        "property_id, last_name, first_name, email, rent_type, rent_amount, charges_amount, commission_percent, lease_start_date, lease_rent_free_period"
      ),
    supabase.from("properties").select("id, reference, name, tags"),
  ]);
  if (ownersError) return NextResponse.json({ error: ownersError.message }, { status: 500 });
  if (propertiesError) return NextResponse.json({ error: propertiesError.message }, { status: 500 });

  const matching = (owners ?? []).filter(
    (o) => `${o.last_name ?? ""} ${o.first_name ?? ""}`.toLowerCase().includes(q) ||
      `${o.first_name ?? ""} ${o.last_name ?? ""}`.toLowerCase().includes(q)
  );

  const propertyById = new Map((properties ?? []).map((p) => [p.id, p]));
  const results = matching.map((o) => ({
    property: propertyById.get(o.property_id) ?? null,
    owner: o,
  }));

  return NextResponse.json({ query: q, count: results.length, results }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
