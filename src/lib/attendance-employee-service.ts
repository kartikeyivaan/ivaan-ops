import type { PrismaClient } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { writeAuditLogTx } from "@/lib/audit";
import { canManageAttendanceAdmin, canManageAttendanceSettings } from "@/lib/attendance-permissions";
import { isAttendanceDisplayOnly } from "@/lib/rbac";

/* -------------------------------------------------------------------------- */
/* Shared errors and date helpers (also used by the manual and month services) */
/* -------------------------------------------------------------------------- */

export class AttendanceServiceError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public details?: unknown,
  ) {
    super(message);
    this.name = "AttendanceServiceError";
  }
}

/** Convert a thrown service error into the standard `{ code, message, details }` response. */
export function attendanceErrorResponse(error: unknown) {
  if (error instanceof AttendanceServiceError) {
    return NextResponse.json(
      { code: error.code, message: error.message, details: error.details },
      { status: error.status },
    );
  }
  console.error("Attendance route error", error);
  return NextResponse.json(
    { code: "INTERNAL_ERROR", message: "Something went wrong." },
    { status: 500 },
  );
}

export type AttendanceActor = { id: string; roles: string[] };
export type Db = PrismaClient;

export const IST_OFFSET_MINUTES = 330;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function isValidMonth(value: string): boolean {
  return MONTH_RE.test(value);
}

export function isValidHHmm(value: string): boolean {
  return HHMM_RE.test(value);
}

export function hhmmToMinutes(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

/** "YYYY-MM-DD" -> Date at UTC midnight (the value stored in @db.Date columns). */
export function toDbDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** Date from a @db.Date column (or ISO string) -> "YYYY-MM-DD". */
export function fromDbDate(value: Date | string): string {
  return (typeof value === "string" ? new Date(value) : value).toISOString().slice(0, 10);
}

/** Today's Asia/Kolkata calendar date. */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** Asia/Kolkata local date + "HH:mm" -> UTC instant. */
export function istInstant(date: string, hhmm: string): Date {
  return new Date(`${date}T${hhmm}:00.000+05:30`);
}

/** UTC instant -> Asia/Kolkata "HH:mm". */
export function instantToIstHHmm(instant: Date | string): string {
  const d = typeof instant === "string" ? new Date(instant) : instant;
  return new Date(d.getTime() + IST_OFFSET_MINUTES * 60_000).toISOString().slice(11, 16);
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function monthRange(month: string): { start: string; end: string; days: string[] } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days: string[] = [];
  for (let d = 1; d <= last; d += 1) days.push(`${month}-${String(d).padStart(2, "0")}`);
  return { start: days[0], end: days[days.length - 1], days };
}

export function dayOfWeek(date: string): number {
  return toDbDate(date).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toDbDate(to).getTime() - toDbDate(from).getTime()) / 86_400_000);
}

/** Throws MONTH_FINALIZED when the month holding `date` is locked. */
export async function assertMonthOpenForDate(db: Pick<Db, "attendanceMonth">, date: string) {
  const row = await db.attendanceMonth.findUnique({ where: { month: monthOf(date) } });
  if (row?.state === "FINALIZED") {
    throw new AttendanceServiceError(
      "MONTH_FINALIZED",
      `Month ${monthOf(date)} is finalized. Super Admin must reopen it first.`,
      409,
      { month: monthOf(date) },
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const hhmm = z.string().refine(isValidHHmm, "Use HH:mm (24 hour)");
const dateStr = z.string().refine(isValidDateString, "Use YYYY-MM-DD");
const weeklyOff = z
  .array(z.number().int().min(0).max(6))
  .max(7)
  .transform((v) => Array.from(new Set(v)).sort((a, b) => a - b));
const optText = z
  .string()
  .trim()
  .max(200)
  .nullish()
  .transform((v) => (v ? v : null));

export function validateShift(shiftStart: string, shiftEnd: string, weeklyOffDays: number[]) {
  if (!isValidHHmm(shiftStart) || !isValidHHmm(shiftEnd)) {
    throw new AttendanceServiceError("INVALID_SHIFT", "Shift times must be HH:mm.");
  }
  if (hhmmToMinutes(shiftEnd) <= hhmmToMinutes(shiftStart)) {
    throw new AttendanceServiceError("INVALID_SHIFT", "Shift end must be after shift start.");
  }
  if (weeklyOffDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    throw new AttendanceServiceError("INVALID_SHIFT", "Weekly off days must be 0 (Sunday) to 6 (Saturday).");
  }
}

const employeeBase = {
  reportsToId: z.string().uuid().nullish(),
  joinDate: dateStr,
  exitDate: dateStr.nullish(),
  shiftStart: hhmm.optional(),
  shiftEnd: hhmm.optional(),
  weeklyOffDays: weeklyOff.optional(),
};

export const createEmployeeSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("SELF"),
    userId: z.string().uuid(),
    mobile: optText,
    designation: optText,
    ...employeeBase,
  }),
  z.object({
    mode: z.literal("MANUAL"),
    name: z.string().trim().min(1).max(120),
    employeeCode: z.string().trim().min(1).max(40),
    mobile: optText,
    designation: optText,
    ...employeeBase,
  }),
]);
export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;

export const addUsersSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(500),
  joinDate: dateStr,
  shiftStart: hhmm.optional(),
  shiftEnd: hhmm.optional(),
  weeklyOffDays: weeklyOff.optional(),
});
export type AddUsersInput = z.infer<typeof addUsersSchema>;

export const updateEmployeeSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  employeeCode: z.string().trim().min(1).max(40).optional(),
  mobile: optText.optional(),
  designation: optText.optional(),
  reportsToId: z.string().uuid().nullish(),
  joinDate: dateStr.optional(),
  exitDate: dateStr.nullish(),
  isActive: z.boolean().optional(),
  /** Date an on/off switch takes effect (becomes exitDate when turning off). Default today. */
  effectiveDate: dateStr.optional(),
  shiftStart: hhmm.optional(),
  shiftEnd: hhmm.optional(),
  weeklyOffDays: weeklyOff.optional(),
  allowEitherCheck: z.boolean().optional(),
  /** Date a shift / weekly-off change takes effect. Default today; may not be in the past. */
  shiftEffectiveFrom: dateStr.optional(),
});
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

export const linkLoginSchema = z.object({
  userId: z.string().uuid(),
  /** Date from which the person punches themselves. */
  effectiveFrom: dateStr,
});
export type LinkLoginInput = z.infer<typeof linkLoginSchema>;

/* -------------------------------------------------------------------------- */
/* Serialisation                                                              */
/* -------------------------------------------------------------------------- */

type EmployeeRow = {
  id: string;
  userId: string | null;
  mode: "SELF" | "MANUAL";
  name: string;
  employeeCode: string | null;
  mobile: string | null;
  designation: string | null;
  reportsToId: string | null;
  joinDate: Date;
  exitDate: Date | null;
  selfPunchFrom: Date | null;
  isActive: boolean;
  shiftStart: string;
  shiftEnd: string;
  weeklyOffDays: number[];
  allowEitherCheck?: boolean;
  shifts?: Array<{ effectiveFrom: Date; shiftStart: string; shiftEnd: string; weeklyOffDays: number[] }>;
};

export function serializeEmployee(e: EmployeeRow) {
  return {
    id: e.id,
    userId: e.userId,
    mode: e.mode,
    name: e.name,
    employeeCode: e.employeeCode,
    mobile: e.mobile,
    designation: e.designation,
    reportsToId: e.reportsToId,
    joinDate: fromDbDate(e.joinDate),
    exitDate: e.exitDate ? fromDbDate(e.exitDate) : null,
    selfPunchFrom: e.selfPunchFrom ? fromDbDate(e.selfPunchFrom) : null,
    isActive: e.isActive,
    shiftStart: e.shiftStart,
    shiftEnd: e.shiftEnd,
    weeklyOffDays: e.weeklyOffDays,
    allowEitherCheck: e.allowEitherCheck ?? false,
    ...(e.shifts
      ? {
          shiftHistory: e.shifts.map((s) => ({
            effectiveFrom: fromDbDate(s.effectiveFrom),
            shiftStart: s.shiftStart,
            shiftEnd: s.shiftEnd,
            weeklyOffDays: s.weeklyOffDays,
          })),
        }
      : {}),
  };
}

const sameArray = (a: number[], b: number[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/* -------------------------------------------------------------------------- */
/* Queries                                                                    */
/* -------------------------------------------------------------------------- */

export async function listEmployees(
  db: Db,
  filter: { mode?: "SELF" | "MANUAL"; active?: boolean; q?: string } = {},
) {
  const rows = await db.attendanceEmployee.findMany({
    where: {
      ...(filter.mode ? { mode: filter.mode } : {}),
      ...(filter.active === undefined ? {} : { isActive: filter.active }),
      ...(filter.q
        ? {
            OR: [
              { name: { contains: filter.q, mode: "insensitive" as const } },
              { employeeCode: { contains: filter.q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    orderBy: [{ name: "asc" }],
  });
  return rows.map((r) => serializeEmployee(r as EmployeeRow));
}

export async function getEmployee(db: Db, id: string) {
  const row = await db.attendanceEmployee.findUnique({
    where: { id },
    include: { shifts: { orderBy: { effectiveFrom: "asc" } } },
  });
  return row ? serializeEmployee(row as EmployeeRow) : null;
}

/* -------------------------------------------------------------------------- */
/* Mutations                                                                  */
/* -------------------------------------------------------------------------- */

export async function createEmployee(db: Db, input: CreateEmployeeInput, actor: AttendanceActor) {
  if (!canManageAttendanceAdmin(actor.roles)) {
    throw new AttendanceServiceError("FORBIDDEN", "You do not have permission for this action.", 403);
  }
  if (input.mode === "SELF" && !canManageAttendanceSettings(actor.roles)) {
    throw new AttendanceServiceError(
      "FORBIDDEN",
      "Only Super Admin can flag a user for self-punch attendance.",
      403,
    );
  }
  if (input.exitDate && input.exitDate < input.joinDate) {
    throw new AttendanceServiceError("INVALID_DATES", "Exit date cannot be before joining date.");
  }

  const settings = await db.attendanceSettings.findFirst();
  const shiftStart = input.shiftStart ?? settings?.defaultShiftStart ?? "10:00";
  const shiftEnd = input.shiftEnd ?? settings?.defaultShiftEnd ?? "18:30";
  const weeklyOffDays = input.weeklyOffDays ?? [0];
  validateShift(shiftStart, shiftEnd, weeklyOffDays);

  let name: string;
  let userId: string | null = null;
  if (input.mode === "SELF") {
    const user = await db.user.findUnique({ where: { id: input.userId } });
    if (!user) throw new AttendanceServiceError("USER_NOT_FOUND", "User not found.", 404);
    const existing = await db.attendanceEmployee.findUnique({ where: { userId: input.userId } });
    if (existing) {
      throw new AttendanceServiceError("ALREADY_EMPLOYEE", "This user is already an attendance employee.", 409);
    }
    name = user.name;
    userId = user.id;
  } else {
    name = input.name;
    const dup = await db.attendanceEmployee.findUnique({ where: { employeeCode: input.employeeCode } });
    if (dup) {
      throw new AttendanceServiceError("DUPLICATE_CODE", "Employee code is already in use.", 409);
    }
  }
  if (input.reportsToId) {
    const mgr = await db.user.findUnique({ where: { id: input.reportsToId } });
    if (!mgr) throw new AttendanceServiceError("USER_NOT_FOUND", "Reporting person not found.", 404);
  }

  return db.$transaction(async (tx) => {
    const created = await tx.attendanceEmployee.create({
      data: {
        userId,
        mode: input.mode,
        name,
        employeeCode: input.mode === "MANUAL" ? input.employeeCode : null,
        mobile: input.mobile ?? null,
        designation: input.designation ?? null,
        reportsToId: input.reportsToId ?? null,
        joinDate: toDbDate(input.joinDate),
        exitDate: input.exitDate ? toDbDate(input.exitDate) : null,
        isActive: true,
        shiftStart,
        shiftEnd,
        weeklyOffDays,
        createdById: actor.id,
      },
    });
    await tx.attendanceEmployeeShift.create({
      data: {
        employeeId: created.id,
        effectiveFrom: toDbDate(input.joinDate),
        shiftStart,
        shiftEnd,
        weeklyOffDays,
        createdById: actor.id,
      },
    });
    const result = serializeEmployee(created as EmployeeRow);
    await writeAuditLogTx(tx, {
      tableName: "attendance_employees",
      recordId: created.id,
      action: "CREATE",
      newValue: result,
      performedBy: actor.id,
    });
    return result;
  });
}

/**
 * Flag several User Management accounts for self-punch in one go. Accounts that are
 * already employees, inactive, demo or the QR display login are skipped.
 */
export async function addUsersAsEmployees(db: Db, input: AddUsersInput, actor: AttendanceActor) {
  if (!canManageAttendanceSettings(actor.roles)) {
    throw new AttendanceServiceError("FORBIDDEN", "Only Super Admin can flag a user for self-punch attendance.", 403);
  }
  const userIds = Array.from(new Set(input.userIds));
  const users = await db.user.findMany({
    where: { id: { in: userIds }, status: "ACTIVE", isDemo: false },
    include: { roles: { include: { role: true } } },
  });
  const eligible = users.filter((u) => !isAttendanceDisplayOnly(u.roles.map((r) => r.role.name)));

  const { joinDate, shiftStart, shiftEnd, weeklyOffDays } = input;
  const common = { joinDate, shiftStart, shiftEnd, weeklyOffDays };
  let added = 0;
  for (const user of eligible) {
    try {
      await createEmployee(db, { ...common, mode: "SELF", userId: user.id, mobile: null, designation: null }, actor);
      added += 1;
    } catch (error) {
      if (!(error instanceof AttendanceServiceError) || error.code !== "ALREADY_EMPLOYEE") throw error;
    }
  }
  return { added, skipped: userIds.length - added };
}

export async function updateEmployee(
  db: Db,
  id: string,
  input: UpdateEmployeeInput,
  actor: AttendanceActor,
  now: Date = new Date(),
) {
  if (!canManageAttendanceAdmin(actor.roles)) {
    throw new AttendanceServiceError("FORBIDDEN", "You do not have permission for this action.", 403);
  }
  const emp = (await db.attendanceEmployee.findUnique({ where: { id } })) as EmployeeRow | null;
  if (!emp) throw new AttendanceServiceError("NOT_FOUND", "Attendance employee not found.", 404);

  const isSuperAdmin = canManageAttendanceSettings(actor.roles);
  const isRealUser = emp.userId !== null;
  if (input.allowEitherCheck !== undefined && !isSuperAdmin) {
    throw new AttendanceServiceError("FORBIDDEN", "Only Super Admin can change the location check exception.", 403);
  }
  const touchesSuperAdminFields =
    input.reportsToId !== undefined ||
    input.isActive !== undefined ||
    input.joinDate !== undefined ||
    input.exitDate !== undefined ||
    input.shiftStart !== undefined ||
    input.shiftEnd !== undefined ||
    input.weeklyOffDays !== undefined;
  if (isRealUser && touchesSuperAdminFields && !isSuperAdmin) {
    throw new AttendanceServiceError(
      "FORBIDDEN",
      "Only Super Admin can change scope, reporting line, dates, shift or weekly off of a self-punch employee.",
      403,
    );
  }
  if (input.employeeCode !== undefined && isRealUser) {
    throw new AttendanceServiceError("INVALID_FIELD", "Employee code applies to manual employees only.");
  }

  const today = istToday(now);
  const data: Record<string, unknown> = {};
  if (input.name !== undefined && !isRealUser) data.name = input.name;
  if (input.name !== undefined && isRealUser) {
    throw new AttendanceServiceError("INVALID_FIELD", "A self-punch employee's name follows the user account.");
  }
  if (input.mobile !== undefined) data.mobile = input.mobile;
  if (input.allowEitherCheck !== undefined) data.allowEitherCheck = input.allowEitherCheck;
  if (input.designation !== undefined) data.designation = input.designation;
  if (input.reportsToId !== undefined) {
    if (input.reportsToId) {
      const mgr = await db.user.findUnique({ where: { id: input.reportsToId } });
      if (!mgr) throw new AttendanceServiceError("USER_NOT_FOUND", "Reporting person not found.", 404);
    }
    data.reportsToId = input.reportsToId ?? null;
  }
  if (input.employeeCode !== undefined && input.employeeCode !== emp.employeeCode) {
    const dup = await db.attendanceEmployee.findUnique({ where: { employeeCode: input.employeeCode } });
    if (dup && dup.id !== id) {
      throw new AttendanceServiceError("DUPLICATE_CODE", "Employee code is already in use.", 409);
    }
    data.employeeCode = input.employeeCode;
  }

  const joinDate = input.joinDate ?? fromDbDate(emp.joinDate);
  let exitDate = input.exitDate !== undefined ? input.exitDate : emp.exitDate ? fromDbDate(emp.exitDate) : null;
  if (input.joinDate !== undefined) data.joinDate = toDbDate(input.joinDate);

  if (input.isActive === false && emp.isActive) {
    const effective = input.effectiveDate ?? today;
    await assertMonthOpenForDate(db, effective);
    exitDate = input.exitDate ?? effective;
    data.isActive = false;
  } else if (input.isActive === true && !emp.isActive) {
    exitDate = input.exitDate ?? null;
    data.isActive = true;
  }
  if (exitDate && exitDate < joinDate) {
    throw new AttendanceServiceError("INVALID_DATES", "Exit date cannot be before joining date.");
  }
  if (exitDate !== (emp.exitDate ? fromDbDate(emp.exitDate) : null)) {
    data.exitDate = exitDate ? toDbDate(exitDate) : null;
  }

  // Shift / weekly off: history row, never rewrite past dates.
  const nextShiftStart = input.shiftStart ?? emp.shiftStart;
  const nextShiftEnd = input.shiftEnd ?? emp.shiftEnd;
  const nextWeeklyOff = input.weeklyOffDays ?? emp.weeklyOffDays;
  const shiftChanged =
    nextShiftStart !== emp.shiftStart ||
    nextShiftEnd !== emp.shiftEnd ||
    !sameArray(nextWeeklyOff, emp.weeklyOffDays);
  let shiftEffective: string | null = null;
  if (shiftChanged) {
    validateShift(nextShiftStart, nextShiftEnd, nextWeeklyOff);
    shiftEffective = input.shiftEffectiveFrom ?? today;
    if (shiftEffective < today) {
      throw new AttendanceServiceError(
        "SHIFT_BACKDATED",
        "A shift or weekly-off change cannot take effect on a past date.",
      );
    }
    await assertMonthOpenForDate(db, shiftEffective);
    if (shiftEffective <= today) {
      data.shiftStart = nextShiftStart;
      data.shiftEnd = nextShiftEnd;
      data.weeklyOffDays = nextWeeklyOff;
    }
  }

  if (Object.keys(data).length === 0 && !shiftChanged) {
    return serializeEmployee(emp);
  }

  return db.$transaction(async (tx) => {
    if (shiftChanged && shiftEffective) {
      await tx.attendanceEmployeeShift.upsert({
        where: { employeeId_effectiveFrom: { employeeId: id, effectiveFrom: toDbDate(shiftEffective) } },
        create: {
          employeeId: id,
          effectiveFrom: toDbDate(shiftEffective),
          shiftStart: nextShiftStart,
          shiftEnd: nextShiftEnd,
          weeklyOffDays: nextWeeklyOff,
          createdById: actor.id,
        },
        update: { shiftStart: nextShiftStart, shiftEnd: nextShiftEnd, weeklyOffDays: nextWeeklyOff },
      });
    }
    const updated = Object.keys(data).length
      ? await tx.attendanceEmployee.update({ where: { id }, data })
      : emp;
    const result = serializeEmployee(updated as EmployeeRow);
    await writeAuditLogTx(tx, {
      tableName: "attendance_employees",
      recordId: id,
      action: "UPDATE",
      oldValue: serializeEmployee(emp),
      newValue: { ...result, ...(shiftEffective ? { shiftEffectiveFrom: shiftEffective } : {}) },
      performedBy: actor.id,
    });
    return result;
  });
}

/** Link a login to a MANUAL employee and switch them to SELF from an effective date. */
export async function linkLogin(db: Db, id: string, input: LinkLoginInput, actor: AttendanceActor) {
  if (!canManageAttendanceAdmin(actor.roles)) {
    throw new AttendanceServiceError("FORBIDDEN", "You do not have permission for this action.", 403);
  }
  const emp = (await db.attendanceEmployee.findUnique({ where: { id } })) as EmployeeRow | null;
  if (!emp) throw new AttendanceServiceError("NOT_FOUND", "Attendance employee not found.", 404);
  if (emp.mode !== "MANUAL" || emp.userId) {
    throw new AttendanceServiceError("NOT_MANUAL", "Only a manual employee without a login can be linked.", 409);
  }
  if (input.effectiveFrom < fromDbDate(emp.joinDate)) {
    throw new AttendanceServiceError("INVALID_DATES", "Effective date cannot be before the joining date.");
  }
  await assertMonthOpenForDate(db, input.effectiveFrom);
  const user = await db.user.findUnique({ where: { id: input.userId } });
  if (!user) throw new AttendanceServiceError("USER_NOT_FOUND", "User not found.", 404);
  const taken = await db.attendanceEmployee.findUnique({ where: { userId: input.userId } });
  if (taken) {
    throw new AttendanceServiceError("ALREADY_EMPLOYEE", "This user is already an attendance employee.", 409);
  }

  return db.$transaction(async (tx) => {
    const updated = await tx.attendanceEmployee.update({
      where: { id },
      data: { userId: user.id, mode: "SELF", selfPunchFrom: toDbDate(input.effectiveFrom) },
    });
    const result = serializeEmployee(updated as EmployeeRow);
    await writeAuditLogTx(tx, {
      tableName: "attendance_employees",
      recordId: id,
      action: "UPDATE",
      oldValue: serializeEmployee(emp),
      newValue: { ...result, linkedUserId: user.id },
      performedBy: actor.id,
      reason: "Linked login and switched to self-punch",
    });
    return result;
  });
}
