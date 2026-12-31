"use client";

import { useEffect, useMemo, useState } from "react";
import { formatEuros, MONTH_LABELS_SHORT, todayIso } from "@/lib/format";
import { MELVANE_LOGO_DATA_URI } from "@/lib/pdfLogo";
import type { RentType } from "@/lib/types";

type SortKey = "reference" | "count" | "customField" | "guesty" | "productCustom" | "productGuesty" | "diff";
type ColumnKey = "reference" | "count" | "dates" | "customField" | "guesty" | "productCustom" | "productGuesty" | "diff";

/** Ignore espaces/ponctuation pour comparer (ex: "SWEEPIT" local doit
 * matcher "Sweep It" côté VRPlatform, "FATIHA" doit matcher "Fatiha,
 * Fatiha"). */
function normalizeVendorName(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Résout le nom local d'un prestataire de ménage (table cleaning_providers)
 * vers son contact VRPlatform exact — email si connu, sinon nom — en
 * cherchant le nom local comme sous-chaîne normalisée du nom VRPlatform
 * plutôt qu'une égalité stricte (les deux n'ont pas forcément le même
 * formatage). Retombe sur le nom local si aucun contact ne correspond. */
function resolveVendorContact(providerName: string, contacts: { name: string | null; email: string | null }[]): string {
  const needle = normalizeVendorName(providerName);
  if (!needle) return providerName;
  const match = contacts.find((c) => c.name && normalizeVendorName(c.name).includes(needle));
  if (!match) return providerName;
  return match.email ?? match.name ?? providerName;
}

const RENT_TYPE_LABELS: Record<RentType, string> = {
  fixe: "Fixe",
  variable: "Variable",
  fixe_variable: "Fixe + variable",
};

const ALL_COLUMNS: ColumnKey[] = [
  "reference",
  "count",
  "dates",
  "customField",
  "guesty",
  "productCustom",
  "productGuesty",
  "diff",
];

// Colonnes alignées à droite (nombres/montants) à l'écran — "reference" et
// "dates" restent alignées à gauche. Sert au relevé PDF (exportMenagePdf),
// qui doit reproduire exactement cet alignement.
const NUMERIC_COLUMNS: Set<ColumnKey> = new Set(["count", "customField", "guesty", "productCustom", "productGuesty", "diff"]);

const COLUMN_LABELS: Record<ColumnKey, string> = {
  reference: "Bien",
  count: "Check-out",
  dates: "Dates",
  customField: "Prix ménage (custom field)",
  guesty: "Prix ménage (Guesty)",
  productCustom: "Produit (custom field)",
  productGuesty: "Produit (Guesty)",
  diff: "Différence",
};

interface PropertyOption {
  id: string;
  reference: string;
  tags: string[];
  rentType: RentType | null;
  cleaningProviderName: string | null;
}

interface PropertyCheckout {
  date: string;
  confirmationCode: string | null;
  reservationId: string;
  listingReference: string;
}

interface CleaningApiResult {
  propertyId: string;
  reference: string;
  checkoutDates: string[];
  checkouts: PropertyCheckout[];
  /** IDs de réservation ayant déjà une écriture Housekeeping côté
   * VRPlatform — pour recouper l'export Expense et repérer les check-out
   * déjà enregistrés (éviter les doublons). */
  alreadyRecordedDescriptions: string[];
  notFoundReferences: string[];
  cleaningFeeCustomField: number | null;
  cleaningFeeGuesty: number | null;
  guestyError: string | null;
}

/** Résultat de /api/finance/cleaning-prices (mode "Prix actuels") — pas de
 * check-out ni de notion de période : juste les prix configurés côté
 * Guesty pour chaque bien, qu'il ait eu des séjours ou non. */
interface CurrentPriceResult {
  propertyId: string;
  reference: string;
  cleaningProviderName: string | null;
  cleaningFeeCustomField: number | null;
  cleaningFeeGuesty: number | null;
  guestyError: string | null;
}

type CurrentSortKey = "reference" | "customField" | "guesty";

interface CleaningRow {
  propertyId: string;
  reference: string;
  notFoundReferences: string[];
  guestyError: string | null;
  checkoutDates: string[];
  checkouts: PropertyCheckout[];
  alreadyRecordedDescriptions: string[];
  checkoutCount: number;
  cleaningFeeCustomField: number | null;
  cleaningFeeGuesty: number | null;
  productCustom: number | null;
  productGuesty: number | null;
  diff: number | null;
}

function toRow(r: CleaningApiResult): CleaningRow {
  const checkoutCount = r.checkoutDates.length;
  const productCustom = r.cleaningFeeCustomField != null ? checkoutCount * r.cleaningFeeCustomField : null;
  const productGuesty = r.cleaningFeeGuesty != null ? checkoutCount * r.cleaningFeeGuesty : null;
  const diff = productGuesty != null && productCustom != null ? productGuesty - productCustom : null;
  return {
    propertyId: r.propertyId,
    reference: r.reference,
    notFoundReferences: r.notFoundReferences,
    guestyError: r.guestyError,
    checkoutDates: r.checkoutDates,
    checkouts: r.checkouts,
    alreadyRecordedDescriptions: r.alreadyRecordedDescriptions,
    checkoutCount,
    cleaningFeeCustomField: r.cleaningFeeCustomField,
    cleaningFeeGuesty: r.cleaningFeeGuesty,
    productCustom,
    productGuesty,
    diff,
  };
}

function formatShortDate(isoDate: string): string {
  const [, monthStr, dayStr] = isoDate.split("-");
  return `${dayStr} ${MONTH_LABELS_SHORT[Number(monthStr) - 1]}`;
}

/** "07 nov. 2026" — utilisé par le relevé PDF Ménages (exportMenagePdf). */
function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function rowCellValue(row: CleaningRow, col: ColumnKey): string {
  switch (col) {
    case "reference":
      return row.reference;
    case "count":
      return String(row.checkoutCount);
    case "dates":
      return row.checkoutDates.length > 0 ? row.checkoutDates.map(formatShortDate).join(", ") : "";
    case "customField":
      return row.cleaningFeeCustomField != null ? formatEuros(row.cleaningFeeCustomField) : "";
    case "guesty":
      return row.cleaningFeeGuesty != null ? formatEuros(row.cleaningFeeGuesty) : "";
    case "productCustom":
      return row.productCustom != null ? formatEuros(row.productCustom) : "";
    case "productGuesty":
      return row.productGuesty != null ? formatEuros(row.productGuesty) : "";
    case "diff":
      return row.diff != null ? formatEuros(row.diff) : "";
  }
}

function escapeCsvField(value: string): string {
  if (/[";\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function EuroValue({ value, bold = false }: { value: number | null; bold?: boolean }) {
  if (value == null) return <span className="text-[#6e6e73]">—</span>;
  return <span className={bold ? "font-semibold" : undefined}>{formatEuros(value)}</span>;
}

function SortHeader<K extends string>({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  align = "right",
}: {
  label: string;
  sortKey: K;
  activeKey: K;
  direction: "asc" | "desc";
  onSort: (key: K) => void;
  align?: "left" | "right";
}) {
  const isActive = activeKey === sortKey;
  return (
    <th className={`py-1.5 px-2 first:pl-3 last:pr-3 ${align === "right" ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 text-[11px] font-medium transition ${
          align === "right" ? "flex-row-reverse" : ""
        } ${isActive ? "text-[#1d1d1f]" : "text-[#86868b] hover:text-[#1d1d1f]"}`}
      >
        {label}
        {isActive && <span aria-hidden>{direction === "asc" ? "↑" : "↓"}</span>}
      </button>
    </th>
  );
}

export function PropertyCleaningTable({ properties: unsortedProperties }: { properties: PropertyOption[] }) {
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
  const allCleaningProviders = useMemo(
    () =>
      Array.from(new Set(allProperties.map((p) => p.cleaningProviderName).filter((n): n is string => n != null))).sort(
        (a, b) => a.localeCompare(b, "fr")
      ),
    [allProperties]
  );

  const [mode, setMode] = useState<"period" | "current">("period");
  const [dateSelectionMode, setDateSelectionMode] = useState<"months" | "range">("months");
  const [year, setYear] = useState(currentYear);
  const [selectedMonths, setSelectedMonths] = useState<number[]>([new Date().getMonth() + 1]);
  const [startDate, setStartDate] = useState(todayIso());
  const [endDate, setEndDate] = useState(todayIso());
  const [showPeriodPicker, setShowPeriodPicker] = useState(false);
  const [selectedPropertyIds, setSelectedPropertyIds] = useState<string[]>(() => allProperties.map((p) => p.id));
  const [showProperties, setShowProperties] = useState(false);
  const [tagFilters, setTagFilters] = useState<Record<string, "include" | "exclude">>({});
  const [selectedRentTypes, setSelectedRentTypes] = useState<RentType[]>([]);
  const [selectedCleaningProviders, setSelectedCleaningProviders] = useState<string[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>("reference");
  const [direction, setDirection] = useState<"asc" | "desc">("asc");
  const [hiddenColumns, setHiddenColumns] = useState<Set<ColumnKey>>(new Set());
  const [removedRowIds, setRemovedRowIds] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<CleaningApiResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentResults, setCurrentResults] = useState<CurrentPriceResult[] | null>(null);
  const [currentRemovedRowIds, setCurrentRemovedRowIds] = useState<Set<string>>(new Set());
  const [currentSortKey, setCurrentSortKey] = useState<CurrentSortKey>("reference");
  const [currentDirection, setCurrentDirection] = useState<"asc" | "desc">("asc");
  const [showExpensePreview, setShowExpensePreview] = useState(false);
  const [excludeAlreadyRecorded, setExcludeAlreadyRecorded] = useState(true);
  const [vendorContacts, setVendorContacts] = useState<{ name: string | null; email: string | null }[]>([]);

  // Contacts VRPlatform (vendor) — certains ont un email (ex: "Fatiha,
  // Fatiha" → fatiha@fatiha.com), d'autres non. Le nom local du prestataire
  // (table cleaning_providers, ex: "FATIHA") ne correspond pas forcément
  // exactement au nom VRPlatform (ex: "Fatiha, Fatiha") — on cherche donc le
  // nom local comme sous-chaîne du nom VRPlatform plutôt qu'une égalité
  // stricte, et on préfère l'email du contact trouvé quand il existe.
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/finance/vendor-contacts");
        const data = await res.json();
        if (!data.error) setVendorContacts(data.contacts);
      } catch {
        // Dégradation silencieuse — le Contact retombe sur le nom local.
      }
    })();
  }, []);


  const cleaningProviderByPropertyId = useMemo(
    () => new Map(allProperties.map((p) => [p.id, p.cleaningProviderName])),
    [allProperties]
  );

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
      const matchesCleaningProvider =
        selectedCleaningProviders.length === 0 ||
        (p.cleaningProviderName != null && selectedCleaningProviders.includes(p.cleaningProviderName));
      return isSelected && matchesIncluded && matchesExcluded && matchesRentType && matchesCleaningProvider;
    });
  }, [allProperties, selectedPropertyIds, includedTags, excludedTags, selectedRentTypes, selectedCleaningProviders]);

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

  function toggleCleaningProvider(name: string) {
    setSelectedCleaningProviders((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]));
  }

  function toggleColumn(col: ColumnKey) {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(col)) next.delete(col);
      else next.add(col);
      return next;
    });
  }

  function removeRow(propertyId: string) {
    setRemovedRowIds((prev) => new Set(prev).add(propertyId));
  }

  async function load() {
    if (matchingProperties.length === 0) {
      setError("Aucun bien ne correspond aux filtres.");
      return;
    }
    if (mode === "period" && dateSelectionMode === "months" && selectedMonths.length === 0) {
      setError("Sélectionne au moins un mois.");
      return;
    }
    if (mode === "period" && dateSelectionMode === "range" && (!startDate || !endDate || startDate > endDate)) {
      setError("Plage de dates invalide.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      if (mode === "current") {
        const params = new URLSearchParams({ propertyIds: matchingProperties.map((p) => p.id).join(",") });
        const res = await fetch(`/api/finance/cleaning-prices?${params.toString()}`);
        const data = await res.json();
        if (data.error) {
          setError(data.error);
          setCurrentResults(null);
        } else {
          setCurrentResults(data.properties);
          setCurrentRemovedRowIds(new Set());
        }
        return;
      }
      const params =
        dateSelectionMode === "range"
          ? new URLSearchParams({
              startDate,
              endDate,
              propertyIds: matchingProperties.map((p) => p.id).join(","),
            })
          : new URLSearchParams({
              year: String(year),
              months: selectedMonths.join(","),
              propertyIds: matchingProperties.map((p) => p.id).join(","),
            });
      const endpoint = dateSelectionMode === "range" ? "/api/finance/cleaning-range" : "/api/finance/cleaning";
      const res = await fetch(`${endpoint}?${params.toString()}`);
      const data = await res.json();
      if (data.error) {
        setError(data.error);
        setResults(null);
      } else {
        setResults(data.properties);
        setRemovedRowIds(new Set());
      }
    } catch {
      setError("Impossible de charger les données de ménage.");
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

  function handleCurrentSort(key: CurrentSortKey) {
    if (key === currentSortKey) {
      setCurrentDirection((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setCurrentSortKey(key);
      setCurrentDirection(key === "reference" ? "asc" : "desc");
    }
  }

  function removeCurrentRow(propertyId: string) {
    setCurrentRemovedRowIds((prev) => new Set(prev).add(propertyId));
  }

  const sortedCurrentRows = currentResults
    ? [...currentResults]
        .filter((r) => !currentRemovedRowIds.has(r.propertyId))
        .sort((a, b) => {
          let cmp: number;
          switch (currentSortKey) {
            case "reference":
              cmp = a.reference.localeCompare(b.reference, "fr");
              break;
            case "customField":
              cmp = (a.cleaningFeeCustomField ?? 0) - (b.cleaningFeeCustomField ?? 0);
              break;
            case "guesty":
              cmp = (a.cleaningFeeGuesty ?? 0) - (b.cleaningFeeGuesty ?? 0);
              break;
          }
          return currentDirection === "asc" ? cmp : -cmp;
        })
    : null;

  const rows = results?.map(toRow).filter((r) => r.checkoutCount > 0 && !removedRowIds.has(r.propertyId)) ?? null;

  const sortedRows = rows
    ? [...rows].sort((a, b) => {
        let cmp: number;
        switch (sortKey) {
          case "reference":
            cmp = a.reference.localeCompare(b.reference, "fr");
            break;
          case "count":
            cmp = a.checkoutCount - b.checkoutCount;
            break;
          case "customField":
            cmp = (a.cleaningFeeCustomField ?? 0) - (b.cleaningFeeCustomField ?? 0);
            break;
          case "guesty":
            cmp = (a.cleaningFeeGuesty ?? 0) - (b.cleaningFeeGuesty ?? 0);
            break;
          case "productCustom":
            cmp = (a.productCustom ?? 0) - (b.productCustom ?? 0);
            break;
          case "productGuesty":
            cmp = (a.productGuesty ?? 0) - (b.productGuesty ?? 0);
            break;
          case "diff":
            cmp = (a.diff ?? 0) - (b.diff ?? 0);
            break;
        }
        return direction === "asc" ? cmp : -cmp;
      })
    : null;

  const totals = sortedRows
    ? {
        checkoutCount: sortedRows.reduce((sum, r) => sum + r.checkoutCount, 0),
        productCustom: sortedRows.reduce((sum, r) => sum + (r.productCustom ?? 0), 0),
        productGuesty: sortedRows.reduce((sum, r) => sum + (r.productGuesty ?? 0), 0),
      }
    : null;

  const visibleColumns = ALL_COLUMNS.filter((c) => !hiddenColumns.has(c));

  // Partagé entre l'export CSV et le PDF (exportMenagePdf) — même ligne de
  // total que le tfoot affiché à l'écran, pour que les deux exports
  // reproduisent exactement le tableau chargé.
  function totalCellValue(col: ColumnKey): string {
    if (!sortedRows || !totals) return "";
    switch (col) {
      case "reference":
        return `Total (${sortedRows.length} bien${sortedRows.length !== 1 ? "s" : ""})`;
      case "count":
        return String(totals.checkoutCount);
      case "productCustom":
        return formatEuros(totals.productCustom);
      case "productGuesty":
        return formatEuros(totals.productGuesty);
      case "diff":
        return `${totals.productGuesty - totals.productCustom >= 0 ? "+" : ""}${formatEuros(totals.productGuesty - totals.productCustom)}`;
      default:
        return "";
    }
  }

  function exportCsv() {
    if (!sortedRows || sortedRows.length === 0) return;
    const rowsForCsv = [
      visibleColumns.map((c) => COLUMN_LABELS[c]),
      ...sortedRows.map((row) => visibleColumns.map((c) => rowCellValue(row, c))),
      visibleColumns.map((c) => totalCellValue(c)),
    ];
    const csvContent = rowsForCsv.map((r) => r.map(escapeCsvField).join(";")).join("\r\n");
    const blob = new Blob(["﻿" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = dateSelectionMode === "range" ? `menage_${startDate}_${endDate}.csv` : `menage_${year}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const periodSummary =
    dateSelectionMode === "range"
      ? startDate && endDate
        ? `${formatShortBillDate(startDate)} → ${formatShortBillDate(endDate)}`
        : "Plage de dates"
      : selectedMonths.length === 0
        ? "Aucun mois"
        : selectedMonths.length === 12
          ? `Année complète ${year}`
          : `${selectedMonths.map((m) => MONTH_LABELS_SHORT[m - 1]).join(", ")} ${year}`;

  /** Date au format court "7 Nov 26" (jour sans zéro, mois abrégé, année sur
   * 2 chiffres) — utilisé dans la description de l'export Expense Ménage. */
  function formatShortBillDate(iso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return iso;
    return `${d.getUTCDate()} ${MONTH_LABELS_SHORT[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(-2)}`;
  }

  /** Date au format YYMMDD (ex: "261107" pour le 7 novembre 2026) — utilisé
   * dans le nom du fichier de l'export Expense Ménage. */
  function formatYyMmDd(iso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return iso;
    const yy = String(d.getUTCFullYear()).slice(-2);
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    return `${yy}${mm}${dd}`;
  }

  /** Dernier jour du mois contenant dateIso (ex: "2026-11-30" pour toute
   * date de novembre 2026) — utilisé comme Issue Date de l'export Expense
   * Ménage, pour que toutes les écritures d'un même mois/prestataire se
   * regroupent sous une seule facture datée fin de mois. */
  function lastDayOfMonthIso(dateIso: string): string {
    const d = new Date(`${dateIso}T00:00:00Z`);
    const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    return lastDay.toISOString().slice(0, 10);
  }

  /** Date au format "DD MMM" (ex: "07 Nov") — utilisé dans Line Description
   * de l'export Expense Ménage. */
  function formatDayMonth(dateIso: string): string {
    const d = new Date(`${dateIso}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return dateIso;
    return `${String(d.getUTCDate()).padStart(2, "0")} ${MONTH_LABELS_SHORT[d.getUTCMonth()]}`;
  }

  interface ExpenseRow {
    propertyId: string;
    reference: string;
    /** Nom exact du listing VRPlatform où ce check-out a eu lieu (voir
     * PropertyCheckout.listingReference) — colonne "Listing" de l'export,
     * pas `reference` (la référence M.G.B agrégée, qui peut regrouper
     * plusieurs listings VRPlatform). */
    listingReference: string;
    refResa: string;
    confirmationCode: string | null;
    checkoutDate: string;
    /** Date de fin de mois (dernier jour du mois du check-out) — Issue Date
     * de l'export, pour regrouper toutes les lignes d'un même mois sous une
     * seule facture. */
    issueDate: string;
    /** Description partagée par toutes les lignes d'un même prestataire/mois
     * ("Ménages {prestataire} {mois} {année}"), utilisée pour la colonne
     * Description (facture) dans l'export — crée une seule facture groupée. */
    invoiceDescription: string;
    /** Description par check-out ("Ménage {Ref Bien} {DD MMM} {N° résa}"),
     * utilisée pour la colonne Line Description dans l'export. */
    lineDescription: string;
    billId: string;
    contact: string;
    /** Nom du prestataire tel que configuré côté M.G.B (cleaning_providers),
     * PAS `contact` (qui est le contact VRPlatform résolu, email ou nom
     * différemment formaté) — utilisé pour le titre de l'export PDF. */
    providerName: string;
    amount: number;
    /** Description par check-out (pas la description groupée ci-dessus),
     * utilisée uniquement pour repérer les doublons contre les écritures
     * Housekeeping déjà postées côté VRPlatform. */
    matchDescription: string;
    alreadyRecorded: boolean;
  }

  /** Une ligne par check-out (pas agrégée par bien) : montant = prix ménage
   * unitaire (custom field), Ref Resa = confirmation code VRPlatform (ou la
   * référence du bien à défaut), recoupé avec les écritures Housekeeping déjà
   * postées côté VRPlatform (alreadyRecordedDescriptions) pour repérer les
   * doublons potentiels avant export. Issue Date/Bill ID/description sont
   * partagés par prestataire + mois du check-out, pour que l'import
   * VRPlatform crée une seule facture groupée par prestataire et par mois. */
  const expenseRows: ExpenseRow[] = useMemo(() => {
    if (!sortedRows) return [];
    const result: ExpenseRow[] = [];
    for (const row of sortedRows) {
      if (row.cleaningFeeCustomField == null || row.cleaningFeeCustomField === 0) continue;
      const providerName = cleaningProviderByPropertyId.get(row.propertyId) ?? "";
      const contact = resolveVendorContact(providerName, vendorContacts);
      const alreadyRecordedDescriptions = new Set(row.alreadyRecordedDescriptions);
      for (const checkout of row.checkouts) {
        const refResa = checkout.confirmationCode ?? row.reference;
        const matchDescription = `Ménage — ${refResa} — ${formatShortBillDate(checkout.date)}`;
        const checkoutMonthDate = new Date(`${checkout.date}T00:00:00Z`);
        const yearMonth = checkout.date.slice(0, 7);
        const supplierLabel = providerName || "Prestataire";
        const lineDescription = ["Ménage", checkout.listingReference, formatDayMonth(checkout.date), checkout.confirmationCode]
          .filter(Boolean)
          .join(" ");
        result.push({
          propertyId: row.propertyId,
          reference: row.reference,
          listingReference: checkout.listingReference,
          refResa,
          confirmationCode: checkout.confirmationCode,
          checkoutDate: checkout.date,
          issueDate: lastDayOfMonthIso(checkout.date),
          invoiceDescription: `Ménages ${supplierLabel} ${MONTH_LABELS_SHORT[checkoutMonthDate.getUTCMonth()]} ${checkoutMonthDate.getUTCFullYear()}`,
          lineDescription,
          billId: `Menage-${yearMonth}-${supplierLabel}`,
          contact,
          providerName: supplierLabel,
          amount: row.cleaningFeeCustomField,
          matchDescription,
          alreadyRecorded: alreadyRecordedDescriptions.has(matchDescription),
        });
      }
    }
    return result;
  }, [sortedRows, cleaningProviderByPropertyId, vendorContacts]);

  const alreadyRecordedCount = expenseRows.filter((r) => r.alreadyRecorded).length;
  const expenseRowsToExport = excludeAlreadyRecorded ? expenseRows.filter((r) => !r.alreadyRecorded) : expenseRows;

  /** Export VRPlatform "Expenses" à partir de expenseRowsToExport (déjà
   * filtrées selon excludeAlreadyRecorded). */
  function exportExpensesCsv() {
    if (expenseRowsToExport.length === 0) return;
    const header = [
      "Issue Date",
      "Payment Date",
      "Description",
      "Status",
      "Bank/CC account",
      "Contact",
      "Bill ID",
      "Currency",
      "Listing",
      "Reservation",
      "Line Description",
      "Expense account",
      "Bill to Owner",
      "Applied amount",
      "Markup",
      "Markup Tax",
    ];
    // Format d'import VRPlatform — séparateur virgule, comme les autres
    // exports Expenses de l'app (Rattrapage Ménage, Convertisseur CSV,
    // Relevé Bancaire), PAS le point-virgule d'escapeCsvField ci-dessus
    // (qui sert seulement à l'export Excel "lisible" de exportCsv()).
    const escapeExpenseCsvField = (value: string): string =>
      /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const csvRows: string[][] = [header];
    for (const r of expenseRowsToExport) {
      csvRows.push([
        r.issueDate,
        todayIso(),
        r.invoiceDescription,
        "Unpaid",
        "",
        r.contact,
        r.billId,
        "EUR",
        r.listingReference,
        r.confirmationCode ?? "",
        r.lineDescription,
        "Cleaning Fare",
        "FALSE",
        (-r.amount).toFixed(2),
        "",
        "",
      ]);
    }
    const csvContent = csvRows.map((r) => r.map(escapeExpenseCsvField).join(",")).join("\r\n");
    const blob = new Blob(["﻿" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `menage_expenses_${formatYyMmDd(todayIso())}_vrplatform.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Colonnes du relevé PDF Ménages — volontairement réduites à l'identifiant
  // du bien, aux dates des ménages et aux deux champs "custom field" (prix
  // et produit), sans égard aux colonnes affichées/masquées à l'écran (qui
  // restent inchangées pour l'export CSV et le tableau chargé).
  const PDF_COLUMNS: ColumnKey[] = ["reference", "dates", "customField", "productCustom"];

  /** Relevé compact tenant sur une page, limité au bien, aux dates des
   * ménages, au prix ménage et au produit (champs custom field) — pas les
   * colonnes Guesty ni la différence, qui restent des outils de
   * réconciliation à l'écran. */
  function exportMenagePdf() {
    if (!sortedRows || sortedRows.length === 0) return;
    const issueDate = formatDate(todayIso());

    const headerHtml = PDF_COLUMNS
      .map((c) => `<th${NUMERIC_COLUMNS.has(c) ? ' class="num"' : ""}>${escapeHtml(COLUMN_LABELS[c])}</th>`)
      .join("");

    const bodyHtml = sortedRows
      .map((row) => {
        const cellsHtml = PDF_COLUMNS
          .map((c) => {
            const value = rowCellValue(row, c);
            const diffClass = c === "diff" ? (row.diff == null ? "" : row.diff >= 0 ? " positive" : " negative") : "";
            return `<td${NUMERIC_COLUMNS.has(c) ? ` class="num${diffClass}"` : ""}>${escapeHtml(value || "—")}</td>`;
          })
          .join("");
        return `<tr>${cellsHtml}</tr>`;
      })
      .join("");

    const totalDiff = totals ? totals.productGuesty - totals.productCustom : 0;
    const totalHtml = PDF_COLUMNS
      .map((c) => {
        const value = totalCellValue(c);
        const diffClass = c === "diff" ? (totalDiff >= 0 ? " positive" : " negative") : "";
        return `<td${NUMERIC_COLUMNS.has(c) ? ` class="num${diffClass}"` : ""}>${escapeHtml(value)}</td>`;
      })
      .join("");

    const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Ménages</title>
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    color: #1d1d1f;
    margin: 0;
  }
  .page { padding: 20px 28px; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; }
  .logo { height: 32px; width: auto; }
  .company { text-align: right; font-size: 10px; color: #6e6e73; line-height: 1.4; }
  .company strong { color: #1d1d1f; font-size: 11px; }
  h1 { font-size: 22px; font-weight: 700; margin: 10px 0 2px; }
  .subtitle { color: #6e6e73; font-size: 11px; margin: 0 0 10px; }
  .infobox {
    display: flex; gap: 24px; background: #f5f5f7; border-radius: 8px;
    padding: 8px 14px; margin-bottom: 10px;
  }
  .infobox div { flex: 1; }
  .infobox .label { font-size: 8px; letter-spacing: 0.04em; color: #86868b; text-transform: uppercase; }
  .infobox .value { font-size: 12px; font-weight: 600; margin-top: 1px; }
  table { width: 100%; border-collapse: collapse; }
  thead th {
    text-align: left; font-size: 8px; letter-spacing: 0.03em; color: #86868b;
    text-transform: uppercase; padding: 0 8px 5px 0; border-bottom: 1px solid #e5e5ea;
  }
  thead th.num, td.num { text-align: right; }
  tbody td {
    padding: 4px 8px 4px 0; border-bottom: 1px solid #f0f0f2; font-size: 10px;
    vertical-align: top; white-space: nowrap;
  }
  tbody tr:nth-child(even) { background: #fafafc; }
  td.num.positive { color: #15803d; }
  td.num.negative { color: #c0392b; }
  tfoot td {
    padding: 5px 8px 5px 0; border-top: 2px solid #1d1d1f; font-size: 10px; font-weight: 700;
  }
  tfoot td.num.positive { color: #15803d; }
  tfoot td.num.negative { color: #c0392b; }
  .footnote { margin-top: 10px; font-size: 9px; color: #86868b; }
  @page { margin: 14px; }
</style>
</head>
<body>
  <div class="page">
    <div class="header">
      <img class="logo" src="${MELVANE_LOGO_DATA_URI}" alt="Melvane by Design" />
      <div class="company">
        <strong>Melvane by Design</strong><br />
        20-22 Wenlock Road, London N1 7GU, Royaume-Uni — melvanebydesign@gmail.com
      </div>
    </div>

    <h1>Ménages</h1>
    <p class="subtitle">Récapitulatif des ménages effectués</p>

    <div class="infobox">
      <div><div class="label">Période</div><div class="value">${escapeHtml(periodSummary)}</div></div>
      <div><div class="label">Date</div><div class="value">${escapeHtml(issueDate)}</div></div>
      <div><div class="label">Biens</div><div class="value">${sortedRows.length}</div></div>
    </div>

    <table>
      <thead>
        <tr>${headerHtml}</tr>
      </thead>
      <tbody>
        ${bodyHtml}
      </tbody>
      <tfoot>
        <tr>${totalHtml}</tr>
      </tfoot>
    </table>

    <p class="footnote">Relevé généré le ${issueDate}.</p>
  </div>
</body>
</html>`;

    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    printWindow.onload = () => printWindow.print();
  }

  return (
    <div className="space-y-4">
      <div>
        <span className="field-label">Mode</span>
        <div className="mt-1 flex overflow-hidden rounded-[10px] border border-black/10 w-fit">
          <button
            type="button"
            onClick={() => setMode("period")}
            className={`px-3 py-1.5 text-[13px] font-medium transition ${
              mode === "period" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
            }`}
          >
            Par période
          </button>
          <button
            type="button"
            onClick={() => setMode("current")}
            title="Prix de ménage configurés actuellement côté Guesty, sans tenir compte des check-out"
            className={`px-3 py-1.5 text-[13px] font-medium transition ${
              mode === "current" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
            }`}
          >
            Prix actuels (tous les biens)
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {mode === "period" && (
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
              <div className="flex overflow-hidden rounded-[8px] border border-black/10">
                <button
                  type="button"
                  onClick={() => setDateSelectionMode("months")}
                  className={`flex-1 px-3 py-1.5 text-[13px] font-medium transition ${
                    dateSelectionMode === "months" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
                  }`}
                >
                  Par mois
                </button>
                <button
                  type="button"
                  onClick={() => setDateSelectionMode("range")}
                  className={`flex-1 px-3 py-1.5 text-[13px] font-medium transition ${
                    dateSelectionMode === "range" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
                  }`}
                >
                  Plage de dates
                </button>
              </div>

              {dateSelectionMode === "months" ? (
                <>
                  <div className="mt-3">
                    <label className="field-label" htmlFor="cleaning-year">
                      Année
                    </label>
                    <select
                      id="cleaning-year"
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
                </>
              ) : (
                <div className="mt-3 flex items-end gap-2">
                  <div>
                    <label className="field-label" htmlFor="cleaning-start-date">
                      Du
                    </label>
                    <input
                      id="cleaning-start-date"
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="mt-1 rounded-[10px] border border-black/10 bg-white px-3 py-2 text-[14px] text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.04)] focus:border-[#0071e3] focus:outline-none focus:ring-[3px] focus:ring-[#0071e3]/15"
                    />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="cleaning-end-date">
                      Au
                    </label>
                    <input
                      id="cleaning-end-date"
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="mt-1 rounded-[10px] border border-black/10 bg-white px-3 py-2 text-[14px] text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.04)] focus:border-[#0071e3] focus:outline-none focus:ring-[3px] focus:ring-[#0071e3]/15"
                    />
                  </div>
                </div>
              )}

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
        )}

        <button type="button" onClick={load} disabled={loading} className="btn-secondary btn-sm">
          {loading
            ? "Chargement…"
            : (mode === "current" ? currentResults : results)
              ? "Actualiser"
              : "Charger"}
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

      {allCleaningProviders.length > 0 && (
        <div>
          <span className="field-label">Prestataire de ménage</span>
          <div className="mt-1 flex flex-wrap gap-1">
            {allCleaningProviders.map((name) => {
              const active = selectedCleaningProviders.includes(name);
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => toggleCleaningProvider(name)}
                  className={`rounded-full border px-2.5 py-1 text-[13px] font-medium transition ${
                    active
                      ? "border-[#0071e3] bg-[#0071e3] text-white"
                      : "border-black/10 bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {mode === "period" && (
      <div>
        <span className="field-label">Colonnes</span>
        <div className="mt-1 flex flex-wrap gap-1">
          {ALL_COLUMNS.map((col) => {
            const visible = !hiddenColumns.has(col);
            return (
              <button
                key={col}
                type="button"
                onClick={() => toggleColumn(col)}
                className={`rounded-full border px-2.5 py-1 text-[13px] font-medium transition ${
                  visible
                    ? "border-[#0071e3] bg-[#0071e3] text-white"
                    : "border-black/10 bg-white text-[#86868b] hover:bg-black/[0.04]"
                }`}
              >
                {COLUMN_LABELS[col]}
              </button>
            );
          })}
        </div>
      </div>
      )}

      {error && <p className="text-[13px] text-red-600">{error}</p>}

      {mode === "period" && sortedRows && sortedRows.length === 0 && !loading && !error && (
        <p className="text-[13px] text-[#6e6e73]">Aucun bien n&apos;a eu de check-out sur cette période.</p>
      )}

      {mode === "period" && sortedRows && sortedRows.length > 0 && totals && !loading && !error && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            {removedRowIds.size > 0 ? (
              <p className="text-[13px] text-[#6e6e73]">
                {removedRowIds.size} bien{removedRowIds.size !== 1 ? "s" : ""} masqué{removedRowIds.size !== 1 ? "s" : ""} de cette liste ·{" "}
                <button type="button" onClick={() => setRemovedRowIds(new Set())} className="font-medium text-[#0071e3] hover:underline">
                  Réafficher
                </button>
              </p>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowExpensePreview((v) => !v)}
                className="btn-secondary btn-sm"
              >
                {showExpensePreview ? "Masquer l'aperçu" : "Aperçu Expense"}
              </button>
              <button
                type="button"
                onClick={exportExpensesCsv}
                disabled={expenseRowsToExport.length === 0}
                title="Une ligne par check-out — Issue Date = fin de mois, Payment Date = aujourd'hui, prix ménage unitaire (custom field), compte Cleaning Fare, Bill to Owner FALSE"
                className="btn-secondary btn-sm"
              >
                Exporter Expense (CSV)
              </button>
              <button
                type="button"
                onClick={exportMenagePdf}
                disabled={!sortedRows || sortedRows.length === 0}
                title="Reproduit exactement le tableau chargé à l'écran (colonnes visibles, tri, total) sur une page"
                className="btn-secondary btn-sm"
              >
                Exporter (PDF)
              </button>
              <button type="button" onClick={exportCsv} className="btn-secondary btn-sm">
                Exporter (CSV)
              </button>
            </div>
          </div>

          {showExpensePreview && (
            <div className="space-y-2 rounded-[10px] border border-black/10 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] text-[#1d1d1f]">
                  {expenseRows.length} ligne{expenseRows.length !== 1 ? "s" : ""} ménage
                  {alreadyRecordedCount > 0 && (
                    <span className="text-amber-600">
                      {" "}
                      — {alreadyRecordedCount} déjà enregistrée{alreadyRecordedCount !== 1 ? "s" : ""} côté VRPlatform
                      (compte Cleaning Fare)
                    </span>
                  )}
                </p>
                <label className="flex items-center gap-1.5 text-[12px] text-[#1d1d1f]">
                  <input
                    type="checkbox"
                    checked={excludeAlreadyRecorded}
                    onChange={(e) => setExcludeAlreadyRecorded(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-black/20 text-[#0071e3] focus:ring-[#0071e3]/40"
                  />
                  Exclure les ménages déjà enregistrés de l&apos;export
                </label>
              </div>
              <div className="max-h-80 overflow-auto rounded-[8px] border border-black/[0.06]">
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr className="sticky top-0 border-b border-black/[0.08] bg-[#fafafc]">
                      <th className="py-1.5 pl-3 pr-2 text-left text-[11px] font-medium text-[#86868b]">Bien</th>
                      <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Ref Resa</th>
                      <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Date check-out</th>
                      <th className="py-1.5 px-2 text-right text-[11px] font-medium text-[#86868b]">Montant</th>
                      <th className="py-1.5 pl-2 pr-3 text-left text-[11px] font-medium text-[#86868b]">Statut</th>
                    </tr>
                  </thead>
                  <tbody>
                    {expenseRows.map((r, i) => (
                      <tr
                        key={`${r.billId}-${i}`}
                        className={`border-b border-black/[0.04] last:border-b-0 ${
                          r.alreadyRecorded ? "bg-amber-50" : i % 2 === 0 ? "bg-white" : "bg-[#f0f6fd]"
                        }`}
                      >
                        <td className="py-1 pl-3 pr-2 font-medium text-[#1d1d1f]">{r.reference}</td>
                        <td className="py-1 px-2 text-[#1d1d1f]">{r.refResa}</td>
                        <td className="py-1 px-2 text-[#1d1d1f]">{formatShortBillDate(r.checkoutDate)}</td>
                        <td className="py-1 px-2 text-right tabular-nums text-[#1d1d1f]">{formatEuros(r.amount)}</td>
                        <td className="py-1 pl-2 pr-3">
                          {r.alreadyRecorded ? (
                            <span className="font-medium text-amber-600">✓ Déjà enregistré</span>
                          ) : (
                            <span className="text-emerald-600">Nouveau</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="overflow-hidden rounded-[14px] border border-black/[0.06]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className="border-b border-black/[0.08] bg-black/[0.015]">
                    {!hiddenColumns.has("reference") && (
                      <SortHeader
                        label="Bien"
                        sortKey="reference"
                        activeKey={sortKey}
                        direction={direction}
                        onSort={handleSort}
                        align="left"
                      />
                    )}
                    {!hiddenColumns.has("count") && (
                      <SortHeader label="Check-out" sortKey="count" activeKey={sortKey} direction={direction} onSort={handleSort} />
                    )}
                    {!hiddenColumns.has("dates") && (
                      <th className="py-1.5 px-2 text-left text-[13px] font-medium text-[#86868b]">Dates</th>
                    )}
                    {!hiddenColumns.has("customField") && (
                      <SortHeader
                        label="Prix ménage (custom field)"
                        sortKey="customField"
                        activeKey={sortKey}
                        direction={direction}
                        onSort={handleSort}
                      />
                    )}
                    {!hiddenColumns.has("guesty") && (
                      <SortHeader
                        label="Prix ménage (Guesty)"
                        sortKey="guesty"
                        activeKey={sortKey}
                        direction={direction}
                        onSort={handleSort}
                      />
                    )}
                    {!hiddenColumns.has("productCustom") && (
                      <SortHeader
                        label="Produit (custom field)"
                        sortKey="productCustom"
                        activeKey={sortKey}
                        direction={direction}
                        onSort={handleSort}
                      />
                    )}
                    {!hiddenColumns.has("productGuesty") && (
                      <SortHeader
                        label="Produit (Guesty)"
                        sortKey="productGuesty"
                        activeKey={sortKey}
                        direction={direction}
                        onSort={handleSort}
                      />
                    )}
                    {!hiddenColumns.has("diff") && (
                      <SortHeader label="Différence" sortKey="diff" activeKey={sortKey} direction={direction} onSort={handleSort} />
                    )}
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
                      {!hiddenColumns.has("reference") && (
                        <td className="py-1.5 pl-3 pr-2 text-[#1d1d1f]">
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
                          {row.guestyError && (
                            <span title={`Guesty : ${row.guestyError}`} className="ml-1.5 text-red-600">
                              ⚠
                            </span>
                          )}
                        </td>
                      )}
                      {!hiddenColumns.has("count") && (
                        <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-[#1d1d1f]">{row.checkoutCount}</td>
                      )}
                      {!hiddenColumns.has("dates") && (
                        <td className="py-1.5 px-2 text-[#6e6e73]">
                          {row.checkoutDates.length > 0 ? row.checkoutDates.map(formatShortDate).join(", ") : "—"}
                        </td>
                      )}
                      {!hiddenColumns.has("customField") && (
                        <td className="py-1.5 px-2 text-right tabular-nums text-[#1d1d1f]">
                          <EuroValue value={row.cleaningFeeCustomField} />
                        </td>
                      )}
                      {!hiddenColumns.has("guesty") && (
                        <td className="py-1.5 px-2 text-right tabular-nums text-[#1d1d1f]">
                          <EuroValue value={row.cleaningFeeGuesty} />
                        </td>
                      )}
                      {!hiddenColumns.has("productCustom") && (
                        <td className="py-1.5 px-2 text-right tabular-nums text-[#1d1d1f]">
                          <EuroValue value={row.productCustom} />
                        </td>
                      )}
                      {!hiddenColumns.has("productGuesty") && (
                        <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-[#1d1d1f]">
                          <EuroValue value={row.productGuesty} bold />
                        </td>
                      )}
                      {!hiddenColumns.has("diff") && (
                        <td
                          className={`py-1.5 pl-2 pr-3 text-right tabular-nums font-semibold ${
                            row.diff == null ? "text-[#6e6e73]" : row.diff >= 0 ? "text-emerald-600" : "text-red-600"
                          }`}
                        >
                          {row.diff != null ? `${row.diff >= 0 ? "+" : ""}${formatEuros(row.diff)}` : "—"}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-black/[0.08] bg-black/[0.015] font-semibold text-[#1d1d1f]">
                    {!hiddenColumns.has("reference") && (
                      <td className="py-1.5 pl-3 pr-2">
                        Total ({sortedRows.length} bien{sortedRows.length !== 1 ? "s" : ""})
                      </td>
                    )}
                    {!hiddenColumns.has("count") && (
                      <td className="py-1.5 px-2 text-right tabular-nums">{totals.checkoutCount}</td>
                    )}
                    {!hiddenColumns.has("dates") && <td className="py-1.5 px-2"></td>}
                    {!hiddenColumns.has("customField") && <td className="py-1.5 px-2"></td>}
                    {!hiddenColumns.has("guesty") && <td className="py-1.5 px-2"></td>}
                    {!hiddenColumns.has("productCustom") && (
                      <td className="py-1.5 px-2 text-right tabular-nums">
                        <EuroValue value={totals.productCustom} bold />
                      </td>
                    )}
                    {!hiddenColumns.has("productGuesty") && (
                      <td className="py-1.5 px-2 text-right tabular-nums">
                        <EuroValue value={totals.productGuesty} bold />
                      </td>
                    )}
                    {!hiddenColumns.has("diff") && (
                      <td
                        className={`py-1.5 pl-2 pr-3 text-right tabular-nums ${
                          totals.productGuesty - totals.productCustom >= 0 ? "text-emerald-600" : "text-red-600"
                        }`}
                      >
                        {totals.productGuesty - totals.productCustom >= 0 ? "+" : ""}
                        {formatEuros(totals.productGuesty - totals.productCustom)}
                      </td>
                    )}
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {mode === "current" && sortedCurrentRows && sortedCurrentRows.length === 0 && !loading && !error && (
        <p className="text-[13px] text-[#6e6e73]">Aucun bien ne correspond aux filtres.</p>
      )}

      {mode === "current" && sortedCurrentRows && sortedCurrentRows.length > 0 && !loading && !error && (
        <div className="space-y-2">
          {currentRemovedRowIds.size > 0 && (
            <p className="text-[13px] text-[#6e6e73]">
              {currentRemovedRowIds.size} bien{currentRemovedRowIds.size !== 1 ? "s" : ""} masqué
              {currentRemovedRowIds.size !== 1 ? "s" : ""} de cette liste ·{" "}
              <button
                type="button"
                onClick={() => setCurrentRemovedRowIds(new Set())}
                className="font-medium text-[#0071e3] hover:underline"
              >
                Réafficher
              </button>
            </p>
          )}
          <div className="overflow-hidden rounded-[14px] border border-black/[0.06]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className="border-b border-black/[0.08] bg-black/[0.015]">
                    <SortHeader
                      label="Bien"
                      sortKey="reference"
                      activeKey={currentSortKey}
                      direction={currentDirection}
                      onSort={handleCurrentSort}
                      align="left"
                    />
                    <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Prestataire</th>
                    <SortHeader
                      label="Prix ménage (custom field)"
                      sortKey="customField"
                      activeKey={currentSortKey}
                      direction={currentDirection}
                      onSort={handleCurrentSort}
                    />
                    <SortHeader
                      label="Prix ménage (Guesty)"
                      sortKey="guesty"
                      activeKey={currentSortKey}
                      direction={currentDirection}
                      onSort={handleCurrentSort}
                    />
                  </tr>
                </thead>
                <tbody>
                  {sortedCurrentRows.map((row, rowIndex) => (
                    <tr
                      key={row.propertyId}
                      className={`border-b border-black/[0.04] transition-colors last:border-b-0 hover:bg-[#dceafb] ${
                        rowIndex % 2 === 0 ? "bg-white" : "bg-[#f0f6fd]"
                      }`}
                    >
                      <td className="py-1.5 pl-3 pr-2 text-[#1d1d1f]">
                        <button
                          type="button"
                          onClick={() => removeCurrentRow(row.propertyId)}
                          title="Retirer ce bien de la liste"
                          className="mr-1.5 text-[#c7c7cc] transition hover:text-red-600"
                        >
                          ✕
                        </button>
                        <span className="font-medium">{row.reference}</span>
                        {row.guestyError && (
                          <span title={`Guesty : ${row.guestyError}`} className="ml-1.5 text-red-600">
                            ⚠
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-[#1d1d1f]">{row.cleaningProviderName ?? "—"}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#1d1d1f]">
                        <EuroValue value={row.cleaningFeeCustomField} />
                      </td>
                      <td className="py-1.5 pl-2 pr-3 text-right tabular-nums text-[#1d1d1f]">
                        <EuroValue value={row.cleaningFeeGuesty} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {!(mode === "current" ? currentResults : results) && !loading && !error && (
        <p className="text-[13px] text-[#6e6e73]">
          {mode === "current"
            ? "Filtre par bien/tag/prestataire si besoin, puis charge les données."
            : dateSelectionMode === "range"
              ? "Choisis une plage de dates, filtre par bien/tag si besoin, puis charge les données."
              : "Choisis une année, un ou plusieurs mois, filtre par bien/tag si besoin, puis charge les données."}
        </p>
      )}
    </div>
  );
}
