"use client";

import { useMemo, useState } from "react";
import { fillRateBadgeStyle, formatEuros, formatPercent, MONTH_LABELS_SHORT } from "@/lib/format";
import type { PropertyMonthlyResult } from "@/lib/vrplatform";
import type { GuestyMonthlyFinanceCents } from "@/lib/guesty";
import type { RentType } from "@/lib/types";
import { computeFixedRentForMonthCents } from "@/lib/bail";

interface MoretListingFinance {
  name: string;
  months: GuestyMonthlyFinanceCents[];
}

type SortKey =
  | "reference"
  | "fillRate"
  | "rents"
  | "channelFees"
  | "cityTax"
  | "transferFees"
  | "markup"
  | "managerExpense"
  | "netRevenue"
  | "commission"
  | "fixedRent"
  | "profit"
  | "profitPrevMonth"
  | "profitTwoMonthsBefore"
  | "cleaningProfit";

const RENT_TYPE_LABELS: Record<RentType, string> = {
  fixe: "Fixe",
  variable: "Variable",
  fixe_variable: "Fixe + variable",
};

const RENT_TYPE_SHORT_LABELS: Record<RentType, string> = {
  fixe: "F",
  variable: "V",
  fixe_variable: "F+V",
};

interface PropertyOption {
  id: string;
  reference: string;
  tags: string[];
  rentType: RentType | null;
  extraVrplatformReferences: string[];
}

interface LineDetailEntry {
  date: string;
  cents: number;
  description: string;
  accountName: string;
}

interface CleaningApiResult {
  propertyId: string;
  checkoutDates: string[];
  cleaningFeeCustomField: number | null;
  cleaningFeeGuesty: number | null;
}

interface FinanceRow {
  propertyId: string;
  reference: string;
  extraVrplatformReferences: string[];
  rentType: RentType | null;
  notFoundReferences: string[];
  isFixedRent: boolean;
  fillRate: number;
  rentsCents: number;
  channelFeesCents: number;
  cityTaxCents: number;
  transferFeesCents: number;
  markupCents: number;
  managerExpenseCents: number;
  netRevenueCents: number;
  commissionCents: number | null;
  fixedRentCents: number | null;
  profitCents: number | null;
  /** Profit du mois précédant celui(s) sélectionné(s) — calculé sur le mois
   * juste avant le plus ancien mois sélectionné (ex: sélection Mars →
   * Février), hors ajustement Ménage (pas de données Guesty pour ce mois-
   * là) et hors année précédente (null si ce mois sort de l'année en
   * cours). Sert de repère de tendance, pas une colonne exacte. */
  profitPrevMonthCents: number | null;
  profitTwoMonthsBeforeCents: number | null;
  cleaningProfitCents: number | null;
}

/** Même formule que le profit principal (voir toRow), mais pour un seul
 * mois donné de property.months — sans l'ajustement Ménage (cleaningProfitCents),
 * qui dépend d'un appel Guesty séparé scopé aux mois sélectionnés, pas
 * disponible pour un mois de comparaison arbitraire. Renvoie null si le
 * mois demandé n'existe pas dans property.months (hors année, ou Moret sans
 * donnée ce mois-là). */
function computeProfitForSingleMonth(
  property: PropertyMonthlyResult,
  year: number,
  month: number,
  moretMonths: GuestyMonthlyFinanceCents[] | null
): number | null {
  const m = property.months.find((pm) => pm.month === month);
  if (!m) return null;

  let netRevenueCents = m.netRevenueCents;
  let cityTaxCents = m.cityTaxCents;
  let transferFeesCents = m.transferFeesCents;
  let markupCents = m.markupCents;
  let managerExpenseCents = m.managerExpenseCents;
  let commissionCents: number | null =
    !property.isFixedRent && property.commissionPercent != null ? Math.round((netRevenueCents * property.commissionPercent) / 100) : null;

  if (moretMonths) {
    const mm = moretMonths.find((x) => x.month === month);
    if (!mm) return null;
    netRevenueCents = mm.netRevenueCents;
    commissionCents = mm.commissionCents;
    cityTaxCents = 0;
    transferFeesCents = 0;
    markupCents = 0;
    managerExpenseCents = 0;
  }

  const fixedRentCents =
    property.isFixedRent && property.fixedRentAmountCents != null
      ? (computeFixedRentForMonthCents(
          property.leaseStartDate,
          property.leaseRentFreePeriodText,
          property.rentAmountEuros,
          property.chargesAmountEuros,
          property.fixedRentAmountCents,
          year,
          month
        ) ?? property.fixedRentAmountCents)
      : null;

  const baseProfitCents = property.isFixedRent ? (fixedRentCents != null ? netRevenueCents - fixedRentCents : null) : commissionCents;

  return baseProfitCents != null ? baseProfitCents + cityTaxCents + markupCents + transferFeesCents + managerExpenseCents : null;
}

function toRow(
  property: PropertyMonthlyResult,
  rentType: RentType | null,
  extraVrplatformReferences: string[],
  selectedMonths: number[],
  year: number,
  cleaning?: CleaningApiResult,
  moretByReference?: Map<string, GuestyMonthlyFinanceCents[]> | null
): FinanceRow {
  // Chaque appartement Moret est son propre bien côté Supabase, avec une
  // référence identique au nom de son listing VRPlatform/Guesty (ex: "MORET
  // A1 CV 101") — on ne doit donc appliquer les montants Guesty qu'au bien
  // dont la référence correspond exactement, jamais en bloc à tous les
  // biens dont le nom contient "Moret" (sinon chaque ligne affiche le total
  // de tout le portefeuille Moret au lieu du sien).
  const moretMonths = moretByReference?.get(property.reference.trim().toLowerCase()) ?? null;

  const selected = property.months.filter((m) => selectedMonths.includes(m.month));
  const fillRate = selected.length > 0 ? selected.reduce((sum, m) => sum + m.fillRate, 0) / selected.length : 0;

  let rentsCents = selected.reduce((sum, m) => sum + m.rentsCents, 0);
  let channelFeesCents = selected.reduce((sum, m) => sum + m.channelFeesCents, 0);
  let cityTaxCents = selected.reduce((sum, m) => sum + m.cityTaxCents, 0);
  let transferFeesCents = selected.reduce((sum, m) => sum + m.transferFeesCents, 0);
  let markupCents = selected.reduce((sum, m) => sum + m.markupCents, 0);
  let managerExpenseCents = selected.reduce((sum, m) => sum + m.managerExpenseCents, 0);
  let netRevenueCents = selected.reduce((sum, m) => sum + m.netRevenueCents, 0);
  let commissionCents: number | null =
    !property.isFixedRent && property.commissionPercent != null
      ? Math.round((netRevenueCents * property.commissionPercent) / 100)
      : null;
  let cleaningExcludedForMoret = false;

  // Moret : les listings VRPlatform sont tous inactifs, donc le calcul
  // habituel (basé sur VRPlatform) est vide pour ce bien — Rents/Channel
  // fees/Net Revenue/Commission viennent de Guesty à la place. Pas de city
  // tax, pas de frais de transfert, pas de ménage dans ce calcul.
  if (moretMonths) {
    const selectedMoret = moretMonths.filter((m) => selectedMonths.includes(m.month));
    rentsCents = selectedMoret.reduce((sum, m) => sum + m.netAccommodationFareCents, 0);
    channelFeesCents = selectedMoret.reduce((sum, m) => sum + m.channelFeesCents, 0);
    netRevenueCents = selectedMoret.reduce((sum, m) => sum + m.netRevenueCents, 0);
    commissionCents = selectedMoret.reduce((sum, m) => sum + m.commissionCents, 0);
    cityTaxCents = 0;
    transferFeesCents = 0;
    markupCents = 0;
    managerExpenseCents = 0;
    cleaningExcludedForMoret = true;
  }

  // Loyer fixe : plein par défaut, mais réduit (loyer seul proratisé +
  // charges en plein, voire charges seules si le mois est entièrement
  // couvert) pour les mois concernés par la franchise de bail du bien.
  const fixedRentCents =
    property.isFixedRent && property.fixedRentAmountCents != null
      ? selectedMonths.reduce(
          (sum, month) =>
            sum +
            (computeFixedRentForMonthCents(
              property.leaseStartDate,
              property.leaseRentFreePeriodText,
              property.rentAmountEuros,
              property.chargesAmountEuros,
              property.fixedRentAmountCents,
              year,
              month
            ) ?? property.fixedRentAmountCents!),
          0
        )
      : null;
  const checkoutCount = cleaning?.checkoutDates.length ?? 0;
  const cleaningProductGuesty = cleaning?.cleaningFeeGuesty != null ? checkoutCount * cleaning.cleaningFeeGuesty : null;
  const cleaningProductCustom = cleaning?.cleaningFeeCustomField != null ? checkoutCount * cleaning.cleaningFeeCustomField : null;
  const cleaningProfitCents =
    cleaningExcludedForMoret || cleaningProductGuesty == null || cleaningProductCustom == null
      ? null
      : Math.round((cleaningProductGuesty - cleaningProductCustom) * 100);

  // Profit = (Commission, ou Net Revenue − Loyer fixe pour le modèle fixe) + City Tax + Profit ménage + Markup + Transfer Fees + Manager Expense (négatif).
  const baseProfitCents = property.isFixedRent
    ? fixedRentCents != null
      ? netRevenueCents - fixedRentCents
      : null
    : commissionCents;
  const profitCents =
    baseProfitCents != null
      ? baseProfitCents +
        cityTaxCents +
        (cleaningProfitCents ?? 0) +
        markupCents +
        transferFeesCents +
        managerExpenseCents
      : null;

  const minSelectedMonth = selectedMonths.length > 0 ? Math.min(...selectedMonths) : null;
  const profitPrevMonthCents =
    minSelectedMonth != null ? computeProfitForSingleMonth(property, year, minSelectedMonth - 1, moretMonths) : null;
  const profitTwoMonthsBeforeCents =
    minSelectedMonth != null ? computeProfitForSingleMonth(property, year, minSelectedMonth - 2, moretMonths) : null;

  return {
    propertyId: property.propertyId,
    reference: property.reference,
    extraVrplatformReferences,
    rentType,
    notFoundReferences: property.notFoundReferences,
    isFixedRent: property.isFixedRent,
    fillRate,
    rentsCents,
    channelFeesCents,
    cityTaxCents,
    transferFeesCents,
    markupCents,
    managerExpenseCents,
    netRevenueCents,
    commissionCents,
    fixedRentCents,
    profitCents,
    profitPrevMonthCents,
    profitTwoMonthsBeforeCents,
    cleaningProfitCents,
  };
}

function formatShortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "short", timeZone: "UTC" });
}

function Money({ cents, bold = false }: { cents: number | null; bold?: boolean }) {
  if (cents == null) return <span className="text-[#6e6e73]">—</span>;
  return <span className={bold ? "font-semibold" : undefined}>{formatEuros(cents / 100)}</span>;
}

function SortHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  align = "right",
  narrow = false,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  direction: "asc" | "desc";
  onSort: (key: SortKey) => void;
  align?: "left" | "right";
  narrow?: boolean;
}) {
  const isActive = activeKey === sortKey;
  return (
    <th
      className={`sticky top-0 z-10 border-b border-black/[0.08] bg-[#fafafc] py-1 px-1.5 first:pl-2 last:pr-2 ${
        align === "right" ? "text-right" : "text-left"
      }`}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 text-[10px] font-medium transition ${
          align === "right" ? "flex-row-reverse" : ""
        } ${narrow ? "w-14 whitespace-normal text-left leading-tight" : ""} ${
          isActive ? "text-[#1d1d1f]" : "text-[#86868b] hover:text-[#1d1d1f]"
        }`}
      >
        {label}
        {isActive && <span aria-hidden>{direction === "asc" ? "↑" : "↓"}</span>}
      </button>
    </th>
  );
}

export function PropertyFinanceTable({ properties: unsortedProperties }: { properties: PropertyOption[] }) {
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, i) => currentYear - 4 + i);
  const allProperties = useMemo(
    () => [...unsortedProperties].sort((a, b) => a.reference.localeCompare(b.reference, "fr")),
    [unsortedProperties]
  );
  const allTags = useMemo(
    () => Array.from(new Set(allProperties.flatMap((p) => p.tags))).sort((a, b) => a.localeCompare(b, "fr")),
    [allProperties]
  );
  const rentTypeByPropertyId = useMemo(() => new Map(allProperties.map((p) => [p.id, p.rentType])), [allProperties]);
  const extraReferencesByPropertyId = useMemo(
    () => new Map(allProperties.map((p) => [p.id, p.extraVrplatformReferences])),
    [allProperties]
  );

  const [year, setYear] = useState(currentYear);
  const [selectedMonths, setSelectedMonths] = useState<number[]>([new Date().getMonth() + 1]);
  const [showPeriodPicker, setShowPeriodPicker] = useState(false);
  const [selectedPropertyIds, setSelectedPropertyIds] = useState<string[]>(() => allProperties.map((p) => p.id));
  const [showProperties, setShowProperties] = useState(false);
  const [tagFilters, setTagFilters] = useState<Record<string, "include" | "exclude">>({});
  const [selectedRentTypes, setSelectedRentTypes] = useState<RentType[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>("reference");
  const [direction, setDirection] = useState<"asc" | "desc">("asc");
  const [results, setResults] = useState<PropertyMonthlyResult[] | null>(null);
  const [cleaningResults, setCleaningResults] = useState<CleaningApiResult[] | null>(null);
  const [moretListings, setMoretListings] = useState<MoretListingFinance[] | null>(null);
  const moretByReference = useMemo(
    () => (moretListings ? new Map(moretListings.map((l) => [l.name.trim().toLowerCase(), l.months])) : null),
    [moretListings]
  );
  const [removedRowIds, setRemovedRowIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailModal, setDetailModal] = useState<{
    title: string;
    totalCents: number;
    entries: LineDetailEntry[];
    loading?: boolean;
    error?: string;
  } | null>(null);

  const includedTags = useMemo(
    () => Object.entries(tagFilters).filter(([, mode]) => mode === "include").map(([tag]) => tag),
    [tagFilters]
  );
  const excludedTags = useMemo(
    () => Object.entries(tagFilters).filter(([, mode]) => mode === "exclude").map(([tag]) => tag),
    [tagFilters]
  );

  const matchingProperties = useMemo(() => {
    return allProperties.filter((p) => {
      const isSelected = selectedPropertyIds.includes(p.id);
      const matchesIncluded = includedTags.length === 0 || p.tags.some((t) => includedTags.includes(t));
      const matchesExcluded = excludedTags.length === 0 || !p.tags.some((t) => excludedTags.includes(t));
      const matchesRentType = selectedRentTypes.length === 0 || (p.rentType != null && selectedRentTypes.includes(p.rentType));
      return isSelected && matchesIncluded && matchesExcluded && matchesRentType;
    });
  }, [allProperties, selectedPropertyIds, includedTags, excludedTags, selectedRentTypes]);

  function toggleMonth(month: number) {
    setSelectedMonths((prev) =>
      prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month].sort((a, b) => a - b)
    );
  }

  function toggleProperty(id: string) {
    setSelectedPropertyIds((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  }

  // Cycle à trois états par tag : neutre → inclure → exclure → neutre.
  function cycleTagFilter(tag: string) {
    setTagFilters((prev) => {
      const next = { ...prev };
      if (next[tag] === "include") next[tag] = "exclude";
      else if (next[tag] === "exclude") delete next[tag];
      else next[tag] = "include";
      return next;
    });
  }

  function toggleRentType(rentType: RentType) {
    setSelectedRentTypes((prev) => (prev.includes(rentType) ? prev.filter((t) => t !== rentType) : [...prev, rentType]));
  }

  async function load() {
    if (selectedMonths.length === 0) {
      setError("Sélectionne au moins un mois.");
      return;
    }
    if (matchingProperties.length === 0) {
      setError("Aucun bien ne correspond aux filtres.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const propertyIds = matchingProperties.map((p) => p.id).join(",");
      const monthlyParams = new URLSearchParams({ year: String(year), propertyIds });
      const cleaningParams = new URLSearchParams({ year: String(year), months: selectedMonths.join(","), propertyIds });
      const moretParams = new URLSearchParams({ year: String(year), months: selectedMonths.join(",") });
      const [monthlyRes, cleaningRes, moretRes] = await Promise.all([
        fetch(`/api/finance/monthly?${monthlyParams.toString()}`),
        fetch(`/api/finance/cleaning?${cleaningParams.toString()}`),
        fetch(`/api/finance/moret-guesty-monthly?${moretParams.toString()}`),
      ]);
      const monthlyData = await monthlyRes.json();
      if (monthlyData.error) {
        setError(monthlyData.error);
        setResults(null);
        setCleaningResults(null);
      } else {
        setResults(monthlyData.properties);
        // Le profit ménage dépend de Guesty, optionnel : une erreur ici (pas
        // configuré, etc.) n'empêche pas d'afficher le reste du tableau.
        const cleaningData = await cleaningRes.json();
        setCleaningResults(cleaningData.error ? null : cleaningData.properties);
        // Idem pour les montants Guesty de Moret — optionnel, le reste du
        // tableau reste utilisable si cet appel échoue.
        const moretData = await moretRes.json();
        setMoretListings(moretData.error ? null : moretData.listings);
        setRemovedRowIds(new Set());
      }
    } catch {
      setError("Impossible de charger les données financières.");
    } finally {
      setLoading(false);
    }
  }

  function handleSort(key: SortKey) {
    if (key === sortKey) {
      setDirection((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setDirection(key === "reference" ? "asc" : "desc");
    }
  }

  const cleaningByPropertyId = useMemo(
    () => new Map((cleaningResults ?? []).map((c) => [c.propertyId, c])),
    [cleaningResults]
  );
  const rows =
    results
      ?.filter((r) => !removedRowIds.has(r.propertyId))
      .map((r) =>
        toRow(
          r,
          rentTypeByPropertyId.get(r.propertyId) ?? null,
          extraReferencesByPropertyId.get(r.propertyId) ?? [],
          selectedMonths,
          year,
          cleaningByPropertyId.get(r.propertyId),
          moretByReference
        )
      ) ?? null;

  function removeRow(propertyId: string) {
    setRemovedRowIds((prev) => new Set(prev).add(propertyId));
  }

  /** Détail écriture par écriture de Markup ou Manager Expense d'un bien,
   * sur les mois sélectionnés — chargé à la demande au clic. Le total
   * affiché est recalculé à partir des écritures reçues (toujours positif,
   * comme un montant dépensé), plutôt que de reprendre le signe négatif de
   * la colonne Manager Expense du tableau principal. */
  async function openLineDetail(row: FinanceRow, kind: "markup" | "managerExpense") {
    const title = `${kind === "markup" ? "Markup" : "Manager Expense"} — ${row.reference}`;
    setDetailModal({ title, totalCents: 0, entries: [], loading: true });
    try {
      const params = new URLSearchParams({
        references: [row.reference, ...row.extraVrplatformReferences].join(","),
        kind,
        year: String(year),
        months: selectedMonths.join(","),
      });
      const res = await fetch(`/api/finance/property-line-detail?${params.toString()}`);
      const data = await res.json();
      if (data.error) {
        setDetailModal({ title, totalCents: 0, entries: [], error: data.error });
      } else {
        const entries: LineDetailEntry[] = data.entries;
        setDetailModal({ title, totalCents: entries.reduce((sum, e) => sum + e.cents, 0), entries });
      }
    } catch {
      setDetailModal({ title, totalCents: 0, entries: [], error: "Impossible de charger le détail." });
    }
  }

  const sortedRows = rows
    ? [...rows].sort((a, b) => {
        let cmp: number;
        switch (sortKey) {
          case "reference":
            cmp = a.reference.localeCompare(b.reference, "fr");
            break;
          case "fillRate":
            cmp = a.fillRate - b.fillRate;
            break;
          case "rents":
            cmp = a.rentsCents - b.rentsCents;
            break;
          case "channelFees":
            cmp = a.channelFeesCents - b.channelFeesCents;
            break;
          case "cityTax":
            cmp = a.cityTaxCents - b.cityTaxCents;
            break;
          case "transferFees":
            cmp = a.transferFeesCents - b.transferFeesCents;
            break;
          case "markup":
            cmp = a.markupCents - b.markupCents;
            break;
          case "managerExpense":
            cmp = a.managerExpenseCents - b.managerExpenseCents;
            break;
          case "netRevenue":
            cmp = a.netRevenueCents - b.netRevenueCents;
            break;
          case "commission":
            cmp = (a.commissionCents ?? 0) - (b.commissionCents ?? 0);
            break;
          case "fixedRent":
            cmp = (a.fixedRentCents ?? 0) - (b.fixedRentCents ?? 0);
            break;
          case "profit":
            cmp = (a.profitCents ?? 0) - (b.profitCents ?? 0);
            break;
          case "profitPrevMonth":
            cmp = (a.profitPrevMonthCents ?? 0) - (b.profitPrevMonthCents ?? 0);
            break;
          case "profitTwoMonthsBefore":
            cmp = (a.profitTwoMonthsBeforeCents ?? 0) - (b.profitTwoMonthsBeforeCents ?? 0);
            break;
          case "cleaningProfit":
            cmp = (a.cleaningProfitCents ?? 0) - (b.cleaningProfitCents ?? 0);
            break;
        }
        return direction === "asc" ? cmp : -cmp;
      })
    : null;

  const totals = sortedRows
    ? {
        fillRate: sortedRows.length > 0 ? sortedRows.reduce((sum, r) => sum + r.fillRate, 0) / sortedRows.length : 0,
        rentsCents: sortedRows.reduce((sum, r) => sum + r.rentsCents, 0),
        channelFeesCents: sortedRows.reduce((sum, r) => sum + r.channelFeesCents, 0),
        cityTaxCents: sortedRows.reduce((sum, r) => sum + r.cityTaxCents, 0),
        transferFeesCents: sortedRows.reduce((sum, r) => sum + r.transferFeesCents, 0),
        markupCents: sortedRows.reduce((sum, r) => sum + r.markupCents, 0),
        managerExpenseCents: sortedRows.reduce((sum, r) => sum + r.managerExpenseCents, 0),
        netRevenueCents: sortedRows.reduce((sum, r) => sum + r.netRevenueCents, 0),
        commissionCents: sortedRows.reduce((sum, r) => sum + (r.commissionCents ?? 0), 0),
        fixedRentCents: sortedRows.reduce((sum, r) => sum + (r.fixedRentCents ?? 0), 0),
        profitCents: sortedRows.reduce((sum, r) => sum + (r.profitCents ?? 0), 0),
        profitPrevMonthCents: sortedRows.reduce((sum, r) => sum + (r.profitPrevMonthCents ?? 0), 0),
        profitTwoMonthsBeforeCents: sortedRows.reduce((sum, r) => sum + (r.profitTwoMonthsBeforeCents ?? 0), 0),
        cleaningProfitCents: sortedRows.reduce((sum, r) => sum + (r.cleaningProfitCents ?? 0), 0),
      }
    : null;

  const periodSummary =
    selectedMonths.length === 0
      ? "Aucun mois"
      : selectedMonths.length === 12
        ? `Année complète ${year}`
        : `${selectedMonths.map((m) => MONTH_LABELS_SHORT[m - 1]).join(", ")} ${year}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <button
            type="button"
            onClick={() => setShowPeriodPicker((v) => !v)}
            className="flex items-center gap-2 rounded-[10px] border-2 border-[#0071e3] bg-white px-3 py-2 text-[13px] font-medium text-[#0071e3] transition hover:bg-[#0071e3]/5"
          >
            📅 {periodSummary}
            <span aria-hidden className={`transition-transform ${showPeriodPicker ? "rotate-180" : ""}`}>
              ▾
            </span>
          </button>
          {showPeriodPicker && (
            <div className="absolute left-0 top-full z-10 mt-1.5 w-max rounded-[12px] border border-black/10 bg-white p-3.5 shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
              <div>
                <label className="field-label" htmlFor="finance-year">
                  Année
                </label>
                <select
                  id="finance-year"
                  value={year}
                  onChange={(e) => setYear(Number.parseInt(e.target.value, 10))}
                  className="mt-1 rounded-[10px] border border-black/10 bg-white px-3 py-2 text-[14px] text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.04)] focus:border-[#0071e3] focus:outline-none focus:ring-[3px] focus:ring-[#0071e3]/15"
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>

              <div className="mt-3">
                <span className="field-label">Mois</span>
                <div className="mt-1 flex flex-wrap gap-1 max-w-[280px]">
                  {MONTH_LABELS_SHORT.map((label, i) => {
                    const month = i + 1;
                    const active = selectedMonths.includes(month);
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => toggleMonth(month)}
                        className={`rounded-[8px] border px-2.5 py-1.5 text-[13px] font-medium transition ${
                          active
                            ? "border-[#0071e3] bg-[#0071e3] text-white"
                            : "border-black/10 bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowPeriodPicker(false)}
                className="mt-3 w-full rounded-[8px] bg-[#0071e3] px-3 py-1.5 text-[13px] font-medium text-white transition hover:bg-[#0071e3]/90"
              >
                Valider
              </button>
            </div>
          )}
        </div>

        <button type="button" onClick={load} disabled={loading} className="btn-secondary btn-sm">
          {loading ? "Chargement…" : results ? "Actualiser" : "Charger"}
        </button>
      </div>

      <div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowProperties((v) => !v)}
            className="flex items-center gap-2 rounded-[10px] border-2 border-[#0071e3] bg-white px-3 py-2 text-[13px] font-medium text-[#0071e3] transition hover:bg-[#0071e3]/5"
          >
            🏠 Choisir les biens ({selectedPropertyIds.length}/{allProperties.length})
            <span aria-hidden className={`transition-transform ${showProperties ? "rotate-180" : ""}`}>
              ▾
            </span>
          </button>
          <span className="rounded-full bg-[#0071e3]/10 px-3 py-1.5 text-[13px] font-semibold text-[#0071e3]">
            {matchingProperties.length} bien{matchingProperties.length !== 1 ? "s" : ""} sélectionné
            {matchingProperties.length !== 1 ? "s" : ""} (après filtres)
          </span>
        </div>
        {showProperties && (
          <>
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelectedPropertyIds(allProperties.map((p) => p.id))}
                className="text-[12px] font-medium text-[#0071e3] hover:underline"
              >
                Tout sélectionner
              </button>
              <button
                type="button"
                onClick={() => setSelectedPropertyIds([])}
                className="text-[12px] font-medium text-[#0071e3] hover:underline"
              >
                Tout désélectionner
              </button>
            </div>
            <div className="mt-1 grid max-h-56 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto rounded-[10px] border border-black/10 bg-white p-3 sm:grid-cols-3 md:grid-cols-4">
              {allProperties.map((p) => (
                <label key={p.id} className="flex items-center gap-1.5 text-[13px] text-[#1d1d1f]">
                  <input
                    type="checkbox"
                    checked={selectedPropertyIds.includes(p.id)}
                    onChange={() => toggleProperty(p.id)}
                    className="h-3.5 w-3.5 rounded border-black/20 text-[#0071e3] focus:ring-[#0071e3]/40"
                  />
                  {p.reference}
                </label>
              ))}
            </div>
          </>
        )}
      </div>

      <div>
        <span className="field-label">Modèle de rémunération</span>
        <div className="mt-1 flex flex-wrap gap-1">
          {(Object.keys(RENT_TYPE_LABELS) as RentType[]).map((rentType) => {
            const active = selectedRentTypes.includes(rentType);
            return (
              <button
                key={rentType}
                type="button"
                onClick={() => toggleRentType(rentType)}
                className={`rounded-full border px-2.5 py-1 text-[13px] font-medium transition ${
                  active
                    ? "border-[#0071e3] bg-[#0071e3] text-white"
                    : "border-black/10 bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
                }`}
              >
                {RENT_TYPE_LABELS[rentType]}
              </button>
            );
          })}
        </div>
      </div>

      {allTags.length > 0 && (
        <div>
          <span className="field-label">Tags</span>
          <p className="mt-0.5 text-[11px] text-[#86868b]">Clic : inclure · reclic : exclure · reclic : neutre</p>
          <div className="mt-1 flex flex-wrap gap-1">
            {allTags.map((tag) => {
              const mode = tagFilters[tag];
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => cycleTagFilter(tag)}
                  title={
                    mode === "include"
                      ? "Inclus — clic pour exclure"
                      : mode === "exclude"
                        ? "Exclu — clic pour désactiver"
                        : "Clic pour inclure"
                  }
                  className={`rounded-full border px-2.5 py-1 text-[13px] font-medium transition ${
                    mode === "include"
                      ? "border-[#0071e3] bg-[#0071e3] text-white"
                      : mode === "exclude"
                        ? "border-[#ff3b30] bg-[#ff3b30] text-white"
                        : "border-black/10 bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
                  }`}
                >
                  {mode === "exclude" ? "− " : mode === "include" ? "+ " : ""}
                  {tag}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {error && <p className="text-[13px] text-red-600">{error}</p>}

      {sortedRows && totals && !loading && !error && (
        <div className="space-y-2">
          {removedRowIds.size > 0 && (
            <p className="text-[13px] text-[#6e6e73]">
              {removedRowIds.size} bien{removedRowIds.size !== 1 ? "s" : ""} masqué{removedRowIds.size !== 1 ? "s" : ""} de cette liste ·{" "}
              <button type="button" onClick={() => setRemovedRowIds(new Set())} className="font-medium text-[#0071e3] hover:underline">
                Réafficher
              </button>
            </p>
          )}
          <div className="overflow-hidden rounded-[14px] border border-black/[0.06]">
            <div className="max-h-[70vh] overflow-auto">
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr>
                  <SortHeader
                    label="Bien"
                    sortKey="reference"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    align="left"
                  />
                  <th className="sticky top-0 z-10 border-b border-black/[0.08] bg-[#fafafc] py-1 px-1.5 text-left text-[10px] font-medium text-[#86868b]">
                    Modèle
                  </th>
                  <SortHeader label="TR" sortKey="fillRate" activeKey={sortKey} direction={direction} onSort={handleSort} />
                  <SortHeader label="Rents" sortKey="rents" activeKey={sortKey} direction={direction} onSort={handleSort} />
                  <SortHeader
                    label="Channel Fees"
                    sortKey="channelFees"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader
                    label="Net Revenue"
                    sortKey="netRevenue"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader
                    label="Commission"
                    sortKey="commission"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader
                    label="City Tax"
                    sortKey="cityTax"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                  />
                  <SortHeader
                    label="Transfer Fees"
                    sortKey="transferFees"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader
                    label="Markup"
                    sortKey="markup"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader
                    label="Manager Expense"
                    sortKey="managerExpense"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader
                    label="Ménage"
                    sortKey="cleaningProfit"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                  />
                  <SortHeader
                    label="Loyer fixe"
                    sortKey="fixedRent"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader label="Profit" sortKey="profit" activeKey={sortKey} direction={direction} onSort={handleSort} />
                  <SortHeader
                    label="Profit M-1"
                    sortKey="profitPrevMonth"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                  <SortHeader
                    label="Profit M-2"
                    sortKey="profitTwoMonthsBefore"
                    activeKey={sortKey}
                    direction={direction}
                    onSort={handleSort}
                    narrow
                  />
                </tr>
              </thead>
            <tbody>
              {sortedRows.map((row, rowIndex) => (
                <tr
                  key={row.propertyId}
                  className={`border-b border-black/[0.04] transition-colors last:border-b-0 hover:bg-[#dceafb] ${
                    rowIndex % 2 === 0 ? "bg-white" : "bg-[#f0f6fd]"
                  }`}
                >
                  <td className="py-1 pl-2 pr-1.5 text-[#1d1d1f]">
                    <button
                      type="button"
                      onClick={() => removeRow(row.propertyId)}
                      title="Retirer ce bien de la liste"
                      className="mr-1.5 text-[#c7c7cc] transition hover:text-red-600"
                    >
                      ✕
                    </button>
                    <span className="font-medium">{row.reference}</span>
                    {row.notFoundReferences.length > 0 && (
                      <span
                        title={`Référence VRPlatform introuvable : ${row.notFoundReferences.join(", ")}`}
                        className="ml-1.5 text-amber-600"
                      >
                        ⚠
                      </span>
                    )}
                  </td>
                  <td className="py-1 px-1.5 text-left text-[#1d1d1f]" title={row.rentType != null ? RENT_TYPE_LABELS[row.rentType] : undefined}>
                    {row.rentType != null ? RENT_TYPE_SHORT_LABELS[row.rentType] : "—"}
                  </td>
                  <td className="py-1 px-1.5 text-right">
                    <span
                      className="inline-block rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums"
                      style={fillRateBadgeStyle(row.fillRate)}
                    >
                      {formatPercent(row.fillRate)}
                    </span>
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    <Money cents={row.rentsCents} />
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    <Money cents={row.channelFeesCents} />
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums font-semibold text-[#1d1d1f]">
                    <Money cents={row.netRevenueCents} bold />
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    <Money cents={row.commissionCents} />
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    <Money cents={row.cityTaxCents} />
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    <Money cents={row.transferFeesCents} />
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    {row.markupCents !== 0 ? (
                      <button
                        type="button"
                        onClick={() => openLineDetail(row, "markup")}
                        className="underline decoration-dotted underline-offset-2 hover:text-[#0071e3]"
                      >
                        <Money cents={row.markupCents} />
                      </button>
                    ) : (
                      <Money cents={row.markupCents} />
                    )}
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    {row.managerExpenseCents !== 0 ? (
                      <button
                        type="button"
                        onClick={() => openLineDetail(row, "managerExpense")}
                        className="underline decoration-dotted underline-offset-2 hover:text-[#0071e3]"
                      >
                        <Money cents={row.managerExpenseCents} />
                      </button>
                    ) : (
                      <Money cents={row.managerExpenseCents} />
                    )}
                  </td>
                  <td
                    className={`py-1 px-1.5 text-right tabular-nums font-semibold ${
                      row.cleaningProfitCents == null
                        ? "text-[#6e6e73]"
                        : row.cleaningProfitCents >= 0
                          ? "text-emerald-600"
                          : "text-red-600"
                    }`}
                  >
                    {row.cleaningProfitCents != null
                      ? `${row.cleaningProfitCents >= 0 ? "+" : ""}${formatEuros(row.cleaningProfitCents / 100)}`
                      : "—"}
                  </td>
                  <td className="py-1 px-1.5 text-right tabular-nums text-[#1d1d1f]">
                    <Money cents={row.fixedRentCents} />
                  </td>
                  <td
                    className={`py-1 pl-1.5 pr-2 text-right tabular-nums font-semibold ${
                      row.profitCents == null ? "text-[#6e6e73]" : row.profitCents >= 0 ? "text-emerald-600" : "text-red-600"
                    }`}
                  >
                    {row.profitCents != null ? `${row.profitCents >= 0 ? "+" : ""}${formatEuros(row.profitCents / 100)}` : "—"}
                  </td>
                  <td
                    className={`py-1 px-1.5 text-right tabular-nums ${
                      row.profitPrevMonthCents == null ? "text-[#6e6e73]" : row.profitPrevMonthCents >= 0 ? "text-emerald-600" : "text-red-600"
                    }`}
                  >
                    {row.profitPrevMonthCents != null
                      ? `${row.profitPrevMonthCents >= 0 ? "+" : ""}${formatEuros(row.profitPrevMonthCents / 100)}`
                      : "—"}
                  </td>
                  <td
                    className={`py-1 px-1.5 text-right tabular-nums ${
                      row.profitTwoMonthsBeforeCents == null
                        ? "text-[#6e6e73]"
                        : row.profitTwoMonthsBeforeCents >= 0
                          ? "text-emerald-600"
                          : "text-red-600"
                    }`}
                  >
                    {row.profitTwoMonthsBeforeCents != null
                      ? `${row.profitTwoMonthsBeforeCents >= 0 ? "+" : ""}${formatEuros(row.profitTwoMonthsBeforeCents / 100)}`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-black/[0.08] bg-black/[0.015] font-semibold text-[#1d1d1f]">
                <td className="py-1 pl-2 pr-1.5">
                  Total ({sortedRows.length} bien{sortedRows.length !== 1 ? "s" : ""})
                </td>
                <td className="py-1 px-1.5"></td>
                <td className="py-1 px-1.5 text-right">
                  <span
                    className="inline-block rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                    style={fillRateBadgeStyle(totals.fillRate)}
                  >
                    {formatPercent(totals.fillRate)}
                  </span>
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.rentsCents} bold />
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.channelFeesCents} bold />
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.netRevenueCents} bold />
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.commissionCents} bold />
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.cityTaxCents} bold />
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.transferFeesCents} bold />
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.markupCents} bold />
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.managerExpenseCents} bold />
                </td>
                <td
                  className={`py-1 px-1.5 text-right tabular-nums ${
                    totals.cleaningProfitCents >= 0 ? "text-emerald-600" : "text-red-600"
                  }`}
                >
                  {totals.cleaningProfitCents >= 0 ? "+" : ""}
                  {formatEuros(totals.cleaningProfitCents / 100)}
                </td>
                <td className="py-1 px-1.5 text-right tabular-nums">
                  <Money cents={totals.fixedRentCents} bold />
                </td>
                <td
                  className={`py-1 pl-1.5 pr-2 text-right tabular-nums ${
                    totals.profitCents >= 0 ? "text-emerald-600" : "text-red-600"
                  }`}
                >
                  {totals.profitCents >= 0 ? "+" : ""}
                  {formatEuros(totals.profitCents / 100)}
                </td>
                <td
                  className={`py-1 px-1.5 text-right tabular-nums ${
                    totals.profitPrevMonthCents >= 0 ? "text-emerald-600" : "text-red-600"
                  }`}
                >
                  {totals.profitPrevMonthCents >= 0 ? "+" : ""}
                  {formatEuros(totals.profitPrevMonthCents / 100)}
                </td>
                <td
                  className={`py-1 px-1.5 text-right tabular-nums ${
                    totals.profitTwoMonthsBeforeCents >= 0 ? "text-emerald-600" : "text-red-600"
                  }`}
                >
                  {totals.profitTwoMonthsBeforeCents >= 0 ? "+" : ""}
                  {formatEuros(totals.profitTwoMonthsBeforeCents / 100)}
                </td>
              </tr>
            </tfoot>
            </table>
          </div>
        </div>
        </div>
      )}

      {!results && !loading && !error && (
        <p className="text-[13px] text-[#6e6e73]">
          Choisis une année, un ou plusieurs mois, filtre par bien/tag si besoin, puis charge les données.
        </p>
      )}

      {detailModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setDetailModal(null)}
        >
          <div
            className="max-h-[85vh] w-full max-w-[420px] overflow-y-auto rounded-[16px] bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-[#1d1d1f]">{detailModal.title}</h3>
              <button
                type="button"
                onClick={() => setDetailModal(null)}
                className="text-[15px] text-[#6e6e73] hover:text-[#1d1d1f]"
              >
                ✕
              </button>
            </div>
            {detailModal.loading && <p className="text-[13px] text-[#6e6e73]">Chargement…</p>}
            {detailModal.error && <p className="text-[13px] text-red-600">{detailModal.error}</p>}
            {!detailModal.loading && !detailModal.error && detailModal.entries.length === 0 && (
              <p className="text-[13px] text-[#6e6e73]">Aucune écriture sur cette période.</p>
            )}
            {!detailModal.loading && !detailModal.error && detailModal.entries.length > 0 && (
              <table className="w-full border-collapse text-[13px]">
                <tbody>
                  {detailModal.entries.map((entry, i) => (
                    <tr key={i} className="border-b border-black/[0.05] last:border-b-0">
                      <td className="py-2 pr-2 text-[#1d1d1f]">{formatShortDate(entry.date)}</td>
                      <td className="py-2 px-2 text-[#6e6e73]">
                        {entry.accountName}
                        {entry.description ? ` — ${entry.description}` : ""}
                      </td>
                      <td className="py-2 pl-2 text-right tabular-nums font-medium text-[#1d1d1f]">
                        {formatEuros(entry.cents / 100)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-black/[0.08]">
                    <td colSpan={2} className="py-2 pr-2 font-semibold text-[#1d1d1f]">
                      Total
                    </td>
                    <td className="py-2 pl-2 text-right tabular-nums font-semibold text-[#1d1d1f]">
                      {formatEuros(detailModal.totalCents / 100)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
