import { NextResponse } from "next/server";
import { getCurrentProfile, listPropertiesForFinance } from "@/lib/queries";
import { getPortfolioMonthlyFinancials, isVrPlatformConfigured } from "@/lib/vrplatform";
import { computeFixedRentForMonthCents } from "@/lib/bail";

export const dynamic = "force-dynamic";

// TEMPORAIRE — simule ce que Fabien Meinstein (12PER, 55PRO) aurait touché
// en fixe + variable à 25% au lieu de son loyer fixe actuel, mois par mois
// depuis le début de son bail (2026-10-26/27).
const REFERENCES = ["12PER", "55PRO"];
const YEAR = 2026;
const MONTHS = [10, 11, 12];
const SIMULATED_COMMISSION_PERCENT = 25;

export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Non authentifié." }, { status: 401 });
  if (profile.role !== "admin") return NextResponse.json({ error: "Réservé aux administrateurs." }, { status: 403 });
  if (!isVrPlatformConfigured()) {
    return NextResponse.json({ error: "VRPlatform n'est pas configuré sur ce déploiement." }, { status: 500 });
  }

  try {
    const allProperties = await listPropertiesForFinance();
    const properties = allProperties.filter((p) => REFERENCES.includes(p.reference));
    if (properties.length === 0) {
      return NextResponse.json({ error: "Biens introuvables." }, { status: 404 });
    }

    const results = await getPortfolioMonthlyFinancials(
      properties.map((p) => ({
        propertyId: p.id,
        reference: p.reference,
        name: p.name,
        rentType: p.rentType,
        rentAmount: p.rentAmount,
        commissionPercent: p.commissionPercent,
        extraVrplatformReferences: p.extraVrplatformReferences,
        rentAmountEuros: p.rentAmountEuros,
        chargesAmountEuros: p.chargesAmountEuros,
        leaseStartDate: p.leaseStartDate,
        leaseRentFreePeriodText: p.leaseRentFreePeriodText,
      }))
    , YEAR);

    const propertyByReference = new Map(properties.map((p) => [p.reference, p]));

    const output = results.map((r) => {
      const property = propertyByReference.get(r.reference);
      const monthsOut = MONTHS.map((month) => {
        const m = r.months.find((x) => x.month === month);
        const netCommissionableRevenueCents = m ? m.rentsCents - m.channelFeesCents : null;
        const actualFixedRentCents =
          property && r.fixedRentAmountCents != null
            ? computeFixedRentForMonthCents(
                r.leaseStartDate,
                r.leaseRentFreePeriodText,
                r.rentAmountEuros,
                r.chargesAmountEuros,
                r.fixedRentAmountCents,
                YEAR,
                month
              ) ?? r.fixedRentAmountCents
            : null;
        const simulatedFixeVariableCents =
          netCommissionableRevenueCents != null
            ? Math.round((netCommissionableRevenueCents * (100 - SIMULATED_COMMISSION_PERCENT)) / 100)
            : null;
        return {
          month,
          rentsCents: m?.rentsCents ?? null,
          channelFeesCents: m?.channelFeesCents ?? null,
          netCommissionableRevenueCents,
          actualFixedRentCents,
          simulatedFixeVariableCents,
          diffCents:
            actualFixedRentCents != null && simulatedFixeVariableCents != null
              ? simulatedFixeVariableCents - actualFixedRentCents
              : null,
        };
      });
      return {
        reference: r.reference,
        leaseStartDate: r.leaseStartDate,
        leaseRentFreePeriodText: r.leaseRentFreePeriodText,
        fixedRentAmountCents: r.fixedRentAmountCents,
        months: monthsOut,
      };
    });

    return NextResponse.json({ output }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Erreur inconnue." }, { status: 502 });
  }
}
