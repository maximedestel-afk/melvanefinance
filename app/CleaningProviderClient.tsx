"use client";

import { useState } from "react";
import { formatEuros, MONTH_LABELS_SHORT } from "@/lib/format";

interface CleaningProviderRow {
  reference: string;
  checkoutDates: string[];
  checkoutCount: number;
  cleaningFeeCustomField: number | null;
  productCustom: number | null;
}

function formatShortDate(isoDate: string): string {
  const [, monthStr, dayStr] = isoDate.split("-");
  return `${dayStr} ${MONTH_LABELS_SHORT[Number(monthStr) - 1]}`;
}

export function CleaningProviderClient() {
  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: 3 }, (_, i) => currentYear - 1 + i);
  const [year, setYear] = useState(currentYear);
  const [selectedMonths, setSelectedMonths] = useState<number[]>([new Date().getMonth() + 1]);
  const [rows, setRows] = useState<CleaningProviderRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleMonth(month: number) {
    setSelectedMonths((prev) => (prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month].sort((a, b) => a - b)));
  }

  async function load() {
    if (selectedMonths.length === 0) {
      setRows([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ year: String(year), months: selectedMonths.join(",") });
      const res = await fetch(`/api/cleaning-provider?${params.toString()}`);
      const data = await res.json();
      if (data.error) {
        setError(data.error);
        setRows(null);
      } else {
        setRows(data.rows);
      }
    } catch {
      setError("Impossible de charger les ménages.");
    } finally {
      setLoading(false);
    }
  }

  const sortedRows = rows ? [...rows].sort((a, b) => a.reference.localeCompare(b.reference, "fr")) : null;
  const totalCheckouts = sortedRows ? sortedRows.reduce((sum, r) => sum + r.checkoutCount, 0) : 0;
  const totalProduct = sortedRows ? sortedRows.reduce((sum, r) => sum + (r.productCustom ?? 0), 0) : 0;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-[26px] font-semibold tracking-tight text-[#1d1d1f]">Ménages Sweep It</h1>
        <p className="text-[14px] text-[#6e6e73]">Melvane by Design</p>
      </header>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="field-label" htmlFor="sweepit-year">
            Année
          </label>
          <select
            id="sweepit-year"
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
        <div>
          <span className="field-label">Mois</span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {MONTH_LABELS_SHORT.map((label, i) => {
              const month = i + 1;
              const active = selectedMonths.includes(month);
              return (
                <button
                  key={month}
                  type="button"
                  onClick={() => toggleMonth(month)}
                  className={`rounded-[8px] px-2.5 py-1.5 text-[13px] font-medium transition ${
                    active ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
                  } border border-black/10`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <span className="field-label invisible">Charger</span>
          <button type="button" onClick={load} disabled={loading} className="btn-secondary btn-sm mt-1 h-9">
            {loading ? "Chargement…" : rows ? "Actualiser" : "Charger"}
          </button>
        </div>
      </div>

      {loading && <p className="text-[13px] text-[#6e6e73]">Chargement…</p>}
      {error && <p className="text-[13px] text-red-600">{error}</p>}

      {sortedRows && !loading && !error && (
        <div className="overflow-hidden rounded-[14px] border border-black/[0.06]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse whitespace-nowrap text-[13px]">
              <thead>
                <tr className="border-b border-black/[0.08] bg-black/[0.015]">
                  <th className="py-2 pl-3 pr-2 text-left text-[11px] font-medium text-[#86868b]">Bien</th>
                  <th className="py-2 px-2 text-right text-[11px] font-medium text-[#86868b]">Ménages</th>
                  <th className="py-2 px-2 text-left text-[11px] font-medium text-[#86868b]">Dates</th>
                  <th className="py-2 px-2 text-right text-[11px] font-medium text-[#86868b]">Prix ménage</th>
                  <th className="py-2 pl-2 pr-3 text-right text-[11px] font-medium text-[#86868b]">Produit</th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 px-3 text-center text-[#6e6e73]">
                      Aucun ménage sur cette période.
                    </td>
                  </tr>
                ) : (
                  sortedRows.map((row) => (
                    <tr key={row.reference} className="border-b border-black/[0.04] last:border-b-0">
                      <td className="py-2 pl-3 pr-2 font-medium text-[#1d1d1f]">{row.reference}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-[#1d1d1f]">{row.checkoutCount}</td>
                      <td className="py-2 px-2 text-[#6e6e73]">{row.checkoutDates.map(formatShortDate).join(", ")}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-[#1d1d1f]">
                        {row.cleaningFeeCustomField != null ? formatEuros(row.cleaningFeeCustomField) : "—"}
                      </td>
                      <td className="py-2 pl-2 pr-3 text-right tabular-nums font-semibold text-[#1d1d1f]">
                        {row.productCustom != null ? formatEuros(row.productCustom) : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {sortedRows.length > 0 && (
                <tfoot>
                  <tr className="border-t border-black/[0.08] bg-black/[0.015] font-semibold text-[#1d1d1f]">
                    <td className="py-2 pl-3 pr-2">Total</td>
                    <td className="py-2 px-2 text-right tabular-nums">{totalCheckouts}</td>
                    <td className="py-2 px-2"></td>
                    <td className="py-2 px-2"></td>
                    <td className="py-2 pl-2 pr-3 text-right tabular-nums">{formatEuros(totalProduct)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
