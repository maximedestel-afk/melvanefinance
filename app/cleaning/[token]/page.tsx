import { CleaningProviderClient } from "../../CleaningProviderClient";

export const dynamic = "force-dynamic";

/** Lien public pour Sweep It — pas de connexion, l'accès est vérifié
 * uniquement par le token dans l'URL (SWEEP_IT_ACCESS_TOKEN, variable
 * d'env). Voir app/api/cleaning-provider/route.ts pour le même contrôle
 * côté données. */
export default async function CleaningProviderPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const expectedToken = process.env.SWEEP_IT_ACCESS_TOKEN;

  if (!expectedToken || token !== expectedToken) {
    return (
      <div className="mx-auto flex min-h-[50vh] max-w-lg items-center justify-center px-4 py-16 text-center">
        <p className="text-[15px] text-[#6e6e73]">Lien invalide.</p>
      </div>
    );
  }

  return <CleaningProviderClient token={token} />;
}
