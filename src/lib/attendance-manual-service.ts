import { z } from "zod";
import { writeAuditLogTx } from "@/lib/audit";
import {
  AttendanceServiceError,
  daysBetween,
  dayOfWeek,
  fromDbDate,
  hhmmToMinutes,
  instantToIstHHmm,
  isValidDateString,
  isValidHHmm,
  isValidMonth,
  istInstant,
  istToday,
  monthOf,
  monthRange,
  toDbDate,
  type AttendanceActor,
  type Db,
} from "@/lib/attendance-employee-service";
import { canEnterManualLogs } from "@/lib/attendance-permissions";

/* -------------------------------------------------------------------------- */
/* Types and schemas                                                          */
/* -------------------------------------------------------------------------- */

export type ManualDayState = "WEEKLY_OFF" | "HOLIDAY" | "ENTERED" | "NOT_ENTERED";

export interface ManualEmployeeLite {
  id: string;
  name: string;
  employeeCode: string | null;
  mode: "SELF" | "MANUAL";
  joinDate: Date | string;
  exitDate: Date | string | null;
  selfPunchFrom: Date | string | null;
  shiftStart: string;
  shiftEnd: string;
  weeklyOffDays: number[];
  shifts?: Array<{
    effectiveFrom: Date | string;
    shiftStart: string;
    shiftEnd: string;
    weeklyOffDays: number[];
  }>;
}

export interface DayEntryLite {
  id: string;
  employeeId: string;
  date: Date | string;
  status: "PRESENT" | "LEAVE" | "ABSENT";
  dayPart: "FULL_DAY" | "FIRST_HALF" | "SECOND_HALF";
  inAt: Date | null;
  outAt: Date | null;
  reason: string | null;
  enteredById: string;
}

export interface DayCell {
  date: string;
  state: ManualDayState;
  editable: boolean;
  holidayName?: string;
  entry?: {
    id: string;
    status: "PRESENT" | "LEAVE" | "ABSENT";
    dayPart: "FULL_DAY" | "FIRST_HALF" | "SECOND_HALF";
    inTime: string | null;
    outTime: string | null;
    reason: string | null;
    enteredById: string;
  };
}

const hhmm = z.string().refine(isValidHHmm, "Use HH:mm (24 hour)");
const dateStr = z.string().refine(isValidDateString, "Use YYYY-MM-DD");

export const entryInputSchema = z.object({
  employeeId: z.string().uuid(),
  status: z.enum(["PRESENT", "LEAVE", "ABSENT"]),
  dayPart: z.enum(["FULL_DAY", "FIRST_HALF", "SECOND_HALF"]).optional(),
  inTime: hhmm.nullish(),
  outTime: hhmm.nullish(),
  reason: z.string().trim().max(500).nullish(),
});
export type EntryInput = z.infer<typeof entryInputSchema>;

export const saveEntriesSchema = z.object({
  date: dateStr,
  entries: z.array(entryInputSchema).min(1).max(500),
});
export type SaveEntriesInput = z.infer<typeof saveEntriesSchema>;

export const bulkFillSchema = z.object({
  employeeIds: z.array(z.string().uuid()).min(1).max(500),
  dates: z.array(dateStr).min(1).max(62),
  status: z.enum(["PRESENT", "LEAVE", "ABSENT"]),
  dayPart: z.enum(["FULL_DAY", "FIRST_HALF", "SECOND_HALF"]).optional(),
  inTime: hhmm.nullish(),
  outTime: hhmm.nullish(),
  reason: z.string().trim().max(500).nullish(),
  /** Replace existing entries (needs a reason). Default: existing days are skipped. */
  overwrite: z.boolean().optional(),
});
export type BulkFillInput = z.infer<typeof bulkFillSchema>;

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

const asStr = (d: Date | string) => (typeof d === "string" ? d.slice(0, 10) : fromDbDate(d));

/** Shift in effect on `date`: latest history row on or before it, else the earliest row, else the current shift. */
export function resolveShiftOn(emp: ManualEmployeeLite, date: string) {
  const history = [...(emp.shifts ?? [])].sort((a, b) =>
    asStr(a.effectiveFrom).localeCompare(asStr(b.effectiveFrom)),
  );
  let pick = history.filter((h) => asStr(h.effectiveFrom) <= date).pop();
  if (!pick && history.length) pick = history[0];
  return pick
    ? { shiftStart: pick.shiftStart, shiftEnd: pick.shiftEnd, weeklyOffDays: pick.weeklyOffDays }
    : { shiftStart: emp.shiftStart, shiftEnd: emp.shiftEnd, weeklyOffDays: emp.weeklyOffDays };
}

/** True when `date` is a day this employee's attendance is entered manually. */
export function isManuallyTrackedOn(emp: ManualEmployeeLite, date: string): boolean {
  if (asStr(emp.joinDate) > date) return false;
  if (emp.exitDate && asStr(emp.exitDate) < date) return false;
  if (emp.mode === "MANUAL") return true;
  return emp.selfPunchFrom !== null && date < asStr(emp.selfPunchFrom);
}

export function toDayCell(
  emp: ManualEmployeeLite,
  date: string,
  holidays: Map<string, string>,
  entry: DayEntryLite | undefined,
): DayCell {
  const holidayName = holidays.get(date);
  if (holidayName !== undefined) {
    return { date, state: "HOLIDAY", editable: false, holidayName };
  }
  if (resolveShiftOn(emp, date).weeklyOffDays.includes(dayOfWeek(date))) {
    return { date, state: "WEEKLY_OFF", editable: false };
  }
  if (!entry) return { date, state: "NOT_ENTERED", editable: true };
  return {
    date,
    state: "ENTERED",
    editable: true,
    entry: {
      id: entry.id,
      status: entry.status,
      dayPart: entry.dayPart,
      inTime: entry.inAt ? instantToIstHHmm(entry.inAt) : null,
      outTime: entry.outAt ? instantToIstHHmm(entry.outAt) : null,
      reason: entry.reason,
      enteredById: entry.enteredById,
    },
  };
}

/** A reason is needed for edits and for dates older than the correction window. */
export function reasonRequired(date: string, today: string, windowDays: number, isEdit: boolean): boolean {
  return isEdit || daysBetween(date, today) > windowDays;
}

export function validateEntryShape(input: {
  status: "PRESENT" | "LEAVE" | "ABSENT";
  inTime?: string | null;
  outTime?: string | null;
}) {
  if (input.status === "PRESENT") {
    if (!input.inTime || !input.outTime) {
      throw new AttendanceServiceError("INVALID_ENTRY", "Present needs both IN and OUT time.");
    }
    if (hhmmToMinutes(input.outTime) <= hhmmToMinutes(input.inTime)) {
      throw new AttendanceServiceError("INVALID_ENTRY", "OUT time must be after IN time.");
    }
  }
}

export const leaveMarker = (entryId: string) => `MANUAL_ENTRY:${entryId}`;

/* -------------------------------------------------------------------------- */
/* Loading                                                                    */
/* -------------------------------------------------------------------------- */

async function loadEmployees(db: Db, ids?: string[]) {
  const rows = await db.attendanceEmployee.findMany({
    where: {
      OR: [{ mode: "MANUAL" }, { selfPunchFrom: { not: null } }],
      ...(ids ? { id: { in: ids } } : {}),
    },
    include: { shifts: { orderBy: { effectiveFrom: "asc" } } },
    orderBy: [{ name: "asc" }],
  });
  return rows as unknown as ManualEmployeeLite[];
}

async function loadHolidayMap(db: Db, start: string, end: string) {
  const rows = await db.attendanceHoliday.findMany({
    where: { date: { gte: toDbDate(start), lte: toDbDate(end) } },
  });
  return new Map(rows.map((h) => [fromDbDate(h.date), h.name]));
}

async function loadActiveEntries(db: Db, start: string, end: string, employeeIds?: string[]) {
  const rows = await db.attendanceDayEntry.findMany({
    where: {
      voidedAt: null,
      date: { gte: toDbDate(start), lte: toDbDate(end) },
      ...(employeeIds ? { employeeId: { in: employeeIds } } : {}),
    },
  });
  const map = new Map<string, DayEntryLite>();
  for (const r of rows as unknown as DayEntryLite[]) map.set(`${r.employeeId}|${asStr(r.date)}`, r);
  return map;
}

async function loadFinalizedMonths(db: Db, months: string[]) {
  const rows = await db.attendanceMonth.findMany({
    where: { month: { in: months }, state: "FINALIZED" },
  });
  return new Set(rows.map((r) => r.month));
}

async function getCorrectionWindow(db: Db) {
  const s = await db.attendanceSettings.findFirst();
  return s?.correctionWindowDays ?? 7;
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

export async function getDailySheet(db: Db, date: string) {
  if (!isValidDateString(date)) throw new AttendanceServiceError("INVALID_DATE", "Use YYYY-MM-DD.");
  const [employees, holidays, entries, finalized] = await Promise.all([
    loadEmployees(db),
    loadHolidayMap(db, date, date),
    loadActiveEntries(db, date, date),
    loadFinalizedMonths(db, [monthOf(date)]),
  ]);
  const rows = employees
    .filter((e) => isManuallyTrackedOn(e, date))
    .map((e) => {
      const shift = resolveShiftOn(e, date);
      return {
        employeeId: e.id,
        name: e.name,
        employeeCode: e.employeeCode,
        shiftStart: shift.shiftStart,
        shiftEnd: shift.shiftEnd,
        ...toDayCell(e, date, holidays, entries.get(`${e.id}|${date}`)),
      };
    });
  const monthFinalized = finalized.has(monthOf(date));
  return {
    date,
    monthFinalized,
    rows: rows.map((r) => ({ ...r, editable: r.editable && !monthFinalized })),
  };
}

export async function getMonthGrid(db: Db, month: string) {
  if (!isValidMonth(month)) throw new AttendanceServiceError("INVALID_MONTH", "Use YYYY-MM.");
  const { start, end, days } = monthRange(month);
  const [employees, holidays, entries, finalized] = await Promise.all([
    loadEmployees(db),
    loadHolidayMap(db, start, end),
    loadActiveEntries(db, start, end),
    loadFinalizedMonths(db, [month]),
  ]);
  let notEnteredCount = 0;
  const rows = employees
    .filter((e) => days.some((d) => isManuallyTrackedOn(e, d)))
    .map((e) => {
      const cells: Array<DayCell & { shiftStart: string; shiftEnd: string }> = [];
      for (const d of days) {
        if (!isManuallyTrackedOn(e, d)) continue;
        const cell = toDayCell(e, d, holidays, entries.get(`${e.id}|${d}`));
        if (cell.state === "NOT_ENTERED") notEnteredCount += 1;
        const shift = resolveShiftOn(e, d);
        cells.push({ ...cell, shiftStart: shift.shiftStart, shiftEnd: shift.shiftEnd });
      }
      return { employeeId: e.id, name: e.name, employeeCode: e.employeeCode, cells };
    });
  return {
    month,
    monthFinalized: finalized.has(month),
    days,
    holidays: Array.from(holidays, ([date, name]) => ({ date, name })),
    notEnteredCount,
    employees: rows,
  };
}

/** Working days of Manual employees with no entry. Blocks finalize. */
export async function notEnteredWorkingDays(db: Db, month: string) {
  if (!isValidMonth(month)) throw new AttendanceServiceError("INVALID_MONTH", "Use YYYY-MM.");
  const { start, end, days } = monthRange(month);
  const [employees, holidays, entries] = await Promise.all([
    loadEmployees(db),
    loadHolidayMap(db, start, end),
    loadActiveEntries(db, start, end),
  ]);
  const out: Array<{ employeeId: string; name: string; employeeCode: string | null; date: string }> = [];
  for (const e of employees) {
    for (const d of days) {
      if (!isManuallyTrackedOn(e, d)) continue;
      if (toDayCell(e, d, holidays, entries.get(`${e.id}|${d}`)).state === "NOT_ENTERED") {
        out.push({ employeeId: e.id, name: e.name, employeeCode: e.employeeCode, date: d });
      }
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

type Skip = { code: string; message: string };

interface WriteCtx {
  today: string;
  windowDays: number;
  holidays: Map<string, string>;
  entries: Map<string, DayEntryLite>;
  finalized: Set<string>;
}

/** Why an employee/date cannot be written, or null if it can. */
function blockedReason(emp: ManualEmployeeLite, date: string, status: EntryInput["status"], ctx: WriteCtx): Skip | null {
  if (ctx.finalized.has(monthOf(date))) {
    return { code: "MONTH_FINALIZED", message: `Month ${monthOf(date)} is finalized.` };
  }
  if (!isManuallyTrackedOn(emp, date)) {
    return { code: "NOT_TRACKED", message: "Employee is not tracked manually on this date." };
  }
  if (ctx.holidays.has(date)) {
    return { code: "NOT_EDITABLE", message: "Declared holiday: filled automatically." };
  }
  if (resolveShiftOn(emp, date).weeklyOffDays.includes(dayOfWeek(date))) {
    return { code: "NOT_EDITABLE", message: "Weekly off: filled automatically." };
  }
  if (date > ctx.today && status !== "LEAVE") {
    return { code: "FUTURE_DATE", message: "Present or absent cannot be entered for a future date." };
  }
  return null;
}

async function writeOne(
  tx: Parameters<Parameters<Db["$transaction"]>[0]>[0],
  ctx: WriteCtx,
  actor: AttendanceActor,
  emp: ManualEmployeeLite,
  date: string,
  item: Omit<EntryInput, "employeeId">,
  reason: string | null,
  existing: DayEntryLite | undefined,
  now: Date,
) {
  const dayPart = item.status === "LEAVE" ? (item.dayPart ?? "FULL_DAY") : "FULL_DAY";

  if (existing) {
    await tx.attendanceDayEntry.update({
      where: { id: existing.id },
      data: { voidedAt: now, voidedById: actor.id, voidReason: reason },
    });
    await tx.attendancePunch.updateMany({
      where: { dayEntryId: existing.id, voidedAt: null },
      data: { voidedAt: now, voidedById: actor.id, voidReason: reason },
    });
    if (existing.status === "LEAVE") {
      const leave = await tx.attendanceLeave.findFirst({
        where: { employeeId: emp.id, decisionComment: leaveMarker(existing.id), status: "APPROVED" },
      });
      if (leave) {
        await tx.attendanceLeave.update({
          where: { id: leave.id },
          data: { status: "CANCELLED", cancelledById: actor.id, cancelledAt: now, cancelReason: reason },
        });
        await tx.attendanceLeaveDay.updateMany({ where: { leaveId: leave.id }, data: { isActive: false } });
      }
    }
  }

  const inAt = item.status === "PRESENT" && item.inTime ? istInstant(date, item.inTime) : null;
  const outAt = item.status === "PRESENT" && item.outTime ? istInstant(date, item.outTime) : null;

  if (item.status === "LEAVE") {
    const clash = await tx.attendanceLeaveDay.findFirst({
      where: { employeeId: emp.id, date: toDbDate(date), isActive: true },
    });
    if (clash) {
      throw new AttendanceServiceError(
        "LEAVE_CONFLICT",
        "An active leave already exists for this date.",
        409,
        { employeeId: emp.id, date },
      );
    }
  }

  const created = await tx.attendanceDayEntry.create({
    data: {
      employeeId: emp.id,
      date: toDbDate(date),
      status: item.status,
      dayPart,
      inAt,
      outAt,
      reason,
      enteredById: actor.id,
    },
  });

  if (item.status === "PRESENT" && inAt && outAt) {
    await tx.attendancePunch.createMany({
      data: [
        { type: "IN" as const, at: inAt },
        { type: "OUT" as const, at: outAt },
      ].map((p) => ({
        employeeId: emp.id,
        date: toDbDate(date),
        type: p.type,
        at: p.at,
        source: "MANUAL" as const,
        dayEntryId: created.id,
        reason,
        createdById: actor.id,
      })),
    });
  }

  if (item.status === "LEAVE") {
    const leave = await tx.attendanceLeave.create({
      data: {
        employeeId: emp.id,
        fromDate: toDbDate(date),
        toDate: toDbDate(date),
        dayPart,
        category: "OTHER",
        reason: reason ?? "Recorded by HR / Super Admin (manual employee)",
        status: "APPROVED",
        approverId: actor.id,
        decidedAt: now,
        decisionComment: leaveMarker(created.id),
      },
    });
    await tx.attendanceLeaveDay.create({
      data: { leaveId: leave.id, employeeId: emp.id, date: toDbDate(date), dayPart },
    });
  }

  await writeAuditLogTx(tx, {
    tableName: "attendance_day_entries",
    recordId: created.id,
    action: existing ? "UPDATE" : "CREATE",
    oldValue: existing
      ? {
          id: existing.id,
          status: existing.status,
          dayPart: existing.dayPart,
          inAt: existing.inAt?.toISOString() ?? null,
          outAt: existing.outAt?.toISOString() ?? null,
        }
      : null,
    newValue: {
      employeeId: emp.id,
      date,
      status: item.status,
      dayPart,
      inAt: inAt?.toISOString() ?? null,
      outAt: outAt?.toISOString() ?? null,
    },
    performedBy: actor.id,
    reason,
  });
  return created.id as string;
}

function assertCanEnter(actor: AttendanceActor) {
  if (!canEnterManualLogs(actor.roles)) {
    throw new AttendanceServiceError("FORBIDDEN", "You do not have permission for this action.", 403);
  }
}

async function buildCtx(db: Db, dates: string[], employeeIds: string[], now: Date) {
  const sorted = [...dates].sort();
  const start = sorted[0];
  const end = sorted[sorted.length - 1];
  const [windowDays, holidays, entries, finalized, employees] = await Promise.all([
    getCorrectionWindow(db),
    loadHolidayMap(db, start, end),
    loadActiveEntries(db, start, end, employeeIds),
    loadFinalizedMonths(db, Array.from(new Set(dates.map(monthOf)))),
    loadEmployees(db, employeeIds),
  ]);
  const ctx: WriteCtx = { today: istToday(now), windowDays, holidays, entries, finalized };
  return { ctx, employees: new Map(employees.map((e) => [e.id, e])) };
}

/** Save one date's entries (strict: the first invalid row rejects the whole save). */
export async function saveDailyEntries(
  db: Db,
  input: SaveEntriesInput,
  actor: AttendanceActor,
  now: Date = new Date(),
) {
  assertCanEnter(actor);
  const { date } = input;
  const { ctx, employees } = await buildCtx(db, [date], input.entries.map((e) => e.employeeId), now);

  // Validate everything first so nothing is half-written.
  for (const item of input.entries) {
    const where = { employeeId: item.employeeId, date };
    const emp = employees.get(item.employeeId);
    if (!emp) throw new AttendanceServiceError("NOT_FOUND", "Employee not found.", 404, where);
    validateEntryShape(item);
    const blocked = blockedReason(emp, date, item.status, ctx);
    if (blocked) throw new AttendanceServiceError(blocked.code, blocked.message, 409, where);
    const existing = ctx.entries.get(`${emp.id}|${date}`);
    const reason = item.reason?.trim() || null;
    if (reasonRequired(date, ctx.today, ctx.windowDays, !!existing) && !reason) {
      throw new AttendanceServiceError(
        "REASON_REQUIRED",
        existing ? "A reason is required to edit an entry." : "A reason is required for entries older than the correction window.",
        400,
        where,
      );
    }
  }

  return db.$transaction(async (tx) => {
    const saved: Array<{ employeeId: string; entryId: string }> = [];
    for (const item of input.entries) {
      const emp = employees.get(item.employeeId)!;
      const existing = ctx.entries.get(`${emp.id}|${date}`);
      const entryId = await writeOne(tx, ctx, actor, emp, date, item, item.reason?.trim() || null, existing, now);
      saved.push({ employeeId: emp.id, entryId });
    }
    return { date, saved };
  });
}

/** Same entry across employees and dates. Non-editable, finalized and (unless overwrite) already-entered days are skipped. */
export async function bulkFillEntries(
  db: Db,
  input: BulkFillInput,
  actor: AttendanceActor,
  now: Date = new Date(),
) {
  assertCanEnter(actor);
  validateEntryShape(input);
  const dates = Array.from(new Set(input.dates)).sort();
  const { ctx, employees } = await buildCtx(db, dates, input.employeeIds, now);
  const reason = input.reason?.trim() || null;
  const skipped: Array<{ employeeId: string; date: string; code: string; message: string }> = [];
  const plan: Array<{ emp: ManualEmployeeLite; date: string; existing?: DayEntryLite }> = [];

  for (const employeeId of input.employeeIds) {
    const emp = employees.get(employeeId);
    if (!emp) {
      throw new AttendanceServiceError("NOT_FOUND", "Employee not found.", 404, { employeeId });
    }
    for (const date of dates) {
      const blocked = blockedReason(emp, date, input.status, ctx);
      if (blocked) {
        skipped.push({ employeeId, date, ...blocked });
        continue;
      }
      const existing = ctx.entries.get(`${employeeId}|${date}`);
      if (existing && !input.overwrite) {
        skipped.push({ employeeId, date, code: "ALREADY_ENTERED", message: "Already has an entry." });
        continue;
      }
      if (reasonRequired(date, ctx.today, ctx.windowDays, !!existing) && !reason) {
        throw new AttendanceServiceError(
          "REASON_REQUIRED",
          "A reason is required for edits and for dates older than the correction window.",
          400,
          { employeeId, date },
        );
      }
      plan.push({ emp, date, existing });
    }
  }

  const saved = await db.$transaction(async (tx) => {
    let count = 0;
    for (const p of plan) {
      await writeOne(tx, ctx, actor, p.emp, p.date, input, reason, p.existing, now);
      count += 1;
    }
    return count;
  });
  return { saved, skipped };
}
