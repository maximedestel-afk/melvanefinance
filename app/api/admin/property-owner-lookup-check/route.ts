import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/queries";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// TEMPORAIRE — avant de configurer un loyer mensuel pour 47STSAUV, on
// vérifie l'état actuel (le bien existe-t-il, a-t-il déjà une ligne
// property_owner avec un propriétaire identifié ?) pour ne pas écraser des
// données déjà en place sans le savoir.
export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Non authentifié." }, { status: 401 });
  if (profile.role !== "admin") return NextResponse.json({ error: "Réservé aux administrateurs." }, { status: 403 });

  const supabase = createAdminClient();
  const { data: property, error: propertyError } = await supabase
    .from("properties")
    .select("id, reference, name, tags")
    .ilike("reference", "47STSAUV")
    .maybeSingle();
  if (propertyError) return NextResponse.json({ error: propertyError.message }, { status: 500 });
  if (!property) return NextResponse.json({ error: "Bien '47STSAUV' introuvable dans la table properties." }, { status: 404 });

  const { data: owner, error: ownerError } = await supabase
    .from("property_owner")
    .select("*")
    .eq("property_id", property.id)
    .maybeSingle();
  if (ownerError) return NextResponse.json({ error: ownerError.message }, { status: 500 });

  const { data: settings, error: settingsError } = await supabase
    .from("property_finance_settings")
    .select("*")
    .eq("property_id", property.id)
    .maybeSingle();
  if (settingsError) return NextResponse.json({ error: settingsError.message }, { status: 500 });

  return NextResponse.json(
    { property, owner, settings },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}
