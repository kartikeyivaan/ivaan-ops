"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { formatDate } from "@/lib/utils";

export type CustomerDeletionView = {
  id: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
  reason: string;
  rejectionReason: string | null;
  requestedById: string;
  requestedByName: string;
  decidedByName: string | null;
  createdAt: string;
  decidedAt: string | null;
};

/** The "Delete customer" button shown in the profile header. */
export function RequestCustomerDeletionButton({
  customerId,
  customerName,
  isSuperAdmin,
}: {
  customerId: string;
  customerName: string;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSaving(true);
    setError(null);
    const response = await fetch(`/api/customers/${customerId}/deletion-request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    const data = await response.json().catch(() => ({}));
    setSaving(false);
    if (!response.ok) {
      setError(data.message ?? "Unable to request deletion.");
      return;
    }
    setOpen(false);
    setReason("");
    router.refresh();
  }

  return (
    <>
      <Button variant="outline" className="text-red-700" onClick={() => setOpen(true)}>
        <Trash2 className="h-4 w-4" />
        Delete Customer
      </Button>
      {open ? (
        <Modal onClose={() => setOpen(false)} size="sm">
          <ModalHeader
            title="Request customer deletion"
            description={`Ask a Super Admin to delete ${customerName}.`}
            onClose={() => setOpen(false)}
          />
          <ModalBody className="space-y-3">
            <p className="text-sm text-slate-600">
              Once approved, the customer becomes inactive and no longer appears when creating
              quotations, PIs or other documents. Existing quotations, PIs and payments are kept.
              {isSuperAdmin ? " You can approve it from Approvals." : null}
            </p>
            <div className="space-y-2">
              <Label htmlFor="deletionReason">Reason *</Label>
              <textarea
                id="deletionReason"
                className="min-h-24 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                value={reason}
                maxLength={1000}
                onChange={(event) => setReason(event.target.value)}
                placeholder="e.g. Duplicate of another customer, firm closed"
                rows={3}
              />
            </div>
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={saving || !reason.trim()}
              onClick={() => void submit()}
            >
              {saving ? "Sending..." : "Send for approval"}
            </Button>
          </ModalFooter>
        </Modal>
      ) : null}
    </>
  );
}

/** Banner for a pending request, or for a customer already deleted (inactive). */
export function CustomerDeletionBanner({
  customerStatus,
  deletion,
  currentUserId,
  isSuperAdmin,
}: {
  customerStatus: "ACTIVE" | "INACTIVE";
  deletion: CustomerDeletionView | null;
  currentUserId: string;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function withdraw(requestId: string) {
    setBusy(true);
    setError(null);
    const response = await fetch(`/api/customer-deletion-requests/${requestId}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const data = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) {
      setError(data.message ?? "Unable to withdraw the request.");
      return;
    }
    router.refresh();
  }

  if (deletion?.status === "PENDING") {
    const canWithdraw = isSuperAdmin || deletion.requestedById === currentUserId;
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-medium">Deletion requested — waiting for Super Admin approval</p>
            <p>
              {deletion.requestedByName} on {formatDate(deletion.createdAt)}: {deletion.reason}
            </p>
          </div>
          <div className="flex gap-2">
            {isSuperAdmin ? (
              <Button size="sm" asChild>
                <Link href="/approvals">Review in Approvals</Link>
              </Button>
            ) : null}
            {canWithdraw ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void withdraw(deletion.id)}
              >
                Withdraw request
              </Button>
            ) : null}
          </div>
        </div>
        {error ? <p className="mt-2 text-red-600">{error}</p> : null}
      </div>
    );
  }

  if (customerStatus === "INACTIVE") {
    const approved = deletion?.status === "APPROVED" ? deletion : null;
    return (
      <div className="rounded-md border border-slate-300 bg-slate-100 px-4 py-3 text-sm text-slate-700">
        <p className="font-medium">This customer is inactive (deleted).</p>
        <p>
          It is hidden when creating quotations, PIs and other documents.
          {approved
            ? ` Approved by ${approved.decidedByName ?? "a Super Admin"}${
                approved.decidedAt ? ` on ${formatDate(approved.decidedAt)}` : ""
              } — ${approved.reason}`
            : null}
        </p>
      </div>
    );
  }

  if (deletion?.status === "REJECTED") {
    return (
      <div className="rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
        Last deletion request was rejected by {deletion.decidedByName ?? "a Super Admin"}
        {deletion.rejectionReason ? `: ${deletion.rejectionReason}` : "."}
      </div>
    );
  }

  return null;
}
