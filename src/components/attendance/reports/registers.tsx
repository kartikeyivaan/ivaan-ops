"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CORRECTION_TYPES, DAY_PARTS, LEAVE_CATEGORIES, RequestStatusBadge, fmtDate, fmtIstDateTime, dateOnly } from "@/components/attendance/requests/common";
import { LocalExport } from "./local-export";
import type { CorrectionRegister, LateEarlyReport, LeaveRegister, RejectedPunches } from "./types";

function Empty({ cols }: { cols: number }) {
  return <TableRow><TableCell colSpan={cols} className="text-slate-500">No records for this period.</TableCell></TableRow>;
}

export function LateEarlyTable({ report, month }: { report: LateEarlyReport; month: string }) {
  return (
    <div className="space-y-6">
      <LocalExport
        name={`attendance-late-early-${month}`}
        headers={["Employee", "Date", "Type", "Expected", "Actual", "Minutes", "Running count"]}
        rows={report.rows.map((r) => [r.name, r.date, r.type, r.expectedTime, r.actualTime, r.minutes, r.runningCount])}
      />
      <Table>
        <TableHeader>
          <TableRow><TableHead>Employee</TableHead><TableHead>Late marks</TableHead><TableHead>Early marks</TableHead><TableHead>Total</TableHead><TableHead>Very late days</TableHead><TableHead>Penalty days</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {report.totals.length === 0 && <Empty cols={6} />}
          {report.totals.map((t) => (
            <TableRow key={t.employeeId}>
              <TableCell className="font-medium">{t.name}</TableCell><TableCell>{t.lateMarks}</TableCell><TableCell>{t.earlyMarks}</TableCell>
              <TableCell>{t.totalMarks}</TableCell><TableCell>{t.veryLateDays}</TableCell><TableCell>{t.penaltyDays}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Table>
        <TableHeader>
          <TableRow><TableHead>Date</TableHead><TableHead>Employee</TableHead><TableHead>Type</TableHead><TableHead>Expected</TableHead><TableHead>Actual</TableHead><TableHead>Minutes</TableHead><TableHead>Running count</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {report.rows.length === 0 && <Empty cols={7} />}
          {report.rows.map((r, i) => (
            <TableRow key={i}>
              <TableCell className="whitespace-nowrap">{fmtDate(r.date)}</TableCell><TableCell>{r.name}</TableCell>
              <TableCell>{r.type === "LATE" ? "Late" : "Early"}</TableCell><TableCell>{r.expectedTime ?? "--"}</TableCell>
              <TableCell>{r.actualTime ?? "--"}</TableCell><TableCell>{r.minutes}</TableCell><TableCell>{r.runningCount}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function LeaveRegisterTable({ report, month }: { report: LeaveRegister; month: string }) {
  return (
    <div className="space-y-4">
      <LocalExport
        name={`attendance-leave-register-${month}`}
        headers={["Employee", "From", "To", "Part", "Category", "Reason", "Status", "Approver", "Comment"]}
        rows={report.rows.map((r) => [r.employeeName, dateOnly(r.fromDate), dateOnly(r.toDate), r.dayPart, r.category, r.reason, r.status, r.approverName, r.decisionComment])}
      />
      <Table>
        <TableHeader>
          <TableRow><TableHead>Employee</TableHead><TableHead>Dates</TableHead><TableHead>Part</TableHead><TableHead>Category</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead>Approver</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {report.rows.length === 0 && <Empty cols={7} />}
          {report.rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-medium">{r.employeeName}</TableCell>
              <TableCell className="whitespace-nowrap">{fmtDate(r.fromDate)}{dateOnly(r.fromDate) !== dateOnly(r.toDate) ? ` to ${fmtDate(r.toDate)}` : ""}</TableCell>
              <TableCell>{DAY_PARTS[r.dayPart] ?? r.dayPart}</TableCell><TableCell>{LEAVE_CATEGORIES[r.category] ?? r.category}</TableCell>
              <TableCell className="min-w-48">{r.reason}</TableCell><TableCell><RequestStatusBadge status={r.status} /></TableCell>
              <TableCell className="min-w-36">{r.approverName ?? "--"}{r.decisionComment ? `: ${r.decisionComment}` : ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function CorrectionsRegisterTable({ report, month }: { report: CorrectionRegister; month: string }) {
  return (
    <div className="space-y-4">
      <LocalExport
        name={`attendance-corrections-${month}`}
        headers={["Employee", "Date", "Type", "Original IN", "Original OUT", "Proposed IN", "Proposed OUT", "Approved IN", "Approved OUT", "Reason", "Status", "Approver", "Comment"]}
        rows={report.rows.map((r) => [r.employeeName, r.date, r.type, r.originalIn, r.originalOut, r.proposedIn, r.proposedOut, r.approvedIn, r.approvedOut, r.reason, r.status, r.approverName, r.decisionComment])}
      />
      <Table>
        <TableHeader>
          <TableRow><TableHead>Employee</TableHead><TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead>Original</TableHead><TableHead>Proposed</TableHead><TableHead>Approved</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead>Approver</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {report.rows.length === 0 && <Empty cols={9} />}
          {report.rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-medium">{r.employeeName}</TableCell><TableCell className="whitespace-nowrap">{fmtDate(r.date)}</TableCell>
              <TableCell>{CORRECTION_TYPES[r.type] ?? r.type}</TableCell>
              <TableCell className="whitespace-nowrap">{r.originalIn ?? "--"} / {r.originalOut ?? "--"}</TableCell>
              <TableCell className="whitespace-nowrap">{r.proposedIn ?? "--"} / {r.proposedOut ?? "--"}</TableCell>
              <TableCell className="whitespace-nowrap">{r.approvedIn ?? "--"} / {r.approvedOut ?? "--"}</TableCell>
              <TableCell className="min-w-48">{r.reason}</TableCell><TableCell><RequestStatusBadge status={r.status} /></TableCell>
              <TableCell className="min-w-36">{r.approverName ?? "--"}{r.decisionComment ? `: ${r.decisionComment}` : ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function RejectedPunchesTable({ report }: { report: RejectedPunches }) {
  return (
    <div className="space-y-4">
      <LocalExport
        name={`attendance-rejected-punches-${report.month}`}
        headers={["Employee", "Time (IST)", "Failed check", "Reason", "IP", "Distance (m)", "Accuracy (m)"]}
        rows={report.rows.map((r) => [r.employeeName, fmtIstDateTime(r.at), r.failedCheck, r.reason, r.ip, r.distanceM, r.accuracyM])}
      />
      <Table>
        <TableHeader>
          <TableRow><TableHead>Employee</TableHead><TableHead>Time (IST)</TableHead><TableHead>Failed check</TableHead><TableHead>Reason</TableHead><TableHead>IP</TableHead><TableHead>Distance</TableHead><TableHead>Accuracy</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {report.rows.length === 0 && <Empty cols={7} />}
          {report.rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-medium">{r.employeeName}</TableCell><TableCell className="whitespace-nowrap">{fmtIstDateTime(r.at)}</TableCell>
              <TableCell>{r.failedCheck}</TableCell><TableCell className="min-w-48">{r.reason}</TableCell><TableCell>{r.ip ?? "--"}</TableCell>
              <TableCell>{r.distanceM != null ? `${Math.round(r.distanceM)} m` : "--"}</TableCell>
              <TableCell>{r.accuracyM != null ? `${Math.round(r.accuracyM)} m` : "--"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
