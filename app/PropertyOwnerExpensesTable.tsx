"use client";

import { Fragment, useMemo, useState } from "react";
import { formatEuros, MONTH_LABELS_SHORT, todayIso } from "@/lib/format";
import type { OwnerBilledExpenseEntry } from "@/lib/vrplatform";
import type { RentType } from "@/lib/types";

interface PropertyOption {
  id: string;
  reference: string;
  name: string | null;
  rentType: RentType | null;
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

interface PropertyExpenseSummary {
  reference: string;
  ownerName: string;
  rows: OwnerBilledExpenseEntry[];
  /** Somme des lignes positives (charges) et des lignes négatives
   * (remboursements) séparément — totalCents = chargesCents + refundsCents
   * (reste à payer net). */
  chargesCents: number;
  refundsCents: number;
  totalCents: number;
}

/** Facture déjà générée et enregistrée (table owner_invoices) pour un bien
 * sur la période en cours — une par (bien, année, mois), mise à jour si
 * régénérée, paid/paidAt conservés d'une génération à l'autre. */
interface OwnerInvoiceRecord {
  id: string;
  property_reference: string;
  invoice_ref: string;
  issue_date: string;
  total_cents: number;
  paid: boolean;
  paid_at: string | null;
  file_path: string | null;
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
  const [vatRatePercent, setVatRatePercent] = useState(20);
  const [generatingReference, setGeneratingReference] = useState<string | null>(null);
  const [expandedReferences, setExpandedReferences] = useState<Set<string>>(new Set());
  const [excludedRowKeys, setExcludedRowKeys] = useState<Set<string>>(new Set());
  // Un lien Stripe PAR facture (par bien), pas un seul partagé — chaque
  // facture a son propre montant/lien de paiement, collé à la main avant
  // de générer ce PDF précis. Vide pour un bien, sa facture retombe sur
  // l'IBAN/BIC.
  const [stripeLinksByReference, setStripeLinksByReference] = useState<Record<string, string>>({});
  const [invoicesByReference, setInvoicesByReference] = useState<Record<string, OwnerInvoiceRecord>>({});

  const propertyByReference = useMemo(() => {
    const map = new Map<string, PropertyOption>();
    for (const p of properties) map.set(p.reference, p);
    return map;
  }, [properties]);

  // Ces factures ne concernent que les biens en loyer fixe — pour les
  // autres modèles (variable/conciergerie, fixe + variable), les dépenses
  // sont déjà prises en compte dans le calcul du revenu reversé au
  // propriétaire, pas facturées à part.
  const fixedReferences = useMemo(
    () => new Set(properties.filter((p) => p.rentType === "fixe").map((p) => p.reference)),
    [properties]
  );

  const filteredRows = useMemo(() => {
    if (!rows) return null;
    return rows.filter((r) => r.reference != null && fixedReferences.has(r.reference));
  }, [rows, fixedReferences]);

  function toggleMonth(month: number) {
    setSelectedMonths((prev) =>
      prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month].sort((a, b) => a - b)
    );
  }

  function rowKey(reference: string, index: number): string {
    return `${reference}#${index}`;
  }

  function toggleExpanded(reference: string) {
    setExpandedReferences((prev) => {
      const next = new Set(prev);
      if (next.has(reference)) next.delete(reference);
      else next.add(reference);
      return next;
    });
  }

  function toggleRowIncluded(key: string) {
    setExcludedRowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function monthsKey(): string {
    return selectedMonths.join(",");
  }

  async function loadInvoices() {
    try {
      const params = new URLSearchParams({ year: String(year), months: monthsKey() });
      const res = await fetch(`/api/finance/owner-invoices?${params.toString()}`);
      const data = await res.json();
      if (!data.error) {
        const byReference: Record<string, OwnerInvoiceRecord> = {};
        for (const invoice of data.invoices as OwnerInvoiceRecord[]) byReference[invoice.property_reference] = invoice;
        setInvoicesByReference(byReference);
      }
    } catch {
      // Dégradation silencieuse — le statut facturé/payé reste juste masqué.
    }
  }

  async function load() {
    if (selectedMonths.length === 0) {
      setError("Sélectionne au moins un mois.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ year: String(year), months: monthsKey() });
      const res = await fetch(`/api/finance/owner-billed-expenses?${params.toString()}`);
      const data = await res.json();
      if (data.error) {
        setError(data.error);
        setRows(null);
      } else {
        setRows(data.rows);
        void loadInvoices();
      }
    } catch {
      setError("Impossible de charger les dépenses.");
    } finally {
      setLoading(false);
    }
  }

  async function toggleInvoicePaid(invoice: OwnerInvoiceRecord) {
    const nextPaid = !invoice.paid;
    try {
      const res = await fetch("/api/finance/owner-invoices", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: invoice.id, paid: nextPaid }),
      });
      const data = await res.json();
      if (!data.error) {
        setInvoicesByReference((prev) => ({ ...prev, [invoice.property_reference]: data.invoice }));
      }
    } catch {
      // Dégradation silencieuse.
    }
  }

  async function viewInvoice(filePath: string) {
    try {
      const res = await fetch(`/api/finance/owner-invoices/file?path=${encodeURIComponent(filePath)}`);
      const data = await res.json();
      if (!data.error && data.url) window.open(data.url, "_blank");
    } catch {
      // Dégradation silencieuse.
    }
  }

  const propertySummaries = useMemo<PropertyExpenseSummary[]>(() => {
    if (!filteredRows) return [];
    const byReference = new Map<string, PropertyExpenseSummary>();
    for (const row of filteredRows) {
      const reference = row.reference as string;
      let summary = byReference.get(reference);
      if (!summary) {
        summary = {
          reference,
          ownerName: ownerLabel(propertyByReference.get(reference)),
          rows: [],
          chargesCents: 0,
          refundsCents: 0,
          totalCents: 0,
        };
        byReference.set(reference, summary);
      }
      summary.rows.push(row);
      if (row.cents < 0) summary.refundsCents += row.cents;
      else summary.chargesCents += row.cents;
      summary.totalCents += row.cents;
    }
    return Array.from(byReference.values())
      .map((s) => ({ ...s, rows: [...s.rows].sort((a, b) => a.date.localeCompare(b.date)) }))
      .sort((a, b) => a.reference.localeCompare(b.reference, "fr"));
  }, [filteredRows, propertyByReference]);

  const totalCents = propertySummaries.reduce((sum, s) => sum + s.totalCents, 0);

  const periodLabel =
    selectedMonths.length === 12
      ? `Année complète ${year}`
      : `${selectedMonths.map((m) => MONTH_LABELS_SHORT[m - 1]).join(", ")} ${year}`;

  const periodSummary = selectedMonths.length === 0 ? "Aucun mois" : periodLabel;

  function exportCsv() {
    if (propertySummaries.length === 0) return;
    const header = [
      "Bien",
      "Propriétaire",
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
    for (const summary of propertySummaries) {
      for (const row of summary.rows) {
        const { htCents, vatCents } = splitTtc(row.cents, vatRatePercent);
        lines.push(
          [
            escapeCsvField(summary.reference),
            escapeCsvField(summary.ownerName),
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

  /** Facture pour un seul bien (clic sur sa ligne dans le tableau), au
   * modèle fourni par l'utilisateur (facture FLAT100 réelle, voir
   * Facture-INV202611-10) : en-tête FLAT100 / destinataire, tableau
   * Libellé/Quantité/Prix unitaire HT/TVA/Total HT avec bandeau saumon,
   * bloc échéance + totaux, mentions légales et IBAN en pied de page —
   * ouverte dans un nouvel onglet avec le dialogue d'impression déjà
   * lancé. Récupère d'abord l'adresse Guesty du bien facturé. */
  async function generateInvoice(summary: PropertyExpenseSummary) {
    const includedRows = summary.rows.filter((row, index) => !excludedRowKeys.has(rowKey(summary.reference, index)));
    if (includedRows.length === 0) {
      setError("Sélectionne au moins une ligne à inclure dans la facture.");
      return;
    }
    setError(null);
    setGeneratingReference(summary.reference);
    const stripeLink = (stripeLinksByReference[summary.reference] ?? "").trim();
    let address: string | null = null;
    try {
      const res = await fetch(`/api/finance/property-addresses?references=${summary.reference}`);
      const data = await res.json();
      if (!data.error) address = data.addresses[summary.reference] ?? null;
    } catch {
      // Dégradation silencieuse — la facture se génère quand même, sans adresse.
    }

    const issueDateIso = todayIso();
    const issueDate = formatDate(issueDateIso);
    const refSuffix = `${year}${selectedMonths.map((m) => String(m).padStart(2, "0")).join("")}`;
    const invoiceRef = `FACT${refSuffix}-${summary.reference}`;

    // Recalculés sur les seules lignes incluses (cases cochées) — pas sur
    // le total du bien, qui porte sur toutes les écritures de la période.
    const chargesCents = includedRows.filter((r) => r.cents > 0).reduce((sum, r) => sum + r.cents, 0);
    const refundsCents = includedRows.filter((r) => r.cents < 0).reduce((sum, r) => sum + r.cents, 0);
    const totalCents = chargesCents + refundsCents;

    // Les remboursements (ex: casse remboursée) n'apparaissent pas comme
    // ligne de dépense — ils sont déduits plus bas sous "Paiement reçu".
    const rowsHtml = includedRows
      .filter((row) => row.cents > 0)
      .map((row) => {
        const { htCents } = splitTtc(row.cents, vatRatePercent);
        const label = `${escapeHtml(row.description || row.accountName)}${
          row.txnCode ? ` <span class="muted">(${escapeHtml(row.txnCode)})</span>` : ""
        }`;
        return `
            <tr>
              <td>${label}<div class="subline">${formatDate(row.date)}</div></td>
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

    // HT/TVA calculés sur les charges brutes (avant remboursement) — le
    // remboursement vient en déduction APRÈS le total dû, pour que la TVA
    // affichée porte bien sur ce qui est facturé.
    const { htCents: chargesHtCents, vatCents: chargesVatCents } = splitTtc(chargesCents, vatRatePercent);
    const hasRefund = refundsCents !== 0;

    const html = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Facture ${escapeHtml(invoiceRef)}</title>
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    color: #1d1d1f;
    margin: 0;
  }
  .page { padding: 48px 56px; }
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
  .doc-footer a { color: inherit; }
  .pagefoot { margin-top: 16px; text-align: right; font-size: 10px; color: #86868b; }
  @media print {
    .page { padding: 0 32px; }
    @page { margin: 24px; }
  }
</style>
</head>
<body>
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
        <div class="recipient-name">${escapeHtml(summary.ownerName)}</div>
        <div class="company">${escapeHtml(summary.reference)} — ${escapeHtml(address || "adresse non trouvée")}</div>
      </div>
    </div>

    <h1>Facture ${escapeHtml(invoiceRef)}</h1>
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
        <div class="line small"><span>Total HT</span><span>${escapeHtml(formatEuros(chargesHtCents / 100))}</span></div>
        <div class="line small"><span>TVA (${vatRatePercent}%)</span><span>${escapeHtml(formatEuros(chargesVatCents / 100))}</span></div>
        <div class="line"><span>Total TTC</span><span>${escapeHtml(formatEuros(chargesCents / 100))}</span></div>
        ${
          hasRefund
            ? `<div class="line small"><span>Paiement reçu</span><span>${escapeHtml(formatEuros(refundsCents / 100))}</span></div>
        <div class="line"><span>Reste à payer</span><span>${escapeHtml(formatEuros(totalCents / 100))}</span></div>`
            : ""
        }
      </div>
    </div>

    <div class="terms">
      <strong>Termes et conditions</strong>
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
        ${
          stripeLink.trim()
            ? `Payer en ligne : <a href="${escapeHtml(stripeLink.trim())}">${escapeHtml(stripeLink.trim())}</a>`
            : `IBAN : FR76 1695 8000 0150 9177 0424 049<br />
        BIC : QNTO FR P1 XXX`
        }
      </div>
    </div>

    <p class="pagefoot">Facture ${escapeHtml(invoiceRef)} • 1/1</p>
  </div>
</body>
</html>`;

    // Enregistre la facture générée (registre, pas le PDF lui-même) —
    // upsert sur (bien, année, mois), paid/paidAt conservés si déjà réglée.
    try {
      const res = await fetch("/api/finance/owner-invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          propertyReference: summary.reference,
          year,
          months: monthsKey(),
          invoiceRef,
          issueDate: issueDateIso,
          chargesCents,
          refundsCents,
          totalCents,
          vatRatePercent,
          stripeLink: stripeLink || null,
          htmlContent: html,
        }),
      });
      const data = await res.json();
      if (!data.error) setInvoicesByReference((prev) => ({ ...prev, [summary.reference]: data.invoice }));
    } catch {
      // Dégradation silencieuse — la facture s'ouvre quand même, juste pas enregistrée.
    }

    const printWindow = window.open("", "_blank");
    setGeneratingReference(null);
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
        Dépenses facturées aux propriétaires en loyer fixe sur le mois choisi, remboursements du propriétaire déduits
        — clique sur un bien pour générer sa facture.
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

        {propertySummaries.length > 0 && (
          <button type="button" onClick={exportCsv} className="btn-secondary btn-sm">
            Exporter (CSV)
          </button>
        )}
      </div>

      {error && <p className="text-[13px] text-red-600">{error}</p>}

      {rows && propertySummaries.length === 0 && !loading && !error && (
        <p className="text-[13px] text-[#6e6e73]">Aucune dépense facturée sur un bien en loyer fixe sur cette période.</p>
      )}

      {propertySummaries.length > 0 && !loading && !error && (
        <div className="overflow-hidden rounded-[14px] border border-black/[0.06]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-black/[0.08] bg-black/[0.015]">
                  <th className="py-1.5 pl-3 pr-2 text-left text-[11px] font-medium text-[#86868b]">Bien</th>
                  <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Propriétaire</th>
                  <th className="py-1.5 px-2 text-left text-[11px] font-medium text-[#86868b]">Écritures</th>
                  <th className="py-1.5 px-2 text-right text-[11px] font-medium text-[#86868b]">Montant TTC</th>
                  <th className="py-1.5 pl-2 pr-3 text-left text-[11px] font-medium text-[#86868b]">Statut</th>
                </tr>
              </thead>
              <tbody>
                {propertySummaries.map((summary) => {
                  const generating = generatingReference === summary.reference;
                  const expanded = expandedReferences.has(summary.reference);
                  const includedCount = summary.rows.filter(
                    (_, index) => !excludedRowKeys.has(rowKey(summary.reference, index))
                  ).length;
                  return (
                    <Fragment key={summary.reference}>
                      <tr
                        onClick={() => toggleExpanded(summary.reference)}
                        className="cursor-pointer border-b border-black/[0.04] last:border-b-0 transition hover:bg-[#f0f6fd]"
                        title="Cliquer pour voir le détail et générer la facture"
                      >
                        <td className="py-1.5 pl-3 pr-2 font-medium text-[#1d1d1f]">
                          <span aria-hidden className={`mr-1.5 inline-block transition-transform ${expanded ? "rotate-90" : ""}`}>
                            ▸
                          </span>
                          {summary.reference}
                        </td>
                        <td className="py-1.5 px-2 text-[#1d1d1f]">{summary.ownerName}</td>
                        <td className="py-1.5 px-2 text-[#6e6e73]">
                          {summary.rows.length} écriture{summary.rows.length !== 1 ? "s" : ""}
                          {includedCount !== summary.rows.length && ` (${includedCount} incluse${includedCount !== 1 ? "s" : ""})`}
                        </td>
                        <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-[#1d1d1f]">
                          <Money cents={summary.totalCents} bold />
                        </td>
                        <td className="py-1.5 pl-2 pr-3" onClick={(e) => e.stopPropagation()}>
                          {(() => {
                            const invoice = invoicesByReference[summary.reference];
                            if (!invoice) return <span className="text-[11px] text-[#86868b]">Pas facturé</span>;
                            return (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => toggleInvoicePaid(invoice)}
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition ${
                                    invoice.paid
                                      ? "bg-green-100 text-green-700 hover:bg-green-200"
                                      : "bg-amber-100 text-amber-700 hover:bg-amber-200"
                                  }`}
                                  title={invoice.paid ? "Marquer non payée" : "Marquer payée"}
                                >
                                  {invoice.paid ? "Payée" : "Facturée"}
                                </button>
                                {invoice.file_path && (
                                  <button
                                    type="button"
                                    onClick={() => viewInvoice(invoice.file_path as string)}
                                    className="text-[11px] font-medium text-[#0071e3] hover:underline"
                                    title="Voir la facture enregistrée"
                                  >
                                    Voir
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                      {expanded && (
                        <>
                          {summary.rows.map((row, index) => {
                            const key = rowKey(summary.reference, index);
                            const included = !excludedRowKeys.has(key);
                            return (
                              <tr
                                key={key}
                                className={`border-b border-black/[0.04] last:border-b-0 ${
                                  index % 2 === 0 ? "bg-white" : "bg-[#f0f6fd]"
                                }`}
                              >
                                <td className="py-1.5 pl-3 pr-2" colSpan={3}>
                                  <label className="flex items-center gap-1.5 text-[#1d1d1f]">
                                    <input
                                      type="checkbox"
                                      checked={included}
                                      onChange={() => toggleRowIncluded(key)}
                                      className="h-3.5 w-3.5 rounded border-black/20 text-[#0071e3] focus:ring-[#0071e3]/40"
                                    />
                                    {row.accountName} — {formatDate(row.date)}
                                  </label>
                                </td>
                                <td className="py-1.5 px-2 text-[#1d1d1f]">
                                  {row.description || <span className="text-[#6e6e73]">—</span>}
                                  {row.txnCode && <span className="ml-1 text-[11px] text-[#86868b]">({row.txnCode})</span>}
                                </td>
                                <td className="py-1.5 pl-2 pr-3 text-right tabular-nums text-[#1d1d1f]">
                                  <Money cents={row.cents} />
                                </td>
                              </tr>
                            );
                          })}
                          <tr className="border-b border-black/[0.08] bg-black/[0.015]">
                            <td className="py-2 pl-3 pr-3" colSpan={5}>
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <label
                                  className="field-label"
                                  htmlFor={`stripe-link-${summary.reference}`}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  Lien de paiement Stripe
                                </label>
                                <input
                                  id={`stripe-link-${summary.reference}`}
                                  type="url"
                                  placeholder="https://buy.stripe.com/…"
                                  value={stripeLinksByReference[summary.reference] ?? ""}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) =>
                                    setStripeLinksByReference((prev) => ({ ...prev, [summary.reference]: e.target.value }))
                                  }
                                  className="w-64 rounded-[10px] border border-black/10 bg-white px-3 py-2 text-[13px] text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.04)] focus:border-[#0071e3] focus:outline-none focus:ring-[3px] focus:ring-[#0071e3]/15"
                                />
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!generating) generateInvoice(summary);
                                  }}
                                  disabled={generating || includedCount === 0}
                                  className="btn-secondary btn-sm"
                                >
                                  {generating ? "Génération…" : "Générer la facture (PDF)"}
                                </button>
                              </div>
                            </td>
                          </tr>
                        </>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-black/[0.08] bg-black/[0.015] font-semibold text-[#1d1d1f]">
                  <td className="py-1.5 pl-3 pr-2" colSpan={3}>
                    Total ({propertySummaries.length} bien{propertySummaries.length !== 1 ? "s" : ""})
                  </td>
                  <td className="py-1.5 px-2 text-right tabular-nums">
                    <Money cents={totalCents} bold />
                  </td>
                  <td className="py-1.5 pl-2 pr-3"></td>
                </tr>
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
