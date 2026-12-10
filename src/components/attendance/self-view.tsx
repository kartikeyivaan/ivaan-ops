"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { ErrorBanner, ProvisionalBadge, apiJson, errMsg, fmtDate, istToday } from "@/components/attendance/requests/common";
import { StatusChip } from "@/components/attendance/self/status-chip";
import type { MySummaryData } from "@/components/attendance/self/types";

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-xl font-semibold text-slate-900">{value}</p>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

const KIND_LABEL: Record<string, string> = {
  ABSENT: "Absent",
  HALF_DAY: "Half day",
  INCOMPLETE: "Incomplete day",
  PENALTY: "Late/early penalty",
};

export function SelfView() {
  const [month, setMonth] = useState(istToday().slice(0, 7));
  const [data, setData] = useState<MySummaryData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (m: string) => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiJson<MySummaryData>(`/api/attendance/my-summary?month=${m}`));
    } catch (e) {
      setData(null);
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(month);
  }, [load, month]);

  const reqLinks = (date: string) => (
    <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <Link className="text-emerald-700 underline" href={`/attendance/requests?date=${date}`}>Raise correction</Link>
      <Link className="text-emerald-700 underline" href={`/attendance/requests?date=${date}&kind=leave`}>Apply leave</Link>
    </span>
  );

  return (
    <div className="mt-8 space-y-4 border-t border-slate-200 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-slate-900">My attendance</h2>
          {data && <ProvisionalBadge provisional={data.provisional} />}
        </div>
        <div className="flex items-center gap-3">
          <Link href="/attendance/requests" className="text-sm text-emerald-700 underline">My requests</Link>
          <Input type="month" aria-label="Month" className="w-44" value={month} max={istToday().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </div>
      </div>

      <ErrorBanner message={error} />
      {loading && !data && (
        <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading...</p>
      )}

      {data && (
        <>
          {data.today && (
            <Card>
              <CardHeader><CardTitle className="text-base">Today, {fmtDate(data.today.date)}</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip label={data.today.statusLabel} />
                  <span>IN {data.today.in ?? "--"}</span>
                  <span>OUT {data.today.out ?? "--"}</span>
                  <span>Worked {data.today.workedText}</span>
                </div>
                {data.today.flags.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {data.today.flags.map((f) => <Badge key={f} variant="warning">{f}</Badge>)}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Payable days {data.payable.provisional ? "(Provisional)" : ""}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Calendar days" value={String(data.payable.calendarDays)} />
                <Stat label="Paid days" value={String(data.payable.paidDays)} hint={`plus ${data.payable.halfDayCredit} for half days`} />
                <Stat label="Total deductions" value={String(data.payable.totalDeductions)} />
                <Stat
                  label={data.payable.provisional ? "Projected payable days" : "Payable days"}
                  value={String(data.payable.projectedPayableDays)}
                  hint={
                    data.payable.provisional
                      ? data.payable.upcomingDays > 0
                        ? `Includes ${data.payable.upcomingDays} upcoming day${data.payable.upcomingDays === 1 ? "" : "s"} assumed paid. Can change until the month is finalized`
                        : "Can change until the month is finalized"
                      : undefined
                  }
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Late and early marks ({data.marks.length})</CardTitle>
              <p className="text-sm text-slate-500">Every {data.marksPerPenalty} marks in a month leads to a deduction.</p>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead>Minutes</TableHead><TableHead>Count</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {data.marks.length === 0 && <TableRow><TableCell colSpan={4} className="text-slate-500">No marks this month.</TableCell></TableRow>}
                  {data.marks.map((m) => (
                    <TableRow key={`${m.date}-${m.type}`}>
                      <TableCell className="whitespace-nowrap">{fmtDate(m.date)}</TableCell>
                      <TableCell>{m.type === "LATE" ? "Late" : "Early"}</TableCell>
                      <TableCell>{m.minutes} min</TableCell>
                      <TableCell>
                        {m.label}{m.triggersPenalty ? <Badge variant="danger" className="ml-2">Penalty applied</Badge> : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Deductions (total {data.totalDeducted} days)</CardTitle></CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead>Days</TableHead><TableHead>Reason</TableHead><TableHead>Dispute</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {data.deductions.length === 0 && <TableRow><TableCell colSpan={5} className="text-slate-500">No deductions.</TableCell></TableRow>}
                  {data.deductions.map((d, i) => (
                    <TableRow key={i}>
                      <TableCell className="whitespace-nowrap">{d.date ? fmtDate(d.date) : "Month"}</TableCell>
                      <TableCell>{KIND_LABEL[d.kind] ?? d.kind}</TableCell>
                      <TableCell>{d.days}</TableCell>
                      <TableCell className="min-w-48">{d.reason}</TableCell>
                      <TableCell>{d.date ? reqLinks(d.date.slice(0, 10)) : null}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Daily record</CardTitle></CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead><TableHead>Status</TableHead><TableHead>IN</TableHead><TableHead>OUT</TableHead>
                    <TableHead>Worked</TableHead><TableHead>Remarks</TableHead><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.days.map((d) => (
                    <TableRow key={d.date}>
                      <TableCell className="whitespace-nowrap">{fmtDate(d.date)} <span className="text-slate-400">{d.weekday}</span></TableCell>
                      <TableCell><StatusChip label={d.statusLabel} code={d.code} manual={d.manual} /></TableCell>
                      <TableCell>{d.in ?? "--"}</TableCell>
                      <TableCell>{d.out ?? "--"}</TableCell>
                      <TableCell className="whitespace-nowrap">{d.workedText}</TableCell>
                      <TableCell className="min-w-44">{d.remark || ""}</TableCell>
                      <TableCell>{d.status === "NOT_APPLICABLE" ? null : reqLinks(d.date)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
