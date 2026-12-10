"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CorrectionForm } from "./correction-form";
import { LeaveForm } from "./leave-form";
import type { CorrectionItem, LeaveItem } from "./types";
import {
  CORRECTION_TYPES,
  DAY_PARTS,
  ErrorBanner,
  LEAVE_CATEGORIES,
  RequestStatusBadge,
  apiJson,
  dateOnly,
  errMsg,
  fmtDate,
  fmtIstTime,
  istToday,
} from "./common";

export function RequestsHub({ initialDate, initialKind }: { initialDate: string | null; initialKind: "correction" | "leave" }) {
  const [kind, setKind] = useState<"correction" | "leave">(initialKind);
  const [corrections, setCorrections] = useState<CorrectionItem[]>([]);
  const [leaves, setLeaves] = useState<LeaveItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [setup, setSetup] = useState(true);
  const date = initialDate ?? istToday();

  const load = useCallback(async () => {
    setError(null);
    try {
      // Own employee id comes from the self-view; the lists are then filtered to it.
      const me = await apiJson<{ employee: { id: string } }>("/api/attendance/my-summary");
      const q = `employeeId=${me.employee.id}`;
      const [c, l] = await Promise.all([
        apiJson<{ items: CorrectionItem[] }>(`/api/attendance/corrections?${q}`),
        apiJson<{ items: LeaveItem[] }>(`/api/attendance/leaves?${q}`),
      ]);
      setCorrections(c.items);
      setLeaves(l.items);
      setSetup(true);
    } catch (e) {
      setError(errMsg(e));
      setSetup(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(id: string, url: string, body?: unknown) {
    setActionError(null);
    setBusyId(id);
    try {
      await apiJson(url, { method: "POST", body: body ? JSON.stringify(body) : undefined });
      await load();
    } catch (e) {
      setActionError(errMsg(e));
    } finally {
      setBusyId(null);
    }
  }

  function cancelLeave(l: LeaveItem) {
    const reason = window.prompt("Reason for cancelling (required for approved leave):", "");
    if (reason === null) return;
    void act(l.id, `/api/attendance/leaves/${l.id}/cancel`, { reason: reason.trim() || null });
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">My requests</h1>
        <p className="text-sm text-slate-500">Raise an attendance correction or a leave request, and track its approval.</p>
      </div>

      <Card>
        <CardHeader>
          <div role="tablist" aria-label="Request type" className="inline-flex w-fit rounded-md bg-slate-100 p-1 text-sm">
            {(["correction", "leave"] as const).map((k) => (
              <button
                key={k}
                role="tab"
                aria-selected={kind === k}
                onClick={() => setKind(k)}
                className={`rounded px-3 py-1.5 font-medium max-md:min-h-11 ${kind === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
              >
                {k === "correction" ? "Raise correction" : "Raise leave"}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {kind === "correction" ? (
            <CorrectionForm initialDate={date} onCreated={load} />
          ) : (
            <LeaveForm initialDate={date} onCreated={load} />
          )}
        </CardContent>
      </Card>

      <ErrorBanner message={error ?? actionError} />
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading requests...</p>
      ) : setup ? (
        <>
          <Card>
            <CardHeader><CardTitle>My corrections</CardTitle></CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead>Proposed</TableHead>
                    <TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead>Approver comment</TableHead><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {corrections.length === 0 && (
                    <TableRow><TableCell colSpan={7} className="text-slate-500">No correction requests yet.</TableCell></TableRow>
                  )}
                  {corrections.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="whitespace-nowrap">{fmtDate(c.date)}</TableCell>
                      <TableCell>{CORRECTION_TYPES[c.type] ?? c.type}</TableCell>
                      <TableCell className="whitespace-nowrap">IN {fmtIstTime(c.proposedIn)} / OUT {fmtIstTime(c.proposedOut)}</TableCell>
                      <TableCell className="min-w-48">
                        {c.reason}
                        {c.attachmentUrl && (
                          <a href={c.attachmentUrl} target="_blank" rel="noreferrer" className="ml-2 text-emerald-700 underline">Attachment</a>
                        )}
                      </TableCell>
                      <TableCell><RequestStatusBadge status={c.status} /></TableCell>
                      <TableCell className="min-w-40">
                        {c.approver ? <span className="text-slate-500">{c.approver.name}: </span> : null}
                        {c.decisionComment ?? (c.approver ? "" : "--")}
                      </TableCell>
                      <TableCell>
                        {c.status === "PENDING" && (
                          <Button size="sm" variant="outline" disabled={busyId === c.id} onClick={() => act(c.id, `/api/attendance/corrections/${c.id}/withdraw`)}>
                            Withdraw
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>My leave</CardTitle></CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Dates</TableHead><TableHead>Part</TableHead><TableHead>Category</TableHead>
                    <TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead>Approver comment</TableHead><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {leaves.length === 0 && (
                    <TableRow><TableCell colSpan={7} className="text-slate-500">No leave requests yet.</TableCell></TableRow>
                  )}
                  {leaves.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell className="whitespace-nowrap">
                        {fmtDate(l.fromDate)}{dateOnly(l.fromDate) !== dateOnly(l.toDate) ? ` to ${fmtDate(l.toDate)}` : ""}
                      </TableCell>
                      <TableCell>{DAY_PARTS[l.dayPart] ?? l.dayPart}</TableCell>
                      <TableCell>{LEAVE_CATEGORIES[l.category] ?? l.category}</TableCell>
                      <TableCell className="min-w-48">{l.reason}</TableCell>
                      <TableCell><RequestStatusBadge status={l.status} /></TableCell>
                      <TableCell className="min-w-40">
                        {l.approver ? <span className="text-slate-500">{l.approver.name}: </span> : null}
                        {l.decisionComment ?? l.cancelReason ?? (l.approver ? "" : "--")}
                      </TableCell>
                      <TableCell>
                        {(l.status === "PENDING" || l.status === "APPROVED") && (
                          <Button size="sm" variant="outline" disabled={busyId === l.id} onClick={() => cancelLeave(l)}>
                            {l.status === "PENDING" ? "Withdraw" : "Cancel"}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
