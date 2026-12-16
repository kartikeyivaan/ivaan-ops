"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileCheck, Search } from "lucide-react";
import { EarlyInvoiceBadge } from "@/components/accounts/early-invoice-badge";
import {
  EarlyInvoiceCard,
  matchesEarlySearch,
  type EarlyInvoiceRow,
} from "@/components/accounts/early-invoice-queue-card";
import { InvoiceHandoverDetailDialog } from "@/components/accounts/invoice-handover-detail-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type QueueRow = {
  id: string;
  status: string;
  invoiceNumber: string | null;
  dispatch: {
    dcNo: string;
    status: string;
    dispatchDate: string;
    notes: string | null;
    proformaInvoice: { piNo: string };
  };
  customer: { customerName: string };
  correctionNote?: string | null;
  earlyInvoiceRequest?: { invoiceNumber: string | null } | null;
};

function matchesSearch(row: QueueRow, query: string) {
  const haystack = [
    row.customer.customerName,
    row.dispatch.dcNo,
    row.dispatch.proformaInvoice.piNo,
    row.invoiceNumber ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

export function InvoiceQueue({
  rows,
  earlyRows = [],
}: {
  rows: QueueRow[];
  earlyRows?: EarlyInvoiceRow[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [earlyDetailId, setEarlyDetailId] = useState<string | null>(null);

  const filteredEarlyRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? earlyRows.filter((row) => matchesEarlySearch(row, query)) : earlyRows;
  }, [earlyRows, search]);

  async function resolveCorrection(handoverId: string, action: "KEEP_OPEN" | "CANCEL") {
    const question =
      action === "KEEP_OPEN"
        ? "Keep the early invoice open for the quantity not yet sent?"
        : "Cancel the early invoice? This challan goes back to the queue for a new invoice.";
    if (!window.confirm(question)) return;
    setError("");
    const response = await fetch(`/api/accounts/invoice-queue/${handoverId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const data = await response.json();
    if (!response.ok) return setError(data.message ?? "Unable to update the early invoice.");
    router.refresh();
  }

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((row) => matchesSearch(row, query));
  }, [rows, search]);

  async function save() {
    if (!editing) return;
    const response = await fetch("/api/accounts/invoice-queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handoverId: editing, invoiceNumber, invoiceDate }),
    });
    const data = await response.json();
    if (!response.ok) return setError(data.message ?? "Unable to record invoice.");
    setEditing(null);
    setInvoiceNumber("");
    router.refresh();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Invoice Queue</h1>
          <p className="text-sm text-slate-500">Dispatches awaiting accounts invoice recording.</p>
        </div>
        <Button variant="outline" asChild className="h-12">
          <Link href="/accounts/invoice-queue/completed">
            <FileCheck className="h-4 w-4" />
            Completed Invoices
          </Link>
        </Button>
      </div>
      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search customer, DC, or PI number…"
          className="pl-9"
        />
      </div>
      <div className="grid gap-3">
        {filteredEarlyRows.map((row) => (
          <EarlyInvoiceCard key={row.id} row={row} mode="record" onViewDetail={setEarlyDetailId} />
        ))}
        {filteredRows.map((row) => {
          const canRecordInvoice =
            row.dispatch.status === "DISPATCHED" &&
            (row.status === "PENDING_INVOICE" || row.status === "CORRECTION_REQUIRED");
          return (
          <Card key={row.id}>
            <CardHeader className="pb-3">
              <CardTitle className="flex flex-wrap justify-between gap-2 text-base">
                <span className="min-w-0">
                  <span className="text-slate-500">{row.dispatch.dcNo} · </span>
                  <button
                    type="button"
                    className="cursor-pointer font-semibold text-slate-900 underline-offset-2 hover:underline"
                    title="Double-click to view details"
                    onDoubleClick={() => setDetailId(row.id)}
                  >
                    {row.customer.customerName}
                  </button>
                </span>
                <span className="flex items-center gap-2">
                  {row.earlyInvoiceRequest ? <EarlyInvoiceBadge /> : null}
                  <span className="text-sm font-medium text-emerald-700">{row.status.replaceAll("_", " ")}</span>
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-slate-600">PI {row.dispatch.proformaInvoice.piNo} · Dispatched {new Date(row.dispatch.dispatchDate).toLocaleDateString("en-IN")}</p>
              {row.dispatch.notes ? (
                <p className="mt-2 whitespace-pre-wrap rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                  <span className="font-medium">Dispatch notes: </span>
                  {row.dispatch.notes}
                </p>
              ) : null}
              {row.correctionNote ? (
                <p className="mt-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
                  {row.correctionNote}
                </p>
              ) : null}
              {canRecordInvoice && row.status === "CORRECTION_REQUIRED" && row.earlyInvoiceRequest ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-sm text-slate-600">
                    Invoice {row.invoiceNumber}: record a revised number below, or
                  </span>
                  <Button variant="outline" size="sm" onClick={() => void resolveCorrection(row.id, "KEEP_OPEN")}>
                    Keep balance open
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void resolveCorrection(row.id, "CANCEL")}>
                    Cancel early invoice
                  </Button>
                </div>
              ) : null}
              {canRecordInvoice ? (
                editing === row.id ? (
                  <form
                    className="mt-4 grid gap-3 sm:grid-cols-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void save();
                    }}
                  >
                    <div className="space-y-1">
                      <Label>Invoice number</Label>
                      <Input
                        value={invoiceNumber}
                        onChange={(e) => setInvoiceNumber(e.target.value)}
                        autoFocus
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Invoice date</Label>
                      <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
                    </div>
                    <div className="flex items-end gap-2">
                      <Button type="submit">Record invoice</Button>
                      <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : <Button className="mt-3" onClick={() => { setEditing(row.id); setError(""); }}>Record invoice</Button>
              ) : row.dispatch.status === "CANCELLED" || row.dispatch.status === "CANCEL_PENDING" ? (
                <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
                  This delivery challan was cancelled or is pending cancellation. Invoicing is not allowed.
                </p>
              ) : null}
            </CardContent>
          </Card>
        );
        })}
        {!rows.length && !earlyRows.length ? (
          <p className="rounded-lg border border-dashed p-8 text-center text-slate-500">No pending invoice handovers.</p>
        ) : !filteredRows.length && !filteredEarlyRows.length ? (
          <p className="rounded-lg border border-dashed p-8 text-center text-slate-500">No matches for your search.</p>
        ) : null}
      </div>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {earlyDetailId ? (
        <InvoiceHandoverDetailDialog handoverId={earlyDetailId} early onClose={() => setEarlyDetailId(null)} />
      ) : null}
      {detailId ? (
        <InvoiceHandoverDetailDialog handoverId={detailId} onClose={() => setDetailId(null)} />
      ) : null}
    </div>
  );
}
