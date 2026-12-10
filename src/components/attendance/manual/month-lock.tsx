"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { InlineError, InlineNotice, apiFetch, formatDate, istToday } from "./shared";

interface MonthItem {
  month: string;
  state: "OPEN" | "FINALIZED";
  version: number;
  finalizedAt: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
}

interface NotEnteredDay {
  employeeId: string;
  name: string;
  employeeCode: string | null;
  date: string;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const NOT_ENDED_HINT =
  "This month has not ended yet. It can be finalized only after its last day, so that every day can be judged.";

function monthLabel(m: string) {
  return `${MONTH_NAMES[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
}

export function MonthLock({
  canFinalize,
  onFixDate,
}: {
  canFinalize: boolean;
  onFixDate: (date: string) => void;
}) {
  const [year, setYear] = React.useState(Number(istToday().slice(0, 4)));
  const [items, setItems] = React.useState<MonthItem[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [blockers, setBlockers] = React.useState<Record<string, NotEnteredDay[]>>({});
  const [rowError, setRowError] = React.useState<Record<string, string>>({});
  const [confirmMonth, setConfirmMonth] = React.useState<string | null>(null);
  const [reopenMonth, setReopenMonth] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const currentMonth = istToday().slice(0, 7);

  const load = React.useCallback(async (y: number) => {
    setLoading(true);
    setError(null);
    const res = await apiFetch<{ year: number; items: MonthItem[] }>(`/api/attendance/months?year=${y}`);
    setLoading(false);
    if (!res.ok) return setError(res.error.message);
    setItems(res.data.items);
  }, []);

  React.useEffect(() => {
    void load(year);
  }, [year, load]);

  async function checkBlockers(month: string) {
    setRowError((p) => ({ ...p, [month]: "" }));
    const res = await apiFetch<{
      employees: Array<{
        employeeId: string;
        name: string;
        employeeCode: string | null;
        cells: Array<{ date: string; state: string }>;
      }>;
    }>(`/api/attendance/month-grid?month=${month}`);
    if (!res.ok) return setRowError((p) => ({ ...p, [month]: res.error.message }));
    const list: NotEnteredDay[] = [];
    for (const e of res.data.employees)
      for (const c of e.cells)
        if (c.state === "NOT_ENTERED")
          list.push({ employeeId: e.employeeId, name: e.name, employeeCode: e.employeeCode, date: c.date });
    setBlockers((p) => ({ ...p, [month]: list }));
  }

  async function finalize(month: string) {
    setBusy(true);
    setNotice(null);
    const res = await apiFetch(`/api/attendance/months/${month}/finalize`, { method: "POST" });
    setBusy(false);
    setConfirmMonth(null);
    if (!res.ok) {
      const e = res.error;
      if (e.code === "NOT_ENTERED_DAYS") {
        const list = (e.details as { notEntered?: NotEnteredDay[] } | undefined)?.notEntered ?? [];
        setBlockers((p) => ({ ...p, [month]: list }));
        setRowError((p) => ({ ...p, [month]: `${e.message} (${list.length} day${list.length === 1 ? "" : "s"})` }));
      } else if (e.code === "MONTH_NOT_ENDED") {
        setRowError((p) => ({ ...p, [month]: NOT_ENDED_HINT }));
      } else if (e.status === 501 || e.code === "NOT_IMPLEMENTED") {
        setRowError((p) => ({
          ...p,
          [month]: "Finalizing is not available yet: the month calculation has not been connected. Nothing was locked.",
        }));
      } else {
        setRowError((p) => ({ ...p, [month]: e.message }));
      }
      return;
    }
    setRowError((p) => ({ ...p, [month]: "" }));
    setBlockers((p) => ({ ...p, [month]: [] }));
    setNotice(`${monthLabel(month)} is finalized.`);
    void load(year);
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <div className="space-y-1">
            <Label htmlFor="ml-year">Year</Label>
            <Input
              id="ml-year"
              type="number"
              className="w-28"
              min={1991}
              max={2199}
              value={year}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isInteger(v) && v > 1990 && v < 2200) setYear(v);
              }}
            />
          </div>
          <p className="text-sm text-slate-600">
            Finalizing locks the month: edits, corrections and leave decisions are blocked until Super Admin reopens it.
            {!canFinalize && " Only Super Admin can finalize or reopen."}
          </p>
        </CardContent>
      </Card>
      <InlineError message={error} />
      <InlineNotice message={notice} />
      {loading && <div className="text-sm text-slate-500">Loading...</div>}

      <div className="space-y-3">
        {items.map((it) => {
          const list = blockers[it.month];
          const finalized = it.state === "FINALIZED";
          const notEnded = it.month >= currentMonth;
          return (
            <Card key={it.month}>
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-28 font-medium text-slate-900">{monthLabel(it.month)}</div>
                  <Badge variant={finalized ? "warning" : "success"}>{finalized ? "Finalized" : "Open"}</Badge>
                  {it.version > 0 && <span className="text-xs text-slate-500">v{it.version}</span>}
                  {finalized && it.finalizedAt && (
                    <span className="text-xs text-slate-500">Locked {formatDate(it.finalizedAt.slice(0, 10))}</span>
                  )}
                  {!finalized && it.reopenedAt && (
                    <span className="text-xs text-slate-500">
                      Reopened {formatDate(it.reopenedAt.slice(0, 10))}
                      {it.reopenReason ? `: ${it.reopenReason}` : ""}
                    </span>
                  )}
                  <div className="ml-auto flex flex-wrap gap-2">
                    {!finalized && (
                      <Button type="button" size="sm" variant="outline" onClick={() => checkBlockers(it.month)}>
                        Check not entered days
                      </Button>
                    )}
                    {canFinalize && !finalized && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={notEnded}
                        title={notEnded ? NOT_ENDED_HINT : undefined}
                        aria-describedby={notEnded ? `ml-ne-${it.month}` : undefined}
                        onClick={() => setConfirmMonth(it.month)}
                      >
                        Finalize
                      </Button>
                    )}
                    {canFinalize && finalized && (
                      <Button type="button" size="sm" variant="outline" onClick={() => setReopenMonth(it.month)}>
                        Reopen
                      </Button>
                    )}
                  </div>
                </div>
                <InlineError message={rowError[it.month] || null} />
                {notEnded && !finalized && (
                  <p id={`ml-ne-${it.month}`} className="text-sm text-slate-600">
                    {NOT_ENDED_HINT}
                  </p>
                )}
                {list && list.length === 0 && !finalized && (
                  <div className="text-sm text-emerald-700">No Not entered days. This month can be finalized.</div>
                )}
                {list && list.length > 0 && (
                  <div>
                    <div className="mb-1 text-sm font-medium text-red-700">
                      {list.length} Not entered day{list.length === 1 ? "" : "s"} block finalizing
                    </div>
                    <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200 text-sm">
                      {list.map((d) => (
                        <li key={`${d.employeeId}|${d.date}`} className="flex items-center justify-between gap-2 px-3 py-1.5">
                          <span>
                            {d.name}
                            {d.employeeCode ? ` (${d.employeeCode})` : ""}, {formatDate(d.date)}
                          </span>
                          <button
                            type="button"
                            className="text-emerald-700 underline"
                            onClick={() => onFixDate(d.date)}
                          >
                            Fix
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {confirmMonth && (
        <Modal onClose={() => setConfirmMonth(null)} size="sm">
          <ModalHeader title={`Finalize ${monthLabel(confirmMonth)}?`} onClose={() => setConfirmMonth(null)} />
          <ModalBody className="space-y-2 text-sm text-slate-700">
            <p>
              This locks the month. Entries, corrections and leave decisions for {monthLabel(confirmMonth)} will be
              blocked and a snapshot of every employee&apos;s figures is stored.
            </p>
            <p>Only Super Admin can reopen it later, with a reason.</p>
          </ModalBody>
          <ModalFooter className="justify-end py-3">
            <Button type="button" variant="outline" onClick={() => setConfirmMonth(null)}>
              Cancel
            </Button>
            <Button type="button" disabled={busy} onClick={() => finalize(confirmMonth)}>
              {busy ? "Finalizing..." : "Finalize and lock"}
            </Button>
          </ModalFooter>
        </Modal>
      )}

      {reopenMonth && (
        <ReopenDialog
          month={reopenMonth}
          onClose={() => setReopenMonth(null)}
          onDone={() => {
            setNotice(`${monthLabel(reopenMonth)} is reopened.`);
            setReopenMonth(null);
            void load(year);
          }}
        />
      )}
    </div>
  );
}

function ReopenDialog({ month, onClose, onDone }: { month: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function submit() {
    if (reason.trim().length < 5) return setError("Give a reason (min 5 characters).");
    setBusy(true);
    setError(null);
    const res = await apiFetch(`/api/attendance/months/${month}/reopen`, {
      method: "POST",
      body: { reason: reason.trim() },
    });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    onDone();
  }

  return (
    <Modal onClose={onClose} size="sm">
      <ModalHeader title={`Reopen ${monthLabel(month)}`} onClose={onClose} />
      <ModalBody className="space-y-3">
        <p className="text-sm text-slate-700">Reopening unlocks the month for changes. The reopen is audited.</p>
        <div className="space-y-1">
          <Label htmlFor="reopen-reason">Reason (required)</Label>
          <Input id="reopen-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </div>
        <InlineError message={error} />
      </ModalBody>
      <ModalFooter className="justify-end py-3">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" variant="destructive" disabled={busy} onClick={submit}>
          {busy ? "Reopening..." : "Reopen month"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
