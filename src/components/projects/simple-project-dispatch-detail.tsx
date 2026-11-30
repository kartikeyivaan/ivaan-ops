"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatProjectDispatchStatus } from "@/lib/projects";
import { formatDocumentDate } from "@/lib/utils";
import { parseApiJson } from "@/lib/api-response";

type DispatchDetail = {
  id: string;
  dispatchNo: string;
  status: string;
  receiverName?: string | null;
  receiverMobile?: string | null;
  remarks?: string | null;
  dispatchedAt?: string | null;
  heading?: string;
  serialCount?: number;
  project: {
    id: string;
    projectNo: string;
    customerName: string;
    customerMobile?: string | null;
    siteAddress?: string | null;
    status: string;
    proposal?: { proposalNo: string } | null;
  };
  warehouse: { name: string };
  lines: Array<{
    id: string;
    qty: number;
    product: { displayName: string };
    serials: Array<{ serialNumber: string }>;
  }>;
};

function statusVariant(status: string): "default" | "success" | "warning" | "danger" {
  if (status === "DISPATCHED") return "success";
  if (status === "PENDING_APPROVAL" || status === "CANCEL_PENDING") return "warning";
  if (status === "CANCELLED") return "danger";
  return "default";
}

/** PRD v0.3 project state, derived from the stored project status. */
function projectStateLabel(status: string): string {
  if (status === "CLOSED") return "Complete";
  if (status === "DROPPED") return "Dropped";
  return "Active";
}

export function SimpleProjectDispatchDetail({
  dispatch,
  canConfirm,
  canCancel,
  canDecideCancel,
  canManageProject,
  canApproveDelete,
}: {
  dispatch: DispatchDetail;
  canConfirm: boolean;
  canCancel: boolean;
  canDecideCancel: boolean;
  canManageProject: boolean;
  canApproveDelete: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [decisionRemarks, setDecisionRemarks] = useState("");

  const serialCount =
    dispatch.serialCount ??
    dispatch.lines.reduce((sum, line) => sum + line.serials.length, 0);
  const heading =
    dispatch.heading ??
    `Projects Dispatch - ${dispatch.project.projectNo} - ${dispatch.project.customerName}`;
  const projectState = projectStateLabel(dispatch.project.status);

  async function send(url: string, body?: unknown): Promise<boolean> {
    setLoading(true);
    setError("");
    const response = await fetch(url, {
      method: "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await parseApiJson(response);
    setLoading(false);
    if (!response.ok) {
      const message = (data as { message?: unknown }).message;
      setError(typeof message === "string" ? message : "Action failed.");
      return false;
    }
    router.refresh();
    return true;
  }

  async function runAction(path: string) {
    await send(`/api/simple-project-dispatches/${dispatch.id}/${path}`);
  }

  async function handleDraftCancel() {
    if (!window.confirm("Cancel this draft dispatch? No stock has moved.")) return;
    await runAction("cancel");
  }

  async function handleRequestCancel() {
    if (!cancelReason.trim()) {
      setError("Enter a reason for the cancel request.");
      return;
    }
    const ok = await send(`/api/simple-project-dispatches/${dispatch.id}/request-cancel`, {
      reason: cancelReason.trim(),
    });
    if (ok) setCancelReason("");
  }

  async function handleDecide(approve: boolean) {
    const question = approve
      ? "Approve this cancel? Serials return to their original company and warehouse."
      : "Reject this cancel request? The DC stays dispatched.";
    if (!window.confirm(question)) return;
    const ok = await send(`/api/simple-project-dispatches/${dispatch.id}/decide-cancel`, {
      approve,
      remarks: decisionRemarks.trim() || undefined,
    });
    if (ok) setDecisionRemarks("");
  }

  async function handleProjectStatus(target: "ACTIVE" | "COMPLETE" | "DROPPED") {
    const labels = {
      ACTIVE: "Make this project Active?",
      COMPLETE: "Mark this project Complete? It will leave the dispatch picker.",
      DROPPED: "Drop this project? It will leave the dispatch picker.",
    };
    if (!window.confirm(labels[target])) return;
    await send(`/api/simple-project-dispatch-projects/${dispatch.project.id}/status`, { target });
  }

  async function handleDeleteProject() {
    if (!window.confirm("Delete this project? This cannot be undone.")) return;
    setLoading(true);
    setError("");
    const response = await fetch(`/api/simple-project-dispatch-projects/${dispatch.project.id}`, {
      method: "DELETE",
    });
    const data = await parseApiJson(response);
    setLoading(false);
    if (!response.ok) {
      const message = (data as { message?: unknown }).message;
      setError(typeof message === "string" ? message : "Unable to delete project.");
      return;
    }
    router.push("/projects/dispatch");
  }

  const isDraft = dispatch.status === "DRAFT" || dispatch.status === "PENDING_APPROVAL";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
            Project Dispatch
          </p>
          <h1 className="text-2xl font-bold text-slate-900">{dispatch.dispatchNo}</h1>
          <p className="text-sm text-slate-600">{heading}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link href="/projects/dispatch">
              <ArrowLeft className="h-4 w-4" />
              Back
            </Link>
          </Button>
          {dispatch.status === "DISPATCHED" || dispatch.status === "CANCEL_PENDING" ? (
            <Button variant="outline" asChild>
              <a
                href={`/api/project-dispatches/${dispatch.id}/pdf`}
                target="_blank"
                rel="noreferrer"
              >
                <Download className="h-4 w-4" />
                PDF
              </a>
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={statusVariant(dispatch.status)}>
          {formatProjectDispatchStatus(dispatch.status)}
        </Badge>
        {dispatch.dispatchedAt ? (
          <span className="text-sm text-slate-500">
            Dispatched {formatDocumentDate(dispatch.dispatchedAt)}
          </span>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
          <p>
            <span className="text-slate-500">Register number:</span> {dispatch.project.projectNo}
          </p>
          <p>
            <span className="text-slate-500">Project state:</span> {projectState}
          </p>
          <p>
            <span className="text-slate-500">Customer:</span> {dispatch.project.customerName}
          </p>
          <p>
            <span className="text-slate-500">Customer mobile:</span>{" "}
            {dispatch.project.customerMobile || "—"}
          </p>
          <p>
            <span className="text-slate-500">Location:</span> {dispatch.project.siteAddress || "—"}
          </p>
          <p>
            <span className="text-slate-500">Warehouse:</span> {dispatch.warehouse.name}
          </p>
          <p>
            <span className="text-slate-500">Receiver:</span> {dispatch.receiverName || "—"}
          </p>
          <p>
            <span className="text-slate-500">Receiver number:</span>{" "}
            {dispatch.receiverMobile || "—"}
          </p>
          <p>
            <span className="text-slate-500">Serials:</span> {serialCount}
          </p>
          {dispatch.remarks ? (
            <p className="sm:col-span-2">
              <span className="text-slate-500">Remarks:</span> {dispatch.remarks}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Lines</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {dispatch.lines.map((line) => (
            <div key={line.id} className="rounded-lg border border-slate-200 p-4">
              <p className="font-medium text-slate-900">
                {line.product.displayName} — {line.qty} Qty
              </p>
              <ul className="mt-2 space-y-1 text-sm text-slate-700">
                {line.serials.map((serial) => (
                  <li key={serial.serialNumber}>{serial.serialNumber}</li>
                ))}
              </ul>
            </div>
          ))}
        </CardContent>
      </Card>

      {dispatch.status === "CANCEL_PENDING" ? (
        <Card>
          <CardHeader>
            <CardTitle>Cancel request</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-slate-700">Waiting for Super Admin decision.</p>
            {canDecideCancel ? (
              <>
                <div className="space-y-2">
                  <Label htmlFor="decisionRemarks">Remarks (optional)</Label>
                  <Input
                    id="decisionRemarks"
                    value={decisionRemarks}
                    onChange={(event) => setDecisionRemarks(event.target.value)}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={loading} onClick={() => handleDecide(true)}>
                    Approve cancel and restock
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={loading}
                    onClick={() => handleDecide(false)}
                  >
                    Reject
                  </Button>
                </div>
              </>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {canConfirm && isDraft ? (
          <Button type="button" disabled={loading} onClick={() => runAction("confirm")}>
            Confirm dispatch
          </Button>
        ) : null}
        {canCancel && dispatch.status === "DRAFT" ? (
          <Button type="button" variant="outline" disabled={loading} onClick={handleDraftCancel}>
            Cancel draft
          </Button>
        ) : null}
      </div>

      {canCancel && dispatch.status === "DISPATCHED" ? (
        <Card>
          <CardHeader>
            <CardTitle>Request cancel</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-slate-600">
              Cancelling needs Super Admin approval. Approved serials return to inventory and can be
              dispatched again.
            </p>
            <div className="space-y-2">
              <Label htmlFor="cancelReason">Reason</Label>
              <Input
                id="cancelReason"
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
              />
            </div>
            <Button type="button" variant="outline" disabled={loading} onClick={handleRequestCancel}>
              Request cancel
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {canManageProject ? (
        <Card>
          <CardHeader>
            <CardTitle>Project</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {projectState !== "Active" ? (
                <Button type="button" variant="outline" disabled={loading} onClick={() => handleProjectStatus("ACTIVE")}>
                  Make Active
                </Button>
              ) : null}
              {projectState === "Active" ? (
                <Button type="button" variant="outline" disabled={loading} onClick={() => handleProjectStatus("COMPLETE")}>
                  Mark Complete
                </Button>
              ) : null}
              {projectState !== "Dropped" ? (
                <Button type="button" variant="outline" disabled={loading} onClick={() => handleProjectStatus("DROPPED")}>
                  Drop project
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={loading} onClick={handleDeleteProject}>
                Delete project
              </Button>
              <span className="text-xs text-slate-500">
                {projectState === "Dropped"
                  ? canApproveDelete
                    ? "Dropped project: Super Admin approval given by this action."
                    : "Dropped project: needs Super Admin approval to delete."
                  : "Blocked while any dispatch is not cancelled."}
              </span>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
