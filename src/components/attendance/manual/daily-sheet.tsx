"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DayCell,
  InlineError,
  InlineNotice,
  RemarkBadges,
  STATUS_OPTIONS,
  StatusChoice,
  apiFetch,
  apiToChoice,
  choiceToApi,
  computeRemarks,
  daysBetween,
  addDays,
  errorWithDetails,
  formatDate,
  istToday,
  selectClass,
  useRules,
  weekdayOf,
} from "./shared";

interface SheetRow extends DayCell {
  employeeId: string;
  name: string;
  employeeCode: string | null;
  shiftStart?: string;
  shiftEnd?: string;
}

interface SheetResponse {
  date: string;
  monthFinalized: boolean;
  rows: SheetRow[];
}

interface Draft {
  status: StatusChoice;
  inTime: string;
  outTime: string;
  reason: string;
  dirty: boolean;
}

function draftFromRow(row: SheetRow): Draft {
  const e = row.entry;
  return {
    status: e ? apiToChoice(e.status, e.dayPart) : "",
    inTime: e?.inTime ?? "",
    outTime: e?.outTime ?? "",
    reason: "",
    dirty: false,
  };
}

export function DailySheet({
  initialDate,
  onOpenMonth,
}: {
  initialDate?: string;
  onOpenMonth?: (month: string) => void;
}) {
  const rules = useRules();
  const [date, setDate] = React.useState(initialDate ?? istToday());
  const [sheet, setSheet] = React.useState<SheetResponse | null>(null);
  const [drafts, setDrafts] = React.useState<Record<string, Draft>>({});
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [showBulk, setShowBulk] = React.useState(false);

  React.useEffect(() => {
    if (initialDate) setDate(initialDate);
  }, [initialDate]);

  const load = React.useCallback(async (d: string) => {
    setLoading(true);
    setError(null);
    const res = await apiFetch<SheetResponse>(`/api/attendance/daily-sheet?date=${d}`);
    setLoading(false);
    if (!res.ok) {
      setSheet(null);
      setError(res.error.message);
      return;
    }
    setSheet(res.data);
    const next: Record<string, Draft> = {};
    for (const r of res.data.rows) next[r.employeeId] = draftFromRow(r);
    setDrafts(next);
    setSelected(new Set());
  }, []);

  React.useEffect(() => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) void load(date);
  }, [date, load]);

  const today = istToday();
  const isOld = daysBetween(date, today) > rules.correctionWindowDays;

  function patch(id: string, p: Partial<Draft>) {
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...p, dirty: true } }));
    setNotice(null);
  }

  const editableRows = (sheet?.rows ?? []).filter((r) => r.editable);
  const dirtyRows = editableRows.filter((r) => drafts[r.employeeId]?.dirty);

  function reasonNeeded(row: SheetRow) {
    return isOld || row.state === "ENTERED";
  }

  async function saveAll() {
    setError(null);
    setNotice(null);
    const entries = [];
    for (const row of dirtyRows) {
      const d = drafts[row.employeeId];
      const api = choiceToApi(d.status);
      if (!api) continue;
      if (api.status === "PRESENT" && (!d.inTime || !d.outTime)) {
        setError(`${row.name}: Present needs both IN and OUT time.`);
        return;
      }
      if (reasonNeeded(row) && !d.reason.trim()) {
        setError(
          `${row.name}: a reason is required ${row.state === "ENTERED" ? "to edit an entry" : "for entries older than the correction window"}.`,
        );
        return;
      }
      entries.push({
        employeeId: row.employeeId,
        ...api,
        inTime: api.status === "PRESENT" ? d.inTime : null,
        outTime: api.status === "PRESENT" ? d.outTime : null,
        reason: d.reason.trim() || null,
      });
    }
    if (!entries.length) {
      setError("Nothing to save. Choose a status for at least one employee.");
      return;
    }
    setSaving(true);
    const res = await apiFetch<{ saved: unknown[] }>("/api/attendance/daily-sheet", {
      method: "PUT",
      body: { date, entries },
    });
    setSaving(false);
    if (!res.ok) {
      const who = (res.error.details as { employeeId?: string } | undefined)?.employeeId;
      const name = sheet?.rows.find((r) => r.employeeId === who)?.name;
      setError(name ? `${name}: ${errorWithDetails(res.error)}` : errorWithDetails(res.error));
      return;
    }
    setNotice(`Saved ${res.data.saved.length} ${res.data.saved.length === 1 ? "entry" : "entries"}.`);
    await load(date);
  }

  const notEnteredCount = (sheet?.rows ?? []).filter((r) => r.state === "NOT_ENTERED").length;
  const allSelected = editableRows.length > 0 && editableRows.every((r) => selected.has(r.employeeId));

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <div className="space-y-1">
            <Label htmlFor="ds-date">Date</Label>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setDate(addDays(date, -1))}>
                Prev
              </Button>
              <Input id="ds-date" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-44" />
              <Button type="button" variant="outline" size="sm" onClick={() => setDate(addDays(date, 1))}>
                Next
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setDate(today)}>
                Today
              </Button>
            </div>
          </div>
          <div className="text-sm text-slate-600">
            {weekdayOf(date)} {formatDate(date)}
            {notEnteredCount > 0 && (
              <span className="ml-3 font-medium text-red-700">{notEnteredCount} not entered</span>
            )}
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setShowBulk((v) => !v)} disabled={!sheet}>
              {showBulk ? "Hide bulk fill" : "Bulk fill"}
            </Button>
            <Button type="button" onClick={saveAll} disabled={saving || !dirtyRows.length}>
              {saving ? "Saving..." : `Save all${dirtyRows.length ? ` (${dirtyRows.length})` : ""}`}
            </Button>
          </div>
        </CardContent>
      </Card>

      {sheet?.monthFinalized && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          This month is finalized, so entries are locked.
          {onOpenMonth && (
            <button type="button" className="ml-2 underline" onClick={() => onOpenMonth(date.slice(0, 7))}>
              Open month lock
            </button>
          )}
        </div>
      )}
      {isOld && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          This date is older than {rules.correctionWindowDays} days. A reason is required for each entry.
        </div>
      )}
      <InlineError message={error} />
      <InlineNotice message={notice} />

      {showBulk && sheet && (
        <BulkFill
          date={date}
          rows={sheet.rows}
          selected={selected}
          isOldDefault={isOld}
          onDone={() => load(date)}
        />
      )}

      <Card>
        <CardContent className="p-0">
          <Table className="min-w-[860px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={allSelected}
                    onChange={(e) =>
                      setSelected(e.target.checked ? new Set(editableRows.map((r) => r.employeeId)) : new Set())
                    }
                  />
                </TableHead>
                <TableHead>Employee</TableHead>
                <TableHead>Shift</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>IN</TableHead>
                <TableHead>OUT</TableHead>
                <TableHead>Remarks</TableHead>
                <TableHead>Reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-slate-500">
                    Loading...
                  </TableCell>
                </TableRow>
              )}
              {!loading && sheet && sheet.rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-slate-500">
                    No Manual employees to enter for this date.
                  </TableCell>
                </TableRow>
              )}
              {!loading &&
                sheet?.rows.map((row) => {
                  const d = drafts[row.employeeId];
                  const readOnly = row.state === "WEEKLY_OFF" || row.state === "HOLIDAY";
                  const notEntered = row.state === "NOT_ENTERED" && !d?.dirty;
                  const api = d ? choiceToApi(d.status) : null;
                  const remarks =
                    api?.status === "PRESENT"
                      ? computeRemarks(d.inTime, d.outTime, row.shiftStart, row.shiftEnd, rules)
                      : { late: 0, veryLate: 0, early: 0 };
                  return (
                    <TableRow
                      key={row.employeeId}
                      className={
                        notEntered
                          ? "bg-red-50 hover:bg-red-50"
                          : readOnly
                            ? "bg-slate-50 text-slate-500 hover:bg-slate-50"
                            : undefined
                      }
                    >
                      <TableCell className="py-2">
                        {row.editable && (
                          <input
                            type="checkbox"
                            aria-label={`Select ${row.name}`}
                            checked={selected.has(row.employeeId)}
                            onChange={(e) =>
                              setSelected((prev) => {
                                const n = new Set(prev);
                                if (e.target.checked) n.add(row.employeeId);
                                else n.delete(row.employeeId);
                                return n;
                              })
                            }
                          />
                        )}
                      </TableCell>
                      <TableCell className="py-2">
                        <div className="font-medium text-slate-900">{row.name}</div>
                        {row.employeeCode && <div className="text-xs text-slate-500">{row.employeeCode}</div>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap py-2 text-xs text-slate-500">
                        {row.shiftStart && row.shiftEnd ? `${row.shiftStart} - ${row.shiftEnd}` : "-"}
                      </TableCell>
                      {readOnly ? (
                        <TableCell colSpan={5} className="py-2">
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700">
                            {row.state === "HOLIDAY" ? `Holiday: ${row.holidayName ?? ""}` : "Weekly off"}
                          </span>
                          <span className="ml-2 text-xs">Filled automatically</span>
                        </TableCell>
                      ) : (
                        <>
                          <TableCell className="py-2">
                            <select
                              className={selectClass}
                              aria-label={`Status for ${row.name}`}
                              value={d?.status ?? ""}
                              disabled={!row.editable}
                              onChange={(e) => patch(row.employeeId, { status: e.target.value as StatusChoice })}
                            >
                              <option value="">{row.state === "NOT_ENTERED" ? "Not entered" : "Select"}</option>
                              {STATUS_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                            {notEntered && <div className="mt-1 text-xs font-semibold text-red-700">Not entered</div>}
                          </TableCell>
                          <TableCell className="py-2">
                            <Input
                              type="time"
                              className="w-32"
                              aria-label={`IN time for ${row.name}`}
                              value={d?.inTime ?? ""}
                              disabled={!row.editable || api?.status !== "PRESENT"}
                              onChange={(e) => patch(row.employeeId, { inTime: e.target.value })}
                            />
                          </TableCell>
                          <TableCell className="py-2">
                            <Input
                              type="time"
                              className="w-32"
                              aria-label={`OUT time for ${row.name}`}
                              value={d?.outTime ?? ""}
                              disabled={!row.editable || api?.status !== "PRESENT"}
                              onChange={(e) => patch(row.employeeId, { outTime: e.target.value })}
                            />
                          </TableCell>
                          <TableCell className="py-2">
                            <RemarkBadges remarks={remarks} />
                          </TableCell>
                          <TableCell className="py-2">
                            <Input
                              className="min-w-48"
                              aria-label={`Reason for ${row.name}`}
                              placeholder={d && reasonNeeded(row) ? "Reason (required)" : "Reason (optional)"}
                              value={d?.reason ?? ""}
                              disabled={!row.editable}
                              maxLength={500}
                              onChange={(e) => patch(row.employeeId, { reason: e.target.value })}
                            />
                            {row.entry?.reason && !d?.dirty && (
                              <div className="mt-1 text-xs text-slate-500">Saved: {row.entry.reason}</div>
                            )}
                          </TableCell>
                        </>
                      )}
                    </TableRow>
                  );
                })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function BulkFill({
  date,
  rows,
  selected,
  isOldDefault,
  onDone,
}: {
  date: string;
  rows: SheetRow[];
  selected: Set<string>;
  isOldDefault: boolean;
  onDone: () => void;
}) {
  const [from, setFrom] = React.useState(date);
  const [to, setTo] = React.useState(date);
  const [status, setStatus] = React.useState<StatusChoice>("PRESENT");
  const [inTime, setInTime] = React.useState("10:00");
  const [outTime, setOutTime] = React.useState("18:30");
  const [reason, setReason] = React.useState("");
  const [overwrite, setOverwrite] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{
    saved: number;
    skipped: Array<{ employeeId: string; date: string; message: string }>;
  } | null>(null);

  React.useEffect(() => {
    setFrom(date);
    setTo(date);
  }, [date]);

  const names = new Map(rows.map((r) => [r.employeeId, r.name]));

  async function run() {
    setError(null);
    setResult(null);
    const api = choiceToApi(status);
    if (!api) return setError("Choose a status.");
    if (!selected.size) return setError("Select employees in the table first.");
    if (to < from) return setError("The end date must be on or after the start date.");
    const dates: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
    if (dates.length > 62) return setError("Choose at most 62 dates.");
    if (api.status === "PRESENT" && (!inTime || !outTime)) return setError("Present needs IN and OUT time.");
    if ((overwrite || isOldDefault || from < date) && !reason.trim()) {
      return setError("A reason is required when overwriting or filling old dates.");
    }
    setBusy(true);
    const res = await apiFetch<{ saved: number; skipped: Array<{ employeeId: string; date: string; message: string }> }>(
      "/api/attendance/daily-sheet",
      {
        method: "PUT",
        body: {
          bulk: {
            employeeIds: Array.from(selected),
            dates,
            ...api,
            inTime: api.status === "PRESENT" ? inTime : null,
            outTime: api.status === "PRESENT" ? outTime : null,
            reason: reason.trim() || null,
            overwrite,
          },
        },
      },
    );
    setBusy(false);
    if (!res.ok) return setError(errorWithDetails(res.error));
    setResult(res.data);
    onDone();
  }

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="text-sm font-medium text-slate-900">
          Bulk fill: {selected.size} employee{selected.size === 1 ? "" : "s"} selected (tick rows in the table)
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <Label>From date</Label>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>To date</Label>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>Status</Label>
            <select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value as StatusChoice)}>
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {status === "PRESENT" && (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label>IN</Label>
                <Input type="time" value={inTime} onChange={(e) => setInTime(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>OUT</Label>
                <Input type="time" value={outTime} onChange={(e) => setOutTime(e.target.value)} />
              </div>
            </div>
          )}
          <div className="space-y-1 sm:col-span-2">
            <Label>Reason</Label>
            <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="Required for old dates or overwrite" />
          </div>
          <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
            Overwrite existing entries
          </label>
        </div>
        <p className="text-xs text-slate-500">
          Weekly offs, holidays, finalized months{overwrite ? "" : " and days already entered"} are skipped.
        </p>
        <InlineError message={error} />
        {result && (
          <div className="space-y-2">
            <InlineNotice message={`Saved ${result.saved} day entr${result.saved === 1 ? "y" : "ies"}. Skipped ${result.skipped.length}.`} />
            {result.skipped.length > 0 && (
              <ul className="max-h-40 overflow-y-auto text-xs text-slate-600">
                {result.skipped.slice(0, 100).map((s, i) => (
                  <li key={i}>
                    {names.get(s.employeeId) ?? s.employeeId}, {formatDate(s.date)}: {s.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <Button type="button" onClick={run} disabled={busy}>
          {busy ? "Filling..." : "Apply bulk fill"}
        </Button>
      </CardContent>
    </Card>
  );
}
