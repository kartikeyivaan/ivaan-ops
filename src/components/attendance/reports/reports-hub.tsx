"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorBanner, ProvisionalBadge, apiJson, errMsg, istToday, selectClass } from "@/components/attendance/requests/common";
import { DailyGridTable, StatusLegend } from "./daily-grid";
import { EmployeeDetailView } from "./employee-detail";
import { ServerExport } from "./export-buttons";
import { CorrectionsRegisterTable, LateEarlyTable, LeaveRegisterTable, RejectedPunchesTable } from "./registers";
import type { CorrectionRegister, DailyReport, EmployeeDetail, LateEarlyReport, LeaveRegister, MonthlyReport, RejectedPunches } from "./types";

type Tab = "monthly" | "daily" | "late-early" | "leave-register" | "corrections" | "rejected-punches";

const TABS: Array<{ id: Tab; label: string; superAdminOnly?: boolean }> = [
  { id: "monthly", label: "Monthly summary" },
  { id: "daily", label: "Daily grid" },
  { id: "late-early", label: "Late and early" },
  { id: "leave-register", label: "Leave register" },
  { id: "corrections", label: "Corrections register" },
  { id: "rejected-punches", label: "Rejected punches", superAdminOnly: true },
];

type Data = MonthlyReport | DailyReport | LateEarlyReport | LeaveRegister | CorrectionRegister | RejectedPunches;

export function ReportsHub({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [month, setMonth] = useState(istToday().slice(0, 7));
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState("");
  const [status, setStatus] = useState("");
  const [tab, setTab] = useState<Tab>("monthly");
  const [data, setData] = useState<Data | null>(null);
  const [detail, setDetail] = useState<EmployeeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const query = useMemo(() => {
    const q = new URLSearchParams({ month });
    if (search.trim()) q.set("search", search.trim());
    if (mode) q.set("mode", mode);
    if (status && (tab === "leave-register" || tab === "corrections")) q.set("status", status);
    return q.toString();
  }, [month, search, mode, status, tab]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    setData(null);
    const t = setTimeout(() => {
      apiJson<Data>(`/api/attendance/reports/${tab}?${query}`)
        .then((d) => live && setData(d))
        .catch((e) => live && setError(errMsg(e)))
        .finally(() => live && setLoading(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [tab, query]);

  const openEmployee = useCallback(async (id: string) => {
    setError(null);
    try {
      setDetail(await apiJson<EmployeeDetail>(`/api/attendance/reports/employee/${id}?month=${month}`));
    } catch (e) {
      setError(errMsg(e));
    }
  }, [month]);

  const provisional = data && "provisional" in data ? data.provisional : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Attendance reports</h1>
        <p className="text-sm text-slate-500">Figures are limited to the employees you are allowed to see.</p>
      </div>

      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-sm font-medium text-slate-700">Month
            <Input type="month" value={month} onChange={(e) => e.target.value && (setMonth(e.target.value), setDetail(null))} />
          </label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Employee name
            <Input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="space-y-1 text-sm font-medium text-slate-700">Type
            <select className={selectClass} value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="">All employees</option><option value="SELF">Self punch</option><option value="MANUAL">Manual</option>
            </select>
          </label>
          {(tab === "leave-register" || tab === "corrections") && (
            <label className="space-y-1 text-sm font-medium text-slate-700">Request status
              <select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option><option value="PENDING">Pending</option><option value="APPROVED">Approved</option>
                <option value="REJECTED">Rejected</option><option value="WITHDRAWN">Withdrawn</option>
                {tab === "leave-register" && <option value="CANCELLED">Cancelled</option>}
              </select>
            </label>
          )}
        </CardContent>
      </Card>

      <div role="tablist" className="flex gap-1 overflow-x-auto rounded-md bg-slate-100 p-1 text-sm">
        {TABS.filter((t) => !t.superAdminOnly || isSuperAdmin).map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => { setTab(t.id); setDetail(null); }}
            className={`whitespace-nowrap rounded px-3 py-1.5 font-medium max-md:min-h-11 ${tab === t.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <ErrorBanner message={error} />
      <div className="flex flex-wrap items-center gap-3">
        {provisional !== null && <ProvisionalBadge provisional={provisional} />}
        {tab === "monthly" && !detail && <ServerExport report="monthly" month={month} />}
        {tab === "daily" && <ServerExport report="daily" month={month} />}
      </div>

      {loading && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading report...</p>}

      {detail && (tab === "monthly" || tab === "daily") ? (
        <EmployeeDetailView detail={detail} onBack={() => setDetail(null)} />
      ) : data && !loading ? (
        <Card><CardContent className="p-4">
          {tab === "monthly" && <MonthlyTable report={data as MonthlyReport} onPick={openEmployee} />}
          {tab === "daily" && (
            <div className="space-y-3">
              <StatusLegend />
              <DailyGridTable report={data as DailyReport} onPick={openEmployee} />
            </div>
          )}
          {tab === "late-early" && <LateEarlyTable report={data as LateEarlyReport} month={month} />}
          {tab === "leave-register" && <LeaveRegisterTable report={data as LeaveRegister} month={month} />}
          {tab === "corrections" && <CorrectionsRegisterTable report={data as CorrectionRegister} month={month} />}
          {tab === "rejected-punches" && <RejectedPunchesTable report={data as RejectedPunches} />}
        </CardContent></Card>
      ) : null}
    </div>
  );
}

function MonthlyTable({ report, onPick }: { report: MonthlyReport; onPick: (id: string) => void }) {
  const heads = ["Employee", "Days", "Present", "Half", "Leave", "Hol", "WO", "Absent", "Incomplete", "Not entered", "Upcoming", "Late", "Early", "Very late", "Deductions", "Payable"];
  return (
    <Table>
      <TableHeader><TableRow>{heads.map((h) => <TableHead key={h} className="whitespace-nowrap px-3">{h}</TableHead>)}</TableRow></TableHeader>
      <TableBody>
        {report.rows.length === 0 && <TableRow><TableCell colSpan={heads.length} className="text-slate-500">No employees in scope.</TableCell></TableRow>}
        {report.rows.map((r) => (
          <TableRow key={r.employeeId}>
            <TableCell className="whitespace-nowrap px-3 font-medium">
              <button className="underline decoration-dotted" onClick={() => onPick(r.employeeId)}>{r.name}</button>
              {r.mode === "MANUAL" && <span className="ml-1 text-xs text-slate-500">(manual)</span>}
            </TableCell>
            {[r.calendarDays, r.present, r.halfDays, r.leave, r.holidays, r.weeklyOffs, r.absent, r.incomplete, r.notEntered, r.upcoming ?? 0, r.lateMarks, r.earlyMarks, r.veryLateDays, r.deductions, r.payableDays].map((v, i) => (
              <TableCell key={i} className="px-3">{v}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
