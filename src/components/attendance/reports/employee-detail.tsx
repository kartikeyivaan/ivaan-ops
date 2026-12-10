"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusChip } from "@/components/attendance/self/status-chip";
import { Button } from "@/components/ui/button";
import { fmtDate } from "@/components/attendance/requests/common";
import { ServerExport } from "./export-buttons";
import type { EmployeeDetail } from "./types";

export function EmployeeDetailView({ detail, onBack }: { detail: EmployeeDetail; onBack: () => void }) {
  const s = detail.summary;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Button variant="ghost" size="sm" onClick={onBack}>Back to list</Button>
          <h3 className="text-lg font-semibold text-slate-900">{detail.employee.name} - {detail.month}</h3>
        </div>
        <ServerExport report="employee" month={detail.month} employeeId={detail.employee.id} />
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-6">
        {[
          ["Present", s.present], ["Half days", s.halfDays], ["Leave", s.leave], ["Absent", s.absent],
          ["Late marks", s.lateMarks], ["Early marks", s.earlyMarks], ["Deductions", s.deductions], ["Payable days", s.payableDays],
        ].map(([k, v]) => (
          <div key={k as string} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <dt className="text-xs text-slate-500">{k}</dt><dd className="text-lg font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      <Table>
        <TableHeader>
          <TableRow><TableHead>Date</TableHead><TableHead>Status</TableHead><TableHead>IN</TableHead><TableHead>OUT</TableHead><TableHead>Worked</TableHead><TableHead>Remarks</TableHead><TableHead>Deduction</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {detail.days.map((d) => (
            <TableRow key={d.date}>
              <TableCell className="whitespace-nowrap">{fmtDate(d.date)} <span className="text-slate-400">{d.weekday}</span></TableCell>
              <TableCell><StatusChip label={d.statusLabel} code={d.code} manual={d.manual} /></TableCell>
              <TableCell>{d.in ?? "--"}</TableCell><TableCell>{d.out ?? "--"}</TableCell><TableCell className="whitespace-nowrap">{d.workedText}</TableCell>
              <TableCell className="min-w-44">{d.remark}</TableCell>
              <TableCell className="min-w-44">{d.deduction ? `${d.deduction.days} day: ${d.deduction.reason}` : ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="grid gap-6 lg:grid-cols-2">
        <Table>
          <TableHeader><TableRow><TableHead>Mark date</TableHead><TableHead>Type</TableHead><TableHead>Minutes</TableHead><TableHead>Running count</TableHead></TableRow></TableHeader>
          <TableBody>
            {detail.marks.length === 0 && <TableRow><TableCell colSpan={4} className="text-slate-500">No marks.</TableCell></TableRow>}
            {detail.marks.map((m, i) => (
              <TableRow key={i}><TableCell>{fmtDate(m.date)}</TableCell><TableCell>{m.type === "LATE" ? "Late" : "Early"}</TableCell><TableCell>{m.minutes}</TableCell><TableCell>{m.runningCount}</TableCell></TableRow>
            ))}
          </TableBody>
        </Table>
        <Table>
          <TableHeader><TableRow><TableHead>Deduction date</TableHead><TableHead>Days</TableHead><TableHead>Reason</TableHead></TableRow></TableHeader>
          <TableBody>
            {detail.deductions.length === 0 && <TableRow><TableCell colSpan={3} className="text-slate-500">No deductions.</TableCell></TableRow>}
            {detail.deductions.map((d, i) => (
              <TableRow key={i}><TableCell>{d.date ? fmtDate(d.date) : "Month"}</TableCell><TableCell>{d.days}</TableCell><TableCell>{d.reason}</TableCell></TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
