"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";

export type PiEarlyInvoice = {
  status: string;
  vehicleNo: string;
  invoiceNumber: string | null;
  closedReason: string | null;
} | null;

async function postEarlyInvoice(piId: string, vehicleNo: string): Promise<string | null> {
  const response = await fetch(`/api/proforma-invoices/${piId}/early-invoice`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ vehicleNo: vehicleNo.trim() }),
  });
  if (response.ok) return null;
  const data = await response.json().catch(() => ({}));
  return data.message ?? "Unable to request an early invoice.";
}

/**
 * "Request Early Invoice" in the PI header. Always visible to sales once the PI is ready for
 * dispatch; when a request is not possible yet, the dialog says why instead of hiding the button.
 */
export function RequestEarlyInvoiceButton({
  piId,
  earlyInvoice,
  blockedReason,
  defaultVehicleNo,
}: {
  piId: string;
  earlyInvoice: PiEarlyInvoice;
  /** Why a request cannot be made right now, or null when it can. */
  blockedReason: string | null;
  defaultVehicleNo: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [vehicleNo, setVehicleNo] = useState(defaultVehicleNo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = earlyInvoice?.status;

  if (status === "REQUESTED" || status === "INVOICED") {
    return (
      <Button variant="outline" disabled>
        <FileText className="h-4 w-4" />
        {status === "REQUESTED" ? "Early Invoice Requested" : `Early Invoiced ${earlyInvoice!.invoiceNumber ?? ""}`}
      </Button>
    );
  }

  async function submit() {
    if (!vehicleNo.trim()) return setError("Vehicle number is required for an early invoice.");
    setBusy(true);
    setError("");
    const message = await postEarlyInvoice(piId, vehicleNo);
    setBusy(false);
    if (message) return setError(message);
    setOpen(false);
    router.refresh();
  }

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setVehicleNo(defaultVehicleNo);
          setError("");
          setOpen(true);
        }}
      >
        <FileText className="h-4 w-4" />
        Request Early Invoice
      </Button>
      {open ? (
        <Modal onClose={() => setOpen(false)} size="sm">
          <ModalHeader
            title="Request early invoice"
            description="Ask Accounts to raise the tax invoice for today's dispatch quantities."
            onClose={() => setOpen(false)}
          />
          <ModalBody className="space-y-3">
            {blockedReason ? (
              <p className="text-sm text-amber-800">{blockedReason}</p>
            ) : (
              <>
                {status === "REJECTED" || status === "CANCELLED" ? (
                  <p className="text-sm text-red-700">
                    {status === "REJECTED" ? "Last request rejected" : "Last early invoice cancelled"}
                    {earlyInvoice!.closedReason ? `: ${earlyInvoice!.closedReason}` : "."}
                  </p>
                ) : null}
                <p className="text-sm text-slate-600">
                  The quantities marked for dispatch today are invoiced and then locked until Accounts
                  closes the request.
                </p>
                <div className="space-y-1">
                  <Label htmlFor="earlyInvoiceVehicleNo">Vehicle No *</Label>
                  <Input
                    id="earlyInvoiceVehicleNo"
                    value={vehicleNo}
                    onChange={(e) => setVehicleNo(e.target.value)}
                  />
                </div>
              </>
            )}
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {blockedReason ? "Close" : "Cancel"}
            </Button>
            {blockedReason ? null : (
              <Button disabled={busy || !vehicleNo.trim()} onClick={() => void submit()}>
                {busy ? "Sending..." : "Send to Accounts"}
              </Button>
            )}
          </ModalFooter>
        </Modal>
      ) : null}
    </>
  );
}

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
    const message = await postEarlyInvoice(piId, vehicleNo);
    setBusy(false);
    if (message) return setError(message);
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
