import { CleaningProviderClient } from "../CleaningProviderClient";

export const dynamic = "force-dynamic";

// Lien public pour Sweep It — pas de connexion, pas de token : accessible
// à quiconque a l'URL. Voir app/api/cleaning-provider/route.ts.
export default function CleaningProviderPage() {
  return <CleaningProviderClient />;
}
