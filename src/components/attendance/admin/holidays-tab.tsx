"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog, ErrorText, apiJson, errMsg, fieldLabel } from "./shared";

type Holiday = { id: string; date: string; name: string; note: string | null };

export function HolidaysTab() {
  const [year, setYear] = React.useState(new Date().getFullYear());
  const [items, setItems] = React.useState<Holiday[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [date, setDate] = React.useState("");
  const [name, setName] = React.useState("");
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [toRemove, setToRemove] = React.useState<Holiday | null>(null);
  const [removing, setRemoving] = React.useState(false);
  const [removeError, setRemoveError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const d = await apiJson<{ items: Holiday[] }>(`/api/attendance/holidays?year=${year}`);
      setItems(d.items);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [year]);
  React.useEffect(() => {
    void load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiJson("/api/attendance/holidays", {
        method: "POST",
        body: JSON.stringify({ date, name, note: note || undefined }),
      });
      setDate("");
      setName("");
      setNote("");
      await load();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!toRemove) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      await apiJson(`/api/attendance/holidays?id=${encodeURIComponent(toRemove.id)}`, { method: "DELETE" });
      setToRemove(null);
      await load();
    } catch (err) {
      setRemoveError(errMsg(err));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Add holiday</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={add} className="grid gap-3 sm:grid-cols-4 sm:items-end">
            <div>
              <label className={fieldLabel}>Date</label>
              <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div>
              <label className={fieldLabel}>Name</label>
              <Input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label className={fieldLabel}>Note (optional)</label>
              <Input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <Button type="submit" disabled={saving}>
              {saving ? "Adding..." : "Add holiday"}
            </Button>
          </form>
          <p className="mt-2 text-xs text-slate-500">
            Holidays are paid with no deduction. A holiday on a weekly off counts once.
          </p>
        </CardContent>
      </Card>
      <ErrorText message={error} />
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Holidays {year}</CardTitle>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setYear(year - 1)}>
              Prev
            </Button>
            <Button variant="outline" size="sm" onClick={() => setYear(year + 1)}>
              Next
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Note</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-slate-500">
                    No holidays for {year}.
                  </TableCell>
                </TableRow>
              ) : (
                items.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell>{h.date}</TableCell>
                    <TableCell>{h.name}</TableCell>
                    <TableCell>{h.note ?? ""}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setRemoveError(null);
                          setToRemove(h);
                        }}
                      >
                        Remove
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {toRemove ? (
        <ConfirmDialog
          title="Remove holiday"
          description={`Remove ${toRemove.name} on ${toRemove.date}? That day will count as a normal working day for attendance.`}
          confirmLabel="Remove"
          destructive
          busy={removing}
          error={removeError}
          onConfirm={remove}
          onCancel={() => setToRemove(null)}
        />
      ) : null}
    </div>
  );
}
