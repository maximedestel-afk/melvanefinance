import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/queries";
import { isVrPlatformConfigured } from "@/lib/vrplatform";

export const dynamic = "force-dynamic";

// TEMPORAIRE — la ligne de remboursement "Remboursement canapé-lit CALIFE"
// (12PER, déc. 2026, +1328,98€) n'apparaît toujours pas dans Facturation
// clients après avoir retiré le filtre de signe ET ajouté un filtre
// listingId != null. On dump l'écriture brute (TOUS les champs) pour voir
// exactement party/listingId/account/centTotal tels que VRPlatform les
// renvoie, sans aucune transformation de notre côté.
const API_BASE_URL = "https://api.vrplatform.app";

async function vrPlatformFetchRaw(path: string, params: Record<string, string>): Promise<unknown> {
  const apiKey = process.env.VRPLATFORM_API_KEY;
  const teamId = process.env.VRPLATFORM_TEAM_ID;
  if (!apiKey || !teamId) throw new Error("VRPlatform n'est pas configuré.");
  const url = new URL(path, API_BASE_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { headers: { "x-api-key": apiKey, "x-team-id": teamId }, cache: "no-store" });
  const text = await response.text();
  if (!response.ok) throw new Error(`VRPlatform ${response.status}: ${text}`);
  return JSON.parse(text);
}

interface VrJournalEntriesResponse {
  data: Record<string, unknown>[];
  pagination: { page: number; totalPage: number };
}

export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Non authentifié." }, { status: 401 });
  if (profile.role !== "admin") return NextResponse.json({ error: "Réservé aux administrateurs." }, { status: 403 });
  if (!isVrPlatformConfigured()) {
    return NextResponse.json({ error: "VRPlatform n'est pas configuré sur ce déploiement." }, { status: 500 });
  }

  const results: Record<string, unknown> = {};
  for (const term of ["CALIFE", "canapé", "canape", "Remboursement"]) {
    try {
      const res = (await vrPlatformFetchRaw("/reports/journal-entries", {
        search: term,
        limit: "50",
        page: "1",
      })) as VrJournalEntriesResponse;
      results[term] = res.data;
    } catch (err) {
      results[term] = { error: err instanceof Error ? err.message : String(err) };
    }
  }

  return NextResponse.json(results, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
