"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROLES, isAttendanceDisplayOnly } from "@/lib/rbac";
import {
  DAY_NAMES,
  ErrorText,
  OkText,
  WeeklyOffPicker,
  apiJson,
  errMsg,
  fieldLabel,
  selectClass,
  type AttEmployee,
  type AttUser,
} from "./shared";

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

type Dialog =
  | { kind: "manual" }
  | { kind: "self" }
  | { kind: "bulk" }
  | { kind: "edit"; emp: AttEmployee }
  | { kind: "link"; emp: AttEmployee }
  | null;

export function EmployeesTab({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [items, setItems] = React.useState<AttEmployee[]>([]);
  const [users, setUsers] = React.useState<AttUser[] | null>(null);
  const [mode, setMode] = React.useState("");
  const [active, setActive] = React.useState("true");
  const [q, setQ] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<Dialog>(null);

  const load = React.useCallback(async () => {
    const p = new URLSearchParams();
    if (mode) p.set("mode", mode);
    if (active) p.set("active", active);
    if (q.trim()) p.set("q", q.trim());
    try {
      const d = await apiJson<{ items: AttEmployee[] }>(`/api/attendance/employees?${p}`);
      setItems(d.items);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [mode, active, q]);
  React.useEffect(() => {
    const t = setTimeout(() => void load(), 200);
    return () => clearTimeout(t);
  }, [load]);

  // The users list is Super Admin only in the API. HR gets no user pickers.
  React.useEffect(() => {
    if (!isSuperAdmin) return;
    apiJson<AttUser[]>("/api/users")
      .then(setUsers)
      .catch(() => setUsers([]));
  }, [isSuperAdmin]);

  const userName = (id: string | null) => (id ? users?.find((u) => u.id === id)?.name ?? "" : "");
  const done = (msg: string) => {
    setDialog(null);
    setOk(msg);
    void load();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 pt-6">
          <div className="min-w-[10rem] flex-1">
            <label className={fieldLabel}>Search</label>
            <Input placeholder="Name or code" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div>
            <label className={fieldLabel}>Mode</label>
            <select className={selectClass} value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="">All</option>
              <option value="SELF">Self-punch</option>
              <option value="MANUAL">Manual</option>
            </select>
          </div>
          <div>
            <label className={fieldLabel}>Status</label>
            <select className={selectClass} value={active} onChange={(e) => setActive(e.target.value)}>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
              <option value="">All</option>
            </select>
          </div>
          <Button onClick={() => setDialog({ kind: "manual" })}>Add Manual employee</Button>
          {isSuperAdmin ? (
            <Button variant="outline" onClick={() => setDialog({ kind: "self" })}>
              Flag user for self-punch
            </Button>
          ) : null}
          {isSuperAdmin ? (
            <Button variant="outline" onClick={() => setDialog({ kind: "bulk" })}>
              Add users from User Management
            </Button>
          ) : null}
        </CardContent>
      </Card>
      <ErrorText message={error} />
      <OkText message={ok} />
      <Card>
        <CardContent className="overflow-x-auto pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Code</TableHead>
                <TableHead>Designation</TableHead>
                <TableHead>Shift</TableHead>
                <TableHead>Weekly off</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center text-slate-500">
                    No employees found.
                  </TableCell>
                </TableRow>
              ) : (
                items.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <div className="font-medium">{e.name}</div>
                      {e.reportsToId && userName(e.reportsToId) ? (
                        <div className="text-xs text-slate-500">Reports to {userName(e.reportsToId)}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant={e.mode === "SELF" ? "success" : "warning"}>
                        {e.mode === "SELF" ? "Self-punch" : "Manual"}
                      </Badge>
                      {e.allowEitherCheck ? <div className="text-xs text-slate-500">Wi-Fi or GPS</div> : null}
                    </TableCell>
                    <TableCell>{e.employeeCode ?? "-"}</TableCell>
                    <TableCell>{e.designation ?? "-"}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {e.shiftStart} - {e.shiftEnd}
                    </TableCell>
                    <TableCell>{e.weeklyOffDays.map((d) => DAY_NAMES[d]).join(", ") || "None"}</TableCell>
                    <TableCell className="whitespace-nowrap">{e.joinDate}</TableCell>
                    <TableCell>
                      {e.isActive ? <Badge variant="success">Active</Badge> : <Badge>Exited {e.exitDate ?? ""}</Badge>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "edit", emp: e })}>
                        Edit
                      </Button>{" "}
                      {e.mode === "MANUAL" && !e.userId ? (
                        <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "link", emp: e })}>
                          Link login
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {dialog?.kind === "manual" ? (
        <ManualDialog users={users} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === "self" ? (
        <SelfDialog users={users ?? []} existing={items} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === "bulk" ? (
        <BulkUsersDialog users={users} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === "edit" ? (
        <EditDialog emp={dialog.emp} users={users} isSuperAdmin={isSuperAdmin} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === "link" ? (
        <LinkDialog emp={dialog.emp} users={users} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </div>
  );
}

function UserSelect({
  users,
  value,
  onChange,
  allowNone,
  placeholder,
}: {
  users: AttUser[] | null;
  value: string;
  onChange: (v: string) => void;
  allowNone?: boolean;
  placeholder: string;
}) {
  if (!users || users.length === 0) {
    return <LookupUserSelect value={value} onChange={onChange} allowNone={allowNone} placeholder={placeholder} />;
  }
  return (
    <select className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{allowNone ? "None" : placeholder}</option>
      {users
        .filter((u) => u.status === "ACTIVE")
        .map((u) => (
          <option key={u.id} value={u.id}>
            {u.name} ({u.email})
          </option>
        ))}
    </select>
  );
}

/** Searchable user picker backed by /api/attendance/user-lookup (HR cannot list users). */
function LookupUserSelect({
  value,
  onChange,
  allowNone,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  allowNone?: boolean;
  placeholder: string;
}) {
  const [q, setQ] = React.useState("");
  const [results, setResults] = React.useState<Array<{ id: string; name: string; email: string }>>([]);
  const [label, setLabel] = React.useState<string>("");
  React.useEffect(() => {
    if (q.trim().length < 2) {
      setResults([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      apiJson<{ items: Array<{ id: string; name: string; email: string }> }>(
        `/api/attendance/user-lookup?q=${encodeURIComponent(q.trim())}`,
      )
        .then((d) => alive && setResults(d.items))
        .catch(() => alive && setResults([]));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <div className="space-y-1">
      {value ? (
        <div className="flex h-10 items-center justify-between rounded-md border border-slate-300 bg-slate-50 px-3 text-sm">
          <span>{label || "Current user kept"}</span>
          {allowNone || label ? (
            <button
              type="button"
              className="text-xs text-emerald-700 underline"
              onClick={() => {
                onChange("");
                setLabel("");
                setQ("");
              }}
            >
              {allowNone ? "Clear" : "Change"}
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <Input
            placeholder={`${placeholder} (search name or email)`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoComplete="off"
          />
          {results.length > 0 ? (
            <select
              className={selectClass}
              value=""
              onChange={(e) => {
                const u = results.find((r) => r.id === e.target.value);
                if (!u) return;
                setLabel(`${u.name} (${u.email})`);
                onChange(u.id);
                setResults([]);
              }}
            >
              <option value="">Select from {results.length} match(es)</option>
              {results.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email})
                </option>
              ))}
            </select>
          ) : null}
        </>
      )}
    </div>
  );
}

function useSubmit(onDone: (msg: string) => void) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function submit(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    try {
      onDone(await fn());
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

function Footer({ busy, onClose, label }: { busy: boolean; onClose: () => void; label: string }) {
  return (
    <ModalFooter className="justify-end py-3">
      <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
        Cancel
      </Button>
      <Button type="submit" disabled={busy}>
        {busy ? "Saving..." : label}
      </Button>
    </ModalFooter>
  );
}

function ManualDialog({
  users,
  onClose,
  onDone,
}: {
  users: AttUser[] | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { busy, error, submit } = useSubmit(onDone);
  const [f, setF] = React.useState({
    name: "",
    employeeCode: "",
    mobile: "",
    designation: "",
    reportsToId: "",
    joinDate: today(),
    exitDate: "",
    shiftStart: "10:00",
    shiftEnd: "18:30",
  });
  const [off, setOff] = React.useState<number[]>([0]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal size="lg" onClose={onClose}>
      <ModalHeader title="Add Manual employee" description="No login. Attendance is entered by HR or Super Admin." onClose={onClose} />
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(async () => {
            await apiJson("/api/attendance/employees", {
              method: "POST",
              body: JSON.stringify({
                mode: "MANUAL",
                name: f.name,
                employeeCode: f.employeeCode,
                mobile: f.mobile || undefined,
                designation: f.designation || undefined,
                reportsToId: f.reportsToId || undefined,
                joinDate: f.joinDate,
                exitDate: f.exitDate || undefined,
                shiftStart: f.shiftStart,
                shiftEnd: f.shiftEnd,
                weeklyOffDays: off,
              }),
            });
            return `Manual employee ${f.name} added.`;
          });
        }}
      >
        <ModalBody className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={fieldLabel}>Name</label>
              <Input required value={f.name} onChange={set("name")} />
            </div>
            <div>
              <label className={fieldLabel}>Employee code</label>
              <Input required value={f.employeeCode} onChange={set("employeeCode")} />
            </div>
            <div>
              <label className={fieldLabel}>Mobile</label>
              <Input value={f.mobile} onChange={set("mobile")} />
            </div>
            <div>
              <label className={fieldLabel}>Designation</label>
              <Input value={f.designation} onChange={set("designation")} />
            </div>
            <div className="sm:col-span-2">
              <label className={fieldLabel}>Reports to (user)</label>
              <UserSelect users={users} value={f.reportsToId} onChange={(v) => setF({ ...f, reportsToId: v })} allowNone placeholder="Optional" />
            </div>
            <div>
              <label className={fieldLabel}>Joining date</label>
              <Input type="date" required value={f.joinDate} onChange={set("joinDate")} />
            </div>
            <div>
              <label className={fieldLabel}>Exit date</label>
              <Input type="date" value={f.exitDate} onChange={set("exitDate")} />
            </div>
            <div>
              <label className={fieldLabel}>Shift start</label>
              <Input type="time" required value={f.shiftStart} onChange={set("shiftStart")} />
            </div>
            <div>
              <label className={fieldLabel}>Shift end</label>
              <Input type="time" required value={f.shiftEnd} onChange={set("shiftEnd")} />
            </div>
          </div>
          <div>
            <label className={fieldLabel}>Weekly off days</label>
            <WeeklyOffPicker value={off} onChange={setOff} />
          </div>
          <ErrorText message={error} />
        </ModalBody>
        <Footer busy={busy} onClose={onClose} label="Add employee" />
      </form>
    </Modal>
  );
}

function SelfDialog({
  users,
  existing,
  onClose,
  onDone,
}: {
  users: AttUser[];
  existing: AttEmployee[];
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { busy, error, submit } = useSubmit(onDone);
  const taken = new Set(existing.map((e) => e.userId).filter(Boolean));
  const [userId, setUserId] = React.useState("");
  const [reportsToId, setReportsToId] = React.useState("");
  const [joinDate, setJoinDate] = React.useState(today());
  const [shiftStart, setShiftStart] = React.useState("10:00");
  const [shiftEnd, setShiftEnd] = React.useState("18:30");
  const [off, setOff] = React.useState<number[]>([0]);
  return (
    <Modal size="lg" onClose={onClose}>
      <ModalHeader title="Flag user for self-punch" description="The user will punch IN and OUT from their own login. Super Admin only." onClose={onClose} />
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(async () => {
            await apiJson("/api/attendance/employees", {
              method: "POST",
              body: JSON.stringify({
                mode: "SELF",
                userId,
                reportsToId: reportsToId || undefined,
                joinDate,
                shiftStart,
                shiftEnd,
                weeklyOffDays: off,
              }),
            });
            return "User flagged for self-punch attendance.";
          });
        }}
      >
        <ModalBody className="space-y-3">
          <div>
            <label className={fieldLabel}>User</label>
            <select required className={selectClass} value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Select user</option>
              {users
                .filter((u) => u.status === "ACTIVE" && !taken.has(u.id))
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.email})
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className={fieldLabel}>Reports to (user)</label>
            <UserSelect users={users} value={reportsToId} onChange={setReportsToId} allowNone placeholder="Optional" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className={fieldLabel}>Joining date</label>
              <Input type="date" required value={joinDate} onChange={(e) => setJoinDate(e.target.value)} />
            </div>
            <div>
              <label className={fieldLabel}>Shift start</label>
              <Input type="time" required value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} />
            </div>
            <div>
              <label className={fieldLabel}>Shift end</label>
              <Input type="time" required value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} />
            </div>
          </div>
          <div>
            <label className={fieldLabel}>Weekly off days</label>
            <WeeklyOffPicker value={off} onChange={setOff} />
          </div>
          <ErrorText message={error} />
        </ModalBody>
        <Footer busy={busy} onClose={onClose} label="Flag user" />
      </form>
    </Modal>
  );
}

function BulkUsersDialog({
  users,
  onClose,
  onDone,
}: {
  users: AttUser[] | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { busy, error, submit } = useSubmit(onDone);
  // The tab's list is filtered, so fetch every employee to know who is already added.
  const [employees, setEmployees] = React.useState<AttEmployee[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [toggled, setToggled] = React.useState<Record<string, boolean>>({});
  const [joinDate, setJoinDate] = React.useState(today());
  const [shiftStart, setShiftStart] = React.useState("10:00");
  const [shiftEnd, setShiftEnd] = React.useState("18:30");
  const [off, setOff] = React.useState<number[]>([0]);
  React.useEffect(() => {
    apiJson<{ items: AttEmployee[] }>("/api/attendance/employees")
      .then((d) => setEmployees(d.items))
      .catch((e) => setLoadError(errMsg(e)));
  }, []);

  const loading = users === null || employees === null;
  const taken = new Set((employees ?? []).map((e) => e.userId));
  const manualNames = new Set(
    (employees ?? []).filter((e) => !e.userId).map((e) => e.name.trim().toLowerCase()),
  );
  const pending = (employees ? (users ?? []) : []).filter((u) => {
    const roles = (u.roles ?? []).map((r) => r.name);
    return u.status === "ACTIVE" && !u.isDemo && !taken.has(u.id) && !isAttendanceDisplayOnly(roles);
  });
  const hasManualMatch = (u: AttUser) => manualNames.has(u.name.trim().toLowerCase());
  // Super Admins and likely duplicates of a Manual employee start unticked.
  const isChecked = (u: AttUser) =>
    toggled[u.id] ?? !(hasManualMatch(u) || (u.roles ?? []).some((r) => r.name === ROLES.SUPER_ADMIN));
  const selected = pending.filter(isChecked);

  return (
    <Modal size="lg" onClose={onClose}>
      <ModalHeader title="Add users from User Management" description="Selected users become self-punch employees. Super Admin only." onClose={onClose} />
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (selected.length === 0) return;
          void submit(async () => {
            const r = await apiJson<{ added: number; skipped: number }>("/api/attendance/employees/bulk", {
              method: "POST",
              body: JSON.stringify({
                userIds: selected.map((u) => u.id),
                joinDate,
                shiftStart,
                shiftEnd,
                weeklyOffDays: off,
              }),
            });
            return `${r.added} employee(s) added${r.skipped ? `, ${r.skipped} skipped` : ""}.`;
          });
        }}
      >
        <ModalBody className="space-y-3">
          {loading && !loadError ? <p className="text-sm text-slate-500">Loading users...</p> : null}
          {!loading && pending.length === 0 ? (
            <p className="text-sm text-slate-500">Every active user is already an attendance employee.</p>
          ) : null}
          {pending.length > 0 ? (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className={fieldLabel}>
                  {selected.length} of {pending.length} selected
                </span>
                <button
                  type="button"
                  className="text-xs text-emerald-700 underline"
                  onClick={() => {
                    const next = selected.length < pending.length;
                    setToggled(Object.fromEntries(pending.map((u) => [u.id, next])));
                  }}
                >
                  {selected.length < pending.length ? "Select all" : "Clear all"}
                </button>
              </div>
              <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-slate-200 p-2">
                {pending.map((u) => (
                  <label key={u.id} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={isChecked(u)}
                      onChange={(e) => setToggled({ ...toggled, [u.id]: e.target.checked })}
                    />
                    <span>
                      {u.name} <span className="text-slate-500">({u.email})</span>
                      {hasManualMatch(u) ? (
                        <span className="block text-xs text-amber-700">
                          A Manual employee has this name. Use Link login on that row instead.
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className={fieldLabel}>Joining date</label>
              <Input type="date" required value={joinDate} onChange={(e) => setJoinDate(e.target.value)} />
            </div>
            <div>
              <label className={fieldLabel}>Shift start</label>
              <Input type="time" required value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} />
            </div>
            <div>
              <label className={fieldLabel}>Shift end</label>
              <Input type="time" required value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} />
            </div>
          </div>
          <p className="text-xs text-slate-500">Attendance is counted from the joining date, so an earlier date shows past days as absent.</p>
          <div>
            <label className={fieldLabel}>Weekly off days</label>
            <WeeklyOffPicker value={off} onChange={setOff} />
          </div>
          <ErrorText message={loadError ?? error} />
        </ModalBody>
        <Footer busy={busy} onClose={onClose} label={`Add ${selected.length} employee(s)`} />
      </form>
    </Modal>
  );
}

function EditDialog({
  emp,
  users,
  isSuperAdmin,
  onClose,
  onDone,
}: {
  emp: AttEmployee;
  users: AttUser[] | null;
  isSuperAdmin: boolean;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { busy, error, submit } = useSubmit(onDone);
  const isSelf = emp.userId !== null;
  const locked = isSelf && !isSuperAdmin;
  const [name, setName] = React.useState(emp.name);
  const [code, setCode] = React.useState(emp.employeeCode ?? "");
  const [mobile, setMobile] = React.useState(emp.mobile ?? "");
  const [designation, setDesignation] = React.useState(emp.designation ?? "");
  const [reportsToId, setReportsToId] = React.useState(emp.reportsToId ?? "");
  const [shiftStart, setShiftStart] = React.useState(emp.shiftStart);
  const [shiftEnd, setShiftEnd] = React.useState(emp.shiftEnd);
  const [off, setOff] = React.useState<number[]>(emp.weeklyOffDays);
  const [effective, setEffective] = React.useState(today());
  const [isActive, setIsActive] = React.useState(emp.isActive);
  const [either, setEither] = React.useState(emp.allowEitherCheck);
  const [exitDate, setExitDate] = React.useState(emp.exitDate ?? today());

  const shiftChanged =
    shiftStart !== emp.shiftStart || shiftEnd !== emp.shiftEnd || off.join() !== emp.weeklyOffDays.join();

  return (
    <Modal size="lg" onClose={onClose}>
      <ModalHeader title={`Edit ${emp.name}`} description={isSelf ? "Self-punch employee" : "Manual employee"} onClose={onClose} />
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(async () => {
            const body: Record<string, unknown> = {
              mobile: mobile || null,
              designation: designation || null,
            };
            if (!isSelf) {
              body.name = name;
              body.employeeCode = code;
            }
            if (either !== emp.allowEitherCheck) body.allowEitherCheck = either;
            if (!locked) {
              if ((reportsToId || null) !== emp.reportsToId) {
                body.reportsToId = reportsToId || null;
              }
              if (shiftChanged) {
                body.shiftStart = shiftStart;
                body.shiftEnd = shiftEnd;
                body.weeklyOffDays = off;
                body.shiftEffectiveFrom = effective;
              }
              if (isActive !== emp.isActive) {
                body.isActive = isActive;
                body.effectiveDate = today();
                if (!isActive) body.exitDate = exitDate;
              }
            }
            await apiJson(`/api/attendance/employees/${emp.id}`, { method: "PUT", body: JSON.stringify(body) });
            return `${emp.name} updated.`;
          });
        }}
      >
        <ModalBody className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {!isSelf ? (
              <>
                <div>
                  <label className={fieldLabel}>Name</label>
                  <Input required value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div>
                  <label className={fieldLabel}>Employee code</label>
                  <Input required value={code} onChange={(e) => setCode(e.target.value)} />
                </div>
              </>
            ) : null}
            <div>
              <label className={fieldLabel}>Mobile</label>
              <Input value={mobile} onChange={(e) => setMobile(e.target.value)} />
            </div>
            <div>
              <label className={fieldLabel}>Designation</label>
              <Input value={designation} onChange={(e) => setDesignation(e.target.value)} />
            </div>
            {!locked ? (
              <div className="sm:col-span-2">
                <label className={fieldLabel}>Reports to (user)</label>
                <UserSelect users={users} value={reportsToId} onChange={setReportsToId} allowNone placeholder="None" />
              </div>
            ) : null}
          </div>
          {locked ? (
            <p className="text-sm text-slate-500">Only Super Admin can change shift, weekly off or scope of a self-punch employee.</p>
          ) : (
            <div className="space-y-3 rounded-md border border-slate-200 p-3">
              <p className="text-sm font-medium text-slate-800">Shift and weekly off</p>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className={fieldLabel}>Shift start</label>
                  <Input type="time" required value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} />
                </div>
                <div>
                  <label className={fieldLabel}>Shift end</label>
                  <Input type="time" required value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} />
                </div>
                <div>
                  <label className={fieldLabel}>Effective from</label>
                  <Input type="date" min={today()} required value={effective} onChange={(e) => setEffective(e.target.value)} />
                </div>
              </div>
              <WeeklyOffPicker value={off} onChange={setOff} />
              <p className="text-xs text-slate-500">
                A change applies from the effective date forward and cannot be backdated. Earlier dates keep the shift that applied then.
              </p>
            </div>
          )}
          {isSuperAdmin ? (
            <div className="rounded-md border border-slate-200 p-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={either} onChange={(e) => setEither(e.target.checked)} />
                Allow punching with office Wi-Fi or GPS (either one)
              </label>
              <p className="mt-1 text-xs text-slate-500">
                Leave off to require both. The QR scan, when turned on, is still required.
              </p>
            </div>
          ) : null}
          {!locked ? (
            <div className="space-y-2 rounded-md border border-slate-200 p-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
                Attendance required (active)
              </label>
              {!isActive && emp.isActive ? (
                <div className="max-w-xs">
                  <label className={fieldLabel}>Exit date</label>
                  <Input type="date" required value={exitDate} onChange={(e) => setExitDate(e.target.value)} />
                  <p className="mt-1 text-xs text-slate-500">Past records are kept. The person drops out of later months.</p>
                </div>
              ) : null}
            </div>
          ) : null}
          <ErrorText message={error} />
        </ModalBody>
        <Footer busy={busy} onClose={onClose} label="Save changes" />
      </form>
    </Modal>
  );
}

function LinkDialog({
  emp,
  users,
  onClose,
  onDone,
}: {
  emp: AttEmployee;
  users: AttUser[] | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { busy, error, submit } = useSubmit(onDone);
  const [userId, setUserId] = React.useState("");
  const [effectiveFrom, setEffectiveFrom] = React.useState(today());
  return (
    <Modal size="md" onClose={onClose}>
      <ModalHeader title={`Link login for ${emp.name}`} description="Switches the person to Self-punch from the effective date. Earlier records stay as they are." onClose={onClose} />
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (!window.confirm(`Link this login to ${emp.name} and switch to self-punch from ${effectiveFrom}? Manual entry stops from that date.`)) return;
          void submit(async () => {
            await apiJson(`/api/attendance/employees/${emp.id}?action=link`, {
              method: "POST",
              body: JSON.stringify({ userId, effectiveFrom }),
            });
            return `Login linked. ${emp.name} punches themselves from ${effectiveFrom}.`;
          });
        }}
      >
        <ModalBody className="space-y-3">
          <div>
            <label className={fieldLabel}>IvaanOps user</label>
            <UserSelect users={users} value={userId} onChange={setUserId} placeholder="Select user" />
          </div>
          <div>
            <label className={fieldLabel}>Self-punch from</label>
            <Input type="date" required value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
          </div>
          <ErrorText message={error} />
        </ModalBody>
        <Footer busy={busy} onClose={onClose} label="Link login" />
      </form>
    </Modal>
  );
}
