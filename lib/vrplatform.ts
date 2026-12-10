// Intégration VRPlatform pour l'analyse financière du portefeuille — reprend
// le même calcul que l'onglet Finances de M.G.B (Rents, Channel Fees, Net
// Commissionable Revenue, taux de remplissage), étendu pour travailler sur
// tous les biens et plusieurs années à la fois. Appelle directement l'API
// VRPlatform (https://api.vrplatform.app) avec une clé d'API "Team or
// partner backend" (x-api-key + x-team-id) — jamais depuis le client.

import { getGuestyListing, mapWithGuestyConcurrency } from "./guesty";

const API_BASE_URL = "https://api.vrplatform.app";
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function isVrPlatformConfigured(): boolean {
  return !!process.env.VRPLATFORM_API_KEY && !!process.env.VRPLATFORM_TEAM_ID;
}

async function vrPlatformFetch<T>(path: string, query: Record<string, string>): Promise<T> {
  const apiKey = process.env.VRPLATFORM_API_KEY;
  const teamId = process.env.VRPLATFORM_TEAM_ID;
  if (!apiKey || !teamId) {
    throw new Error("VRPlatform n'est pas configuré (VRPLATFORM_API_KEY / VRPLATFORM_TEAM_ID manquants).");
  }

  const url = new URL(path, API_BASE_URL);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

  const response = await fetch(url, {
    headers: { "x-api-key": apiKey, "x-team-id": teamId },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`VRPlatform a répondu ${response.status} sur ${path}.`);
  }
  return response.json() as Promise<T>;
}

interface VrPlatformExpenseAccountsResponse {
  data: { name: string; status: string }[];
  pagination: { page: number; totalPage: number };
}

/** Noms des comptes de dépense (classification "expense", type "ledger")
 * actifs de l'équipe — utilisé pour peupler le choix de compte dans le
 * convertisseur CSV (onglet Convertisseur), plutôt que de faire deviner un
 * nom de compte exact à l'utilisateur. */
export async function listExpenseAccountNames(): Promise<string[]> {
  const names: string[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformExpenseAccountsResponse>("/accounts", {
      classification: "expense",
      type: "ledger",
      status: "active",
      limit: "250",
      page: String(page),
    });
    for (const account of res.data) names.push(account.name);
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return names.sort((a, b) => a.localeCompare(b, "fr"));
}

interface VrPlatformAccountIdsResponse {
  // "classification" n'est pas un champ racine mais imbriqué sous
  // category.classification (confirmé en direct via /api/admin/
  // vrplatform-accounts-check) — le filtre `classification=expense` en
  // paramètre de requête ne donnait pas le bon résultat (excluait
  // Housekeeping), d'où le filtrage ici sur category.classification plutôt
  // que de faire confiance à ce paramètre.
  data: { id: string; category?: { classification?: string } }[];
  pagination: { page: number; totalPage: number };
}

/** IDs de tous les comptes dont category.classification = "expense", actifs
 * de l'équipe, UNIS à EXPENSE_ACCOUNT_IDS — category.classification="expense"
 * seul manque certains comptes pourtant bien des dépenses (ex: Housekeeping,
 * dont la classification VRPlatform n'est apparemment pas "expense" malgré
 * son usage réel), d'où l'union avec le sous-ensemble curé à la main plutôt
 * que de ne garder que l'un ou l'autre. */
async function listAllAccountIds(): Promise<string[]> {
  const ids = new Set<string>(EXPENSE_ACCOUNT_IDS);
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformAccountIdsResponse>("/accounts", {
      status: "active",
      limit: "250",
      page: String(page),
    });
    for (const account of res.data) {
      if (account.category?.classification === "expense") ids.add(account.id);
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return Array.from(ids);
}

interface VrPlatformContactsResponse {
  data: { id: string; name: string | null; email: string | null }[];
  pagination: { page: number; totalPage: number };
}

export type VendorExpensePaidStatus = "unpaid" | "underpaid" | "overpaid" | "paid";

/** Une ligne de facture (bien + catégorie), résolue via
 * /reports/journal-entries (voir getJournalEntryLinesForTransactions) — une
 * facture peut couvrir plusieurs biens/catégories à la fois (ex: une
 * intervention facturée sur plusieurs biens d'un coup), d'où l'éclatement
 * par ligne plutôt que par facture. */
export interface VendorExpenseLine {
  transactionId: string;
  date: string;
  description: string;
  listingRef: string | null;
  accountName: string;
  cents: number;
  paidStatus: VendorExpensePaidStatus;
  /** Référence de la transaction (ex: "EXP-0IV-95AH-A4N"). */
  shortRef: string | null;
  /** Référence du relevé bancaire rapproché qui a réglé cette dépense (son
   * champ Reference, ex: "wise-2026-11-02-sweepit-imported-0111-119983",
   * pas sa Description) — résolue via la liste des transactions que CE
   * relevé dit avoir réglées
   * (reconciliation.transactions[], voir getPaidBankRecordReferences), pas
   * via payment.bankRecordIds de la transaction elle-même : vérifié en live,
   * ce dernier reste vide même quand le relevé bancaire est "Matched" (le
   * rapprochement bancaire et le statut de paiement de la facture sont deux
   * choses distinctes côté VRPlatform). Null si pas encore rapproché. */
  paymentReference: string | null;
}

interface VrPlatformTransactionsResponse {
  data: { id: string; date: string; description: string; amount: number; shortRef: string | null }[];
  pagination: { page: number; totalPage: number };
}

interface VendorExpenseTransactionRaw {
  id: string;
  date: string;
  description: string;
  amountCents: number;
  paidStatus: VendorExpensePaidStatus;
  shortRef: string | null;
}

async function getVendorExpenseTransactionsByStatus(
  contactId: string,
  dateRange: string,
  paidStatus: VendorExpensePaidStatus
): Promise<VendorExpenseTransactionRaw[]> {
  const results: VendorExpenseTransactionRaw[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformTransactionsResponse>("/transactions", {
      type: "expense",
      contactId,
      dateRange,
      paidStatus,
      limit: "250",
      page: String(page),
      sort: "-date",
    });
    for (const t of res.data) {
      results.push({
        id: t.id,
        date: t.date,
        description: t.description,
        // Garde le signe réel de VRPlatform — un remboursement/avoir
        // (ex: "ECI Refund", importé avec un Applied amount négatif) doit
        // rester négatif ici, sinon impossible de le distinguer d'une
        // vraie dépense dans l'onglet Supplier.
        amountCents: t.amount,
        paidStatus,
        shortRef: t.shortRef,
      });
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return results;
}

interface VrPlatformBankRecordsResponse {
  data: {
    id: string;
    description: string | null;
    uniqueRef: string | null;
    reconciliation?: { status: string; transactions?: { id: string }[] } | null;
  }[];
  pagination: { page: number; totalPage: number };
}

/** Élargit un filtre de date VRPlatform ("YYYY", "YYYY-MM" ou
 * "YYYY-MM-DD...YYYY-MM-DD") d'un nombre de jours avant/après — un paiement
 * groupé arrive typiquement après la période des dépenses qu'il règle (ex:
 * payé début novembre pour des dépenses d'octobre), donc chercher le relevé
 * bancaire sur la même période exacte que les dépenses le rate. */
function widenDateFilter(dateFilter: string, paddingDaysBefore: number, paddingDaysAfter: number): string {
  let start: string;
  let end: string;
  if (dateFilter.includes("...")) {
    [start, end] = dateFilter.split("...");
  } else if (/^\d{4}-\d{2}$/.test(dateFilter)) {
    const [y, m] = dateFilter.split("-").map(Number);
    start = `${dateFilter}-01`;
    end = `${dateFilter}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  } else if (/^\d{4}$/.test(dateFilter)) {
    start = `${dateFilter}-01-01`;
    end = `${dateFilter}-12-31`;
  } else {
    return dateFilter;
  }
  const startDate = new Date(`${start}T00:00:00Z`);
  startDate.setUTCDate(startDate.getUTCDate() - paddingDaysBefore);
  const endDate = new Date(`${end}T00:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() + paddingDaysAfter);
  return `${startDate.toISOString().slice(0, 10)}...${endDate.toISOString().slice(0, 10)}`;
}

/** Référence (uniqueRef, sinon description) du relevé bancaire rapproché
 * pour chaque transaction donnée — en passant par les relevés bancaires
 * "paid" de la période (élargie, voir widenDateFilter) plutôt que par
 * transaction.payment.bankRecordIds (voir le commentaire sur
 * VendorExpenseLine.paymentReference), puisque c'est le relevé qui liste
 * les transactions qu'il a réglées (reconciliation.transactions[]), pas
 * l'inverse. Dégradation silencieuse : une facture sans relevé résolu
 * retombe sur son shortRef (voir getVendorExpenses). */
async function getPaidBankRecordReferences(
  transactionIds: Set<string>,
  dateRange: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (transactionIds.size === 0) return map;
  const widenedDateRange = widenDateFilter(dateRange, 30, 60);
  try {
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformBankRecordsResponse>("/bank-records", {
        dateRange: widenedDateRange,
        reconcileStatus: "paid",
        limit: "250",
        page: String(page),
      });
      for (const record of res.data) {
        const matched = record.reconciliation?.transactions ?? [];
        if (matched.length === 0) continue;
        const ref = record.uniqueRef ?? record.description;
        if (!ref) continue;
        for (const m of matched) {
          if (transactionIds.has(m.id)) map.set(m.id, ref);
        }
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
  }
  return map;
}

// Nombre d'IDs de transaction par requête /reports/journal-entries, même
// logique que ACCOUNT_ID_CHUNK_SIZE — reste sous la longueur d'URL maximale.
const TRANSACTION_ID_CHUNK_SIZE = 25;

interface VrPlatformJournalEntryLineResponse {
  data: {
    transactionId?: string;
    account?: { name: string } | null;
    /** ID du listing — pas un objet {id,name} imbriqué, il faut le
     * résoudre via listVrPlatformListings() (vérifié live, voir
     * app/api/admin/supplier-journal-entries-check). */
    listingId?: string;
    centTotal: number;
    /** Line Description de la ligne de facture (distincte de la
     * Description de la facture elle-même, voir t.description) — ex: pour
     * l'export Expense Ménage, "Ménage {Ref Bien} {DD MMM} {N° résa}" par
     * check-out, alors que la Description de la facture est groupée par
     * prestataire/mois (voir PropertyCleaningTable.tsx). */
    description?: string | null;
  }[];
  pagination: { page: number; totalPage: number };
}

/** Lignes de détail (bien + catégorie + Line Description) des factures
 * données, via
 * /reports/journal-entries?transactionIds=...&types=transaction_expense_line
 * (le type "ligne", pas l'écriture d'en-tête "transaction_expense" ni les
 * écritures de paiement, pour ne pas compter en double) — par lots de
 * TRANSACTION_ID_CHUNK_SIZE en parallèle, listingId résolu en nom via
 * listingsById. Dégradation silencieuse : en cas d'erreur, les factures
 * retombent sur une seule ligne "Autre" sans bien (voir getVendorExpenses)
 * plutôt que de faire échouer tout l'onglet. */
async function getJournalEntryLinesForTransactions(
  transactionIds: string[],
  listingsById: Map<string, string>
): Promise<Map<string, { listingRef: string | null; accountName: string; cents: number; description: string | null }[]>> {
  const map = new Map<string, { listingRef: string | null; accountName: string; cents: number; description: string | null }[]>();
  if (transactionIds.length === 0) return map;
  const chunks: string[][] = [];
  for (let i = 0; i < transactionIds.length; i += TRANSACTION_ID_CHUNK_SIZE) {
    chunks.push(transactionIds.slice(i, i + TRANSACTION_ID_CHUNK_SIZE));
  }
  try {
    await Promise.all(
      chunks.map(async (chunk) => {
        let page = 1;
        for (;;) {
          const res = await vrPlatformFetch<VrPlatformJournalEntryLineResponse>("/reports/journal-entries", {
            transactionIds: chunk.join(","),
            types: "transaction_expense_line",
            limit: "250",
            page: String(page),
          });
          for (const entry of res.data) {
            if (!entry.transactionId) continue;
            const list = map.get(entry.transactionId) ?? [];
            list.push({
              listingRef: entry.listingId ? (listingsById.get(entry.listingId) ?? null) : null,
              accountName: entry.account?.name ?? "Autre",
              cents: entry.centTotal,
              description: entry.description ?? null,
            });
            map.set(entry.transactionId, list);
          }
          if (page >= res.pagination.totalPage) break;
          page++;
        }
      })
    );
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
  }
  return map;
}

/** Dépenses (factures) d'un vendor VRPlatform sur une période, éclatées par
 * ligne bien/catégorie — "both" fait deux appels /transactions (l'API ne
 * prend qu'un seul paidStatus à la fois) pour recouvrir non payées + payées,
 * chaque ligne gardant le statut de l'appel qui l'a renvoyée (pas de champ
 * "paidStatus" fiable dans la réponse elle-même), puis une passe
 * /reports/journal-entries pour résoudre le bien (listingId → nom via
 * listVrPlatformListings) et la catégorie de chaque ligne de facture.
 * Utilisé par l'onglet Supplier. */
export async function getVendorExpenses(
  contactId: string,
  dateRange: string,
  statusFilter: "unpaid" | "paid" | "both"
): Promise<VendorExpenseLine[]> {
  const statuses: VendorExpensePaidStatus[] = statusFilter === "both" ? ["unpaid", "paid"] : [statusFilter];
  const [perStatus, listings] = await Promise.all([
    Promise.all(statuses.map((s) => getVendorExpenseTransactionsByStatus(contactId, dateRange, s))),
    listVrPlatformListings(),
  ]);
  const transactions = perStatus.flat();
  const listingsById = new Map(listings.map((l) => [l.id, l.name]));

  const transactionIds = new Set(transactions.map((t) => t.id));
  const [linesByTransaction, paymentRefsByTransaction] = await Promise.all([
    getJournalEntryLinesForTransactions(transactions.map((t) => t.id), listingsById),
    getPaidBankRecordReferences(transactionIds, dateRange),
  ]);

  const result: VendorExpenseLine[] = [];
  for (const t of transactions) {
    const paymentReference = paymentRefsByTransaction.get(t.id) ?? null;
    const lines = linesByTransaction.get(t.id);
    if (lines && lines.length > 0) {
      for (const line of lines) {
        result.push({
          transactionId: t.id,
          date: t.date,
          // Line Description de la ligne plutôt que la Description de la
          // facture (t.description) — demandé explicitement pour l'onglet
          // Supplier, repli sur t.description si la ligne n'en a pas.
          description: line.description ?? t.description,
          listingRef: line.listingRef,
          accountName: line.accountName,
          // Signe conservé — voir le commentaire sur amountCents ci-dessus.
          cents: line.cents,
          paidStatus: t.paidStatus,
          shortRef: t.shortRef,
          paymentReference,
        });
      }
    } else {
      result.push({
        transactionId: t.id,
        date: t.date,
        description: t.description,
        listingRef: null,
        accountName: "Autre",
        cents: t.amountCents,
        paidStatus: t.paidStatus,
        shortRef: t.shortRef,
        paymentReference,
      });
    }
  }
  return result.sort((a, b) => b.date.localeCompare(a.date));
}

/** Identifiants (email si connu, sinon nom) des contacts VRPlatform de type
 * "vendor" (fournisseurs — Amazon, Booking.com, prestataires...), à
 * l'exclusion des contacts "owner" — utilisé pour peupler le champ
 * "Contact" des écritures de dépense (convertisseur CSV, relevé bancaire)
 * plutôt que de faire deviner la bonne valeur à l'utilisateur. */
export async function listContactIdentifiers(): Promise<string[]> {
  const identifiers: string[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformContactsResponse>("/contacts", {
      type: "vendor",
      limit: "250",
      page: String(page),
    });
    for (const contact of res.data) {
      const identifier = contact.email ?? contact.name;
      if (identifier) identifiers.push(identifier);
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return Array.from(new Set(identifiers)).sort((a, b) => a.localeCompare(b, "fr"));
}

export interface VendorContact {
  id: string;
  name: string | null;
  email: string | null;
}

/** Contacts VRPlatform de type "vendor", nom et email séparés (pas déjà
 * collapsés en un seul identifiant comme listContactIdentifiers) — utilisé
 * pour résoudre un nom de prestataire connu localement (ex: table
 * cleaning_providers) vers son email VRPlatform exact, quand il existe, et
 * pour peupler le choix de vendor de l'onglet Supplier (via son id). */
export async function listVendorContacts(): Promise<VendorContact[]> {
  const contacts: VendorContact[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformContactsResponse>("/contacts", {
      type: "vendor",
      limit: "250",
      page: String(page),
    });
    for (const contact of res.data) contacts.push({ id: contact.id, name: contact.name, email: contact.email });
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return contacts;
}

interface VrPlatformListingsResponse {
  data: { id: string; name: string | null; title: string | null; uniqueRef: string | null }[];
  pagination: { page: number; totalPage: number };
}

export interface VrPlatformListingOption {
  id: string;
  name: string;
  /** ID Guesty natif du listing (VRPlatform passe par Guesty comme PMS
   * sous-jacente) — utilisé pour interroger l'API Guesty directement. */
  uniqueRef: string | null;
}

/** Tous les listings actifs de l'équipe, chargés une seule fois par requête
 * et réutilisés pour résoudre les références de tous les biens du
 * portefeuille — évite un aller-retour /listings par bien. */
export async function listVrPlatformListings(): Promise<VrPlatformListingOption[]> {
  const options: VrPlatformListingOption[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformListingsResponse>("/listings", {
      status: "active",
      limit: "250",
      page: String(page),
    });
    for (const listing of res.data) {
      options.push({
        id: listing.id,
        name: listing.title || listing.name || listing.id,
        uniqueRef: listing.uniqueRef,
      });
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return options;
}

interface VrPlatformOwnerBalanceRow {
  balance: number;
  availableBalance: number;
  reserve: number;
  currency: string;
  listing: { id?: string | null; name?: string | null; title?: string | null } | null;
}

interface VrPlatformOwnerBalancesResponse {
  data: VrPlatformOwnerBalanceRow[];
}

export interface OwnerBalanceRow {
  listingId: string;
  /** Référence du bien résolue via listVrPlatformListings (le nom du listing
   * VRPlatform EST la référence du bien, ex: "42MIR") — avec repli sur le nom
   * déjà fourni par /reports/owner-balances si jamais le listing n'apparaît
   * pas (ex: listing inactif) dans la liste "active" de listVrPlatformListings. */
  reference: string;
  /** Solde dû au propriétaire à la date demandée — positif = on lui doit de
   * l'argent (voir /reports/owner-balances, "balance"). */
  balanceCents: number;
  availableBalanceCents: number;
  reserveCents: number;
  currency: string;
}

/** Solde dû à chaque propriétaire (par listing) à une date donnée — lit
 * directement /reports/owner-balances (comptabilité VRPlatform, inclut les
 * écritures pas encore sur un relevé publié), pas de recalcul local.
 * Utilisé par l'onglet "Due to owner". */
export async function getOwnerBalances(date: string): Promise<OwnerBalanceRow[]> {
  const [res, listings] = await Promise.all([
    vrPlatformFetch<VrPlatformOwnerBalancesResponse>("/reports/owner-balances", { date }),
    listVrPlatformListings(),
  ]);
  const listingNameById = new Map(listings.map((l) => [l.id, l.name]));
  return res.data
    .map((row): OwnerBalanceRow => {
      const listingId = row.listing?.id ?? "";
      const reference =
        listingNameById.get(listingId) ?? row.listing?.title ?? row.listing?.name ?? listingId ?? "?";
      return {
        listingId,
        reference,
        balanceCents: Math.round(row.balance),
        availableBalanceCents: Math.round(row.availableBalance),
        reserveCents: Math.round(row.reserve),
        currency: row.currency,
      };
    })
    .sort((a, b) => b.balanceCents - a.balanceCents);
}

/** Variante diagnostic de listVrPlatformListings sans filtre de statut (donc
 * tous statuts, pas seulement "active") — pour retrouver des listings qui
 * n'apparaissent pas dans la liste active habituelle. TEMPORAIRE, voir
 * app/api/admin/guesty-moret-fields-check/route.ts. */
export async function listAllVrPlatformListingsAnyStatus(): Promise<
  (VrPlatformListingOption & { status: string | null })[]
> {
  const options: (VrPlatformListingOption & { status: string | null })[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<{
      data: { id: string; name: string | null; title: string | null; uniqueRef: string | null; status: string | null }[];
      pagination: { page: number; totalPage: number };
    }>("/listings", { limit: "250", page: String(page) });
    for (const listing of res.data) {
      options.push({
        id: listing.id,
        name: listing.title || listing.name || listing.id,
        uniqueRef: listing.uniqueRef,
        status: listing.status,
      });
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return options;
}

interface VrPlatformReservationLine {
  type: string | null;
  amount: number | null;
}

interface VrPlatformReservation {
  checkIn: string | null;
  checkOut: string | null;
  status: "booked" | "canceled" | "inactive";
  lines: VrPlatformReservationLine[] | null;
}

interface VrPlatformReservationsResponse {
  data: VrPlatformReservation[];
  pagination: { page: number; totalPage: number };
}

interface VrPlatformLineMappingsResponse {
  data: { type: string; account: { name: string } | null }[];
  pagination: { page: number; totalPage: number };
}

const RENTS_ACCOUNT = "Rents";
const CHANNEL_COMMISSION_ACCOUNTS = new Set(["Channel Commissions - Airbnb", "Channel Commissions (Reference Account)"]);
const CITY_TAX_ACCOUNT = "City Taxes Revenue";
const TRANSFER_FEES_ACCOUNT = "Transfer Fees Revenues";
const MARKUP_ACCOUNT = "Expense Markup Revenue";

/** Table "type de ligne de réservation" → nom du compte comptable,
 * configurée côté VRPlatform (Réglages > Reservation Line Mappings). */
async function getReservationLineAccountMap(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformLineMappingsResponse>("/reservations/line-mappings", {
      limit: "250",
      page: String(page),
    });
    for (const mapping of res.data) {
      if (mapping.account) map.set(mapping.type, mapping.account.name);
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return map;
}

function classifyReservationLines(
  lines: VrPlatformReservationLine[] | null,
  accountByLineType: Map<string, string>
): { rentsCents: number; channelFeesCents: number; cityTaxCents: number } {
  let rentsCents = 0;
  let channelFeesCents = 0;
  let cityTaxCents = 0;
  if (!lines) return { rentsCents, channelFeesCents, cityTaxCents };
  for (const line of lines) {
    if (!line.type) continue;
    const account = accountByLineType.get(line.type);
    if (account === RENTS_ACCOUNT) rentsCents += line.amount ?? 0;
    else if (account && CHANNEL_COMMISSION_ACCOUNTS.has(account)) channelFeesCents += Math.abs(line.amount ?? 0);
    else if (account === CITY_TAX_ACCOUNT) cityTaxCents += Math.abs(line.amount ?? 0);
  }
  return { rentsCents, channelFeesCents, cityTaxCents };
}

interface VrPlatformAccountsResponse {
  data: { id: string; name: string }[];
  pagination: { page: number; totalPage: number };
}

/** Résout l'ID d'un compte comptable VRPlatform à partir de son nom — les
 * "Transfer Fees Revenues" ne sont pas des lignes de réservation classables
 * via /reservations/line-mappings (ce sont des frais récurrents facturés
 * automatiquement par réservation), il faut donc interroger /reports/journal-entries
 * par ID de compte plutôt que par type de ligne. Cet endpoint /accounts et
 * /reports/journal-entries requièrent le scope "reports:read", pas forcément
 * accordé à la clé API — une erreur ici dégrade silencieusement (Transfer
 * Fees reste à 0) plutôt que de faire échouer tout l'onglet Revenus. */
async function getAccountIdByName(name: string): Promise<string | null> {
  try {
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformAccountsResponse>("/accounts", { limit: "250", page: String(page) });
      const found = res.data.find((a) => a.name === name);
      if (found) return found.id;
      if (page >= res.pagination.totalPage) break;
      page++;
    }
    return null;
  } catch {
    return null;
  }
}

interface VrPlatformJournalEntriesResponse {
  data: { txnAt: string; centTotal: number }[];
  pagination: { page: number; totalPage: number };
}

/** Cumule, par mois, les écritures d'un compte comptable donné (ex: Transfer
 * Fees Revenues) pour un listing sur une année — ces frais récurrents sont
 * posés en écritures liées à la réservation mais n'apparaissent pas dans
 * reservation.lines, contrairement aux Rents/Channel Fees/City Tax. */
async function addListingTransferFees(
  months: MonthlyFinance[],
  listingId: string,
  year: number,
  transferFeesAccountId: string
): Promise<void> {
  try {
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformJournalEntriesResponse>("/reports/journal-entries", {
        accountIds: transferFeesAccountId,
        listingIds: listingId,
        date: String(year),
        status: "active",
        limit: "250",
        page: String(page),
      });
      for (const entry of res.data) {
        const month = Number(entry.txnAt.slice(5, 7));
        if (month >= 1 && month <= 12) months[month - 1].transferFeesCents += Math.abs(entry.centTotal);
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
  }
}

/** Même principe qu'addListingTransferFees, pour le compte "Expense Markup
 * Revenue". */
async function addListingMarkup(months: MonthlyFinance[], listingId: string, year: number, markupAccountId: string): Promise<void> {
  try {
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformJournalEntriesResponse>("/reports/journal-entries", {
        accountIds: markupAccountId,
        listingIds: listingId,
        date: String(year),
        status: "active",
        limit: "250",
        page: String(page),
      });
      for (const entry of res.data) {
        const month = Number(entry.txnAt.slice(5, 7));
        if (month >= 1 && month <= 12) months[month - 1].markupCents += Math.abs(entry.centTotal);
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
  }
}

// Comptes pouvant porter une vraie dépense payée PAR le manager pour le
// compte d'un bien (fournisseurs, prestataires...), par opposition aux
// comptes de frais refacturés au propriétaire (Transfer Fees, VRBO comm
// share, Payout Adjustments, Management Commission, commissions de channel,
// VAT...), qui restent exclus même si une correction ponctuelle y apparaît
// côté manager. Housekeeping est inclus malgré son suivi par ailleurs dans
// les onglets Ménage/Bonus Ménage — demandé explicitement. Classification/
// categoryName confirmés en direct via /api/admin/vrplatform-accounts-check.
const MANAGER_EXPENSE_ACCOUNT_IDS = [
  // classification "expense"
  "988fd364-33c5-4c4a-896e-80a42e7a768e", // Delivery
  "f5a218f5-7663-4a5e-a1fd-8730404102cc", // Key Locker
  "562002c2-4ee2-49ab-98ad-78760e928a76", // Maintenance
  "a43dbf60-4fb1-4bad-b255-ea26aaeb081a", // Front Desk
  "c1484a69-a68b-4b6a-b14f-c61aae6de70b", // Apporteur Affaire
  "6cdbbc14-3a75-444f-a4c1-b04b8c73d701", // Staff
  "007a6222-9de4-4dd9-a3fb-ab35377aae61", // Tech
  "c760ea2d-34b8-4652-af5f-4db9f313834a", // Personal
  "7dfff8bb-3be8-4498-8ba5-8d2798c91815", // Waiting Time
  // classification "costOfRevenue", hors frais refacturés au propriétaire
  "4c2860e2-0acc-4b22-b665-38005b8cd610", // Housekeeping
  "3daed64f-aad5-4286-b38d-b11eebe2bf18", // Supplies
  "891ffc56-15ee-4ac7-9ace-b670e31361dd", // Guest Refund
  "9a650331-1cc2-40e0-a6e9-462ee6c70d5d", // Insurance
  // classification "equity" — argent réellement reversé pour le bien
  "6486ff97-60a2-4bed-93c8-eae682a5939e", // Co-Host Payouts
];

/** Dépenses réellement payées par le manager pour un bien, PAS facturées au
 * propriétaire — colonne "Manager Expense" de l'onglet Revenus. party =
 * "owners" désigne les écritures imputées au SOLDE DU PROPRIÉTAIRE (voir le
 * commentaire sur VrPlatformExpenseJournalEntry.party et
 * getPortfolioManagerExpenseEntries), donc l'inverse de ce qu'on veut ici —
 * il faut party = "manager" (écritures imputées au compte du manager), et ne
 * garder que les montants positifs : les négatifs côté manager sont la
 * contrepartie miroir d'une dépense déjà facturée au propriétaire, pas une
 * vraie dépense du manager. */
async function addListingManagerExpense(months: MonthlyFinance[], listingId: string, year: number): Promise<void> {
  const entries = await getExpenseJournalEntries(String(year), "manager", listingId, MANAGER_EXPENSE_ACCOUNT_IDS);
  for (const entry of entries) {
    if (entry.centTotal <= 0) continue;
    const month = Number(entry.txnAt.slice(5, 7));
    // Négatif — c'est une dépense, qui se retranche du Profit (voir
    // PropertyFinanceTable.tsx) et s'affiche en négatif dans sa colonne.
    if (month >= 1 && month <= 12) months[month - 1].managerExpenseCents -= entry.centTotal;
  }
}

export interface FinanceLineDetailEntry {
  date: string;
  cents: number;
  description: string;
  accountName: string;
}

/** Détail écriture par écriture du Markup d'un bien sur une plage de dates
 * (mêmes écritures que addListingMarkup, pas de filtre par party) — appelé
 * au clic sur la colonne Markup de l'onglet Revenus. */
export async function getListingMarkupDetail(listingId: string, dateFilter: string): Promise<FinanceLineDetailEntry[]> {
  const markupAccountId = await getAccountIdByName(MARKUP_ACCOUNT);
  if (!markupAccountId) return [];
  try {
    const entries: VrPlatformExpenseJournalEntry[] = [];
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformExpenseJournalEntriesResponse>("/reports/journal-entries", {
        accountIds: markupAccountId,
        listingIds: listingId,
        date: dateFilter,
        status: "active",
        limit: "250",
        page: String(page),
      });
      entries.push(...res.data);
      if (page >= res.pagination.totalPage) break;
      page++;
    }
    return entries
      .map((e) => ({
        date: e.txnAt.slice(0, 10),
        cents: Math.abs(e.centTotal),
        description: e.description || "Markup",
        accountName: e.account?.name ?? "Markup",
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
    return [];
  }
}

/** Détail écriture par écriture de Manager Expense d'un bien sur une plage
 * de dates (mêmes écritures et filtres que addListingManagerExpense) —
 * appelé au clic sur la colonne Manager Expense de l'onglet Revenus. */
export async function getListingManagerExpenseDetail(
  listingId: string,
  dateFilter: string
): Promise<FinanceLineDetailEntry[]> {
  const entries = await getExpenseJournalEntries(dateFilter, "manager", listingId, MANAGER_EXPENSE_ACCOUNT_IDS);
  return entries
    .filter((e) => e.centTotal > 0)
    .map((e) => ({
      date: e.txnAt.slice(0, 10),
      cents: e.centTotal,
      description: e.description || "Dépense",
      accountName: e.account?.name ?? "Autre",
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Détail écriture par écriture de Markup ou Manager Expense pour un bien —
 * plusieurs listings VRPlatform possibles (reference + extraVrplatformReferences,
 * voir "14ECO 1"), fusionnés et triés par date. Alimente le clic sur ces deux
 * colonnes de l'onglet Revenus. */
export async function getPropertyFinanceLineDetail(
  references: string[],
  kind: "markup" | "managerExpense",
  dateFilter: string
): Promise<FinanceLineDetailEntry[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const { listingIds } = resolveListingIds(references, listingsByName);
  const perListing = await Promise.all(
    listingIds.map((listingId) =>
      kind === "markup" ? getListingMarkupDetail(listingId, dateFilter) : getListingManagerExpenseDetail(listingId, dateFilter)
    )
  );
  return perListing.flat().sort((a, b) => a.date.localeCompare(b.date));
}

// Comptes des sections "Operating & Maintenance Expenses", "Adjustments" et
// "Processing Fees" de la configuration du owner statement VRPlatform
// (GET /statements/layouts, "Default Statement Layout" de l'équipe) — pas de
// correspondance fiable par nom de compte (ex: deux comptes "Payout
// Adjustments" distincts), d'où la liste d'IDs en dur plutôt qu'une
// résolution par nom comme pour Transfer Fees Revenues.
const EXPENSE_ACCOUNT_IDS = [
  // Operating & Maintenance Expenses
  "562002c2-4ee2-49ab-98ad-78760e928a76", // Maintenance
  "4c2860e2-0acc-4b22-b665-38005b8cd610", // Housekeeping
  "3daed64f-aad5-4286-b38d-b11eebe2bf18", // Supplies
  "9a650331-1cc2-40e0-a6e9-462ee6c70d5d", // Insurance
  "988fd364-33c5-4c4a-896e-80a42e7a768e", // Delivery
  "7dfff8bb-3be8-4498-8ba5-8d2798c91815", // Waiting Time
  "7c08b758-4760-4300-aa1f-8af38f7f8b4f", // Expense Reimbursement Revenue
  "26c88bed-c6e3-4fd6-a422-2cea05ec784c", // Expense Reimbursement Revenue - Supplies
  "9927d0a7-fb96-48bb-a585-9359b2b6e36e", // Expense Reimbursement Revenue - Maintenance
  "dea04c5a-824f-4dc6-80f9-eee706a7de3a", // Expense Markup Revenue
  // Adjustments
  "8aa7d442-e286-43ce-a8db-161c3cf4ae7a", // Payout Adjustments (expense)
  "e2f66f13-dc2a-4f0c-a536-29fa20427fff", // Payout Adjustments (revenue)
  "6486ff97-60a2-4bed-93c8-eae682a5939e", // Co-Host Payouts
  "891ffc56-15ee-4ac7-9ace-b670e31361dd", // Guest Refund
  "a9c0d5aa-0f0d-492d-a49a-2d86972baa63", // VRBO comm share Expenses
  "b14d1581-0ca4-4a5d-8a61-d8161c15f38a", // VRBO comm share Revenues
  // Processing Fees
  "eaedcd1b-99d7-4532-96eb-d2144dc7b9ca", // Transfer Fees Expenses
  "53bfbbf0-7432-4521-a275-86abee55b5b3", // Transfer Fees Revenues
];

interface VrPlatformExpenseJournalEntry {
  txnAt: string;
  centTotal: number;
  /** "owners" ou "manager" — les frais récurrents (Transfer Fees, VRBO comm
   * share...) sont postés en PAIRE miroir (même montant, signe opposé) sur
   * deux comptes différents, un côté "owners" et un côté "manager". Sommer
   * les deux comptes de la paire annule tout à zéro : il faut ne garder que
   * le côté "owners", qui représente le vrai coût côté propriétaire. Les
   * écritures hors frais récurrents (dépenses ponctuelles, remboursements)
   * n'ont qu'un seul côté, déjà "owners". */
  party?: string;
  description?: string;
  account?: { id: string; name: string };
  reservationId?: string;
  /** Regroupe plusieurs lignes d'écriture qui font partie du même paiement
   * VRPlatform (ex: une intervention facturée sur plusieurs réservations/
   * listings à la fois) — utilisé pour rapprocher une facture fournisseur
   * par montant total de paiement plutôt que ligne par ligne. */
  transactionId?: string;
  txnCode?: string;
  /** Valeur observée en direct "transaction" sur une écriture de payout —
   * PAS "payout" ni "reservation" comme le nom du filtre `entityTypes` de
   * /reports/journal-entries le laisserait penser. Ne pas s'y fier pour
   * distinguer Payouts/Net Owner Revenue, voir isPayoutAccountName. */
  entityType?: string;
  /** Listing rattaché à l'écriture, quand il y en a un — certaines dépenses
   * manager (frais généraux, ajustements non liés à un bien précis) n'en
   * ont pas du tout. Champ plat "listingId" confirmé en direct (PAS un
   * objet imbriqué "listing": {id, name} comme on aurait pu le supposer par
   * analogie avec /reports/owner-balances, qui lui renvoie bien un objet). */
  listingId?: string | null;
}
interface VrPlatformExpenseJournalEntriesResponse {
  data: VrPlatformExpenseJournalEntry[];
  pagination: { page: number; totalPage: number };
}

/** Écritures des comptes de dépense pour un filtre de date, optionnellement
 * restreintes à un listing — sans listingId, interroge tout le portefeuille
 * (y compris les écritures qui ne sont rattachées à aucun listing du tout,
 * ex: frais généraux côté manager). `accountIds` par défaut EXPENSE_ACCOUNT_IDS
 * (sous-ensemble curé pour la réconciliation owner statement) ; passer `null`
 * pour omettre entièrement ce filtre et voir tous les comptes côté manager —
 * une liste de tous les IDs de comptes dans l'URL (plusieurs centaines de
 * caractères chacun) risquerait de dépasser la longueur d'URL maximale. */
async function getExpenseJournalEntries(
  dateFilter: string,
  party: "owners" | "manager",
  listingId?: string,
  accountIds: string[] | null = EXPENSE_ACCOUNT_IDS
): Promise<VrPlatformExpenseJournalEntry[]> {
  const entries: VrPlatformExpenseJournalEntry[] = [];
  try {
    let page = 1;
    for (;;) {
      const query: Record<string, string> = {
        date: dateFilter,
        status: "active",
        limit: "250",
        page: String(page),
      };
      if (accountIds) query.accountIds = accountIds.join(",");
      if (listingId) query.listingIds = listingId;
      const res = await vrPlatformFetch<VrPlatformExpenseJournalEntriesResponse>("/reports/journal-entries", query);
      for (const entry of res.data) {
        if (party === "owners") {
          if (entry.party == null || entry.party === "owners") entries.push(entry);
        } else if (entry.party === "manager") {
          entries.push(entry);
        }
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
  }
  return entries;
}

// Nombre d'IDs de comptes par requête /reports/journal-entries — assez petit
// pour que l'URL générée reste largement sous les limites usuelles (une
// liste de TOUS les comptes d'un coup produisait une URL trop longue), assez
// grand pour ne pas multiplier excessivement le nombre de requêtes.
const ACCOUNT_ID_CHUNK_SIZE = 25;

/** Mêmes écritures que getExpenseJournalEntries, mais sur TOUS les comptes
 * actifs de l'équipe (pas EXPENSE_ACCOUNT_IDS ni un sous-ensemble par
 * classification) — interroge /accounts une fois puis /reports/journal-entries
 * par lots de comptes en parallèle, pour rester sous la longueur d'URL
 * maximale tout en limitant le nombre d'allers-retours. */
async function getExpenseJournalEntriesAllAccounts(
  dateFilter: string,
  party: "owners" | "manager"
): Promise<VrPlatformExpenseJournalEntry[]> {
  const accountIds = await listAllAccountIds();
  const chunks: string[][] = [];
  for (let i = 0; i < accountIds.length; i += ACCOUNT_ID_CHUNK_SIZE) {
    chunks.push(accountIds.slice(i, i + ACCOUNT_ID_CHUNK_SIZE));
  }
  const perChunk = await Promise.all(
    chunks.map((chunk) => getExpenseJournalEntries(dateFilter, party, undefined, chunk))
  );
  return perChunk.flat();
}

/** Noms de compte VRPlatform identifiant un virement au propriétaire —
 * utilisé uniquement pour retrouver les écritures de payout individuelles
 * (avec leur date), le montant officiel vient de
 * getOwnerStatementListingBreakdown ci-dessous. */
function isPayoutAccountName(accountName: string | undefined): boolean {
  if (!accountName) return false;
  const name = accountName.toLowerCase();
  return name.includes("owner payout") || name.includes("transfers to/from owners");
}

export interface OwnerPayoutEntry {
  date: string;
  cents: number;
  description: string;
}

/** Écritures de payout individuelles (avec leur date), par listing, sur une
 * plage de dates — sert uniquement au détail affiché au clic sur la
 * colonne Payouts de l'onglet Due to owner ; le montant total affiché dans
 * la colonne vient de getOwnerStatementListingBreakdown (source officielle
 * du relevé), pas d'une somme de ces entrées. */
export async function getOwnerPayoutDetailsByListing(
  dateFilter: string
): Promise<Map<string, OwnerPayoutEntry[]>> {
  // PAS getExpenseJournalEntriesAllAccounts : malgré son nom, elle ne
  // regarde que les comptes de classification "expense" (voir
  // listAllAccountIds). `accountIds: null` sur getExpenseJournalEntries
  // omet entièrement le filtre de comptes et ramène vraiment tous les
  // comptes.
  const entries = await getExpenseJournalEntries(dateFilter, "owners", undefined, null);
  const byListing = new Map<string, OwnerPayoutEntry[]>();
  for (const entry of entries) {
    if (!isPayoutAccountName(entry.account?.name)) continue;
    // PAS entry.listing?.id : /reports/journal-entries renvoie listingId en
    // champ plat (confirmé en direct sur une écriture de payout), pas un
    // objet imbriqué "listing".
    const listingId = entry.listingId;
    if (!listingId) continue;
    // Signe inversé : un payout de 5000€ (centTotal +500000 sur le compte
    // "Transfers to/From Owners/PM", confirmé en direct) doit apparaître
    // comme -5000 (réduit ce qui est dû).
    const list = byListing.get(listingId) ?? [];
    list.push({ date: entry.txnAt.slice(0, 10), cents: -entry.centTotal, description: entry.description || "Payout" });
    byListing.set(listingId, list);
  }
  return byListing;
}

interface VrPlatformStatementColumn {
  title: string;
  value: number;
  /** "accounts" | "subTotal" | "field" (ex: Nights) | "formula.percentage"
   * (ex: MC %) — seules les deux premières sont des montants en cents, les
   * deux autres sont un décompte ou un ratio et doivent être exclues des
   * lignes affichées/sommées. */
  type?: string;
  /** Comptes VRPlatform qui composent cette colonne — utilisé pour aller
   * chercher le détail écriture par écriture (date, description, montant)
   * au clic, voir getOwnerExpenseEntriesForListing. */
  accountIds?: string[];
}

interface VrPlatformListingSubtotal {
  listingId: string;
  title: string;
  columns: VrPlatformStatementColumn[];
}

interface VrPlatformStatementSection {
  title: string;
  listingSubtotals: VrPlatformListingSubtotal[];
}

interface VrPlatformOwnerStatementDetails {
  layouts: {
    netRevenueSection: VrPlatformStatementSection;
    otherSections: VrPlatformStatementSection[];
    payoutsSection: VrPlatformStatementSection;
  }[];
}

interface VrPlatformOwnerStatementSummariesResponse {
  data: { contact: { contactId: string } }[];
}

function findColumnValue(columns: VrPlatformStatementColumn[], title: string): number {
  return columns.find((c) => c.title === title)?.value ?? 0;
}

export interface OwnerStatementLine {
  title: string;
  cents: number;
  /** Comptes qui composent cette ligne — présent sur les lignes de
   * expenseLines, pour aller chercher le détail écriture par écriture. */
  accountIds?: string[];
}

export interface OwnerStatementListingBreakdown {
  /** Sous-total "Net Revenue" du relevé (section Net Owner Revenue). */
  netRevenueCents: number;
  /** Lignes qui composent netRevenueCents (Rents, Channel Fees, Management
   * Commissions...), telles qu'affichées sur le relevé propriétaire. */
  netRevenueLines: OwnerStatementLine[];
  /** Somme de toutes les sections hors Net Owner Revenue et Payouts
   * (Operating & Maintenance Expenses, Adjustments, Taxes...) — demandé
   * explicitement : "tout ce qui n'est pas dans la partie net owner revenue
   * ou payout du statement". */
  expenseCents: number;
  /** Une ligne par section (titre de section + son total pour ce bien). */
  expenseLines: OwnerStatementLine[];
  /** Sous-total de la section Payouts du relevé. */
  payoutCents: number;
}

/** Revenus net propriétaire / Dépenses / Payouts par bien, lus directement
 * dans le relevé officiel VRPlatform
 * (/reports/owner-statement-summaries-per-layout puis .../details/
 * {contactId}?view=listing pour chaque propriétaire actif sur la période)
 * plutôt que reconstruits depuis /reports/journal-entries — c'est le même
 * calcul que VRPlatform utilise pour générer les relevés eux-mêmes, donc
 * fiable par construction (confirmé en direct). Un appel /reports/owner-
 * statement-summaries-per-layout pour lister les propriétaires actifs, puis
 * un appel .../details/{contactId} par propriétaire en parallèle. */
export async function getOwnerStatementListingBreakdown(
  dateRange: string
): Promise<Map<string, OwnerStatementListingBreakdown>> {
  const summaries = await vrPlatformFetch<VrPlatformOwnerStatementSummariesResponse>(
    "/reports/owner-statement-summaries-per-layout",
    { dateRange }
  );
  const contactIds = Array.from(new Set(summaries.data.map((s) => s.contact.contactId)));

  const byListing = new Map<string, OwnerStatementListingBreakdown>();
  await Promise.all(
    contactIds.map(async (contactId) => {
      let details: VrPlatformOwnerStatementDetails;
      try {
        details = await vrPlatformFetch<VrPlatformOwnerStatementDetails>(
          `/reports/owner-statement-summaries-per-layout/details/${contactId}`,
          { dateRange, view: "listing" }
        );
      } catch {
        // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
        return;
      }
      for (const layout of details.layouts) {
        for (const sub of layout.netRevenueSection.listingSubtotals) {
          const bucket = byListing.get(sub.listingId) ?? {
            netRevenueCents: 0,
            netRevenueLines: [],
            expenseCents: 0,
            expenseLines: [],
            payoutCents: 0,
          };
          // Owner Revenue exclut explicitement Cleaning Fees (demandé) — le
          // ménage n'est pas un revenu propriétaire dans ce portefeuille.
          const cleaningFeesCents = findColumnValue(sub.columns, "Cleaning Fees");
          bucket.netRevenueCents += findColumnValue(sub.columns, "Net Revenue") - cleaningFeesCents;
          for (const col of sub.columns) {
            if (col.type === "field" || col.type?.startsWith("formula")) continue;
            if (col.title === "Net Revenue" || col.title === "Cleaning Fees") continue;
            bucket.netRevenueLines.push({ title: col.title, cents: col.value });
          }
          byListing.set(sub.listingId, bucket);
        }
        for (const section of layout.otherSections) {
          for (const sub of section.listingSubtotals) {
            const value = findColumnValue(sub.columns, "Total");
            const bucket = byListing.get(sub.listingId) ?? {
              netRevenueCents: 0,
              netRevenueLines: [],
              expenseCents: 0,
              expenseLines: [],
              payoutCents: 0,
            };
            bucket.expenseCents += value;
            bucket.expenseLines.push({
              title: section.title,
              cents: value,
              accountIds: sub.columns.find((c) => c.title === "Total")?.accountIds ?? [],
            });
            byListing.set(sub.listingId, bucket);
          }
        }
        for (const sub of layout.payoutsSection.listingSubtotals) {
          const bucket = byListing.get(sub.listingId) ?? {
            netRevenueCents: 0,
            netRevenueLines: [],
            expenseCents: 0,
            expenseLines: [],
            payoutCents: 0,
          };
          bucket.payoutCents += findColumnValue(sub.columns, "Total");
          byListing.set(sub.listingId, bucket);
        }
      }
    })
  );
  return byListing;
}

export interface OwnerExpenseEntryDetail {
  date: string;
  cents: number;
  description: string;
  accountName: string;
}

/** Détail écriture par écriture (date, description, montant, compte) des
 * entrées qui composent une ligne de Dépenses d'un bien, sur une plage de
 * dates — appelé au clic dans l'onglet Due to owner, avec les accountIds
 * capturés sur la ligne (voir OwnerStatementLine.accountIds). */
export async function getOwnerExpenseEntriesForListing(
  listingId: string,
  accountIds: string[],
  dateFilter: string
): Promise<OwnerExpenseEntryDetail[]> {
  if (accountIds.length === 0) return [];
  const entries = await getExpenseJournalEntries(dateFilter, "owners", listingId, accountIds);
  return entries
    .map((e) => ({
      date: e.txnAt.slice(0, 10),
      cents: e.centTotal,
      description: e.description || "Dépense",
      accountName: e.account?.name ?? "Autre",
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function getListingExpenseEntries(
  listingId: string,
  dateFilter: string,
  party: "owners" | "manager" = "owners"
): Promise<VrPlatformExpenseJournalEntry[]> {
  return getExpenseJournalEntries(dateFilter, party, listingId);
}

async function getListingExpenseCentsByMonth(listingId: string, year: number): Promise<number[]> {
  const totals = new Array(12).fill(0) as number[];
  for (const entry of await getListingExpenseEntries(listingId, String(year))) {
    const month = Number(entry.txnAt.slice(5, 7));
    if (month >= 1 && month <= 12) totals[month - 1] += entry.centTotal;
  }
  return totals;
}

/** Cumule les mêmes écritures que getListingExpenseCentsByMonth, mais
 * groupées par réservation plutôt que par mois — utilisé par la page
 * Réservations pour attribuer les dépenses (Transfer Fees, Adjustments...)
 * à la réservation qui les a déclenchées. */
async function getListingExpenseCentsByReservation(listingId: string, dateFilter: string): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  for (const entry of await getListingExpenseEntries(listingId, dateFilter)) {
    if (!entry.reservationId) continue;
    totals.set(entry.reservationId, (totals.get(entry.reservationId) ?? 0) + entry.centTotal);
  }
  return totals;
}

export interface ExpenseLineItem {
  accountName: string;
  cents: number;
}

export interface PropertyExpenseBreakdown {
  lines: ExpenseLineItem[];
  totalCents: number;
}

/** Détail des lignes qui composent l'Expenses d'un bien sur des mois donnés
 * d'une année — une ligne par compte VRPlatform (voir EXPENSE_ACCOUNT_IDS),
 * triées par montant absolu décroissant. */
export async function getPropertyExpenseBreakdown(
  property: PortfolioProperty,
  year: number,
  months: number[]
): Promise<PropertyExpenseBreakdown> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const references = [property.reference, ...property.extraVrplatformReferences];
  const { listingIds } = resolveListingIds(references, listingsByName);

  const byAccount = new Map<string, number>();
  for (const listingId of listingIds) {
    for (const entry of await getListingExpenseEntries(listingId, String(year))) {
      const month = Number(entry.txnAt.slice(5, 7));
      if (!months.includes(month)) continue;
      const name = entry.account?.name ?? "Autre";
      byAccount.set(name, (byAccount.get(name) ?? 0) + entry.centTotal);
    }
  }

  const lines = Array.from(byAccount.entries())
    .map(([accountName, cents]) => ({ accountName, cents }))
    .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
  const totalCents = lines.reduce((sum, l) => sum + l.cents, 0);

  return { lines, totalCents };
}

export interface VendorExpenseEntry {
  propertyId: string;
  reference: string;
  date: string;
  accountName: string;
  description: string | null;
  cents: number;
  /** ID du paiement VRPlatform (transaction) regroupant cette ligne avec
   * d'autres éventuelles lignes du même paiement (sur d'autres biens/
   * réservations) — permet de rapprocher une facture par montant total de
   * paiement plutôt que ligne par ligne. */
  transactionId: string | null;
  txnCode: string | null;
}

/** Repère, sur le portefeuille entier, toutes les écritures de dépense
 * (comptes EXPENSE_ACCOUNT_IDS) dont la description correspond (sous-chaîne,
 * insensible à la casse) à un prestataire donné — ex: toutes les factures
 * "Sweepit" sur un mois. Un seul appel /listings partagé entre tous les
 * biens, comme getPortfolioReservationDetails. `vendorQuery` vide/omis ne
 * filtre pas par description (utilisé pour rapprocher par montant de
 * paiement, sans dépendre du texte exact du fournisseur dans VRPlatform). */
export async function getPortfolioExpenseEntriesByVendor(
  properties: PortfolioProperty[],
  year: number,
  months: number[],
  vendorQuery?: string
): Promise<VendorExpenseEntry[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const needle = (vendorQuery ?? "").trim().toLowerCase();

  const perProperty = await Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds } = resolveListingIds(references, listingsByName);
      const rows: VendorExpenseEntry[] = [];
      for (const listingId of listingIds) {
        for (const entry of await getListingExpenseEntries(listingId, String(year))) {
          const month = Number(entry.txnAt.slice(5, 7));
          if (!months.includes(month)) continue;
          if (needle !== "" && !(entry.description ?? "").toLowerCase().includes(needle)) continue;
          rows.push({
            propertyId: property.propertyId,
            reference: property.reference,
            date: entry.txnAt.slice(0, 10),
            accountName: entry.account?.name ?? "Autre",
            description: entry.description ?? null,
            cents: entry.centTotal,
            transactionId: entry.transactionId ?? null,
            txnCode: entry.txnCode ?? null,
          });
        }
      }
      return rows;
    })
  );

  return perProperty.flat().sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));
}

export interface ManagerExpenseEntry {
  /** Référence du bien M.G.B si l'écriture est rattachée à un listing connu,
   * le nom du listing VRPlatform tel quel si rattaché à un listing qui ne
   * correspond à aucun bien connu, ou null si l'écriture n'est rattachée à
   * aucun listing du tout (frais généraux côté manager). */
  reference: string | null;
  date: string;
  accountName: string;
  description: string | null;
  /** Négatif — c'est une dépense, qui se retranche du profit. */
  cents: number;
  transactionId: string | null;
  txnCode: string | null;
}

/** Toutes les écritures côté "manager" (party = "manager", voir le
 * commentaire sur VrPlatformExpenseJournalEntry.party) des comptes de
 * dépense, sur le portefeuille entier, pour des mois donnés d'une année —
 * les dépenses facturées au manager (M.G.B.) plutôt qu'au propriétaire.
 * Interroge tout le compte VRPlatform en une fois (pas bien par bien), pour
 * inclure aussi les écritures qui ne sont rattachées à aucun listing. */
export async function getPortfolioManagerExpenseEntries(
  properties: PortfolioProperty[],
  year: number,
  months: number[]
): Promise<ManagerExpenseEntry[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));

  const referenceByListingId = new Map<string, string>();
  for (const property of properties) {
    const references = [property.reference, ...property.extraVrplatformReferences];
    const { listingIds } = resolveListingIds(references, listingsByName);
    for (const listingId of listingIds) referenceByListingId.set(listingId, property.reference);
  }

  const rows: ManagerExpenseEntry[] = [];
  for (const entry of await getExpenseJournalEntriesAllAccounts(String(year), "manager")) {
    const month = Number(entry.txnAt.slice(5, 7));
    if (!months.includes(month)) continue;
    // Seules les vraies dépenses (montant positif) — les contreparties
    // négatives de la paire miroir (voir le commentaire sur party) ne sont
    // pas des dépenses facturées au manager.
    if (entry.centTotal <= 0) continue;
    // PAS entry.listing?.id : /reports/journal-entries renvoie listingId en
    // champ plat, pas un objet imbriqué "listing" (voir le commentaire sur
    // VrPlatformExpenseJournalEntry.listingId) — cette ligne ne résolvait
    // donc jamais aucune référence avant ce correctif.
    const listingId = entry.listingId ?? null;
    rows.push({
      reference: (listingId && referenceByListingId.get(listingId)) || null,
      date: entry.txnAt.slice(0, 10),
      accountName: entry.account?.name ?? "Autre",
      description: entry.description ?? null,
      // Négatif — c'est une dépense (même convention que
      // addListingManagerExpense/PropertyFinanceTable : entry.centTotal est
      // positif côté VRPlatform, mais un coût doit s'afficher en négatif).
      cents: -entry.centTotal,
      transactionId: entry.transactionId ?? null,
      txnCode: entry.txnCode ?? null,
    });
  }

  return rows.sort((a, b) => a.date.localeCompare(b.date) || (a.reference ?? "").localeCompare(b.reference ?? ""));
}

export interface OwnerBilledExpenseEntry {
  reference: string | null;
  date: string;
  accountName: string;
  description: string | null;
  /** Montant tel que posté par VRPlatform sur le compte de dépense (voir le
   * commentaire sur getPortfolioOwnerBilledExpenseEntries) : POSITIF pour
   * une vraie charge due par le propriétaire (markup déjà inclus, voir
   * MARKUP_DESCRIPTION_SUFFIX), NÉGATIF pour un crédit/remboursement du
   * propriétaire (ex: remboursement d'un achat cassé) — à déduire du
   * total. `cents < 0` identifie donc un remboursement pour l'affichage. */
  cents: number;
  transactionId: string | null;
  txnCode: string | null;
}

/** Suffixe VRPlatform identifiant la ligne de markup d'une dépense,
 * toujours postée sur le MÊME compte que la dépense de base, avec la même
 * description + ce suffixe (ex: "Prise RDV FREE" puis "Prise RDV FREE
 * Markup (Expense)") — voir getPortfolioOwnerBilledExpenseEntries, qui
 * fusionne les deux en une seule ligne plutôt que de les afficher à part. */
const MARKUP_DESCRIPTION_SUFFIX = " Markup (Expense)";

/** Toutes les écritures côté "owners" des comptes de dépense réellement
 * facturables (MANAGER_EXPENSE_ACCOUNT_IDS — Maintenance, Delivery,
 * Supplies...), sur le portefeuille entier, pour des mois donnés d'une
 * année — sert à facturer les propriétaires pour leurs dépenses du mois.
 * PAS EXPENSE_ACCOUNT_IDS (qui inclut aussi les frais récurrents de
 * réconciliation owner statement — Transfer Fees, VRBO comm share...) : on
 * ne veut que les vraies dépenses ponctuelles refacturables, même liste que
 * addListingManagerExpense mais côté propriétaire plutôt que manager.
 *
 * Le markup est posté en ligne distincte sur le même compte (voir
 * MARKUP_DESCRIPTION_SUFFIX) : on la fusionne ici dans sa ligne de dépense
 * de base (même bien + même compte + même date + même description une fois
 * le suffixe retiré) pour que le montant affiché soit le prix TOTAL dû par
 * le propriétaire, markup inclus, sans ligne "Markup" séparée.
 *
 * Côté VRPlatform, sur le compte de dépense lui-même (party = "owners"),
 * une vraie charge est postée en POSITIF et un crédit/remboursement du
 * propriétaire (ex: casse remboursée) en NÉGATIF — confirmé en direct via
 * /api/admin/owner-refund-raw-check (ex: achat canapé DONETO +93598 sur
 * Supplies vs. remboursement canapé CALIFE -132898 sur Supplies, même
 * structure de transaction). On garde donc cents = entry.centTotal tel
 * quel (PAS d'inversion de signe) : une charge s'affiche en positif, un
 * remboursement en négatif et vient en déduction du total. On garde TOUTES
 * les lignes quel que soit le signe (pas de filtre sur centTotal), et
 * uniquement celles rattachées à un logement (listingId non nul) — une
 * écriture sans bien ne peut pas être facturée à un propriétaire précis. */
export async function getPortfolioOwnerBilledExpenseEntries(
  properties: PortfolioProperty[],
  year: number,
  months: number[]
): Promise<OwnerBilledExpenseEntry[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));

  const referenceByListingId = new Map<string, string>();
  for (const property of properties) {
    const references = [property.reference, ...property.extraVrplatformReferences];
    const { listingIds } = resolveListingIds(references, listingsByName);
    for (const listingId of listingIds) referenceByListingId.set(listingId, property.reference);
  }

  function mergeKey(listingId: string | null, date: string, accountName: string, baseDescription: string): string {
    return `${listingId ?? ""}|${date}|${accountName}|${baseDescription}`;
  }

  const baseRows: (OwnerBilledExpenseEntry & { key: string })[] = [];
  const markupRows: (OwnerBilledExpenseEntry & { key: string })[] = [];

  for (const entry of await getExpenseJournalEntries(String(year), "owners", undefined, MANAGER_EXPENSE_ACCOUNT_IDS)) {
    const month = Number(entry.txnAt.slice(5, 7));
    if (!months.includes(month)) continue;
    const listingId = entry.listingId ?? null;
    if (!listingId) continue;

    const date = entry.txnAt.slice(0, 10);
    const accountName = entry.account?.name ?? "Autre";
    const rawDescription = (entry.description ?? "").trim();
    const isMarkup = rawDescription.endsWith(MARKUP_DESCRIPTION_SUFFIX);
    const baseDescription = isMarkup
      ? rawDescription.slice(0, -MARKUP_DESCRIPTION_SUFFIX.length).trim()
      : rawDescription;

    const row = {
      reference: referenceByListingId.get(listingId) || null,
      date,
      accountName,
      description: baseDescription || null,
      cents: entry.centTotal,
      transactionId: entry.transactionId ?? null,
      txnCode: entry.txnCode ?? null,
      key: mergeKey(listingId, date, accountName, baseDescription),
    };
    (isMarkup ? markupRows : baseRows).push(row);
  }

  const merged = new Map<string, OwnerBilledExpenseEntry>();
  for (const { key, ...row } of baseRows) {
    const existing = merged.get(key);
    if (existing) existing.cents += row.cents;
    else merged.set(key, row);
  }
  // Markup fusionné dans sa dépense de base (même bien/compte/date/
  // description) — jamais affiché comme ligne séparée. Sans base
  // correspondante (rare), affiché quand même pour ne pas perdre le
  // montant, sous l'intitulé de base (sans "Markup (Expense)").
  for (const { key, ...row } of markupRows) {
    const existing = merged.get(key);
    if (existing) existing.cents += row.cents;
    else merged.set(`unmatched-markup:${key}:${merged.size}`, row);
  }

  return Array.from(merged.values()).sort(
    (a, b) => a.date.localeCompare(b.date) || (a.reference ?? "").localeCompare(b.reference ?? "")
  );
}

interface VrPlatformBankRecordListItem {
  id: string;
  description: string | null;
  date: string;
  amount: number;
  reconciliation: {
    status: string;
    transactions: { id: string; date: string; description: string | null; type: string; amount: number }[];
  };
}
interface VrPlatformBankRecordsListResponse {
  data: VrPlatformBankRecordListItem[];
  pagination: { page: number; totalPage: number };
}

export interface VrPlatformBankRecordMatch {
  id: string;
  description: string | null;
  date: string;
  amountCents: number;
  reconciliationStatus: string;
  lines: { id: string; date: string; description: string | null; type: string; amountCents: number }[];
}

/** Cherche, dans les vrais ENREGISTREMENTS BANCAIRES VRPlatform (ressource
 * /bank-records — le relevé bancaire réel, PAS /transactions qui ne sont
 * que les écritures comptables individuelles : un seul paiement bancaire
 * peut regrouper plusieurs transactions, ex: "Sweep It - New Flat Set Up et
 * Periodic Audit octobre 2026" à -4225,00€ regroupe 27 transactions de
 * -250€/-75€ chacune, trouvé via GET /bank-records/{id} — voir
 * reconciliation.transactions), ceux dont le montant correspond exactement
 * au montant payé — uniquement sur le montant, sans filtrer par
 * fournisseur. Plusieurs enregistrements peuvent partager le même montant
 * par coïncidence : tous sont renvoyés. */
export async function findBankRecordsByAmount(amountCents: number): Promise<VrPlatformBankRecordMatch[]> {
  const res = await vrPlatformFetch<VrPlatformBankRecordsListResponse>("/bank-records", {
    amount: String(-Math.abs(amountCents)),
    limit: "20",
  });
  return res.data.map((r) => ({
    id: r.id,
    description: r.description,
    date: r.date,
    amountCents: r.amount,
    reconciliationStatus: r.reconciliation.status,
    lines: r.reconciliation.transactions.map((t) => ({
      id: t.id,
      date: t.date,
      description: t.description,
      type: t.type,
      amountCents: t.amount,
    })),
  }));
}

interface VrPlatformReservationDetailed {
  id: string;
  checkIn: string | null;
  checkOut: string | null;
  bookedAt: string | null;
  nights: number;
  guestName: string | null;
  confirmationCode: string | null;
  bookingPlatform: string | null;
  status: "booked" | "canceled" | "inactive";
  lines: VrPlatformReservationLine[] | null;
}
interface VrPlatformReservationsDetailedResponse {
  data: VrPlatformReservationDetailed[];
  pagination: { page: number; totalPage: number };
}

export interface ReservationDetail {
  reservationId: string;
  checkIn: string;
  checkOut: string;
  /** Date à laquelle la réservation a été effectuée (bookedAt VRPlatform),
   * distincte des dates de séjour. */
  bookedAt: string | null;
  nights: number;
  guestName: string | null;
  confirmationCode: string | null;
  bookingPlatform: string | null;
  /** Rents / nuits — prix brut côté hébergement, avant déduction des
   * Channel Fees. */
  grossNightlyRateCents: number | null;
  /** Rents brut de la réservation (Brut), avant déduction des Channel
   * Fees — contrairement à netCommissionableRevenueCents qui est déjà net
   * de la commission plateforme. */
  rentsCents: number;
  /** Commission prélevée par la plateforme de réservation (Airbnb, etc.),
   * en euros, déjà connue côté VRPlatform (lignes "Channel Commissions...")
   * — pas un pourcentage recalculé, le vrai montant prélevé sur cette
   * réservation. */
  channelFeesCents: number;
  netCommissionableRevenueCents: number;
  commissionCents: number;
  expensesCents: number;
  netRevenueCents: number;
}

/** Détail réservation par réservation (et non agrégé par mois) pour un bien
 * sur des mois donnés d'une année — mêmes grandeurs que l'onglet Owner
 * (Net Commissionable Revenue, Commission, Expenses, Net Revenue), sans
 * Loyer/Excess qui n'ont pas de sens au niveau d'une réservation, plus le
 * prix brut par nuit. Une réservation est attribuée au mois de son
 * check-out, comme le reste de l'app (voir addListingMonthlyFinancials). */
export async function getPropertyReservationDetails(
  property: PortfolioProperty,
  year: number,
  months: number[]
): Promise<ReservationDetail[]> {
  const [listings, accountByLineType] = await Promise.all([listVrPlatformListings(), getReservationLineAccountMap()]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const references = [property.reference, ...property.extraVrplatformReferences];
  const { listingIds } = resolveListingIds(references, listingsByName);
  const commissionPercent = property.commissionPercent ?? 0;

  const results: ReservationDetail[] = [];

  for (const listingId of listingIds) {
    const expenseByReservation = await getListingExpenseCentsByReservation(listingId, String(year));
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
        listingId,
        date: String(year),
        dateField: "intersection",
        status: "booked",
        limit: "250",
        page: String(page),
        includeLines: "true",
      });
      for (const reservation of res.data) {
        if (!reservation.checkIn || !reservation.checkOut) continue;
        const checkOutDate = new Date(`${reservation.checkOut}T00:00:00Z`);
        if (checkOutDate.getUTCFullYear() !== year || !months.includes(checkOutDate.getUTCMonth() + 1)) continue;

        const { rentsCents, channelFeesCents } = classifyReservationLines(reservation.lines, accountByLineType);
        const netCommissionableRevenueCents = rentsCents - channelFeesCents;
        const commissionCents = Math.round((netCommissionableRevenueCents * commissionPercent) / 100);
        const netRevenueCents = netCommissionableRevenueCents - commissionCents;
        const expensesCents = Math.abs(expenseByReservation.get(reservation.id) ?? 0);
        const grossNightlyRateCents = reservation.nights > 0 ? Math.round(rentsCents / reservation.nights) : null;

        results.push({
          reservationId: reservation.id,
          checkIn: reservation.checkIn,
          checkOut: reservation.checkOut,
          bookedAt: reservation.bookedAt,
          nights: reservation.nights,
          guestName: reservation.guestName,
          confirmationCode: reservation.confirmationCode,
          bookingPlatform: reservation.bookingPlatform,
          grossNightlyRateCents,
          rentsCents,
          channelFeesCents,
          netCommissionableRevenueCents,
          commissionCents,
          expensesCents,
          netRevenueCents,
        });
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  }

  return results.sort((a, b) => a.checkIn.localeCompare(b.checkIn));
}

export interface PortfolioReservationDetail extends ReservationDetail {
  propertyId: string;
  reference: string;
  /** City Tax de cette réservation (ligne dédiée côté VRPlatform) — sert au
   * calcul du Profit Melvane (Commission + City Tax + Profit ménage, même
   * formule que l'onglet Revenus), pas à celui du Net Revenue propriétaire. */
  cityTaxCents: number;
  /** Transfer Fees de cette réservation (écriture comptable liée à la
   * réservation via reservationId, cf. /reports/journal-entries — pas dans
   * reservation.lines) — sert aussi au calcul du Profit Melvane. */
  transferFeesCents: number;
}

interface VrPlatformJournalEntriesWithReservationResponse {
  data: { txnAt: string; centTotal: number; reservationId: string | null }[];
  pagination: { page: number; totalPage: number };
}

/** Transfer Fees d'un listing sur un filtre de date VRPlatform (année ou
 * plage), regroupés par reservationId — même requête que
 * addListingTransferFees, mais on lit aussi reservationId sur chaque
 * écriture (déjà renvoyé par l'API) pour attribuer le montant à la
 * réservation plutôt qu'au mois. */
async function getListingTransferFeesByReservation(
  listingId: string,
  dateFilter: string,
  transferFeesAccountId: string | null
): Promise<Map<string, number>> {
  const byReservation = new Map<string, number>();
  if (!transferFeesAccountId) return byReservation;
  try {
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformJournalEntriesWithReservationResponse>("/reports/journal-entries", {
        accountIds: transferFeesAccountId,
        listingIds: listingId,
        date: dateFilter,
        status: "active",
        limit: "250",
        page: String(page),
      });
      for (const entry of res.data) {
        if (!entry.reservationId) continue;
        byReservation.set(entry.reservationId, (byReservation.get(entry.reservationId) ?? 0) + Math.abs(entry.centTotal));
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
  }
  return byReservation;
}

/** Version portefeuille de getPropertyReservationDetails — un seul appel
 * /listings + mapping comptable partagés entre tous les biens (au lieu d'un
 * appel par bien), résultats fusionnés en une seule liste avec propertyId/
 * reference pour pouvoir les afficher/trier/filtrer par bien. Utilisé par
 * l'onglet Réservations en sélection multi-biens (voir PropertyFinanceTable
 * pour le même principe de filtre biens/modèle/tags). */
export async function getPortfolioReservationDetails(
  properties: PortfolioProperty[],
  year: number,
  months: number[]
): Promise<PortfolioReservationDetail[]> {
  const [listings, accountByLineType, transferFeesAccountId] = await Promise.all([
    listVrPlatformListings(),
    getReservationLineAccountMap(),
    getAccountIdByName(TRANSFER_FEES_ACCOUNT),
  ]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));

  const perProperty = await Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      // Un bien peut regrouper plusieurs listings VRPlatform (référence
      // principale + références supplémentaires) — on garde la référence
      // exacte de CHAQUE listing pour l'affichage (colonne "Bien" de la
      // liste des réservations), tout le reste (propertyId, commission...)
      // continue de s'appuyer sur le bien (référence principale) comme
      // avant, cf. resolveListingIds.
      const referenceByListingId = new Map<string, string>();
      for (const reference of references) {
        const listing = listingsByName.get(reference.trim().toLowerCase());
        if (listing) referenceByListingId.set(listing.id, listing.name);
      }
      const listingIds = Array.from(referenceByListingId.keys());
      const commissionPercent = property.commissionPercent ?? 0;
      const results: PortfolioReservationDetail[] = [];

      for (const listingId of listingIds) {
        const listingReference = referenceByListingId.get(listingId) ?? property.reference;
        const [expenseByReservation, transferFeesByReservation] = await Promise.all([
          getListingExpenseCentsByReservation(listingId, String(year)),
          getListingTransferFeesByReservation(listingId, String(year), transferFeesAccountId),
        ]);
        let page = 1;
        for (;;) {
          const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
            listingId,
            date: String(year),
            dateField: "intersection",
            status: "booked",
            limit: "250",
            page: String(page),
            includeLines: "true",
          });
          for (const reservation of res.data) {
            if (!reservation.checkIn || !reservation.checkOut) continue;
            const checkOutDate = new Date(`${reservation.checkOut}T00:00:00Z`);
            if (checkOutDate.getUTCFullYear() !== year || !months.includes(checkOutDate.getUTCMonth() + 1)) continue;

            const { rentsCents, channelFeesCents, cityTaxCents } = classifyReservationLines(reservation.lines, accountByLineType);
            const netCommissionableRevenueCents = rentsCents - channelFeesCents;
            const commissionCents = Math.round((netCommissionableRevenueCents * commissionPercent) / 100);
            const netRevenueCents = netCommissionableRevenueCents - commissionCents;
            const expensesCents = Math.abs(expenseByReservation.get(reservation.id) ?? 0);
            const transferFeesCents = transferFeesByReservation.get(reservation.id) ?? 0;
            const grossNightlyRateCents = reservation.nights > 0 ? Math.round(rentsCents / reservation.nights) : null;

            results.push({
              propertyId: property.propertyId,
              reference: listingReference,
              reservationId: reservation.id,
              checkIn: reservation.checkIn,
              checkOut: reservation.checkOut,
              bookedAt: reservation.bookedAt,
              nights: reservation.nights,
              guestName: reservation.guestName,
              confirmationCode: reservation.confirmationCode,
              bookingPlatform: reservation.bookingPlatform,
              grossNightlyRateCents,
              rentsCents,
              channelFeesCents,
              netCommissionableRevenueCents,
              commissionCents,
              expensesCents,
              netRevenueCents,
              cityTaxCents,
              transferFeesCents,
            });
          }
          if (page >= res.pagination.totalPage) break;
          page++;
        }
      }
      return results;
    })
  );

  return perProperty.flat().sort((a, b) => a.checkIn.localeCompare(b.checkIn));
}

interface VrPlatformJournalEntrySearchResult {
  data: { description: string | null; reservationId?: string | null }[];
  pagination: { page: number; totalPage: number };
}

/** Le rattrapage de commission ménage posé à la main dans VRPlatform n'est
 * PAS une "Adjustment" de réservation (GET /reservations/{id}.adjustments,
 * qui reste vide) — ce sont de simples écritures de journal (comptes
 * "Management Fee Rebate"/"Accounts Payable"/"Expense Reimbursement
 * Revenue"), SANS reservationId, qui ne référencent la réservation que par
 * son confirmationCode en texte libre dans la description (ex: "Commission
 * ménage — 5300993280 (2026-10-21)"). On les retrouve donc via le
 * paramètre `search` de /reports/journal-entries, pas par reservationId —
 * confirmé en direct sur un cas réel. */
async function searchJournalEntryDescriptions(confirmationCode: string): Promise<string[]> {
  try {
    const res = await vrPlatformFetch<VrPlatformJournalEntrySearchResult>("/reports/journal-entries", {
      search: confirmationCode,
      limit: "50",
      page: "1",
    });
    return res.data.map((e) => e.description ?? "").filter((d) => d !== "");
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
    return [];
  }
}

// Nombre de recherches /reports/journal-entries?search=... en parallèle
// pour vérifier les rattrapages déjà posés — une recherche par réservation
// affichée dans l'onglet Rattrapage Ménage, limité pour rester raisonnable
// côté API.
const ADJUSTMENTS_CHECK_CONCURRENCY = 8;

/** Pour un lot de réservations (onglet Rattrapage Ménage), indique
 * lesquelles ont déjà un rattrapage de commission ménage posé dans
 * VRPlatform (description contenant "ménage" et le confirmationCode de la
 * réservation) — vérifié en direct dans VRPlatform plutôt qu'à partir d'un
 * marquage manuel côté app. */
export async function getAlreadyAdjustedReservationIds(
  reservations: { reservationId: string; confirmationCode: string | null }[]
): Promise<Set<string>> {
  const already = new Set<string>();
  let index = 0;
  async function worker() {
    for (;;) {
      const i = index++;
      if (i >= reservations.length) return;
      const r = reservations[i];
      if (!r.confirmationCode) continue;
      const descriptions = await searchJournalEntryDescriptions(r.confirmationCode);
      const hasMatch = descriptions.some(
        (d) => d.toLowerCase().includes("ménage") && d.includes(r.confirmationCode!)
      );
      if (hasMatch) already.add(r.reservationId);
    }
  }
  await Promise.all(Array.from({ length: Math.min(ADJUSTMENTS_CHECK_CONCURRENCY, reservations.length) }, worker));
  return already;
}

/** Version "réservations récentes" de getPortfolioReservationDetails —
 * filtre par date de réservation (dateField=bookedAt) sur [sinceDate,
 * untilDate] au lieu du mois de check-out, pour lister ce qui a été réservé
 * récemment quel que soit le mois du séjour (ex. "les réservations des 5
 * derniers jours"). Utilisé par l'onglet Réservations en mode "Derniers
 * jours".
 *
 * Expenses/Transfer Fees sont souvent postés après la réservation (autour du
 * check-out, parfois bien plus tard qu'elle) : les chercher uniquement sur
 * [sinceDate, untilDate] les manquerait presque toujours pour des
 * réservations tout juste faites, donc on élargit cette recherche précise à
 * une fenêtre glissante de 12 mois se terminant à untilDate (même principe
 * que le mode "année" qui cherche sur l'année entière plutôt que sur le(s)
 * mois affiché(s)). */
export async function getPortfolioReservationDetailsByBookedRange(
  properties: PortfolioProperty[],
  sinceDate: string,
  untilDate: string
): Promise<PortfolioReservationDetail[]> {
  const [listings, accountByLineType, transferFeesAccountId] = await Promise.all([
    listVrPlatformListings(),
    getReservationLineAccountMap(),
    getAccountIdByName(TRANSFER_FEES_ACCOUNT),
  ]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const bookedFilter = `${sinceDate}...${untilDate}`;
  const expenseLookupSinceDate = new Date(`${untilDate}T00:00:00Z`);
  expenseLookupSinceDate.setUTCFullYear(expenseLookupSinceDate.getUTCFullYear() - 1);
  const expenseDateFilter = `${expenseLookupSinceDate.toISOString().slice(0, 10)}...${untilDate}`;

  const perProperty = await Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      // Voir le commentaire équivalent dans getPortfolioReservationDetails :
      // on garde la référence exacte de chaque listing pour l'affichage.
      const referenceByListingId = new Map<string, string>();
      for (const reference of references) {
        const listing = listingsByName.get(reference.trim().toLowerCase());
        if (listing) referenceByListingId.set(listing.id, listing.name);
      }
      const listingIds = Array.from(referenceByListingId.keys());
      const commissionPercent = property.commissionPercent ?? 0;
      const results: PortfolioReservationDetail[] = [];

      for (const listingId of listingIds) {
        const listingReference = referenceByListingId.get(listingId) ?? property.reference;
        const [expenseByReservation, transferFeesByReservation] = await Promise.all([
          getListingExpenseCentsByReservation(listingId, expenseDateFilter),
          getListingTransferFeesByReservation(listingId, expenseDateFilter, transferFeesAccountId),
        ]);
        let page = 1;
        for (;;) {
          const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
            listingId,
            date: bookedFilter,
            dateField: "bookedAt",
            status: "booked",
            limit: "250",
            page: String(page),
            includeLines: "true",
          });
          for (const reservation of res.data) {
            if (!reservation.checkIn || !reservation.checkOut) continue;

            const { rentsCents, channelFeesCents, cityTaxCents } = classifyReservationLines(reservation.lines, accountByLineType);
            const netCommissionableRevenueCents = rentsCents - channelFeesCents;
            const commissionCents = Math.round((netCommissionableRevenueCents * commissionPercent) / 100);
            const netRevenueCents = netCommissionableRevenueCents - commissionCents;
            const expensesCents = Math.abs(expenseByReservation.get(reservation.id) ?? 0);
            const transferFeesCents = transferFeesByReservation.get(reservation.id) ?? 0;
            const grossNightlyRateCents = reservation.nights > 0 ? Math.round(rentsCents / reservation.nights) : null;

            results.push({
              propertyId: property.propertyId,
              reference: listingReference,
              reservationId: reservation.id,
              checkIn: reservation.checkIn,
              checkOut: reservation.checkOut,
              bookedAt: reservation.bookedAt,
              nights: reservation.nights,
              guestName: reservation.guestName,
              confirmationCode: reservation.confirmationCode,
              bookingPlatform: reservation.bookingPlatform,
              grossNightlyRateCents,
              rentsCents,
              channelFeesCents,
              netCommissionableRevenueCents,
              commissionCents,
              expensesCents,
              netRevenueCents,
              cityTaxCents,
              transferFeesCents,
            });
          }
          if (page >= res.pagination.totalPage) break;
          page++;
        }
      }
      return results;
    })
  );

  // Les plus récemment réservées en premier — c'est le sens de "les dernières".
  return perProperty.flat().sort((a, b) => (b.bookedAt ?? "").localeCompare(a.bookedAt ?? ""));
}

export interface PaymentTrackingReservation {
  propertyId: string;
  reference: string;
  confirmationCode: string | null;
  checkIn: string;
  checkOut: string | null;
  bookingPlatform: string | null;
  guestName: string | null;
  netCommissionableRevenueCents: number;
}

/** Réservations dont le CHECK-IN tombe dans [startDate, endDate] (inclus),
 * avec juste de quoi suivre un paiement attendu (montant Rents − Channel
 * Fees, comme netCommissionableRevenueCents ailleurs) — pas d'Expenses/
 * Transfer Fees, inutiles ici. Filtre par check-in plutôt que check-out car
 * le paiement du voyageur arrive en fonction de la date d'arrivée, pas de
 * départ. Utilisé par l'onglet Paiements. */
export async function getPortfolioReservationsByCheckInRange(
  properties: PortfolioProperty[],
  startDate: string,
  endDate: string
): Promise<PaymentTrackingReservation[]> {
  const [listings, accountByLineType] = await Promise.all([listVrPlatformListings(), getReservationLineAccountMap()]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const checkInFilter = `${startDate}...${endDate}`;

  const perProperty = await Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const referenceByListingId = new Map<string, string>();
      for (const reference of references) {
        const listing = listingsByName.get(reference.trim().toLowerCase());
        if (listing) referenceByListingId.set(listing.id, listing.name);
      }
      const listingIds = Array.from(referenceByListingId.keys());
      const results: PaymentTrackingReservation[] = [];

      for (const listingId of listingIds) {
        const listingReference = referenceByListingId.get(listingId) ?? property.reference;
        let page = 1;
        for (;;) {
          const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
            listingId,
            date: checkInFilter,
            dateField: "checkIn",
            status: "booked",
            limit: "250",
            page: String(page),
            includeLines: "true",
          });
          for (const reservation of res.data) {
            if (!reservation.checkIn) continue;
            const { rentsCents, channelFeesCents } = classifyReservationLines(reservation.lines, accountByLineType);
            results.push({
              propertyId: property.propertyId,
              reference: listingReference,
              confirmationCode: reservation.confirmationCode,
              checkIn: reservation.checkIn,
              checkOut: reservation.checkOut,
              bookingPlatform: reservation.bookingPlatform,
              guestName: reservation.guestName,
              netCommissionableRevenueCents: rentsCents - channelFeesCents,
            });
          }
          if (page >= res.pagination.totalPage) break;
          page++;
        }
      }
      return results;
    })
  );

  return perProperty.flat().sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.reference.localeCompare(b.reference));
}

/** Version "plage de dates" de getPropertyReservationDetails — filtre
 * directement côté serveur (dateField=checkOut) sur [startDate, endDate]
 * (inclus, YYYY-MM-DD) au lieu d'une année + une liste de mois. Utilisé par
 * l'onglet Analyse en mode plage de dates. */
export async function getPropertyReservationDetailsForDateRange(
  property: PortfolioProperty,
  startDate: string,
  endDate: string
): Promise<ReservationDetail[]> {
  const [listings, accountByLineType] = await Promise.all([listVrPlatformListings(), getReservationLineAccountMap()]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const references = [property.reference, ...property.extraVrplatformReferences];
  const { listingIds } = resolveListingIds(references, listingsByName);
  const commissionPercent = property.commissionPercent ?? 0;
  const rangeFilter = `${startDate}...${endDate}`;

  const results: ReservationDetail[] = [];

  for (const listingId of listingIds) {
    const expenseByReservation = await getListingExpenseCentsByReservation(listingId, rangeFilter);
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
        listingId,
        date: rangeFilter,
        dateField: "checkOut",
        status: "booked",
        limit: "250",
        page: String(page),
        includeLines: "true",
      });
      for (const reservation of res.data) {
        if (!reservation.checkIn || !reservation.checkOut) continue;

        const { rentsCents, channelFeesCents } = classifyReservationLines(reservation.lines, accountByLineType);
        const netCommissionableRevenueCents = rentsCents - channelFeesCents;
        const commissionCents = Math.round((netCommissionableRevenueCents * commissionPercent) / 100);
        const netRevenueCents = netCommissionableRevenueCents - commissionCents;
        const expensesCents = Math.abs(expenseByReservation.get(reservation.id) ?? 0);
        const grossNightlyRateCents = reservation.nights > 0 ? Math.round(rentsCents / reservation.nights) : null;

        results.push({
          reservationId: reservation.id,
          checkIn: reservation.checkIn,
          checkOut: reservation.checkOut,
          bookedAt: reservation.bookedAt,
          nights: reservation.nights,
          guestName: reservation.guestName,
          confirmationCode: reservation.confirmationCode,
          bookingPlatform: reservation.bookingPlatform,
          grossNightlyRateCents,
          rentsCents,
          channelFeesCents,
          netCommissionableRevenueCents,
          commissionCents,
          expensesCents,
          netRevenueCents,
        });
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  }

  return results.sort((a, b) => a.checkIn.localeCompare(b.checkIn));
}

export interface UpcomingReservationRate {
  confirmationCode: string | null;
  /** Rents / nuits — prix brut réellement facturé pour cette réservation,
   * même calcul que ReservationDetail.grossNightlyRateCents. */
  grossNightlyRateCents: number | null;
}

/** Prix brut/nuit réellement facturé des réservations dont le séjour croise
 * [startDate, endDate] (YYYY-MM-DD, incluses), pour chaque bien du
 * portefeuille — sert à retrouver le prix réellement vendu d'une nuit
 * occupée sur le calendrier Guesty (dont le prix affiché reflète le tarif
 * du jour, pas ce qui a été payé), voir /api/finance/booking-window-portfolio.
 * Contrairement à getPropertyReservationDetails, filtre par intersection de
 * séjour et pas par mois de check-out : une réservation encore à venir doit
 * être incluse même si son check-out n'est pas encore connu comme "dans la
 * période". */
export async function getPortfolioUpcomingReservationRates(
  properties: PortfolioProperty[],
  startDate: string,
  endDate: string
): Promise<Map<string, UpcomingReservationRate[]>> {
  const [listings, accountByLineType] = await Promise.all([listVrPlatformListings(), getReservationLineAccountMap()]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const dateFilter = `${startDate}...${endDate}`;

  const entries = await Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds } = resolveListingIds(references, listingsByName);
      const rates: UpcomingReservationRate[] = [];

      for (const listingId of listingIds) {
        let page = 1;
        for (;;) {
          const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
            listingId,
            date: dateFilter,
            dateField: "intersection",
            status: "booked",
            limit: "250",
            page: String(page),
            includeLines: "true",
          });
          for (const reservation of res.data) {
            const { rentsCents } = classifyReservationLines(reservation.lines, accountByLineType);
            const grossNightlyRateCents = reservation.nights > 0 ? Math.round(rentsCents / reservation.nights) : null;
            rates.push({ confirmationCode: reservation.confirmationCode, grossNightlyRateCents });
          }
          if (page >= res.pagination.totalPage) break;
          page++;
        }
      }

      return [property.propertyId, rates] as const;
    })
  );

  return new Map(entries);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export interface BookingWindowStats {
  /** Nombre de réservations faites (bookedAt) sur les 12 derniers mois,
   * entrant dans le calcul — quelle que soit la date de check-in, y compris
   * les séjours encore à venir. */
  sampleSize: number;
  /** Médiane du nombre de jours entre la date de réservation (bookedAt) et
   * le check-in — la "fenêtre de réservation". */
  medianLeadTimeDays: number | null;
  /** Durée moyenne de séjour (nuits), sur le même échantillon. */
  avgLengthOfStayNights: number | null;
  /** Répartition des réservations par fenêtre de réservation (% de
   * sampleSize, null si sampleSize == 0) : moins de 7 jours, de 7 à 15 jours
   * inclus, plus de 15 jours. */
  leadTimeBuckets: {
    under7Percent: number | null;
    from7To15Percent: number | null;
    over15Percent: number | null;
  };
}

function bookingWindowDateFilter(referenceDate: Date): string {
  const until = referenceDate;
  const since = new Date(until);
  since.setUTCFullYear(since.getUTCFullYear() - 1);
  return `${since.toISOString().slice(0, 10)}...${until.toISOString().slice(0, 10)}`;
}

async function fetchBookingWindowForListings(listingIds: string[], dateFilter: string): Promise<BookingWindowStats> {
  const leadTimesDays: number[] = [];
  const nightsList: number[] = [];

  for (const listingId of listingIds) {
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
        listingId,
        date: dateFilter,
        dateField: "bookedAt",
        status: "booked",
        limit: "250",
        page: String(page),
      });
      for (const reservation of res.data) {
        if (!reservation.checkIn || !reservation.bookedAt) continue;
        const bookedAtMs = new Date(`${reservation.bookedAt}T00:00:00Z`).getTime();
        const checkInMs = new Date(`${reservation.checkIn}T00:00:00Z`).getTime();
        const leadTimeDays = Math.round((checkInMs - bookedAtMs) / MS_PER_DAY);
        if (Number.isFinite(leadTimeDays)) leadTimesDays.push(leadTimeDays);
        if (reservation.nights != null) nightsList.push(reservation.nights);
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  }

  const sampleSize = leadTimesDays.length;
  const under7 = leadTimesDays.filter((d) => d < 7).length;
  const from7To15 = leadTimesDays.filter((d) => d >= 7 && d <= 15).length;
  const over15 = leadTimesDays.filter((d) => d > 15).length;

  return {
    sampleSize,
    medianLeadTimeDays: median(leadTimesDays),
    avgLengthOfStayNights: nightsList.length > 0 ? nightsList.reduce((sum, n) => sum + n, 0) / nightsList.length : null,
    leadTimeBuckets: {
      under7Percent: sampleSize > 0 ? (under7 / sampleSize) * 100 : null,
      from7To15Percent: sampleSize > 0 ? (from7To15 / sampleSize) * 100 : null,
      over15Percent: sampleSize > 0 ? (over15 / sampleSize) * 100 : null,
    },
  };
}

/** Fenêtre de réservation médiane et durée moyenne de séjour, sur les
 * réservations FAITES (bookedAt) au cours des 12 derniers mois glissants —
 * y compris celles dont le check-in est encore à venir. Bascule
 * volontairement sur dateField=bookedAt (contrairement au reste de l'app,
 * qui attribue une réservation au mois de son check-out) car la question
 * posée ici est "quand réserve-t-on", pas "quand facture-t-on". */
export async function getPropertyBookingWindowStats(
  property: PortfolioProperty,
  referenceDate: Date = new Date()
): Promise<BookingWindowStats> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const references = [property.reference, ...property.extraVrplatformReferences];
  const { listingIds } = resolveListingIds(references, listingsByName);
  return fetchBookingWindowForListings(listingIds, bookingWindowDateFilter(referenceDate));
}

export interface PropertyBookingWindowResult extends BookingWindowStats {
  propertyId: string;
  reference: string;
  notFoundReferences: string[];
  /** IDs Guesty natifs de TOUS les listings résolus du bien (référence
   * principale + références supplémentaires) — un bien à plusieurs unités
   * (ex: 4TOU) a une réservation sur n'importe laquelle d'entre elles, pas
   * seulement la principale. Se limiter au seul listing principal faisait
   * apparaître un TR à court terme nul alors qu'une réservation existait
   * bien, mais sur un listing secondaire du même bien. Sert à enchaîner un
   * calcul basé sur le calendrier Guesty (ex. TR à court terme) sans refaire
   * de résolution de listing. */
  guestyListingIds: string[];
}

/** Version portefeuille de getPropertyBookingWindowStats — un seul appel
 * /listings partagé entre tous les biens, puis une requête par bien (en
 * parallèle) sur ses listings résolus. Utilisé par l'onglet Remplissage. */
export async function getPortfolioBookingWindowStats(
  properties: PortfolioProperty[],
  referenceDate: Date = new Date()
): Promise<PropertyBookingWindowResult[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const listingsById = new Map(listings.map((l) => [l.id, l]));
  const dateFilter = bookingWindowDateFilter(referenceDate);

  return Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds, notFoundReferences } = resolveListingIds(references, listingsByName);
      const stats = await fetchBookingWindowForListings(listingIds, dateFilter);
      const guestyListingIds = listingIds
        .map((id) => listingsById.get(id)?.uniqueRef)
        .filter((id): id is string => !!id);
      return {
        propertyId: property.propertyId,
        reference: property.reference,
        notFoundReferences,
        guestyListingIds,
        ...stats,
      };
    })
  );
}

export interface MonthlyFinance {
  /** 1 (janvier) à 12 (décembre). */
  month: number;
  rentsCents: number;
  channelFeesCents: number;
  cityTaxCents: number;
  transferFeesCents: number;
  /** Écritures du compte "Expense Markup Revenue" (majoration facturée sur
   * les dépenses refacturées au propriétaire). */
  markupCents: number;
  /** Dépenses réellement payées par le manager pour ce bien (voir
   * MANAGER_EXPENSE_ACCOUNT_IDS / addListingManagerExpense), négatif. */
  managerExpenseCents: number;
  /** Somme des sections "Operating & Maintenance Expenses", "Adjustments" et
   * "Processing Fees" de la configuration du owner statement VRPlatform
   * (voir EXPENSE_ACCOUNT_IDS) — 0 si non demandé via includeExpenses. */
  expensesCents: number;
  netRevenueCents: number;
  /** Nuits occupées dans le mois calendaire (réparties par intersection —
   * une réservation à cheval sur deux mois compte ses nuits dans chacun).
   * Sert au taux de remplissage. Ne pas diviser rentsCents par ce champ :
   * rentsCents est attribué en entier au mois de check-out (voir
   * checkoutNights), pas réparti par intersection comme nightsBooked — les
   * deux bases ne sont pas comparables. */
  nightsBooked: number;
  /** Nuits totales des réservations dont le check-out tombe dans ce mois —
   * même base d'attribution que rentsCents (réservation entière, mois de
   * check-out), contrairement à nightsBooked. À utiliser pour calculer un
   * prix moyen par nuit (rentsCents / checkoutNights). */
  checkoutNights: number;
  daysInMonth: number;
  fillRate: number;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function overlapNights(checkIn: string, checkOut: string, year: number, month: number): number {
  const checkInMs = Date.parse(`${checkIn}T00:00:00Z`);
  const checkOutMs = Date.parse(`${checkOut}T00:00:00Z`);
  const monthStartMs = Date.UTC(year, month - 1, 1);
  const monthEndMs = Date.UTC(year, month, 1);
  return Math.max(0, (Math.min(checkOutMs, monthEndMs) - Math.max(checkInMs, monthStartMs)) / MS_PER_DAY);
}

function emptyMonths(year: number): MonthlyFinance[] {
  return Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    rentsCents: 0,
    channelFeesCents: 0,
    cityTaxCents: 0,
    transferFeesCents: 0,
    markupCents: 0,
    managerExpenseCents: 0,
    expensesCents: 0,
    netRevenueCents: 0,
    nightsBooked: 0,
    checkoutNights: 0,
    daysInMonth: daysInMonth(year, i + 1),
    fillRate: 0,
  }));
}

function finalizeMonths(months: MonthlyFinance[]): MonthlyFinance[] {
  for (const entry of months) {
    entry.netRevenueCents = entry.rentsCents - entry.channelFeesCents;
    entry.fillRate = entry.daysInMonth > 0 ? entry.nightsBooked / entry.daysInMonth : 0;
  }
  return months;
}

async function addListingMonthlyFinancials(
  months: MonthlyFinance[],
  listingId: string,
  year: number,
  accountByLineType: Map<string, string>
): Promise<void> {
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformReservationsResponse>("/reservations", {
      listingId,
      date: String(year),
      dateField: "intersection",
      status: "booked",
      limit: "250",
      page: String(page),
      includeLines: "true",
    });

    for (const reservation of res.data) {
      if (!reservation.checkIn || !reservation.checkOut) continue;

      for (const entry of months) {
        const nights = overlapNights(reservation.checkIn, reservation.checkOut, year, entry.month);
        if (nights > 0) entry.nightsBooked += nights;
      }

      const checkOutDate = new Date(`${reservation.checkOut}T00:00:00Z`);
      if (checkOutDate.getUTCFullYear() === year) {
        const { rentsCents, channelFeesCents, cityTaxCents } = classifyReservationLines(reservation.lines, accountByLineType);
        const entry = months[checkOutDate.getUTCMonth()];
        entry.rentsCents += rentsCents;
        entry.channelFeesCents += channelFeesCents;
        entry.cityTaxCents += cityTaxCents;
        const checkInMs = Date.parse(`${reservation.checkIn}T00:00:00Z`);
        const checkOutMs = Date.parse(`${reservation.checkOut}T00:00:00Z`);
        entry.checkoutNights += Math.round((checkOutMs - checkInMs) / MS_PER_DAY);
      }
    }

    if (page >= res.pagination.totalPage) break;
    page++;
  }
}

/** ID Guesty natif du listing VRPlatform correspondant à une référence de
 * bien — utilisé par la vue calendrier de l'espace propriétaire pour
 * interroger l'API Guesty directement. */
export async function getGuestyListingIdForReference(reference: string): Promise<string | null> {
  const listings = await listVrPlatformListings();
  const match = listings.find((l) => l.name.trim().toLowerCase() === reference.trim().toLowerCase());
  return match?.uniqueRef ?? null;
}

export interface PortfolioProperty {
  propertyId: string;
  reference: string;
  name: string | null;
  rentType: "fixe" | "variable" | "fixe_variable" | null;
  rentAmount: number | null;
  commissionPercent: number | null;
  extraVrplatformReferences: string[];
  /** Loyer seul / charges seules (euros) et données de franchise de bail,
   * utilisés pour réduire le loyer fixe affiché le mois où la franchise se
   * termine (voir `lib/bail.ts`). Optionnels : absents côté onglet Owner. */
  rentAmountEuros?: number | null;
  chargesAmountEuros?: number | null;
  leaseStartDate?: string | null;
  leaseRentFreePeriodText?: string | null;
}

/** Résout, pour un bien, les listings VRPlatform qui lui correspondent (sa
 * référence + ses références supplémentaires), à partir d'une liste de
 * listings déjà chargée en mémoire. */
function resolveListingIds(
  references: string[],
  listingsByName: Map<string, VrPlatformListingOption>
): { listingIds: string[]; notFoundReferences: string[] } {
  const listingIds: string[] = [];
  const notFoundReferences: string[] = [];
  for (const reference of references) {
    const listing = listingsByName.get(reference.trim().toLowerCase());
    if (listing) listingIds.push(listing.id);
    else notFoundReferences.push(reference);
  }
  return { listingIds, notFoundReferences };
}

/** ID Guesty du listing principal de chaque bien du portefeuille (référence
 * exacte, pas les références supplémentaires), en un seul appel /listings
 * partagé — plus efficace que d'appeler getGuestyListingIdForReference une
 * fois par bien (qui refait un appel /listings complet à chaque fois). */
export async function getPortfolioGuestyListingIds(
  properties: PortfolioProperty[]
): Promise<Map<string, string | null>> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  return new Map(
    properties.map((property) => [
      property.propertyId,
      listingsByName.get(property.reference.trim().toLowerCase())?.uniqueRef ?? null,
    ])
  );
}

/** Adresse complète (Guesty address.full) de chaque référence demandée —
 * un appel /listings partagé pour résoudre les IDs Guesty, puis un appel
 * Guesty par bien (fields=address uniquement) en concurrence limitée. Sert
 * aux factures PDF (Facturation clients), qui ont besoin de l'adresse du
 * bien mais pas du reste de la fiche Guesty. */
export async function getPropertyAddressesByReference(references: string[]): Promise<Map<string, string | null>> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));

  const uniqueReferences = Array.from(new Set(references));
  const addresses = await mapWithGuestyConcurrency(
    uniqueReferences,
    async (reference) => {
      const guestyListingId = listingsByName.get(reference.trim().toLowerCase())?.uniqueRef ?? null;
      if (!guestyListingId) return null;
      try {
        const listing = await getGuestyListing(guestyListingId, ["address"]);
        return listing.address?.full ?? null;
      } catch {
        return null;
      }
    },
    5
  );

  return new Map(uniqueReferences.map((reference, i) => [reference, addresses[i]]));
}

export interface PropertyMonthlyResult {
  propertyId: string;
  reference: string;
  name: string | null;
  isFixedRent: boolean;
  fixedRentAmountCents: number | null;
  commissionPercent: number | null;
  months: MonthlyFinance[];
  notFoundReferences: string[];
  rentAmountEuros: number | null;
  chargesAmountEuros: number | null;
  leaseStartDate: string | null;
  leaseRentFreePeriodText: string | null;
}

/** Rents, Channel Fees, Net Commissionable Revenue et taux de remplissage de
 * chaque mois d'une année, pour chaque bien du portefeuille — un seul appel
 * VRPlatform pour la liste des listings et le mapping comptable, puis un
 * calcul par bien (en parallèle) sur ses listings résolus. `includeExpenses`
 * ajoute un appel /reports/journal-entries supplémentaire par listing (voir
 * EXPENSE_ACCOUNT_IDS) — désactivé par défaut pour ne pas ralentir les
 * onglets qui n'en ont pas besoin. */
export async function getPortfolioMonthlyFinancials(
  properties: PortfolioProperty[],
  year: number,
  options: { includeExpenses?: boolean } = {}
): Promise<PropertyMonthlyResult[]> {
  const [listings, accountByLineType, transferFeesAccountId, markupAccountId] = await Promise.all([
    listVrPlatformListings(),
    getReservationLineAccountMap(),
    getAccountIdByName(TRANSFER_FEES_ACCOUNT),
    getAccountIdByName(MARKUP_ACCOUNT),
  ]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));

  return Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds, notFoundReferences } = resolveListingIds(references, listingsByName);
      const months = emptyMonths(year);
      const rawExpenseCentsByMonth = new Array(12).fill(0) as number[];
      for (const listingId of listingIds) {
        await addListingMonthlyFinancials(months, listingId, year, accountByLineType);
        if (transferFeesAccountId) await addListingTransferFees(months, listingId, year, transferFeesAccountId);
        if (markupAccountId) await addListingMarkup(months, listingId, year, markupAccountId);
        await addListingManagerExpense(months, listingId, year);
        if (options.includeExpenses) {
          const listingExpenses = await getListingExpenseCentsByMonth(listingId, year);
          for (let i = 0; i < 12; i++) rawExpenseCentsByMonth[i] += listingExpenses[i];
        }
      }
      if (options.includeExpenses) {
        for (let i = 0; i < 12; i++) months[i].expensesCents = Math.abs(rawExpenseCentsByMonth[i]);
      }
      return {
        propertyId: property.propertyId,
        reference: property.reference,
        name: property.name,
        isFixedRent: property.rentType === "fixe",
        fixedRentAmountCents: property.rentAmount != null ? Math.round(property.rentAmount * 100) : null,
        commissionPercent: property.commissionPercent,
        months: finalizeMonths(months),
        notFoundReferences,
        rentAmountEuros: property.rentAmountEuros ?? null,
        chargesAmountEuros: property.chargesAmountEuros ?? null,
        leaseStartDate: property.leaseStartDate ?? null,
        leaseRentFreePeriodText: property.leaseRentFreePeriodText ?? null,
      };
    })
  );
}

function overlapNightsInRange(checkIn: string, checkOut: string, startDate: string, endDate: string): number {
  const checkInMs = Date.parse(`${checkIn}T00:00:00Z`);
  const checkOutMs = Date.parse(`${checkOut}T00:00:00Z`);
  const rangeStartMs = Date.parse(`${startDate}T00:00:00Z`);
  const rangeEndMs = Date.parse(`${endDate}T00:00:00Z`) + MS_PER_DAY; // endDate incluse
  return Math.max(0, (Math.min(checkOutMs, rangeEndMs) - Math.max(checkInMs, rangeStartMs)) / MS_PER_DAY);
}

export interface RangeFinance {
  startDate: string;
  endDate: string;
  rentsCents: number;
  channelFeesCents: number;
  cityTaxCents: number;
  transferFeesCents: number;
  expensesCents: number;
  netRevenueCents: number;
  /** Nuits occupées dans la plage (intersection — une réservation à cheval
   * sur une borne compte ses nuits qui tombent dedans). */
  nightsBooked: number;
  /** Nuits des réservations dont le check-out tombe dans la plage — même
   * base d'attribution que rentsCents (voir MonthlyFinance.checkoutNights). */
  checkoutNights: number;
  daysInRange: number;
  fillRate: number;
}

export interface PropertyRangeResult {
  propertyId: string;
  reference: string;
  name: string | null;
  isFixedRent: boolean;
  fixedRentAmountCents: number | null;
  commissionPercent: number | null;
  finance: RangeFinance;
  notFoundReferences: string[];
}

/** Version "plage de dates" de getPortfolioMonthlyFinancials — un seul
 * bucket au lieu d'un par mois calendaire, pour un intervalle [startDate,
 * endDate] arbitraire (inclus, YYYY-MM-DD, peut chevaucher deux mois ou deux
 * années). Utilisé par l'onglet Analyse en mode "plage de dates" (ex. les 30
 * prochains jours, ouvert depuis l'onglet Tendances). */
export async function getPortfolioFinancialsForDateRange(
  properties: PortfolioProperty[],
  startDate: string,
  endDate: string,
  options: { includeExpenses?: boolean } = {}
): Promise<PropertyRangeResult[]> {
  const [listings, accountByLineType, transferFeesAccountId] = await Promise.all([
    listVrPlatformListings(),
    getReservationLineAccountMap(),
    getAccountIdByName(TRANSFER_FEES_ACCOUNT),
  ]);
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const rangeFilter = `${startDate}...${endDate}`;
  const daysInRange =
    Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / MS_PER_DAY) + 1;

  return Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds, notFoundReferences } = resolveListingIds(references, listingsByName);

      let rentsCents = 0;
      let channelFeesCents = 0;
      let cityTaxCents = 0;
      let transferFeesCents = 0;
      let expensesCents = 0;
      let nightsBooked = 0;
      let checkoutNights = 0;

      for (const listingId of listingIds) {
        // Nuits occupées (intersection, comptage partiel sur les bornes).
        let page = 1;
        for (;;) {
          const res = await vrPlatformFetch<VrPlatformReservationsResponse>("/reservations", {
            listingId,
            date: rangeFilter,
            dateField: "intersection",
            status: "booked",
            limit: "250",
            page: String(page),
          });
          for (const reservation of res.data) {
            if (!reservation.checkIn || !reservation.checkOut) continue;
            nightsBooked += overlapNightsInRange(reservation.checkIn, reservation.checkOut, startDate, endDate);
          }
          if (page >= res.pagination.totalPage) break;
          page++;
        }

        // Rents/Channel Fees/City Tax/checkoutNights (check-out dans la plage).
        page = 1;
        for (;;) {
          const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
            listingId,
            date: rangeFilter,
            dateField: "checkOut",
            status: "booked",
            limit: "250",
            page: String(page),
            includeLines: "true",
          });
          for (const reservation of res.data) {
            if (!reservation.checkIn || !reservation.checkOut) continue;
            const { rentsCents: r, channelFeesCents: c, cityTaxCents: t } = classifyReservationLines(
              reservation.lines,
              accountByLineType
            );
            rentsCents += r;
            channelFeesCents += c;
            cityTaxCents += t;
            const checkInMs = Date.parse(`${reservation.checkIn}T00:00:00Z`);
            const checkOutMs = Date.parse(`${reservation.checkOut}T00:00:00Z`);
            checkoutNights += Math.round((checkOutMs - checkInMs) / MS_PER_DAY);
          }
          if (page >= res.pagination.totalPage) break;
          page++;
        }

        // Transfer Fees (écritures comptables, pas dans reservation.lines).
        if (transferFeesAccountId) {
          try {
            let p = 1;
            for (;;) {
              const res = await vrPlatformFetch<VrPlatformJournalEntriesResponse>("/reports/journal-entries", {
                accountIds: transferFeesAccountId,
                listingIds: listingId,
                date: rangeFilter,
                status: "active",
                limit: "250",
                page: String(p),
              });
              for (const entry of res.data) transferFeesCents += Math.abs(entry.centTotal);
              if (p >= res.pagination.totalPage) break;
              p++;
            }
          } catch {
            // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
          }
        }

        if (options.includeExpenses) {
          for (const entry of await getListingExpenseEntries(listingId, rangeFilter)) {
            expensesCents += Math.abs(entry.centTotal);
          }
        }
      }

      const netRevenueCents = rentsCents - channelFeesCents;
      const fillRate = daysInRange > 0 ? nightsBooked / daysInRange : 0;

      return {
        propertyId: property.propertyId,
        reference: property.reference,
        name: property.name,
        isFixedRent: property.rentType === "fixe",
        fixedRentAmountCents: property.rentAmount != null ? Math.round(property.rentAmount * 100) : null,
        commissionPercent: property.commissionPercent,
        finance: {
          startDate,
          endDate,
          rentsCents,
          channelFeesCents,
          cityTaxCents,
          transferFeesCents,
          expensesCents,
          netRevenueCents,
          nightsBooked,
          checkoutNights,
          daysInRange,
          fillRate,
        },
        notFoundReferences,
      };
    })
  );
}

/** Nuits réservées d'un listing sur un mois donné (borne "intersection" —
 * une réservation à cheval sur le mois compte ses nuits qui tombent dedans). */
async function sumListingNightsForMonth(listingId: string, year: number, month: number): Promise<number> {
  const dateParam = `${year}-${String(month).padStart(2, "0")}`;
  let nightsBooked = 0;
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformReservationsResponse>("/reservations", {
      listingId,
      date: dateParam,
      dateField: "intersection",
      status: "booked",
      limit: "250",
      page: String(page),
    });
    for (const reservation of res.data) {
      if (!reservation.checkIn || !reservation.checkOut) continue;
      nightsBooked += overlapNights(reservation.checkIn, reservation.checkOut, year, month);
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return nightsBooked;
}

export interface PropertyMonthOccupancy {
  month: number;
  nightsBooked: number;
  daysInMonth: number;
  fillRate: number;
}

export interface PropertyOccupancyResult {
  propertyId: string;
  reference: string;
  name: string | null;
  months: PropertyMonthOccupancy[];
  notFoundReferences: string[];
}

/** Taux de remplissage d'un ou plusieurs mois d'une année, pour chaque bien
 * du portefeuille — un bien réparti sur plusieurs listings VRPlatform
 * (référence + références supplémentaires) est regroupé en une seule ligne,
 * comme le reste de l'app. Utilisé par l'onglet Remplissage. */
export async function getPropertyOccupancyForMonths(
  properties: PortfolioProperty[],
  year: number,
  months: number[]
): Promise<PropertyOccupancyResult[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));

  return Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds, notFoundReferences } = resolveListingIds(references, listingsByName);
      const monthResults = await Promise.all(
        months.map(async (month) => {
          const nightsPerListing = await Promise.all(
            listingIds.map((listingId) => sumListingNightsForMonth(listingId, year, month))
          );
          const nightsBooked = nightsPerListing.reduce((sum, n) => sum + n, 0);
          const days = daysInMonth(year, month);
          return { month, nightsBooked, daysInMonth: days, fillRate: days > 0 ? nightsBooked / days : 0 };
        })
      );
      return {
        propertyId: property.propertyId,
        reference: property.reference,
        name: property.name,
        months: monthResults,
        notFoundReferences,
      };
    })
  );
}

export interface PropertyCheckout {
  date: string;
  /** Référence de réservation (confirmation code VRPlatform) — null si non
   * renseignée côté VRPlatform. Utilisé pour l'export Expense Ménage (une
   * ligne par check-out plutôt qu'agrégée par bien). */
  confirmationCode: string | null;
  /** ID VRPlatform (UUID) de la réservation — sert à recouper avec les
   * écritures déjà postées sur le compte Housekeeping (voir
   * getRecordedCleaningExpenseDescriptions), pas affiché tel quel. */
  reservationId: string;
  /** Nom exact du listing VRPlatform où ce check-out a eu lieu — peut
   * différer de la référence M.G.B du bien (property.reference) pour un
   * bien à plusieurs listings (extraVrplatformReferences, ex: "14ECO 1"
   * rattaché à un autre bien). Colonne "Listing" de l'export Expense
   * Ménage : il faut le vrai nom du listing, pas la référence agrégée, pour
   * que VRPlatform rattache la dépense au bon listing. */
  listingReference: string;
}

/** Check-outs (date + confirmation code + ID réservation) d'un listing
 * tombant dans un mois donné. */
async function getListingCheckoutsForMonth(
  listingId: string,
  listingReference: string,
  year: number,
  month: number
): Promise<PropertyCheckout[]> {
  const dateParam = `${year}-${String(month).padStart(2, "0")}`;
  const checkouts: PropertyCheckout[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
      listingId,
      date: dateParam,
      dateField: "intersection",
      status: "booked",
      limit: "250",
      page: String(page),
    });
    for (const reservation of res.data) {
      if (!reservation.checkOut) continue;
      if (reservation.checkOut.slice(0, 7) === dateParam) {
        checkouts.push({
          date: reservation.checkOut.slice(0, 10),
          confirmationCode: reservation.confirmationCode,
          reservationId: reservation.id,
          listingReference,
        });
      }
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return checkouts;
}

const CLEANING_FARE_ACCOUNT = "Cleaning Fare";

/** Descriptions des écritures déjà postées sur le compte Cleaning Fare
 * (compte de l'export Expense Ménage, voir PropertyCleaningTable.tsx — avant
 * c'était Housekeeping) sur un filtre de date VRPlatform donné — sert à
 * recouper l'export avec VRPlatform pour repérer les check-out déjà
 * enregistrés (et éviter les doublons). Matché sur la description plutôt que
 * reservationId : les lignes importées via CSV ne sont pas forcément
 * rattachées à une réservation (colonne "Reservation" du CSV), alors que la
 * description est toujours présente et reconstructible à l'identique côté
 * app (voir PropertyCleaningTable.tsx, format "Ménage — {Ref Resa} — {date}").
 * Résolution de l'ID par nom (comme Transfer Fees Revenues) plutôt qu'un ID
 * en dur, le compte ayant changé une fois déjà. */
async function getRecordedCleaningExpenseDescriptions(listingIds: string[], dateFilter: string): Promise<Set<string>> {
  const descriptions = new Set<string>();
  const accountId = await getAccountIdByName(CLEANING_FARE_ACCOUNT);
  if (!accountId) return descriptions;
  for (const listingId of listingIds) {
    try {
      let page = 1;
      for (;;) {
        const res = await vrPlatformFetch<VrPlatformExpenseJournalEntriesResponse>("/reports/journal-entries", {
          accountIds: accountId,
          listingIds: listingId,
          date: dateFilter,
          status: "active",
          limit: "250",
          page: String(page),
        });
        for (const entry of res.data) {
          if (entry.description) descriptions.add(entry.description.trim());
        }
        if (page >= res.pagination.totalPage) break;
        page++;
      }
    } catch {
      // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
    }
  }
  return descriptions;
}

interface VrPlatformReservationSearchResult {
  confirmationCode: string | null;
  listing?: { name: string | null } | null;
}
interface VrPlatformReservationSearchResponse {
  data: VrPlatformReservationSearchResult[];
  pagination: { page: number; totalPage: number };
}

// Nombre de recherches /reservations?search=... en parallèle pour résoudre
// le flat réel de chaque ligne ECI (une recherche par réservation).
const ECI_FLAT_RESOLUTION_CONCURRENCY = 8;

/** Résout le nom du listing VRPlatform réellement rattaché à chaque code
 * de réservation (confirmationCode) — utilisé par l'export ECI
 * (CommSharingTable.tsx) pour remplacer le "flat" saisi à la main dans
 * Monday.com (colonne dropdown, parfois mal renseignée) par le vrai bien
 * de la réservation, quand celle-ci est trouvée côté VRPlatform. */
export async function resolveListingNamesByConfirmationCode(confirmationCodes: string[]): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const codes = Array.from(new Set(confirmationCodes.filter((c) => c.trim() !== "")));
  let index = 0;
  async function worker() {
    for (;;) {
      const i = index++;
      if (i >= codes.length) return;
      const code = codes[i];
      try {
        const res = await vrPlatformFetch<VrPlatformReservationSearchResponse>("/reservations", {
          search: code,
          limit: "10",
          page: "1",
        });
        const match = res.data.find((r) => r.confirmationCode === code);
        if (match?.listing?.name) resolved.set(code, match.listing.name);
      } catch {
        // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(ECI_FLAT_RESOLUTION_CONCURRENCY, codes.length) }, worker));
  return resolved;
}

const EARLY_CHECKINS_ACCOUNT_ID = "3b21c65d-3025-4b7f-a3be-bafea11851c0";

/** Descriptions des écritures déjà postées sur le compte "Early Check-ins"
 * pour un mois donné — sert à recouper l'export Expense ECI (onglet ECI,
 * CommSharingTable.tsx) avec VRPlatform et repérer les lignes déjà
 * enregistrées (éviter les doublons), matché sur la description comme pour
 * getRecordedCleaningExpenseDescriptions. Pas de filtre par listing : les
 * lignes ECI viennent de Monday.com (référence de bien en texte libre, pas
 * forcément résolue en ID de listing), donc une seule requête sur tout le
 * compte pour le mois plutôt qu'une par listing. */
export async function getRecordedEarlyCheckinDescriptions(year: number, month: number): Promise<Set<string>> {
  const descriptions = new Set<string>();
  const dateFilter = `${year}-${String(month).padStart(2, "0")}`;
  try {
    let page = 1;
    for (;;) {
      const res = await vrPlatformFetch<VrPlatformExpenseJournalEntriesResponse>("/reports/journal-entries", {
        accountIds: EARLY_CHECKINS_ACCOUNT_ID,
        date: dateFilter,
        status: "active",
        limit: "250",
        page: String(page),
      });
      for (const entry of res.data) {
        if (entry.description) descriptions.add(entry.description.trim());
      }
      if (page >= res.pagination.totalPage) break;
      page++;
    }
  } catch {
    // Dégradation silencieuse — voir le commentaire sur getAccountIdByName.
  }
  return descriptions;
}

export interface PropertyCheckoutsResult {
  propertyId: string;
  reference: string;
  /** ID Guesty natif du listing principal (référence du bien, hors
   * références supplémentaires) — null si non résolu côté VRPlatform. */
  guestyListingId: string | null;
  checkoutDates: string[];
  /** Détail check-out + confirmation code — seulement rempli par
   * getPropertyCheckoutsForMonths (onglet Ménage, export Expense), absent
   * (undefined) depuis getPropertyCheckoutsForDateRange. */
  checkouts?: PropertyCheckout[];
  /** IDs de réservation ayant déjà une écriture Housekeeping — même
   * disponibilité que `checkouts` (getPropertyCheckoutsForMonths
   * seulement). */
  alreadyRecordedDescriptions?: string[];
  notFoundReferences: string[];
}

/** Dates de check-out d'un ou plusieurs mois d'une année, pour chaque bien
 * du portefeuille — biens à plusieurs listings VRPlatform regroupés, comme
 * le reste de l'app. Utilisé par l'onglet Ménage. `includeRecordedDescriptions`
 * (true par défaut) ajoute un appel VRPlatform par bien pour repérer les
 * doublons déjà postés — inutile et coûteux en latence pour un usage qui
 * n'en a pas besoin (ex: le lien public Sweep It), donc peut être désactivé. */
export async function getPropertyCheckoutsForMonths(
  properties: PortfolioProperty[],
  year: number,
  months: number[],
  includeRecordedDescriptions = true
): Promise<PropertyCheckoutsResult[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const listingNameById = new Map(listings.map((l) => [l.id, l.name]));

  return Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds, notFoundReferences } = resolveListingIds(references, listingsByName);

      const [perListingCheckouts, alreadyRecordedIds] = await Promise.all([
        Promise.all(
          listingIds.map(async (listingId) => {
            const listingReference = listingNameById.get(listingId) ?? property.reference;
            const perMonth = await Promise.all(
              months.map((month) => getListingCheckoutsForMonth(listingId, listingReference, year, month))
            );
            return perMonth.flat();
          })
        ),
        includeRecordedDescriptions ? getRecordedCleaningExpenseDescriptions(listingIds, String(year)) : Promise.resolve(new Set<string>()),
      ]);

      const primaryListing = listingsByName.get(property.reference.trim().toLowerCase());
      const checkouts = perListingCheckouts.flat().sort((a, b) => a.date.localeCompare(b.date));

      return {
        propertyId: property.propertyId,
        reference: property.reference,
        guestyListingId: primaryListing?.uniqueRef ?? null,
        checkoutDates: checkouts.map((c) => c.date),
        checkouts,
        alreadyRecordedDescriptions: Array.from(alreadyRecordedIds),
        notFoundReferences,
      };
    })
  );
}

/** Check-outs (date + confirmation code + ID réservation) d'un listing dans
 * un filtre de date VRPlatform [startDate, endDate] (inclus, YYYY-MM-DD) —
 * version "plage de dates" de getListingCheckoutsForMonth. */
async function getListingCheckoutsForDateRange(
  listingId: string,
  listingReference: string,
  startDate: string,
  endDate: string
): Promise<PropertyCheckout[]> {
  const checkouts: PropertyCheckout[] = [];
  let page = 1;
  for (;;) {
    const res = await vrPlatformFetch<VrPlatformReservationsDetailedResponse>("/reservations", {
      listingId,
      date: `${startDate}...${endDate}`,
      dateField: "checkOut",
      status: "booked",
      limit: "250",
      page: String(page),
    });
    for (const reservation of res.data) {
      if (!reservation.checkOut) continue;
      checkouts.push({
        date: reservation.checkOut.slice(0, 10),
        confirmationCode: reservation.confirmationCode,
        reservationId: reservation.id,
        listingReference,
      });
    }
    if (page >= res.pagination.totalPage) break;
    page++;
  }
  return checkouts;
}

/** Version "plage de dates" de getPropertyCheckoutsForMonths (checkouts +
 * confirmation code + recoupement Housekeeping déjà enregistré) — utilisé
 * par l'onglet Ménage en mode plage de dates (export Expense). */
export async function getPropertyCheckoutsForDateRangeDetailed(
  properties: PortfolioProperty[],
  startDate: string,
  endDate: string
): Promise<PropertyCheckoutsResult[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const listingNameById = new Map(listings.map((l) => [l.id, l.name]));

  return Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds, notFoundReferences } = resolveListingIds(references, listingsByName);

      const [perListingCheckouts, alreadyRecordedIds] = await Promise.all([
        Promise.all(
          listingIds.map((listingId) =>
            getListingCheckoutsForDateRange(listingId, listingNameById.get(listingId) ?? property.reference, startDate, endDate)
          )
        ),
        getRecordedCleaningExpenseDescriptions(listingIds, `${startDate}...${endDate}`),
      ]);

      const primaryListing = listingsByName.get(property.reference.trim().toLowerCase());
      const checkouts = perListingCheckouts.flat().sort((a, b) => a.date.localeCompare(b.date));

      return {
        propertyId: property.propertyId,
        reference: property.reference,
        guestyListingId: primaryListing?.uniqueRef ?? null,
        checkoutDates: checkouts.map((c) => c.date),
        checkouts,
        alreadyRecordedDescriptions: Array.from(alreadyRecordedIds),
        notFoundReferences,
      };
    })
  );
}

/** Version "plage de dates" de getPropertyCheckoutsForMonths — filtre
 * directement côté serveur (dateField=checkOut) sur [startDate, endDate]
 * (inclus, YYYY-MM-DD). Utilisé par l'onglet Analyse en mode plage de
 * dates. */
export async function getPropertyCheckoutsForDateRange(
  properties: PortfolioProperty[],
  startDate: string,
  endDate: string
): Promise<PropertyCheckoutsResult[]> {
  const listings = await listVrPlatformListings();
  const listingsByName = new Map(listings.map((l) => [l.name.trim().toLowerCase(), l]));
  const rangeFilter = `${startDate}...${endDate}`;

  return Promise.all(
    properties.map(async (property) => {
      const references = [property.reference, ...property.extraVrplatformReferences];
      const { listingIds, notFoundReferences } = resolveListingIds(references, listingsByName);

      const perListingCheckouts = await Promise.all(
        listingIds.map(async (listingId) => {
          const checkoutDates: string[] = [];
          let page = 1;
          for (;;) {
            const res = await vrPlatformFetch<VrPlatformReservationsResponse>("/reservations", {
              listingId,
              date: rangeFilter,
              dateField: "checkOut",
              status: "booked",
              limit: "250",
              page: String(page),
            });
            for (const reservation of res.data) {
              if (reservation.checkOut) checkoutDates.push(reservation.checkOut.slice(0, 10));
            }
            if (page >= res.pagination.totalPage) break;
            page++;
          }
          return checkoutDates;
        })
      );

      const primaryListing = listingsByName.get(property.reference.trim().toLowerCase());

      return {
        propertyId: property.propertyId,
        reference: property.reference,
        guestyListingId: primaryListing?.uniqueRef ?? null,
        checkoutDates: perListingCheckouts.flat().sort(),
        notFoundReferences,
      };
    })
  );
}

