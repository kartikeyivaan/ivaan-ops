"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { ErrorText, apiJson, errMsg, fieldLabel, selectClass, type AttEmployee } from "./shared";

type Attempt = {
  id: string;
  at: string;
  ip: string | null;
  distanceM: number | null;
  accuracyM: number | null;
  failedCheck: string;
  reason: string;
  employee: { id: string; name: string; employeeCode: string | null };
};

const PAGE = 50;

export function AttemptsTab() {
  const [employees, setEmployees] = React.useState<AttEmployee[]>([]);
  const [employeeId, setEmployeeId] = React.useState("");
  const [failedCheck, setFailedCheck] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [offset, setOffset] = React.useState(0);
  const [items, setItems] = React.useState<Attempt[]>([]);
  const [total, setTotal] = React.useState(0);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    apiJson<{ items: AttEmployee[] }>("/api/attendance/employees")
      .then((d) => setEmployees(d.items))
      .catch(() => undefined);
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (employeeId) p.set("employeeId", employeeId);
    if (failedCheck) p.set("failedCheck", failedCheck);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    try {
      const d = await apiJson<{ items: Attempt[]; total: number }>(`/api/attendance/attempts?${p}`);
      setItems(d.items);
      setTotal(d.total);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [employeeId, failedCheck, from, to, offset]);
  React.useEffect(() => {
    void load();
  }, [load]);

  const changeFilter = (fn: () => void) => {
    fn();
    setOffset(0);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-4">
          <div>
            <label className={fieldLabel}>Employee</label>
            <select className={selectClass} value={employeeId} onChange={(e) => changeFilter(() => setEmployeeId(e.target.value))}>
              <option value="">All</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                  {e.employeeCode ? ` (${e.employeeCode})` : ""}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={fieldLabel}>Failed check</label>
            <select className={selectClass} value={failedCheck} onChange={(e) => changeFilter(() => setFailedCheck(e.target.value))}>
              <option value="">All</option>
              {["IP", "GPS", "QR", "RULE"].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={fieldLabel}>From</label>
            <Input type="date" value={from} onChange={(e) => changeFilter(() => setFrom(e.target.value))} />
          </div>
          <div>
            <label className={fieldLabel}>To</label>
            <Input type="date" value={to} onChange={(e) => changeFilter(() => setTo(e.target.value))} />
          </div>
        </CardContent>
      </Card>
      <ErrorText message={error} />
      <Card>
        <CardContent className="pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When (IST)</TableHead>
                <TableHead>Employee</TableHead>
                <TableHead>Failed</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>IP</TableHead>
                <TableHead>Distance</TableHead>
                <TableHead>Accuracy</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-slate-500">
                    {loading ? "Loading..." : "No rejected punches."}
                  </TableCell>
                </TableRow>
              ) : (
                items.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="whitespace-nowrap">
                      {new Date(a.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                    </TableCell>
                    <TableCell>
                      {a.employee.name}
                      {a.employee.employeeCode ? ` (${a.employee.employeeCode})` : ""}
                    </TableCell>
                    <TableCell>
                      <Badge variant="danger">{a.failedCheck}</Badge>
                    </TableCell>
                    <TableCell>{a.reason}</TableCell>
                    <TableCell>{a.ip ?? "-"}</TableCell>
                    <TableCell>{a.distanceM != null ? `${Math.round(a.distanceM)} m` : "-"}</TableCell>
                    <TableCell>{a.accuracyM != null ? `${Math.round(a.accuracyM)} m` : "-"}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
            <span>
              {total === 0 ? 0 : offset + 1}-{Math.min(offset + PAGE, total)} of {total}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>
                Next
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
