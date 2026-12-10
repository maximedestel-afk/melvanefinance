import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/queries";
import { getPropertyAddressesByReference, isVrPlatformConfigured } from "@/lib/vrplatform";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Adresse Guesty de biens donnés — ?references=12PER,55PRO — utilisé par
 * l'export PDF de Facturation clients pour afficher l'adresse du bien sur
 * chaque facture. */
export async function GET(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Non authentifié." }, { status: 401 });
  if (profile.role !== "admin") return NextResponse.json({ error: "Réservé aux administrateurs." }, { status: 403 });
  if (!isVrPlatformConfigured()) {
    return NextResponse.json({ error: "VRPlatform n'est pas configuré sur ce déploiement." }, { status: 500 });
  }

  const searchParams = new URL(request.url).searchParams;
  const references = (searchParams.get("references") ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
  if (references.length === 0) {
    return NextResponse.json({ error: "Paramètre 'references' requis." }, { status: 400 });
  }

  try {
    const addressesByReference = await getPropertyAddressesByReference(references);
    return NextResponse.json(
      { addresses: Object.fromEntries(addressesByReference) },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Erreur Guesty inconnue." },
      { status: 502 }
    );
  }
}
