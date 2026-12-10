"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusChip } from "@/components/attendance/self/status-chip";
import { DailyGridTable, STATUS_LEGEND, StatusLegend } from "@/components/attendance/reports/daily-grid";
import type { DailyReport } from "@/components/attendance/reports/types";
import type { CorrectionItem, LeaveItem } from "@/components/attendance/requests/types";
import {
  CORRECTION_TYPES, DAY_PARTS, ErrorBanner, LEAVE_CATEGORIES, ProvisionalBadge, apiJson, dateOnly, errMsg,
  fmtDate, fmtIstTime, istToday,
} from "@/components/attendance/requests/common";
import { DecisionControls } from "./decision-card";

export function TeamHub() {
  const [month, setMonth] = useState(istToday().slice(0, 7));
  const [corrections, setCorrections] = useState<CorrectionItem[]>([]);
  const [leaves, setLeaves] = useState<LeaveItem[]>([]);
  const [grid, setGrid] = useState<DailyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [reqError, setReqError] = useState<string | null>(null);
  const [gridError, setGridError] = useState<string | null>(null);
  const today = istToday();

  const loadRequests = useCallback(async () => {
    setReqError(null);
    try {
      const [c, l] = await Promise.all([
        apiJson<{ items: CorrectionItem[] }>("/api/attendance/corrections?pendingForMe=1"),
        apiJson<{ items: LeaveItem[] }>("/api/attendance/leaves?pendingForMe=1"),
      ]);
      setCorrections(c.items);
      setLeaves(l.items);
    } catch (e) {
      setReqError(errMsg(e));
    }
  }, []);

  const loadGrid = useCallback(async (m: string) => {
    setGridError(null);
    try {
      setGrid(await apiJson<DailyReport>(`/api/attendance/reports/daily?month=${m}`));
    } catch (e) {
      setGrid(null);
      setGridError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void Promise.all([loadRequests(), loadGrid(month)]).finally(() => setLoading(false));
  }, [loadRequests, loadGrid, month]);

  const todayIdx = grid ? grid.dates.indexOf(today) : -1;
  const label = (code: string) => STATUS_LEGEND.find(([c]) => c === code)?.[1] ?? code;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Team attendance</h1>
          <p className="text-sm text-slate-500">Either the reporting manager or HR can decide a request; the first decision stands.</p>
        </div>
        <div className="flex gap-3">
          <Link href="/approvals" className="text-sm text-emerald-700 underline">Approvals inbox</Link>
          <Link href="/attendance/reports" className="text-sm text-emerald-700 underline">Full reports</Link>
        </div>
      </div>

      {loading && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading...</p>}
      <ErrorBanner message={reqError} />

      <Card>
        <CardHeader><CardTitle>Pending corrections ({corrections.length})</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {corrections.length === 0 && <p className="text-sm text-slate-500">Nothing waiting for you.</p>}
          {corrections.map((c) => (
            <div key={c.id} className="grid gap-3 rounded-lg border border-slate-200 p-4 md:grid-cols-[1fr_20rem]">
              <div className="space-y-1 text-sm">
                <p className="font-medium text-slate-900">{c.employee.name} - {fmtDate(c.date)}</p>
                <p>{CORRECTION_TYPES[c.type] ?? c.type}; proposed IN {fmtIstTime(c.proposedIn)}, OUT {fmtIstTime(c.proposedOut)}</p>
                <p className="text-slate-600">{c.reason}</p>
                {c.attachmentUrl && <a href={c.attachmentUrl} target="_blank" rel="noreferrer" className="text-emerald-700 underline">Attachment</a>}
              </div>
              <DecisionControls url={`/api/attendance/corrections/${c.id}/decision`} onDone={loadRequests} />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Pending leave ({leaves.length})</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {leaves.length === 0 && <p className="text-sm text-slate-500">Nothing waiting for you.</p>}
          {leaves.map((l) => (
            <div key={l.id} className="grid gap-3 rounded-lg border border-slate-200 p-4 md:grid-cols-[1fr_20rem]">
              <div className="space-y-1 text-sm">
                <p className="font-medium text-slate-900">
                  {l.employee.name} - {fmtDate(l.fromDate)}{dateOnly(l.fromDate) !== dateOnly(l.toDate) ? ` to ${fmtDate(l.toDate)}` : ""}
                </p>
                <p>{DAY_PARTS[l.dayPart] ?? l.dayPart}; {LEAVE_CATEGORIES[l.category] ?? l.category}</p>
                <p className="text-slate-600">{l.reason}</p>
              </div>
              <DecisionControls url={`/api/attendance/leaves/${l.id}/decision`} onDone={loadRequests} />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Team status today, {fmtDate(today)}</CardTitle></CardHeader>
        <CardContent>
          <ErrorBanner message={gridError} />
          {grid && todayIdx < 0 && <p className="text-sm text-slate-500">Today is outside the selected month.</p>}
          {grid && todayIdx >= 0 && (
            <Table>
              <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Status today</TableHead></TableRow></TableHeader>
              <TableBody>
                {grid.rows.length === 0 && <TableRow><TableCell colSpan={2} className="text-slate-500">No team members.</TableCell></TableRow>}
                {grid.rows.map((r) => {
                  const cell = r.cells[todayIdx];
                  return (
                    <TableRow key={r.employeeId}>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell><StatusChip label={`${cell.code} ${label(cell.code)}`} code={cell.code} manual={cell.manual} /></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>Team month</CardTitle>
            <div className="flex items-center gap-2">
              {grid && <ProvisionalBadge provisional={grid.provisional} />}
              <Input type="month" aria-label="Month" className="w-44" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <StatusLegend />
          {grid && <DailyGridTable report={grid} />}
        </CardContent>
      </Card>
    </div>
  );
}
