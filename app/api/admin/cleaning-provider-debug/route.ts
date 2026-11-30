import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { getPropertyCheckoutsForMonths, isVrPlatformConfigured } from "@/lib/vrplatform";
import { getGuestyCustomFieldCleaningPrice, isGuestyConfigured, mapWithGuestyConcurrency } from "@/lib/guesty";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// TEMPORAIRE — le lien public /cleaning (app/api/cleaning-provider/route.ts)
// renvoie "Impossible de charger les ménages." côté client (erreur réseau/
// JSON invalide, pas data.error). Ce diagnostic admin reproduit exactement
// les mêmes étapes, avec le détail de chaque étape et le statut HTTP réel,
// pour voir où ça casse (Supabase, VRPlatform, Guesty, ou un timeout).
const SWEEP_IT_PROVIDER_NAME = "Sweep It";

function normalizeProviderName(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

export async function GET(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Non authentifié." }, { status: 401 });
  if (profile.role !== "admin") return NextResponse.json({ error: "Réservé aux administrateurs." }, { status: 403 });

  const searchParams = new URL(request.url).searchParams;
  const year = Number.parseInt(searchParams.get("year") ?? String(new Date().getFullYear()), 10);
  const months = (searchParams.get("months") ?? String(new Date().getMonth() + 1))
    .split(",")
    .map((m) => Number.parseInt(m.trim(), 10))
    .filter((m) => Number.isInteger(m) && m >= 1 && m <= 12);

  const steps: Record<string, unknown> = { year, months, isVrPlatformConfigured: isVrPlatformConfigured(), isGuestyConfigured: isGuestyConfigured() };

  try {
    const supabase = createAdminClient();
    const [{ data: providers, error: providersError }, { data: properties, error: propertiesError }] = await Promise.all([
      supabase.from("cleaning_providers").select("id, name"),
      supabase.from("properties").select("id, reference"),
    ]);
    steps.providersError = providersError?.message ?? null;
    steps.propertiesError = propertiesError?.message ?? null;
    steps.allProviders = providers;

    const sweepIt = (providers ?? []).find((p) => normalizeProviderName(p.name ?? "") === normalizeProviderName(SWEEP_IT_PROVIDER_NAME));
    steps.sweepItFound = !!sweepIt;
    steps.sweepItId = sweepIt?.id ?? null;
    if (!sweepIt) return NextResponse.json(steps);

    const { data: propertyData, error: propertyDataError } = await supabase
      .from("property_data")
      .select("property_id, cleaning_provider_id")
      .eq("cleaning_provider_id", sweepIt.id);
    steps.propertyDataError = propertyDataError?.message ?? null;
    const sweepItPropertyIds = new Set((propertyData ?? []).map((d) => d.property_id));
    const matchingProperties = (properties ?? []).filter((p) => sweepItPropertyIds.has(p.id));
    steps.matchingPropertiesCount = matchingProperties.length;
    steps.matchingPropertyReferences = matchingProperties.map((p) => p.reference);
    if (matchingProperties.length === 0) return NextResponse.json(steps);

    // ?step=supabase arrête ici (avant VRPlatform/Guesty) — pour isoler par
    // dichotomie où ça bloque sans attendre toute la chaîne à chaque essai.
    const step = searchParams.get("step") ?? "full";
    if (step === "supabase") return NextResponse.json(steps);

    const { data: settings, error: settingsError } = await supabase
      .from("property_finance_settings")
      .select("property_id, extra_vrplatform_references")
      .in(
        "property_id",
        matchingProperties.map((p) => p.id)
      );
    steps.settingsError = settingsError?.message ?? null;
    const settingsByProperty = new Map((settings ?? []).map((s) => [s.property_id, s]));

    const sweepItProperties = matchingProperties.map((p) => ({
      id: p.id,
      reference: p.reference,
      extraVrplatformReferences: settingsByProperty.get(p.id)?.extra_vrplatform_references ?? [],
    }));

    const t0 = Date.now();
    const checkoutResults = await getPropertyCheckoutsForMonths(
      sweepItProperties.map((p) => ({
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
      false
    );
    steps.checkoutsDurationMs = Date.now() - t0;
    if (step === "vrplatform") return NextResponse.json(steps);
    steps.checkoutResults = checkoutResults.map((r) => ({
      reference: r.reference,
      guestyListingId: r.guestyListingId,
      checkoutCount: r.checkoutDates.length,
      notFoundReferences: r.notFoundReferences,
    }));

    if (isGuestyConfigured()) {
      const t1 = Date.now();
      try {
        const rows = await mapWithGuestyConcurrency(
          checkoutResults,
          async (r) => {
            if (!r.guestyListingId) return { reference: r.reference, cleaningFeeCustomField: null, error: "no guestyListingId" };
            try {
              const cleaningFeeCustomField = await getGuestyCustomFieldCleaningPrice(r.guestyListingId);
              return { reference: r.reference, cleaningFeeCustomField, error: null };
            } catch (err) {
              return { reference: r.reference, cleaningFeeCustomField: null, error: err instanceof Error ? err.message : String(err) };
            }
          },
          8
        );
        steps.guestyDurationMs = Date.now() - t1;
        steps.guestyRows = rows;
      } catch (err) {
        steps.guestyFatalError = err instanceof Error ? err.message : String(err);
      }
    }

    return NextResponse.json(steps, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (err) {
    steps.fatalError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return NextResponse.json(steps, { status: 200 });
  }
}
