"use client";

import { statusTone } from "@/components/attendance/self/status-chip";
import { cn } from "@/lib/utils";
import type { DailyReport } from "./types";

export const STATUS_LEGEND: Array<[string, string]> = [
  ["P", "Present"], ["H", "Half Day"], ["L", "Leave"], ["HOL", "Holiday"], ["WO", "Weekly Off"],
  ["A", "Absent"], ["I", "Incomplete"], ["NE", "Not entered"], ["UP", "Upcoming"], ["-", "Not applicable"],
];

export function StatusLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600" aria-label="Status legend">
      {STATUS_LEGEND.map(([code, label]) => (
        <span key={code} className="inline-flex items-center gap-1.5">
          <span className={cn("inline-flex min-w-7 justify-center rounded px-1 py-0.5 font-semibold", statusTone(code))}>{code}</span>
          {label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="rounded bg-slate-800 px-1 py-0.5 text-[10px] font-semibold text-white">M</span>
        Manual log
      </span>
    </div>
  );
}

export function DailyGridTable({ report, onPick }: { report: DailyReport; onPick?: (employeeId: string) => void }) {
  return (
    <div className="w-full overflow-x-auto">
      <table className="w-max min-w-full border-collapse text-xs">
        <thead>
          <tr>
            <th className="sticky left-0 z-20 min-w-40 border-b border-emerald-100 bg-emerald-50 px-3 py-2 text-left font-medium text-emerald-800">Employee</th>
            {report.dates.map((d) => (
              <th key={d} className="border-b border-emerald-100 bg-emerald-50 px-1.5 py-2 text-center font-medium text-emerald-800">{Number(d.slice(8))}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.rows.length === 0 && (
            <tr><td className="p-4 text-slate-500" colSpan={report.dates.length + 1}>No employees in scope.</td></tr>
          )}
          {report.rows.map((r) => (
            <tr key={r.employeeId} className="border-b border-slate-100">
              <td className="sticky left-0 z-10 bg-white px-3 py-1.5 font-medium text-slate-800">
                {onPick ? (
                  <button className="text-left underline decoration-dotted" onClick={() => onPick(r.employeeId)}>{r.name}</button>
                ) : r.name}
                {r.mode === "MANUAL" && <span className="ml-1 text-[10px] text-slate-500">(manual)</span>}
              </td>
              {r.cells.map((c, i) => (
                <td key={i} className="p-0.5 text-center">
                  <span className={cn("inline-flex min-w-8 items-center justify-center gap-0.5 rounded px-1 py-1 font-semibold", statusTone(c.code))} title={report.dates[i]}>
                    {c.code}
                    {c.manual && <sup className="text-[9px]">M</sup>}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
