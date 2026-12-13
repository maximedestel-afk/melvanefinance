"use client";

import { useState } from "react";
import { PropertyOccupancyTable } from "./PropertyOccupancyTable";
import { PropertyFinanceTable } from "./PropertyFinanceTable";
import { PropertyCleaningTable } from "./PropertyCleaningTable";
import { PropertyCleaningTodoTable } from "./PropertyCleaningTodoTable";
import { PropertyBonusTable } from "./PropertyBonusTable";
import { PropertyCleaningCatchupTable } from "./PropertyCleaningCatchupTable";
import { PropertyOwnerComparisonTable } from "./PropertyOwnerComparisonTable";
import { PropertyReservationsTable } from "./PropertyReservationsTable";
import { PropertyAnalysisTable } from "./PropertyAnalysisTable";
import { PropertyTrendsTable } from "./PropertyTrendsTable";
import { PropertyBailTable } from "./PropertyBailTable";
import { PropertyPaymentsTable } from "./PropertyPaymentsTable";
import { CsvConverterTable } from "./CsvConverterTable";
import { BankStatementCsvTable } from "./BankStatementCsvTable";
import { CommSharingTable } from "./CommSharingTable";
import { SupplierInvoicesTable } from "./SupplierInvoicesTable";
import { PropertyBankDetailsTable } from "./PropertyBankDetailsTable";
import { PropertyManagerExpensesTable } from "./PropertyManagerExpensesTable";
import { PropertyOwnerExpensesTable } from "./PropertyOwnerExpensesTable";
import { SupplierExpensesTable } from "./SupplierExpensesTable";
import { PropertyRentListTable } from "./PropertyRentListTable";
import { DueToOwnerTable } from "./DueToOwnerTable";
import type { RentType } from "@/lib/types";

type Tab =
  | "occupancy"
  | "finance"
  | "cleaning"
  | "cleaning-todo"
  | "bonus"
  | "cleaning-catchup"
  | "owner-comparison"
  | "reservations"
  | "analysis"
  | "trends"
  | "bail"
  | "payments"
  | "csv-converter"
  | "bank-statements"
  | "comm-sharing"
  | "invoices"
  | "bank-details"
  | "manager-expenses"
  | "supplier"
  | "rent-list"
  | "due-to-owner"
  | "owner-expenses";

export function DashboardClient({
  properties,
}: {
  properties: {
    id: string;
    reference: string;
    name: string | null;
    tags: string[];
    extraVrplatformReferences: string[];
    rentType: RentType | null;
    rentAmount: number | null;
    rentAmountEuros: number | null;
    chargesAmountEuros: number | null;
    commissionPercent: number | null;
    ownerEmail: string | null;
    ownerLastName: string | null;
    ownerFirstName: string | null;
    cleaningProviderName: string | null;
    bonusFdPercent: number | null;
    bonusEciPercent: number | null;
  }[];
}) {
  const [tab, setTab] = useState<Tab>("occupancy");
  const [analysisRequest, setAnalysisRequest] = useState<
    | { propertyId: string; year: number; month: number; token: number }
    | { propertyId: string; startDate: string; endDate: string; token: number }
    | null
  >(null);

  function openAnalysis(propertyId: string, year: number, month: number) {
    setAnalysisRequest({ propertyId, year, month, token: Date.now() });
    setTab("analysis");
  }

  function openAnalysisRange(propertyId: string, startDate: string, endDate: string) {
    setAnalysisRequest({ propertyId, startDate, endDate, token: Date.now() });
    setTab("analysis");
  }

  return (
    <div className="space-y-8">
      <div className="sticky top-0 z-20 -mx-4 bg-[#f5f5f7]/95 px-4 py-3 backdrop-blur-sm">
      <div className="flex flex-wrap overflow-hidden rounded-[10px] border border-black/10 w-fit">
        <button
          type="button"
          onClick={() => setTab("occupancy")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "occupancy" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Remplissage
        </button>
        <button
          type="button"
          onClick={() => setTab("finance")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "finance" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Revenus
        </button>
        <button
          type="button"
          onClick={() => setTab("cleaning")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "cleaning" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Ménage
        </button>
        <button
          type="button"
          onClick={() => setTab("cleaning-todo")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "cleaning-todo" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Ménages à faire
        </button>
        <button
          type="button"
          onClick={() => setTab("bonus")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "bonus" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          BONUS NEW FLAT
        </button>
        <button
          type="button"
          onClick={() => setTab("cleaning-catchup")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "cleaning-catchup" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Rattrapage Ménage
        </button>
        <button
          type="button"
          onClick={() => setTab("owner-comparison")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "owner-comparison" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Owner
        </button>
        <button
          type="button"
          onClick={() => setTab("reservations")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "reservations" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Réservations
        </button>
        <button
          type="button"
          onClick={() => setTab("analysis")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "analysis" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Analyse
        </button>
        <button
          type="button"
          onClick={() => setTab("trends")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "trends" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Tendances
        </button>
        <button
          type="button"
          onClick={() => setTab("bail")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "bail" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Bail
        </button>
        <button
          type="button"
          onClick={() => setTab("payments")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "payments" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Paiements
        </button>
        <button
          type="button"
          onClick={() => setTab("csv-converter")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "csv-converter" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Convertisseur CSV
        </button>
        <button
          type="button"
          onClick={() => setTab("bank-statements")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "bank-statements" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Relevé Bancaire CSV
        </button>
        <button
          type="button"
          onClick={() => setTab("comm-sharing")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "comm-sharing" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          ECI
        </button>
        <button
          type="button"
          onClick={() => setTab("invoices")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "invoices" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Factures
        </button>
        <button
          type="button"
          onClick={() => setTab("bank-details")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "bank-details" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          RIB
        </button>
        <button
          type="button"
          onClick={() => setTab("manager-expenses")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "manager-expenses" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Dépenses
        </button>
        <button
          type="button"
          onClick={() => setTab("supplier")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "supplier" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Supplier
        </button>
        <button
          type="button"
          onClick={() => setTab("rent-list")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "rent-list" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Loyers
        </button>
        <button
          type="button"
          onClick={() => setTab("due-to-owner")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "due-to-owner" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Due to owner
        </button>
        <button
          type="button"
          onClick={() => setTab("owner-expenses")}
          className={`px-4 py-2 text-[14px] font-medium transition ${
            tab === "owner-expenses" ? "bg-[#0071e3] text-white" : "bg-white text-[#1d1d1f] hover:bg-black/[0.04]"
          }`}
        >
          Facturation clients
        </button>
      </div>
      </div>

      {/* Chaque onglet reste monté en permanence (juste masqué en CSS) au
          lieu d'être démonté/remonté au changement d'onglet, pour que ses
          données déjà chargées et ses filtres restent affichés quand on y
          revient, plutôt que de retomber sur une page vide à chaque fois. */}
      <section className={`card space-y-3 p-5 ${tab === "occupancy" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Remplissage</h2>
        <PropertyOccupancyTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "finance" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Revenus</h2>
        <PropertyFinanceTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "cleaning" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Ménage</h2>
        <PropertyCleaningTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "cleaning-todo" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Ménages à faire</h2>
        <PropertyCleaningTodoTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "bonus" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">BONUS NEW FLAT</h2>
        <PropertyBonusTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "cleaning-catchup" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Rattrapage Ménage</h2>
        <PropertyCleaningCatchupTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "owner-comparison" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Owner</h2>
        <PropertyOwnerComparisonTable properties={properties} onOpenAnalysis={openAnalysis} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "reservations" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Réservations</h2>
        <PropertyReservationsTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "analysis" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Analyse</h2>
        <PropertyAnalysisTable properties={properties} request={analysisRequest} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "trends" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Tendances</h2>
        <PropertyTrendsTable properties={properties} onOpenAnalysisRange={openAnalysisRange} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "bail" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Bail</h2>
        <PropertyBailTable />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "payments" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Paiements</h2>
        <PropertyPaymentsTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "csv-converter" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Convertisseur CSV</h2>
        <CsvConverterTable />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "bank-statements" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Relevé Bancaire CSV</h2>
        <BankStatementCsvTable />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "comm-sharing" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">ECI</h2>
        <CommSharingTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "invoices" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Factures</h2>
        <SupplierInvoicesTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "bank-details" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">RIB</h2>
        <PropertyBankDetailsTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "manager-expenses" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Dépenses</h2>
        <PropertyManagerExpensesTable />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "supplier" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Supplier</h2>
        <SupplierExpensesTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "rent-list" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Loyers</h2>
        <PropertyRentListTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "due-to-owner" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Due to owner</h2>
        <DueToOwnerTable properties={properties} />
      </section>

      <section className={`card space-y-3 p-5 ${tab === "owner-expenses" ? "" : "hidden"}`}>
        <h2 className="text-[18px] font-semibold text-[#1d1d1f]">Facturation clients</h2>
        <PropertyOwnerExpensesTable properties={properties} />
      </section>
    </div>
  );
}
