"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { EarlyInvoiceBadge } from "@/components/accounts/early-invoice-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type EarlyInvoiceRow = {
  id: string;
  vehicleNo: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  createdAt: string;
  customer: { customerName: string };
  requestedBy: { name: string };
  proformaInvoice: { piNo: string; salesUser: { name: string } };
};

export function matchesEarlySearch(row: EarlyInvoiceRow, query: string) {
  return [row.customer.customerName, row.proformaInvoice.piNo, row.vehicleNo, row.invoiceNumber ?? ""]
    .join(" ")
    .toLowerCase()
    .includes(query);
}

/** A request waiting for Accounts, or (mode "cancel") an invoiced one awaiting dispatch. */
export function EarlyInvoiceCard({
  row,
  mode,
  onViewDetail,
}: {
  row: EarlyInvoiceRow;
  mode: "record" | "cancel";
  onViewDetail: (id: string) => void;
}) {
  const router = useRouter();
  const [recording, setRecording] = useState(false);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(body: Record<string, string>) {
    setBusy(true);
    setError("");
    const response = await fetch(`/api/accounts/early-invoices/${row.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) return setError(data.message ?? "Unable to update the early invoice.");
    router.refresh();
  }

  function withReason(action: "reject" | "cancel", question: string) {
    const reason = window.prompt(question);
    if (reason == null) return;
    void send({ action, reason });
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap justify-between gap-2 text-base">
          <span className="min-w-0">
            <button
              type="button"
              className="cursor-pointer font-semibold text-slate-900 underline-offset-2 hover:underline"
              title="Double-click to view details"
              onDoubleClick={() => onViewDetail(row.id)}
            >
              {row.customer.customerName}
            </button>
          </span>
          <EarlyInvoiceBadge />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-slate-600">
          PI {row.proformaInvoice.piNo} · Vehicle {row.vehicleNo} · Sales executive{" "}
          {row.proformaInvoice.salesUser.name}
        </p>
        <p className="text-sm text-slate-500">
          {mode === "record"
            ? `Requested by ${row.requestedBy.name} on ${new Date(row.createdAt).toLocaleDateString("en-IN")}. Not yet dispatched.`
            : `Invoice ${row.invoiceNumber} recorded. Not yet dispatched.`}
        </p>
        {mode === "cancel" ? (
          <Button
            variant="outline"
            className="mt-3"
            disabled={busy}
            onClick={() => withReason("cancel", "Reason for cancelling this early invoice:")}
          >
            Cancel early invoice
          </Button>
        ) : recording ? (
          <form
            className="mt-4 grid gap-3 sm:grid-cols-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send({ action: "record", invoiceNumber, invoiceDate });
            }}
          >
            <div className="space-y-1">
              <Label>Invoice number</Label>
              <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} autoFocus />
            </div>
            <div className="space-y-1">
              <Label>Invoice date</Label>
              <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
            </div>
            <div className="flex items-end gap-2">
              <Button type="submit" disabled={busy}>Record invoice</Button>
              <Button type="button" variant="outline" onClick={() => setRecording(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => setRecording(true)}>Record invoice</Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => withReason("reject", "Reason for rejecting this early invoice request:")}
            >
              Reject
            </Button>
          </div>
        )}
        {error ? <p className="mt-2 text-sm text-red-600">{error}</p> : null}
      </CardContent>
    </Card>
  );
}
