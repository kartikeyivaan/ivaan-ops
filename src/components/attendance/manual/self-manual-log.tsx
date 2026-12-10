"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InlineError, InlineNotice, apiFetch, istToday } from "./shared";

interface EmployeeLite {
  id: string;
  name: string;
  employeeCode: string | null;
}

interface PunchItem {
  id: string;
  type: string;
  at: string;
  source: string;
  voidedAt: string | null;
  reason: string | null;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

/** Add a manual IN/OUT log for a SELF-punch employee (PRD 8.4). */
export function SelfManualLog() {
  const [q, setQ] = React.useState("");
  const [results, setResults] = React.useState<EmployeeLite[]>([]);
  const [employee, setEmployee] = React.useState<EmployeeLite | null>(null);
  const [date, setDate] = React.useState(istToday());
  const [inAt, setInAt] = React.useState("");
  const [outAt, setOutAt] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const [punches, setPunches] = React.useState<PunchItem[]>([]);
  const [voidReason, setVoidReason] = React.useState("");

  const loadPunches = React.useCallback(async () => {
    if (!employee || !date) {
      setPunches([]);
      return;
    }
    const res = await apiFetch<{ items: PunchItem[] }>(
      `/api/attendance/employees/${employee.id}/punches?date=${encodeURIComponent(date)}`,
    );
    setPunches(res.ok ? res.data.items : []);
  }, [employee, date]);

  React.useEffect(() => {
    void loadPunches();
  }, [loadPunches]);

  async function voidPunch(p: PunchItem) {
    setError(null);
    setNotice(null);
    if (voidReason.trim().length < 10) return setError("Enter a void reason of at least 10 characters.");
    if (!window.confirm(`Void the ${p.type} punch at ${fmtTime(p.at)}? This cannot be undone.`)) return;
    setBusy(true);
    const res = await apiFetch(`/api/attendance/punches/${p.id}/void`, {
      method: "POST",
      body: { reason: voidReason.trim() },
    });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    setNotice("Punch voided.");
    setVoidReason("");
    void loadPunches();
  }

  React.useEffect(() => {
    if (employee || q.trim().length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const res = await apiFetch<{ items: EmployeeLite[] }>(
        `/api/attendance/employees?mode=SELF&active=true&q=${encodeURIComponent(q.trim())}`,
      );
      if (res.ok) setResults(res.data.items.slice(0, 8));
    }, 250);
    return () => clearTimeout(t);
  }, [q, employee]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!employee) return setError("Select an employee.");
    if (!inAt && !outAt) return setError("Enter an IN time, an OUT time, or both.");
    if (reason.trim().length < 10) return setError("Reason must be at least 10 characters.");
    setBusy(true);
    const res = await apiFetch("/api/attendance/manual-entries", {
      method: "POST",
      body: {
        employeeId: employee.id,
        date,
        inAt: inAt || null,
        outAt: outAt || null,
        reason: reason.trim(),
      },
    });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    setNotice(`Manual log added for ${employee.name}.`);
    setInAt("");
    setOutAt("");
    setReason("");
    void loadPunches();
  }

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Manual log for a self-punch employee</h3>
          <p className="text-xs text-slate-500">
            Adds a manual IN and/or OUT (source: Manual) for a date in an open month. A reason is mandatory.
          </p>
        </div>
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative space-y-1 sm:col-span-2">
            <Label htmlFor="sl-emp">Employee</Label>
            {employee ? (
              <div className="flex h-10 items-center justify-between rounded-md border border-slate-300 bg-slate-50 px-3 text-sm">
                <span>
                  {employee.name}
                  {employee.employeeCode ? ` (${employee.employeeCode})` : ""}
                </span>
                <button
                  type="button"
                  className="text-xs text-emerald-700 underline"
                  onClick={() => {
                    setEmployee(null);
                    setQ("");
                  }}
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <Input id="sl-emp" value={q} placeholder="Search by name or code" onChange={(e) => setQ(e.target.value)} autoComplete="off" />
                {results.length > 0 && (
                  <ul className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg">
                    {results.map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          className="block w-full px-3 py-2 text-left text-sm hover:bg-slate-50"
                          onClick={() => {
                            setEmployee(r);
                            setResults([]);
                          }}
                        >
                          {r.name}
                          {r.employeeCode ? ` (${r.employeeCode})` : ""}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="sl-date">Date</Label>
            <Input id="sl-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="sl-in">IN</Label>
              <Input id="sl-in" type="time" value={inAt} onChange={(e) => setInAt(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sl-out">OUT</Label>
              <Input id="sl-out" type="time" value={outAt} onChange={(e) => setOutAt(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1 sm:col-span-2 lg:col-span-3">
            <Label htmlFor="sl-reason">Reason (min 10 characters)</Label>
            <Input id="sl-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={busy} className="w-full">
              {busy ? "Adding..." : "Add manual log"}
            </Button>
          </div>
        </form>
        {employee && (
          <div className="space-y-2 border-t border-slate-100 pt-3">
            <h4 className="text-sm font-medium text-slate-900">Punches on {date}</h4>
            {punches.length === 0 ? (
              <p className="text-xs text-slate-500">No punches for this date.</p>
            ) : (
              <>
                <ul className="divide-y divide-slate-100 text-sm">
                  {punches.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                      <span className={p.voidedAt ? "text-slate-400 line-through" : ""}>
                        {p.type} {fmtTime(p.at)} ({p.source}){p.reason ? `, ${p.reason}` : ""}
                      </span>
                      {p.voidedAt ? (
                        <span className="text-xs text-slate-500">Voided</span>
                      ) : (
                        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void voidPunch(p)}>
                          Void
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="max-w-md space-y-1">
                  <Label htmlFor="sl-void">Void reason (min 10 characters)</Label>
                  <Input id="sl-void" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
                </div>
              </>
            )}
          </div>
        )}
        <InlineError message={error} />
        <InlineNotice message={notice} />
      </CardContent>
    </Card>
  );
}
