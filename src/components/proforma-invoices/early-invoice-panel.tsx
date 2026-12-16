"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type PiEarlyInvoice = {
  status: string;
  vehicleNo: string;
  invoiceNumber: string | null;
  closedReason: string | null;
} | null;

/** Early-invoice status and request button inside the PI's Dispatch Today card. */
export function EarlyInvoicePanel({
  piId,
  earlyInvoice,
  canRequest,
  defaultVehicleNo,
}: {
  piId: string;
  earlyInvoice: PiEarlyInvoice;
  canRequest: boolean;
  defaultVehicleNo: string;
}) {
  const router = useRouter();
  const [vehicleNo, setVehicleNo] = useState(defaultVehicleNo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = earlyInvoice?.status;
  const open = status === "REQUESTED" || status === "INVOICED";

  async function request() {
    if (!vehicleNo.trim()) return setError("Vehicle number is required for an early invoice.");
    setBusy(true);
    setError("");
    const response = await fetch(`/api/proforma-invoices/${piId}/early-invoice`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vehicleNo }),
    });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) return setError(data.message ?? "Unable to request an early invoice.");
    router.refresh();
  }

  if (!open && !canRequest && status !== "REJECTED") return null;

  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-3">
      <p className="text-sm font-medium text-slate-800">Early invoice</p>
      {status === "REQUESTED" ? (
        <p className="text-sm text-amber-700">
          Requested for vehicle {earlyInvoice!.vehicleNo}. Waiting for Accounts. Dispatch quantity is locked.
        </p>
      ) : null}
      {status === "INVOICED" ? (
        <p className="text-sm text-emerald-700">
          Invoice {earlyInvoice!.invoiceNumber} recorded. Ask Accounts to cancel it before changing or
          recalling this dispatch.
        </p>
      ) : null}
      {status === "REJECTED" || status === "CANCELLED" ? (
        <p className="text-sm text-red-700">
          {status === "REJECTED" ? "Last request rejected" : "Last early invoice cancelled"}
          {earlyInvoice!.closedReason ? `: ${earlyInvoice!.closedReason}` : "."}
        </p>
      ) : null}
      {!open && canRequest ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label>Vehicle No (required)</Label>
            <Input value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} />
          </div>
          <Button variant="outline" disabled={busy} onClick={request}>
            Request early invoice
          </Button>
        </div>
      ) : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
