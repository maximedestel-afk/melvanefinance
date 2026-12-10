"use client";

import { Fragment, useMemo, useState } from "react";
import { formatEuros, MONTH_LABELS_SHORT, todayIso } from "@/lib/format";
import type { OwnerBilledExpenseEntry } from "@/lib/vrplatform";

interface PropertyOption {
  id: string;
  reference: string;
  name: string | null;
  ownerEmail: string | null;
  ownerLastName: string | null;
  ownerFirstName: string | null;
}

/** Montants VRPlatform toujours TTC — HT et TVA recalculés à partir du taux
 * choisi par l'utilisateur (pas de notion de taux par compte/bien dans
 * VRPlatform). Arrondi au centime sur le HT, la TVA prend le reste. */
function splitTtc(ttcCents: number, vatRatePercent: number): { htCents: number; vatCents: number } {
  const htCents = Math.round(ttcCents / (1 + vatRatePercent / 100));
  return { htCents, vatCents: ttcCents - htCents };
}

function Money({ cents, bold = false }: { cents: number; bold?: boolean }) {
  return <span className={bold ? "font-semibold" : undefined}>{formatEuros(cents / 100)}</span>;
}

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

function escapeCsvField(value: string): string {
  if (/[,"\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function ownerLabel(opt: PropertyOption | undefined): string {
  if (!opt) return "Propriétaire inconnu";
  const name = [opt.ownerFirstName, opt.ownerLastName].filter(Boolean).join(" ").trim();
  return name || opt.ownerEmail || "Propriétaire inconnu";
}

interface OwnerGroup {
  ownerKey: string;
  ownerName: string;
  references: string[];
  rows: OwnerBilledExpenseEntry[];
  /** Somme des lignes positives (charges) et des lignes négatives
   * (remboursements) séparément — totalCents = chargesCents + refundsCents
   * (reste à payer net). */
  chargesCents: number;
  refundsCents: number;
  totalCents: number;
}

export function PropertyOwnerExpensesTable({ properties }: { properties: PropertyOption[] }) {
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, i) => currentYear - 4 + i);

  const [year, setYear] = useState(currentYear);
  const [selectedMonths, setSelectedMonths] = useState<number[]>([new Date().getMonth() + 1]);
  const [showPeriodPicker, setShowPeriodPicker] = useState(false);
  const [rows, setRows] = useState<OwnerBilledExpenseEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedOwners, setExpandedOwners] = useState<Set<string>>(new Set());
  const [showProperties, setShowProperties] = useState(false);
  const [selectedReferences, setSelectedReferences] = useState<string[]>(() => properties.map((p) => p.reference));
  const [vatRatePercent, setVatRatePercent] = useState(20);
  const [pdfLoading, setPdfLoading] = useState(false);

  const propertyByReference = useMemo(() => {
    const map = new Map<string, PropertyOption>();
    for (const p of properties) map.set(p.reference, p);
    return map;
  }, [properties]);

  const filteredRows = useMemo(() => {
    if (!rows) return null;
    return rows.filter((r) => r.reference != null && selectedReferences.includes(r.reference));
  }, [rows, selectedReferences]);

  function toggleOwner(ownerKey: string) {
    setExpandedOwners((prev) => {
      const next = new Set(prev);
      if (next.has(ownerKey)) next.delete(ownerKey);
      else next.add(ownerKey);
      return next;
    });
  }

  function toggleMonth(month: number) {
    setSelectedMonths((prev) =>
      prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month].sort((a, b) => a - b)
    );
  }

  function toggleReference(reference: string) {
    setSelectedReferences((prev) =>
      prev.includes(reference) ? prev.filter((r) => r !== reference) : [...prev, reference]
    );
  }

  async function load() {
    if (selectedMonths.length === 0) {
      setError("Sélectionne au moins un mois.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ year: String(year), months: selectedMonths.join(",") });
      const res = await fetch(`/api/finance/owner-billed-expenses?${params.toString()}`);
      const data = await res.json();
      if (data.error) {
        setError(data.error);
        setRows(null);
      } else {
        setRows(data.rows);
        setExpandedOwners(new Set());
      }
    } catch {
      setError("Impossible de charger les dépenses.");
    } finally {
      setLoading(false);
    }
  }

  const ownerGroups = useMemo<OwnerGroup[]>(() => {
    if (!filteredRows) return [];
    const byOwner = new Map<string, OwnerGroup>();
    for (const row of filteredRows) {
      const property = row.reference ? propertyByReference.get(row.reference) : undefined;
      const ownerKey = property
        ? `${property.ownerLastName ?? ""}|${property.ownerFirstName ?? ""}|${property.ownerEmail ?? ""}`.trim() ||
          `ref:${row.reference}`
        : `ref:${row.reference ?? "inconnu"}`;
      let group = byOwner.get(ownerKey);
      if (!group) {
        group = { ownerKey, ownerName: ownerLabel(property), references: [], rows: [], chargesCents: 0, refundsCents: 0, totalCents: 0 };
        byOwner.set(ownerKey, group);
      }
      if (row.reference && !group.references.includes(row.reference)) group.references.push(row.reference);
      group.rows.push(row);
      if (row.cents < 0) group.refundsCents += row.cents;
      else group.chargesCents += row.cents;
      group.totalCents += row.cents;
    }
    return Array.from(byOwner.values())
      .map((g) => ({ ...g, rows: [...g.rows].sort((a, b) => a.date.localeCompare(b.date)) }))
      .sort((a, b) => b.totalCents - a.totalCents);
  }, [filteredRows, propertyByReference]);

  const totalChargesCents = ownerGroups.reduce((sum, g) => sum + g.chargesCents, 0);
  const totalRefundsCents = ownerGroups.reduce((sum, g) => sum + g.refundsCents, 0);
  const totalCents = filteredRows ? filteredRows.reduce((sum, r) => sum + r.cents, 0) : 0;
  // HT/TVA calculés sur le total DÛ (charges brutes, avant remboursement) —
  // sinon la TVA affichée semble porter sur le net (après déduction), ce
  // qui ne correspond à rien de facturé. Le remboursement vient ensuite en
  // déduction, après ce total, pour obtenir le reste à payer.
  const { htCents: totalChargesHtCents, vatCents: totalChargesVatCents } = splitTtc(totalChargesCents, vatRatePercent);

  const periodLabel =
    selectedMonths.length === 12
      ? `Année complète ${year}`
      : `${selectedMonths.map((m) => MONTH_LABELS_SHORT[m - 1]).join(", ")} ${year}`;

  const periodSummary = selectedMonths.length === 0 ? "Aucun mois" : periodLabel;

  function exportCsv() {
    if (!filteredRows || filteredRows.length === 0) return;
    const header = [
      "Propriétaire",
      "Bien",
      "Date",
      "Compte",
      "Type",
      "Référence",
      "Description",
      "Montant HT (€)",
      `TVA ${vatRatePercent}% (€)`,
      "Montant TTC (€)",
    ];
    const lines = [header.join(",")];
    for (const group of ownerGroups) {
      for (const row of group.rows) {
        const { htCents, vatCents } = splitTtc(row.cents, vatRatePercent);
        lines.push(
          [
            escapeCsvField(group.ownerName),
            escapeCsvField(row.reference ?? "—"),
            row.date,
            escapeCsvField(row.accountName),
            row.cents < 0 ? "Remboursement" : "Charge",
            escapeCsvField(row.txnCode ?? ""),
            escapeCsvField(row.description ?? ""),
            (htCents / 100).toFixed(2).replace(".", ","),
            (vatCents / 100).toFixed(2).replace(".", ","),
            (row.cents / 100).toFixed(2).replace(".", ","),
          ].join(",")
        );
      }
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `facturation-clients-${year}-${selectedMonths.join("-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** Une facture par propriétaire (page dédiée, saut de page entre chaque),
   * au modèle fourni par l'utilisateur (facture FLAT100 réelle, voir
   * Facture-INV202611-10) : en-tête FLAT100 / destinataire, tableau
   * Libellé/Quantité/Prix unitaire HT/TVA/Total HT avec bandeau saumon,
   * bloc échéance + totaux, mentions légales et IBAN en pied de page —
   * ouverte dans un nouvel onglet avec le dialogue d'impression déjà
   * lancé. Récupère d'abord l'adresse Guesty de chaque bien facturé. */
  async function exportInvoicesPdf() {
    if (ownerGroups.length === 0) return;
    setPdfLoading(true);
    let addressByReference: Record<string, string | null> = {};
    try {
      const allReferences = Array.from(new Set(ownerGroups.flatMap((g) => g.references)));
      const res = await fetch(`/api/finance/property-addresses?references=${allReferences.join(",")}`);
      const data = await res.json();
      if (!data.error) addressByReference = data.addresses;
    } catch {
      // Dégradation silencieuse — la facture se génère quand même, sans adresse.
    } finally {
      setPdfLoading(false);
    }

    const issueDate = formatDate(todayIso());
    const refSuffix = `${year}${selectedMonths.map((m) => String(m).padStart(2, "0")).join("")}`;

    const pagesHtml = ownerGroups
      .map((group, index) => {
        const invoiceRef = `FACT${escapeHtml(refSuffix)}-${String(index + 1).padStart(2, "0")}`;
        const rowsHtml = group.rows
          .map((row) => {
            const { htCents } = splitTtc(row.cents, vatRatePercent);
            const label = `${escapeHtml(row.description || row.accountName)}${
              row.txnCode ? ` <span class="muted">(${escapeHtml(row.txnCode)})</span>` : ""
            }`;
            return `
            <tr>
              <td>${label}<div class="subline">${escapeHtml(row.reference ?? "—")} · ${formatDate(row.date)}</div></td>
              <td class="num">1</td>
              <td class="num nowrap">${escapeHtml(formatEuros(htCents / 100))}</td>
              <td class="num nowrap">${vatRatePercent.toString().replace(".", ",")} %</td>
              <td class="num nowrap">
                ${escapeHtml(formatEuros(htCents / 100))}
                <div class="subline right">${escapeHtml(formatEuros(row.cents / 100))} TTC</div>
              </td>
            </tr>`;
          })
          .join("");
        // HT/TVA calculés sur les charges brutes (avant remboursement) —
        // le remboursement vient en déduction APRÈS le total dû, voir plus
        // bas, pour que la TVA affichée porte bien sur ce qui est facturé.
        const { htCents: groupChargesHtCents, vatCents: groupChargesVatCents } = splitTtc(
          group.chargesCents,
          vatRatePercent
        );
        const hasRefund = group.refundsCents !== 0;

        return `
  <div class="page">
    <div class="header">
      <div class="brand">
        <div class="brand-name">FLAT<span class="accent">100</span></div>
        <div class="company">
          40 Rue des Blancs Manteaux<br />
          75004 Paris, France
        </div>
      </div>
      <div class="recipient">
        <div class="recipient-name">${escapeHtml(group.ownerName)}</div>
        <div class="company">
          ${
            group.references
              .map((reference) => {
                const address = addressByReference[reference];
                return `${escapeHtml(reference)} — ${escapeHtml(address || "adresse non trouvée")}`;
              })
              .join("<br />") || "—"
          }
        </div>
      </div>
    </div>

    <h1>Facture ${invoiceRef}</h1>
    <div class="meta-row">
      <span>Dépenses refacturées — ${escapeHtml(periodLabel)}</span>
      <span>Émise le ${issueDate}</span>
    </div>

    <table>
      <thead>
        <tr>
          <th>Libellé</th>
          <th class="num">Quantité</th>
          <th class="num">Prix unitaire HT</th>
          <th class="num">TVA</th>
          <th class="num">Total HT</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>

    <div class="bottom">
      <div class="due">
        <span class="due-pill">📅 Échéance de paiement</span>
        <p>À réception.</p>
      </div>
      <div class="totals">
        <div class="line small"><span>Total HT</span><span>${escapeHtml(formatEuros(groupChargesHtCents / 100))}</span></div>
        <div class="line small"><span>TVA (${vatRatePercent}%)</span><span>${escapeHtml(formatEuros(groupChargesVatCents / 100))}</span></div>
        <div class="line"><span>${hasRefund ? "TOTAL DÛ" : "Total TTC"}</span><span>${escapeHtml(formatEuros(group.chargesCents / 100))}</span></div>
        ${
          hasRefund
            ? `<div class="line small"><span>Paiement client</span><span>${escapeHtml(formatEuros(group.refundsCents / 100))}</span></div>
        <div class="line"><span>Reste à payer</span><span>${escapeHtml(formatEuros(group.totalCents / 100))}</span></div>`
            : ""
        }
      </div>
    </div>

    <div class="terms">
      <strong>Termes et conditions</strong>
      <p>Cette facture concerne uniquement de la prestation de service.</p>
      <p>
        En cas de retard de paiement, seront exigibles, conformément au code de commerce, une indemnité calculée sur
        la base de trois fois le taux de l'intérêt légal en vigueur ainsi qu'une indemnité forfaitaire pour frais de
        recouvrement de 40€.
      </p>
      <p>Pas d'escompte en cas de paiement anticipé.</p>
    </div>

    <div class="doc-footer">
      <div>
        <strong>FLAT100</strong><br />
        SASU au capital de 1000 €<br />
        SIRET : 94315273600014<br />
        RCS PARIS : 943152736<br />
        N° TVA Intracom. : FR36943152736
      </div>
      <div>
        <strong>Mode de paiement</strong><br />
        IBAN : FR76 1695 8000 0150 9177 0424 049<br />
        BIC : QNTO FR P1 XXX
      </div>
    </div>

    <p class="pagefoot">Facture ${invoiceRef} • 1/1</p>
  </div>`;
      })
      .join("");

    const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Factures dépenses clients — ${escapeHtml(periodLabel)}</title>
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    color: #1d1d1f;
    margin: 0;
  }
  .page { padding: 48px 56px; page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; }
  .brand-name { font-size: 15px; font-weight: 700; letter-spacing: 0.01em; }
  .accent { color: #c0564a; }
  .company { margin-top: 6px; font-size: 12px; color: #6e6e73; line-height: 1.5; }
  .recipient { text-align: right; }
  .recipient-name { font-size: 15px; font-weight: 700; }
  h1 { font-size: 28px; font-weight: 700; margin: 36px 0 10px; }
  .meta-row {
    display: flex; justify-content: space-between; font-size: 13px; color: #6e6e73; margin-bottom: 22px;
  }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; border-radius: 10px; overflow: hidden; }
  thead th {
    text-align: left; font-size: 11px; font-weight: 700; color: #1d1d1f;
    background: #fbe2de; padding: 10px 14px;
  }
  thead th.num, td.num { text-align: right; }
  tbody tr:nth-child(odd) { background: #f7f8fa; }
  tbody td { padding: 12px 14px; font-size: 13px; vertical-align: top; }
  .subline { margin-top: 3px; font-size: 11px; color: #86868b; }
  .subline.right { text-align: right; }
  .muted { color: #86868b; font-size: 12px; }
  .bottom { display: flex; justify-content: space-between; align-items: flex-start; margin-top: 28px; gap: 24px; }
  .due-pill {
    display: inline-block; background: #fbe2de; color: #8a3a2e; font-weight: 700; font-size: 12px;
    border-radius: 999px; padding: 6px 14px;
  }
  .due p { margin: 10px 0 0; font-size: 13px; color: #1d1d1f; }
  .totals { width: 260px; }
  .line {
    display: flex; justify-content: space-between; gap: 40px;
    padding: 10px 0; font-size: 18px; font-weight: 700; border-top: 2px solid #1d1d1f;
  }
  .line.small {
    font-size: 13px; font-weight: 500; color: #6e6e73; border-top: none; padding: 4px 0;
  }
  .terms { margin-top: 48px; font-size: 11px; color: #86868b; line-height: 1.5; }
  .terms strong { display: block; color: #1d1d1f; font-size: 12px; margin-bottom: 4px; }
  .terms p { margin: 2px 0; }
  .doc-footer {
    display: flex; justify-content: space-between; gap: 24px; margin-top: 40px; padding-top: 16px;
    border-top: 1px solid #e5e5ea; font-size: 11px; color: #6e6e73; line-height: 1.6;
  }
  .doc-footer strong { color: #1d1d1f; }
  .pagefoot { margin-top: 16px; text-align: right; font-size: 10px; color: #86868b; }
  @media print {
    .page { padding: 0 32px; }
    @page { margin: 24px; }
  }
</style>
</head>
<body>
  ${pagesHtml}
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
      <p className="text-[13px] text-[#6e6e73]">
        Dépenses facturées aux propriétaires sur le mois choisi, remboursements du propriétaire déduits — une
        facture par propriétaire, tous ses biens regroupés.
      </p>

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
                <label className="field-label" htmlFor="owner-expenses-year">
                  Année
                </label>
                <select
                  id="owner-expenses-year"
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

        <div className="flex items-center gap-1.5">
          <label className="field-label" htmlFor="owner-expenses-vat">
            Taux de TVA
          </label>
          <input
            id="owner-expenses-vat"
            type="number"
            min={0}
            max={100}
            step={0.1}
            value={vatRatePercent}
            onChange={(e) => setVatRatePercent(Number.parseFloat(e.target.value) || 0)}
            className="w-16 rounded-[10px] border border-black/10 bg-white px-2 py-2 text-[13px] text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.04)] focus:border-[#0071e3] focus:outline-none focus:ring-[3px] focus:ring-[#0071e3]/15"
          />
          <span className="text-[13px] text-[#6e6e73]">% (montants VRPlatform TTC)</span>
        </div>

        <button type="button" onClick={load} disabled={loading} className="btn-secondary btn-sm">
          {loading ? "Chargement…" : rows ? "Actualiser" : "Charger"}
        </button>

        {filteredRows && filteredRows.length > 0 && (
          <>
            <button type="button" onClick={exportCsv} className="btn-secondary btn-sm">
              Exporter (CSV)
            </button>
            <button type="button" onClick={exportInvoicesPdf} disabled={pdfLoading} className="btn-secondary btn-sm">
              {pdfLoading ? "Génération…" : "Exporter factures (PDF)"}
            </button>
          </>
        )}
      </div>

      <div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowProperties((v) => !v)}
            className="flex items-center gap-2 rounded-[10px] border-2 border-[#0071e3] bg-white px-3 py-2 text-[13px] font-medium text-[#0071e3] transition hover:bg-[#0071e3]/5"
          >
            🏠 Choisir les biens ({selectedReferences.length}/{properties.length})
            <span aria-hidden className={`transition-transform ${showProperties ? "rotate-180" : ""}`}>
              ▾
            </span>
          </button>
        </div>
        {showProperties && (
          <>
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelectedReferences(properties.map((p) => p.reference))}
                className="text-[12px] font-medium text-[#0071e3] hover:underline"
              >
                Tout sélectionner
              </button>
              <button
                type="button"
                onClick={() => setSelectedReferences([])}
                className="text-[12px] font-medium text-[#0071e3] hover:underline"
              >
                Tout désélectionner
              </button>
            </div>
            <div className="mt-1 grid max-h-56 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto rounded-[10px] border border-black/10 bg-white p-3 sm:grid-cols-3 md:grid-cols-4">
              {properties.map((p) => (
                <label key={p.id} className="flex items-center gap-1.5 text-[13px] text-[#1d1d1f]">
                  <input
                    type="checkbox"
                    checked={selectedReferences.includes(p.reference)}
                    onChange={() => toggleReference(p.reference)}
                    className="h-3.5 w-3.5 rounded border-black/20 text-[#0071e3] focus:ring-[#0071e3]/40"
                  />
                  {p.reference}
                </label>
              ))}
            </div>
          </>
        )}
      </div>

      {error && <p className="text-[13px] text-red-600">{error}</p>}

      {filteredRows && filteredRows.length === 0 && !loading && !error && (
        <p className="text-[13px] text-[#6e6e73]">Aucune dépense facturée à un propriétaire sur cette période (pour les biens choisis).</p>
      )}

      {filteredRows && filteredRows.length > 0 && !loading && !error && (
        <div className="overflow-hidden rounded-[14px] border border-black/[0.06]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-black/[0.08] bg-black/[0.015]">
                  <th className="py-1.5 pl-3 pr-2 text-left text-[11px] font-medium text-[#86868b]">Propriétaire</th>
                  <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Bien</th>
                  <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Date</th>
                  <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Compte</th>
                  <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Description</th>
                  <th className="py-1.5 pl-2 pr-3 text-right text-[11px] font-medium text-[#86868b]">Montant TTC</th>
                </tr>
              </thead>
              <tbody>
                {ownerGroups.map((group) => {
                  const expanded = expandedOwners.has(group.ownerKey);
                  const { htCents: groupChargesHtCents, vatCents: groupChargesVatCents } = splitTtc(
                    group.chargesCents,
                    vatRatePercent
                  );
                  return (
                    <Fragment key={group.ownerKey}>
                      <tr
                        className="cursor-pointer border-b border-black/[0.04] bg-[#f5f5f7] transition hover:bg-[#ebebed]"
                        onClick={() => toggleOwner(group.ownerKey)}
                      >
                        <td className="py-1.5 pl-3 pr-2 font-semibold text-[#1d1d1f]">
                          <span aria-hidden className={`mr-1.5 inline-block transition-transform ${expanded ? "rotate-90" : ""}`}>
                            ▸
                          </span>
                          {group.ownerName}
                        </td>
                        <td className="py-1.5 px-2 text-[#6e6e73]">{group.references.join(", ") || "—"}</td>
                        <td className="py-1.5 px-2"></td>
                        <td className="py-1.5 px-2"></td>
                        <td className="py-1.5 px-2 text-[#6e6e73]">
                          {group.rows.length} écriture{group.rows.length !== 1 ? "s" : ""}
                        </td>
                        <td className="py-1.5 pl-2 pr-3 text-right tabular-nums font-semibold text-[#1d1d1f]">
                          <Money cents={group.totalCents} bold />
                        </td>
                      </tr>
                      {expanded &&
                        group.rows.map((row, rowIndex) => (
                          <tr
                            key={`${group.ownerKey}-${row.date}-${rowIndex}`}
                            className={`border-b border-black/[0.04] last:border-b-0 ${
                              rowIndex % 2 === 0 ? "bg-white" : "bg-[#f0f6fd]"
                            }`}
                          >
                            <td className="py-1.5 pl-3 pr-2"></td>
                            <td className="py-1.5 px-2 font-medium text-[#1d1d1f]">{row.reference || "—"}</td>
                            <td className="py-1.5 px-2 text-[#1d1d1f]">{formatDate(row.date)}</td>
                            <td className="py-1.5 px-2 text-[#1d1d1f]">{row.accountName}</td>
                            <td className="py-1.5 px-2 text-[#1d1d1f]">
                              {row.description || <span className="text-[#6e6e73]">—</span>}
                              {row.txnCode && <span className="ml-1 text-[11px] text-[#86868b]">({row.txnCode})</span>}
                            </td>
                            <td className="py-1.5 pl-2 pr-3 text-right tabular-nums text-[#1d1d1f]">
                              <Money cents={row.cents} />
                            </td>
                          </tr>
                        ))}
                      {expanded && group.refundsCents !== 0 && (
                        <>
                          <tr className="border-b border-black/[0.04] bg-black/[0.015] text-[#6e6e73]">
                            <td className="py-1 pl-3 pr-2" colSpan={4}></td>
                            <td className="py-1 px-2 text-right">Total HT</td>
                            <td className="py-1 pl-2 pr-3 text-right tabular-nums">
                              <Money cents={groupChargesHtCents} />
                            </td>
                          </tr>
                          <tr className="border-b border-black/[0.08] bg-black/[0.015] text-[#6e6e73]">
                            <td className="py-1 pl-3 pr-2" colSpan={4}></td>
                            <td className="py-1 px-2 text-right">TVA ({vatRatePercent}%)</td>
                            <td className="py-1 pl-2 pr-3 text-right tabular-nums">
                              <Money cents={groupChargesVatCents} />
                            </td>
                          </tr>
                          <tr className="border-b border-black/[0.08] font-semibold text-[#1d1d1f]">
                            <td className="py-1.5 pl-3 pr-2" colSpan={4}>
                              TOTAL DÛ
                            </td>
                            <td className="py-1.5 pl-2 pr-3 text-right tabular-nums">
                              <Money cents={group.chargesCents} bold />
                            </td>
                          </tr>
                          <tr className="border-b border-black/[0.08] bg-black/[0.015] text-[#6e6e73]">
                            <td className="py-1 pl-3 pr-2" colSpan={4}></td>
                            <td className="py-1 px-2 text-right">Paiement client</td>
                            <td className="py-1 pl-2 pr-3 text-right tabular-nums">
                              <Money cents={group.refundsCents} />
                            </td>
                          </tr>
                          <tr className="border-b border-black/[0.04] font-semibold text-[#1d1d1f]">
                            <td className="py-1 pl-3 pr-2" colSpan={4}></td>
                            <td className="py-1 px-2 text-right">Reste à payer</td>
                            <td className="py-1 pl-2 pr-3 text-right tabular-nums">
                              <Money cents={group.totalCents} bold />
                            </td>
                          </tr>
                        </>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-black/[0.08] bg-black/[0.015] text-[#6e6e73]">
                  <td className="py-1 pl-3 pr-2" colSpan={4}></td>
                  <td className="py-1 px-2 text-right">Total HT</td>
                  <td className="py-1 pl-2 pr-3 text-right tabular-nums">
                    <Money cents={totalChargesHtCents} />
                  </td>
                </tr>
                <tr className="border-b border-black/[0.08] bg-black/[0.015] text-[#6e6e73]">
                  <td className="py-1 pl-3 pr-2" colSpan={4}></td>
                  <td className="py-1 px-2 text-right">TVA ({vatRatePercent}%)</td>
                  <td className="py-1 pl-2 pr-3 text-right tabular-nums">
                    <Money cents={totalChargesVatCents} />
                  </td>
                </tr>
                <tr className="border-b border-black/[0.08] bg-black/[0.015] text-[#1d1d1f]">
                  <td className="py-1.5 pl-3 pr-2 font-semibold" colSpan={4}>
                    TOTAL DÛ ({filteredRows.length} écriture{filteredRows.length !== 1 ? "s" : ""} sur{" "}
                    {ownerGroups.length} propriétaire{ownerGroups.length !== 1 ? "s" : ""})
                  </td>
                  <td className="py-1.5 pl-2 pr-3 text-right tabular-nums">
                    <Money cents={totalChargesCents} bold />
                  </td>
                </tr>
                {totalRefundsCents !== 0 && (
                  <>
                    <tr className="border-b border-black/[0.08] bg-black/[0.015] text-[#6e6e73]">
                      <td className="py-1 pl-3 pr-2" colSpan={4}></td>
                      <td className="py-1 px-2 text-right">Paiement client</td>
                      <td className="py-1 pl-2 pr-3 text-right tabular-nums">
                        <Money cents={totalRefundsCents} />
                      </td>
                    </tr>
                    <tr className="bg-black/[0.015] text-[#1d1d1f]">
                      <td className="py-1.5 pl-3 pr-2 font-semibold" colSpan={4}>
                        Reste à payer
                      </td>
                      <td className="py-1.5 pl-2 pr-3 text-right tabular-nums">
                        <Money cents={totalCents} bold />
                      </td>
                    </tr>
                  </>
                )}
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {!rows && !loading && !error && (
        <p className="text-[13px] text-[#6e6e73]">Choisis une année et un ou plusieurs mois, puis charge les données.</p>
      )}
    </div>
  );
}
