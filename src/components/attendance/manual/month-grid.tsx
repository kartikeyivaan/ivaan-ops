"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import {
  DayCell,
  RemarkBadges,
  computeRemarks,
  InlineError,
  InlineNotice,
  STATUS_OPTIONS,
  StatusChoice,
  apiFetch,
  apiToChoice,
  choiceToApi,
  daysBetween,
  errorWithDetails,
  formatDate,
  istToday,
  selectClass,
  useRules,
  weekdayOf,
} from "./shared";

/** Month-grid cell: the day cell plus the shift effective on that date. */
type GridCell = DayCell & { shiftStart?: string; shiftEnd?: string };

interface GridResponse {
  month: string;
  monthFinalized: boolean;
  days: string[];
  holidays: Array<{ date: string; name: string }>;
  notEnteredCount: number;
  employees: Array<{ employeeId: string; name: string; employeeCode: string | null; cells: GridCell[] }>;
}

type Code = "P" | "H" | "L" | "HOL" | "WO" | "A" | "NE";

function codeOf(cell: DayCell): Code {
  if (cell.state === "HOLIDAY") return "HOL";
  if (cell.state === "WEEKLY_OFF") return "WO";
  if (cell.state === "NOT_ENTERED") return "NE";
  const e = cell.entry!;
  if (e.status === "PRESENT") return "P";
  if (e.status === "ABSENT") return "A";
  return e.dayPart === "FULL_DAY" ? "L" : "H";
}

const CODE_STYLE: Record<Code, string> = {
  P: "bg-emerald-100 text-emerald-800",
  H: "bg-sky-100 text-sky-800",
  L: "bg-blue-100 text-blue-800",
  HOL: "bg-violet-100 text-violet-800",
  WO: "bg-slate-200 text-slate-600",
  A: "bg-red-100 text-red-800",
  NE: "bg-white text-red-700 ring-1 ring-inset ring-red-400",
};

const LEGEND: Array<{ code: Code; label: string }> = [
  { code: "P", label: "Present" },
  { code: "H", label: "Half-day leave" },
  { code: "L", label: "Full-day leave" },
  { code: "HOL", label: "Holiday" },
  { code: "WO", label: "Weekly off" },
  { code: "A", label: "Absent" },
  { code: "NE", label: "Not entered" },
];

function currentMonth() {
  return istToday().slice(0, 7);
}

export function MonthGrid({ initialMonth }: { initialMonth?: string }) {
  const [month, setMonth] = React.useState(initialMonth ?? currentMonth());
  const [grid, setGrid] = React.useState<GridResponse | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<{
    employeeId: string;
    name: string;
    cell: GridCell;
  } | null>(null);

  React.useEffect(() => {
    if (initialMonth) setMonth(initialMonth);
  }, [initialMonth]);

  const load = React.useCallback(async (m: string) => {
    setLoading(true);
    setError(null);
    const res = await apiFetch<GridResponse>(`/api/attendance/month-grid?month=${m}`);
    setLoading(false);
    if (!res.ok) {
      setGrid(null);
      setError(res.error.message);
      return;
    }
    setGrid(res.data);
  }, []);

  React.useEffect(() => {
    if (/^\d{4}-\d{2}$/.test(month)) void load(month);
  }, [month, load]);

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <div className="space-y-1">
            <Label htmlFor="mg-month">Month</Label>
            <Input id="mg-month" type="month" className="w-44" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </div>
          {grid && (
            <div className="text-sm text-slate-600">
              {grid.monthFinalized ? (
                <span className="font-medium text-amber-700">Finalized (locked)</span>
              ) : (
                <span className="font-medium text-emerald-700">Open</span>
              )}
              {grid.notEnteredCount > 0 && (
                <span className="ml-3 font-medium text-red-700">{grid.notEnteredCount} not entered</span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2 text-xs" aria-label="Legend">
        {LEGEND.map((l) => (
          <span key={l.code} className="inline-flex items-center gap-1.5">
            <span className={`inline-flex h-6 min-w-8 items-center justify-center rounded px-1 font-semibold ${CODE_STYLE[l.code]}`}>
              {l.code}
            </span>
            {l.label}
          </span>
        ))}
      </div>

      <InlineError message={error} />
      <InlineNotice message={notice} />

      <Card>
        <CardContent className="overflow-x-auto p-0">
          {loading && <div className="p-6 text-center text-sm text-slate-500">Loading...</div>}
          {!loading && grid && grid.employees.length === 0 && (
            <div className="p-6 text-center text-sm text-slate-500">No Manual employees for this month.</div>
          )}
          {!loading && grid && grid.employees.length > 0 && (
            <table className="min-w-full border-collapse text-xs">
              <thead>
                <tr>
                  <th className="sticky left-0 z-20 min-w-40 border-b border-emerald-100 bg-emerald-50 px-3 py-2 text-left font-medium text-emerald-800">
                    Employee
                  </th>
                  {grid.days.map((d) => (
                    <th
                      key={d}
                      className="min-w-10 border-b border-emerald-100 bg-emerald-50 px-1 py-1 text-center font-medium text-emerald-800"
                      title={`${weekdayOf(d)} ${formatDate(d)}`}
                    >
                      <div>{Number(d.slice(8))}</div>
                      <div className="text-[10px] font-normal">{weekdayOf(d).slice(0, 2)}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.employees.map((emp) => {
                  const byDate = new Map(emp.cells.map((c) => [c.date, c]));
                  return (
                    <tr key={emp.employeeId} className="border-b border-slate-100">
                      <td className="sticky left-0 z-10 bg-white px-3 py-1.5 font-medium text-slate-900">
                        {emp.name}
                        {emp.employeeCode && <span className="ml-1 text-slate-500">({emp.employeeCode})</span>}
                      </td>
                      {grid.days.map((d) => {
                        const cell = byDate.get(d);
                        if (!cell) return <td key={d} className="px-1 py-1 text-center text-slate-300">-</td>;
                        const code = codeOf(cell);
                        const canEdit = cell.editable && !grid.monthFinalized;
                        return (
                          <td key={d} className="px-0.5 py-0.5 text-center">
                            <button
                              type="button"
                              disabled={!canEdit}
                              onClick={() => setEditing({ employeeId: emp.employeeId, name: emp.name, cell })}
                              title={cell.holidayName ?? `${emp.name}, ${formatDate(d)}`}
                              aria-label={`${emp.name} ${formatDate(d)} ${code}`}
                              className={`inline-flex h-8 min-w-9 items-center justify-center rounded px-1 font-semibold ${CODE_STYLE[code]} ${canEdit ? "cursor-pointer hover:brightness-95" : "cursor-default"}`}
                            >
                              {code}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {editing && (
        <CellEditor
          employeeId={editing.employeeId}
          name={editing.name}
          cell={editing.cell}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setNotice("Entry saved.");
            void load(month);
          }}
        />
      )}
    </div>
  );
}

function CellEditor({
  employeeId,
  name,
  cell,
  onClose,
  onSaved,
}: {
  employeeId: string;
  name: string;
  cell: GridCell;
  onClose: () => void;
  onSaved: () => void;
}) {
  const rules = useRules();
  const e = cell.entry;
  const [status, setStatus] = React.useState<StatusChoice>(e ? apiToChoice(e.status, e.dayPart) : "");
  const [inTime, setInTime] = React.useState(e?.inTime ?? "");
  const [outTime, setOutTime] = React.useState(e?.outTime ?? "");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const isEdit = cell.state === "ENTERED";
  const isOld = daysBetween(cell.date, istToday()) > rules.correctionWindowDays;
  const needReason = isEdit || isOld;
  const api = choiceToApi(status);
  const remarks =
    api?.status === "PRESENT"
      ? computeRemarks(inTime, outTime, cell.shiftStart, cell.shiftEnd, rules)
      : { late: 0, veryLate: 0, early: 0 };

  async function save() {
    setError(null);
    if (!api) return setError("Choose a status.");
    if (api.status === "PRESENT" && (!inTime || !outTime)) return setError("Present needs both IN and OUT time.");
    if (needReason && !reason.trim()) return setError("A reason is required for edits and old entries.");
    setBusy(true);
    const res = await apiFetch("/api/attendance/daily-sheet", {
      method: "PUT",
      body: {
        date: cell.date,
        entries: [
          {
            employeeId,
            ...api,
            inTime: api.status === "PRESENT" ? inTime : null,
            outTime: api.status === "PRESENT" ? outTime : null,
            reason: reason.trim() || null,
          },
        ],
      },
    });
    setBusy(false);
    if (!res.ok) return setError(errorWithDetails(res.error));
    onSaved();
  }

  return (
    <Modal onClose={onClose} size="sm">
      <ModalHeader title={name} description={`${weekdayOf(cell.date)} ${formatDate(cell.date)}`} onClose={onClose} />
      <ModalBody className="space-y-3">
        <div className="space-y-1">
          <Label>Status</Label>
          <select className={selectClass} value={status} onChange={(ev) => setStatus(ev.target.value as StatusChoice)}>
            <option value="">{cell.state === "NOT_ENTERED" ? "Not entered" : "Select"}</option>
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        {api?.status === "PRESENT" && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>IN time</Label>
              <Input type="time" value={inTime} onChange={(ev) => setInTime(ev.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>OUT time</Label>
              <Input type="time" value={outTime} onChange={(ev) => setOutTime(ev.target.value)} />
            </div>
            {cell.shiftStart && cell.shiftEnd && (
              <div className="col-span-2 text-xs text-slate-500">
                Shift {cell.shiftStart} - {cell.shiftEnd}
              </div>
            )}
            <div className="col-span-2">
              <RemarkBadges remarks={remarks} />
            </div>
          </div>
        )}
        <div className="space-y-1">
          <Label>Reason{needReason ? " (required)" : ""}</Label>
          <Input value={reason} maxLength={500} onChange={(ev) => setReason(ev.target.value)} />
          {e?.reason && <div className="text-xs text-slate-500">Current reason: {e.reason}</div>}
        </div>
        <InlineError message={error} />
      </ModalBody>
      <ModalFooter className="justify-end py-3">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" onClick={save} disabled={busy}>
          {busy ? "Saving..." : "Save"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
