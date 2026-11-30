import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getPropertyCheckoutsForMonths, isVrPlatformConfigured } from "@/lib/vrplatform";
import { getGuestyCustomFieldCleaningPrice, isGuestyConfigured, mapWithGuestyConcurrency } from "@/lib/guesty";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Lien public (pas de connexion, pas de token) pour Sweep It, voir
// app/cleaning/page.tsx — accessible à quiconque a l'URL. Ne renvoie que
// ce que Sweep It doit voir : bien, dates de check-out, prix ménage et
// produit — "custom field" (Guesty) uniquement, jamais le prix "standard"
// Guesty ni la colonne Différence (usage interne M.G.B).
const SWEEP_IT_PROVIDER_NAME = "Sweep It";

function normalizeProviderName(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

interface SweepItProperty {
  id: string;
  reference: string;
  extraVrplatformReferences: string[];
}

/** Même structure que listPropertiesForFinance (lib/queries.ts), mais au
 * client service_role (pas de session utilisateur sur ce lien public) et
 * limitée aux biens du prestataire ciblé. */
async function listSweepItProperties(): Promise<SweepItProperty[]> {
  const supabase = createAdminClient();
  const [{ data: providers, error: providersError }, { data: properties, error: propertiesError }] = await Promise.all([
    supabase.from("cleaning_providers").select("id, name"),
    supabase.from("properties").select("id, reference"),
  ]);
  if (providersError) throw providersError;
  if (propertiesError) throw propertiesError;

  const sweepIt = (providers ?? []).find((p) => normalizeProviderName(p.name ?? "") === normalizeProviderName(SWEEP_IT_PROVIDER_NAME));
  if (!sweepIt) return [];

  const { data: propertyData, error: propertyDataError } = await supabase
    .from("property_data")
    .select("property_id, cleaning_provider_id")
    .eq("cleaning_provider_id", sweepIt.id);
  if (propertyDataError) throw propertyDataError;

  const sweepItPropertyIds = new Set((propertyData ?? []).map((d) => d.property_id));
  const matchingProperties = (properties ?? []).filter((p) => sweepItPropertyIds.has(p.id));
  if (matchingProperties.length === 0) return [];

  const { data: settings, error: settingsError } = await supabase
    .from("property_finance_settings")
    .select("property_id, extra_vrplatform_references")
    .in(
      "property_id",
      matchingProperties.map((p) => p.id)
    );
  if (settingsError) throw settingsError;
  const settingsByProperty = new Map((settings ?? []).map((s) => [s.property_id, s]));

  return matchingProperties.map((p) => ({
    id: p.id,
    reference: p.reference,
    extraVrplatformReferences: settingsByProperty.get(p.id)?.extra_vrplatform_references ?? [],
  }));
}

export async function GET(request: Request) {
  const searchParams = new URL(request.url).searchParams;
  if (!isVrPlatformConfigured()) {
    return NextResponse.json({ error: "VRPlatform n'est pas configuré sur ce déploiement." }, { status: 500 });
  }

  const year = Number.parseInt(searchParams.get("year") ?? "", 10);
  const months = (searchParams.get("months") ?? "")
    .split(",")
    .map((m) => Number.parseInt(m.trim(), 10))
    .filter((m) => Number.isInteger(m) && m >= 1 && m <= 12);
  if (!Number.isInteger(year) || months.length === 0) {
    return NextResponse.json({ error: "Année ou mois invalide." }, { status: 400 });
  }

  try {
    const properties = await listSweepItProperties();
    if (properties.length === 0) {
      return NextResponse.json({ year, months, rows: [] }, { headers: { "Cache-Control": "no-store, max-age=0" } });
    }

    const checkoutResults = await getPropertyCheckoutsForMonths(
      properties.map((p) => ({
        propertyId: p.id,
        reference: p.reference,
        name: null,
        rentType: null,
        rentAmount: null,
        commissionPercent: null,
        extraVrplatformReferences: p.extraVrplatformReferences,
      })),
      year,
      months,
      false // pas besoin de alreadyRecordedDescriptions sur ce lien public
    );

    const rows = isGuestyConfigured()
      ? await mapWithGuestyConcurrency(
          checkoutResults,
          async (r) => {
            let cleaningFeeCustomField: number | null = null;
            if (r.guestyListingId) {
              try {
                cleaningFeeCustomField = await getGuestyCustomFieldCleaningPrice(r.guestyListingId);
              } catch {
                cleaningFeeCustomField = null;
              }
            }
            const checkoutCount = r.checkoutDates.length;
            return {
              reference: r.reference,
              checkoutDates: r.checkoutDates,
              checkoutCount,
              cleaningFeeCustomField,
              productCustom: cleaningFeeCustomField != null ? checkoutCount * cleaningFeeCustomField : null,
            };
          },
          // Sweep It couvre ~la moitié du parc (33 biens sur ~63) — getGuestyCustomFieldCleaningPrice
          // (un seul appel Guesty, pas deux comme getGuestyCleaningPrices) à cette
          // concurrence reste sous le délai max de la fonction (60s), testé en direct.
          8
        )
      : checkoutResults.map((r) => ({
          reference: r.reference,
          checkoutDates: r.checkoutDates,
          checkoutCount: r.checkoutDates.length,
          cleaningFeeCustomField: null,
          productCustom: null,
        }));

    return NextResponse.json({ year, months, rows }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Erreur inconnue." }, { status: 502 });
  }
}
