import { z } from "zod";
import { writeAuditLogTx } from "@/lib/audit";
import {
  AttendanceServiceError,
  assertMonthOpenForDate,
  fromDbDate,
  isValidDateString,
  isValidMonth,
  istToday,
  monthOf,
  monthRange,
  toDbDate,
  type AttendanceActor,
  type Db,
} from "@/lib/attendance-employee-service";
import { notEnteredWorkingDays } from "@/lib/attendance-manual-service";
import { canFinalizeMonth, canManageAttendanceAdmin } from "@/lib/attendance-permissions";

/* -------------------------------------------------------------------------- */
/* Month computation and leave voiding                                        */
/* -------------------------------------------------------------------------- */

/** Figures stored in one AttendanceMonthSnapshot row (minus month/employee/version). */
export interface MonthSnapshotFigures {
  calendarDays: number;
  presentDays: number;
  halfDays: number;
  leaveDays: number;
  holidayDays: number;
  weeklyOffDays: number;
  absentDays: number;
  incompleteDays: number;
  veryLateDays: number;
  lateMarks: number;
  earlyMarks: number;
  absenceDeduction: number;
  halfDayDeduction: number;
  penaltyDeduction: number;
  totalDeductions: number;
  payableDays: number;
  /** Day-by-day breakdown and the settings used. */
  detail?: unknown;
}

/**
 * Compute one employee's month with the real loader and map it to snapshot
 * columns. `closing` makes an incomplete day absent (month close); finalize
 * always passes true. `tx` runs the reads inside the finalize transaction.
 */
export async function computeEmployeeMonth(
  employeeId: string,
  month: string,
  opts: { closing?: boolean; tx?: unknown } = {},
): Promise<MonthSnapshotFigures> {
  const loader = await import("@/lib/attendance-month-loader");
  const result = await loader.computeEmployeeMonth(employeeId, month, {
    closing: opts.closing ?? true,
    tx: opts.tx,
  });
  return loader.snapshotRowFromResult(result);
}

/** Result of voiding leave days on a newly declared holiday. */
export type VoidLeaveDaysOnHoliday = (
  db: Db,
  holidayDate: string,
  actor: AttendanceActor,
) => Promise<unknown>;

/** Approved leave on a newly declared holiday is voided (PRD section 18), on the given client or transaction. */
export const voidLeaveDaysOnHoliday: VoidLeaveDaysOnHoliday = async (db, holidayDate) => {
  const leave = await import("@/lib/attendance-leave-service");
  return leave.voidLeaveDaysOnHoliday(holidayDate, db as never);
};

/* -------------------------------------------------------------------------- */
/* Month state                                                                */
/* -------------------------------------------------------------------------- */

export const reopenSchema = z.object({ reason: z.string().trim().min(5, "Give a reason (min 5 characters)").max(500) });

function assertMonth(month: string) {
  if (!isValidMonth(month)) throw new AttendanceServiceError("INVALID_MONTH", "Use YYYY-MM.");
}

function assertCanFinalize(actor: AttendanceActor) {
  if (!canFinalizeMonth(actor.roles)) {
    throw new AttendanceServiceError("FORBIDDEN", "Only Super Admin can finalize or reopen a month.", 403);
  }
}

export async function listMonthStates(db: Db, year: number) {
  const rows = await db.attendanceMonth.findMany({
    where: { month: { startsWith: `${year}-` } },
  });
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  return Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    const row = byMonth.get(month);
    return {
      month,
      state: row?.state ?? "OPEN",
      version: row?.version ?? 0,
      finalizedById: row?.finalizedById ?? null,
      finalizedAt: row?.finalizedAt ?? null,
      reopenedById: row?.reopenedById ?? null,
      reopenedAt: row?.reopenedAt ?? null,
      reopenReason: row?.reopenReason ?? null,
    };
  });
}

export interface FinalizeDeps {
  computeEmployeeMonth?: (
    employeeId: string,
    month: string,
    opts: { closing?: boolean; tx?: unknown },
  ) => Promise<MonthSnapshotFigures>;
}

export async function finalizeMonth(
  db: Db,
  month: string,
  actor: AttendanceActor,
  deps: FinalizeDeps = {},
  now: Date = new Date(),
) {
  assertCanFinalize(actor);
  assertMonth(month);
  // PRD 11.8: only a fully ended month can be locked; otherwise unjudged days would be absences.
  if (month >= monthOf(istToday(now))) {
    throw new AttendanceServiceError(
      "MONTH_NOT_ENDED",
      "This month has not ended yet. A month can be finalized only after its last day.",
      409,
    );
  }
  const existing = await db.attendanceMonth.findUnique({ where: { month } });
  if (existing?.state === "FINALIZED") {
    throw new AttendanceServiceError("ALREADY_FINALIZED", `Month ${month} is already finalized.`, 409);
  }

  const blocking = await notEnteredWorkingDays(db, month);
  if (blocking.length > 0) {
    throw new AttendanceServiceError(
      "NOT_ENTERED_DAYS",
      "Manual employees have working days that are not entered. Enter them before finalizing.",
      409,
      { notEntered: blocking },
    );
  }

  const { start, end } = monthRange(month);
  const employees = await db.attendanceEmployee.findMany({
    where: {
      joinDate: { lte: toDbDate(end) },
      OR: [{ exitDate: null }, { exitDate: { gte: toDbDate(start) } }],
    },
    select: { id: true },
  });

  const compute = deps.computeEmployeeMonth ?? computeEmployeeMonth;
  const version = (existing?.version ?? 0) + 1;
  return db.$transaction(async (tx) => {
    // Computed inside the transaction so figures and the FINALIZED state commit together.
    const current = await tx.attendanceMonth.findUnique({ where: { month } });
    if (current?.state === "FINALIZED") {
      throw new AttendanceServiceError("ALREADY_FINALIZED", `Month ${month} is already finalized.`, 409);
    }
    const figures: Array<{ employeeId: string; figures: MonthSnapshotFigures }> = [];
    for (const e of employees) {
      figures.push({ employeeId: e.id, figures: await compute(e.id, month, { closing: true, tx }) });
    }
    const row = await tx.attendanceMonth.upsert({
      where: { month },
      create: {
        month,
        state: "FINALIZED",
        version,
        finalizedById: actor.id,
        finalizedAt: now,
      },
      update: {
        state: "FINALIZED",
        version,
        finalizedById: actor.id,
        finalizedAt: now,
      },
    });
    if (figures.length) {
      await tx.attendanceMonthSnapshot.createMany({
        data: figures.map(({ employeeId, figures: f }) => {
          const { detail, ...rest } = f;
          return {
            monthId: row.id,
            month,
            employeeId,
            version,
            ...rest,
            ...(detail === undefined ? {} : { detail: detail as never }),
          };
        }),
      });
    }
    await writeAuditLogTx(tx, {
      tableName: "attendance_months",
      recordId: row.id,
      action: "UPDATE",
      oldValue: { month, state: existing?.state ?? "OPEN", version: existing?.version ?? 0 },
      newValue: { month, state: "FINALIZED", version, employees: figures.length },
      performedBy: actor.id,
      reason: "Month finalized",
    });
    return { month, state: "FINALIZED" as const, version, employees: figures.length };
  }, { timeout: 120_000, maxWait: 10_000, isolationLevel: "Serializable" });
}

export async function reopenMonth(
  db: Db,
  month: string,
  reason: string,
  actor: AttendanceActor,
  now: Date = new Date(),
) {
  assertCanFinalize(actor);
  assertMonth(month);
  const trimmed = reason?.trim() ?? "";
  if (trimmed.length < 5) {
    throw new AttendanceServiceError("REASON_REQUIRED", "A reason is required to reopen a month.");
  }
  const existing = await db.attendanceMonth.findUnique({ where: { month } });
  if (!existing || existing.state !== "FINALIZED") {
    throw new AttendanceServiceError("NOT_FINALIZED", `Month ${month} is not finalized.`, 409);
  }
  // Snapshots are intentionally kept; the next finalize writes a higher version.
  return db.$transaction(async (tx) => {
    const row = await tx.attendanceMonth.update({
      where: { month },
      data: { state: "OPEN", reopenedById: actor.id, reopenedAt: now, reopenReason: trimmed },
    });
    await writeAuditLogTx(tx, {
      tableName: "attendance_months",
      recordId: row.id,
      action: "UPDATE",
      oldValue: { month, state: "FINALIZED", version: existing.version },
      newValue: { month, state: "OPEN", version: existing.version },
      performedBy: actor.id,
      reason: trimmed,
    });
    return { month, state: "OPEN" as const, version: existing.version };
  });
}

/* -------------------------------------------------------------------------- */
/* Holidays                                                                   */
/* -------------------------------------------------------------------------- */

export const addHolidaySchema = z.object({
  date: z.string().refine(isValidDateString, "Use YYYY-MM-DD"),
  name: z.string().trim().min(1).max(120),
  note: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((v) => (v ? v : null)),
});
export type AddHolidayInput = z.infer<typeof addHolidaySchema>;

function assertCanManageHolidays(actor: AttendanceActor) {
  if (!canManageAttendanceAdmin(actor.roles)) {
    throw new AttendanceServiceError("FORBIDDEN", "You do not have permission for this action.", 403);
  }
}

const serializeHoliday = (h: { id: string; date: Date; name: string; note: string | null }) => ({
  id: h.id,
  date: fromDbDate(h.date),
  name: h.name,
  note: h.note,
});

export async function listHolidays(db: Db, filter: { year?: number; month?: string } = {}) {
  let range: { gte: Date; lte: Date } | undefined;
  if (filter.month) {
    assertMonth(filter.month);
    const { start, end } = monthRange(filter.month);
    range = { gte: toDbDate(start), lte: toDbDate(end) };
  } else if (filter.year) {
    range = { gte: toDbDate(`${filter.year}-01-01`), lte: toDbDate(`${filter.year}-12-31`) };
  }
  const rows = await db.attendanceHoliday.findMany({
    where: range ? { date: range } : {},
    orderBy: { date: "asc" },
  });
  return rows.map(serializeHoliday);
}

export async function addHoliday(
  db: Db,
  input: AddHolidayInput,
  actor: AttendanceActor,
  deps: { voidLeaveDaysOnHoliday?: VoidLeaveDaysOnHoliday } = {},
) {
  assertCanManageHolidays(actor);
  await assertMonthOpenForDate(db, input.date);
  const dup = await db.attendanceHoliday.findUnique({ where: { date: toDbDate(input.date) } });
  if (dup) {
    throw new AttendanceServiceError("DUPLICATE_HOLIDAY", "A holiday is already declared on this date.", 409);
  }
  const created = await db.$transaction(async (tx) => {
    const row = await tx.attendanceHoliday.create({
      data: { date: toDbDate(input.date), name: input.name, note: input.note, createdById: actor.id },
    });
    await writeAuditLogTx(tx, {
      tableName: "attendance_holidays",
      recordId: row.id,
      action: "CREATE",
      newValue: serializeHoliday(row),
      performedBy: actor.id,
    });
    // Approved leave on a newly declared holiday is voided (PRD section 18), atomically with the holiday.
    await (deps.voidLeaveDaysOnHoliday ?? voidLeaveDaysOnHoliday)(tx as Db, input.date, actor);
    return serializeHoliday(row);
  });
  return created;
}

export async function removeHoliday(db: Db, id: string, actor: AttendanceActor) {
  assertCanManageHolidays(actor);
  const row = await db.attendanceHoliday.findUnique({ where: { id } });
  if (!row) throw new AttendanceServiceError("NOT_FOUND", "Holiday not found.", 404);
  await assertMonthOpenForDate(db, fromDbDate(row.date));
  await db.$transaction(async (tx) => {
    await tx.attendanceHoliday.delete({ where: { id } });
    await writeAuditLogTx(tx, {
      tableName: "attendance_holidays",
      recordId: id,
      action: "UPDATE",
      oldValue: serializeHoliday(row),
      newValue: { removed: true },
      performedBy: actor.id,
      reason: "Holiday removed",
    });
  });
  return { id, removed: true };
}
