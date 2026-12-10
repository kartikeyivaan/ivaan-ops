/**
 * Attendance correction requests, manual log entry and punch void.
 * PRD: docs/PRD-ATTENDANCE-LEAVE.md v0.5 sections 5, 8, 14, 16.
 *
 * Conventions:
 * - Calendar dates are "YYYY-MM-DD" (Asia/Kolkata); timestamps are UTC Dates.
 * - Services throw AttendanceRequestError; routes map it with
 *   attendanceRequestErrorResponse().
 * - AttendancePunch rows are append-only; replacing/voiding only sets voidedAt.
 */
import {
  type AttendanceCorrectionStatus,
  type AttendanceCorrectionType,
  type AttendancePunchType,
  type Prisma,
  type PrismaClient,
} from "@prisma/client";
import { NextResponse } from "next/server";

import {
  canApproveRequests,
  canEnterManualLogs,
  canViewAllAttendance,
} from "@/lib/attendance-permissions";
import { writeAuditLogTx } from "@/lib/audit";
import { getBusinessToday, parseBusinessDate } from "@/lib/business-dates";
import { ROLES } from "@/lib/rbac";

type Db = PrismaClient | Prisma.TransactionClient;

export const ATTENDANCE_AUDIT_TABLES = {
  CORRECTION: "attendance_corrections",
  LEAVE: "attendance_leaves",
  PUNCH: "attendance_punches",
} as const;

export const MIN_REASON_LENGTH = 10;

// ------------------------------------------------------------------ errors

export class AttendanceRequestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AttendanceRequestError";
  }
}

export function attendanceRequestErrorResponse(error: unknown, context: string) {
  if (error instanceof AttendanceRequestError) {
    return NextResponse.json(
      { code: error.code, message: error.message, details: error.details },
      { status: error.status },
    );
  }
  if ((error as { code?: string } | null)?.code === "P2034") {
    return NextResponse.json(
      { code: "CONFLICT", message: "Another change was being saved. Please try again." },
      { status: 409 },
    );
  }
  console.error(`${context} failed`, error);
  return NextResponse.json(
    { code: "INTERNAL_ERROR", message: "Something went wrong." },
    { status: 500 },
  );
}

// ----------------------------------------------------------- date helpers

const IST_OFFSET_MS = 330 * 60 * 1000;

/** "YYYY-MM-DD" of a @db.Date value. */
export function dateToString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Asia/Kolkata calendar date of an instant. */
export function istDateOf(instant: Date): string {
  return new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** "HH:mm" local on `date`, or an ISO instant string, to a UTC Date. */
export function toInstant(date: string, value: string | Date): Date {
  if (value instanceof Date) return value;
  if (/^\d{1,2}:\d{2}$/.test(value)) {
    const [h, m] = value.split(":");
    return new Date(`${date}T${h.padStart(2, "0")}:${m}:00+05:30`);
  }
  return new Date(value);
}

export function addDaysToDate(date: string, days: number): string {
  const d = parseBusinessDate(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round(
    (parseBusinessDate(to).getTime() - parseBusinessDate(from).getTime()) / 86_400_000,
  );
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

// ------------------------------------------------------------ shared reads

export type AttendanceRequestSettings = {
  correctionWindowDays: number;
  leaveBackdateWindowDays: number;
};

export async function getRequestSettings(db: Db): Promise<AttendanceRequestSettings> {
  const row = await db.attendanceSettings.findFirst({
    select: { correctionWindowDays: true, leaveBackdateWindowDays: true },
  });
  return {
    correctionWindowDays: row?.correctionWindowDays ?? 7,
    leaveBackdateWindowDays: row?.leaveBackdateWindowDays ?? 7,
  };
}

/** Throws MONTH_FINALIZED if any of the dates falls in a finalized month. */
export async function assertMonthsOpen(db: Db, dates: string[]) {
  const months = [...new Set(dates.map(monthOf))];
  if (!months.length) return;
  const finalized = await db.attendanceMonth.findMany({
    where: { month: { in: months }, state: "FINALIZED" },
    select: { month: true },
  });
  if (finalized.length) {
    throw new AttendanceRequestError(
      "MONTH_FINALIZED",
      `The month ${finalized[0].month} is finalized. Ask Super Admin to reopen it first.`,
      409,
    );
  }
}

export async function getSelfEmployee(db: Db, userId: string) {
  const employee = await db.attendanceEmployee.findUnique({ where: { userId } });
  if (!employee || employee.mode !== "SELF" || !employee.isActive) {
    throw new AttendanceRequestError(
      "NOT_ATTENDANCE_EMPLOYEE",
      "You are not set up as an attendance employee.",
      403,
    );
  }
  return employee;
}

/** Where-clause limiting AttendanceEmployee to what the user may see; undefined = all. */
export function attendanceEmployeeScope(
  userId: string,
  roles: string[],
): Prisma.AttendanceEmployeeWhereInput | undefined {
  if (canViewAllAttendance(roles)) return undefined;
  return { OR: [{ userId }, { reportsToId: userId }] };
}

// ------------------------------------------------------------ notifications

type NotifyEmployee = { id: string; name: string; userId: string | null; reportsToId: string | null };

/**
 * Notify the approver(s): the reporting manager, or (no manager / manager is the
 * applicant) every active Super Admin and HR user. The applicant is never notified.
 */
export async function notifyApprovers(
  db: Db,
  employee: NotifyEmployee,
  input: { title: string; message: string; module?: string; href?: string },
) {
  let userIds: string[] = [];
  if (employee.reportsToId && employee.reportsToId !== employee.userId) {
    userIds = [employee.reportsToId];
  } else {
    const users = await db.user.findMany({
      where: {
        status: "ACTIVE",
        roles: { some: { role: { name: { in: [ROLES.SUPER_ADMIN, ROLES.HR] } } } },
      },
      select: { id: true },
    });
    userIds = users.map((u) => u.id).filter((id) => id !== employee.userId);
  }
  if (!userIds.length) return { count: 0 };
  return db.notification.createMany({
    data: userIds.map((userId) => ({
      userId,
      title: input.title,
      message: input.message,
      module: input.module ?? "attendance",
      href: input.href ?? "/approvals",
    })),
  });
}

export async function notifyEmployee(
  db: Db,
  userId: string | null,
  input: { title: string; message: string; href?: string },
) {
  if (!userId) return null;
  return db.notification.create({
    data: {
      userId,
      title: input.title,
      message: input.message,
      module: "attendance",
      href: input.href ?? "/attendance/requests",
    },
  });
}

// -------------------------------------------------------- effective punches

export type PunchLike = {
  type: AttendancePunchType;
  at: Date;
  source: "AUTO" | "MANUAL";
  voidedAt: Date | null;
  createdAt?: Date;
};

/**
 * Effective time for one punch type: the latest non-voided MANUAL punch replaces
 * the AUTO punch; otherwise the earliest non-voided AUTO punch.
 */
export function effectivePunchTime(punches: PunchLike[], type: AttendancePunchType): Date | null {
  const live = punches.filter((p) => p.type === type && !p.voidedAt);
  const manual = live
    .filter((p) => p.source === "MANUAL")
    .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  if (manual.length) return manual[0].at;
  const auto = live.filter((p) => p.source === "AUTO").sort((a, b) => a.at.getTime() - b.at.getTime());
  return auto.length ? auto[0].at : null;
}

/** OUT must be after IN, taking the other side from existing effective punches. */
export async function assertPunchOrder(
  db: Db,
  employeeId: string,
  date: string,
  proposed: { inAt?: Date | null; outAt?: Date | null },
) {
  let inAt = proposed.inAt ?? null;
  let outAt = proposed.outAt ?? null;
  if (!inAt || !outAt) {
    const existing = await db.attendancePunch.findMany({
      where: { employeeId, date: parseBusinessDate(date), voidedAt: null },
    });
    if (!inAt) inAt = effectivePunchTime(existing, "IN");
    if (!outAt) outAt = effectivePunchTime(existing, "OUT");
  }
  if (inAt && outAt && outAt.getTime() <= inAt.getTime()) {
    throw new AttendanceRequestError("OUT_BEFORE_IN", "OUT time must be after IN time.", 400);
  }
}

/** Void earlier MANUAL punches of the same types, then write the new ones. */
async function writeManualPunches(
  tx: Prisma.TransactionClient,
  input: {
    employeeId: string;
    date: string;
    inAt?: Date | null;
    outAt?: Date | null;
    correctionId?: string | null;
    createdById: string;
    reason: string;
    supersededBy: string;
    now: Date;
  },
) {
  const created: { id: string; type: AttendancePunchType; at: Date }[] = [];
  const entries: [AttendancePunchType, Date | null | undefined][] = [
    ["IN", input.inAt],
    ["OUT", input.outAt],
  ];
  for (const [type, at] of entries) {
    if (!at) continue;
    await tx.attendancePunch.updateMany({
      where: {
        employeeId: input.employeeId,
        date: parseBusinessDate(input.date),
        type,
        source: "MANUAL",
        voidedAt: null,
      },
      data: {
        voidedAt: input.now,
        voidedById: input.createdById,
        voidReason: `Superseded by ${input.supersededBy}`,
      },
    });
    const punch = await tx.attendancePunch.create({
      data: {
        employeeId: input.employeeId,
        date: parseBusinessDate(input.date),
        type,
        at,
        source: "MANUAL",
        correctionId: input.correctionId ?? null,
        createdById: input.createdById,
        reason: input.reason,
      },
    });
    created.push({ id: punch.id, type, at });
  }
  return created;
}

// ------------------------------------------------------------- validation

const NEEDS_IN: AttendanceCorrectionType[] = [
  "MISSING_IN",
  "WRONG_IN_TIME",
  "FORGOT_TO_PUNCH",
  "WORKED_OUTSIDE_OFFICE",
];
const NEEDS_OUT: AttendanceCorrectionType[] = [
  "MISSING_OUT",
  "WRONG_OUT_TIME",
  "FORGOT_TO_PUNCH",
  "WORKED_OUTSIDE_OFFICE",
];

export function assertReason(reason: string | null | undefined, label = "Reason") {
  if (!reason || reason.trim().length < MIN_REASON_LENGTH) {
    throw new AttendanceRequestError(
      "REASON_TOO_SHORT",
      `${label} must be at least ${MIN_REASON_LENGTH} characters.`,
      400,
    );
  }
}

/** Date is today or earlier, and not older than the window (PRD 8.1, 8.2). */
export function assertWithinWindow(date: string, today: string, windowDays: number, what = "correction") {
  if (date > today) {
    throw new AttendanceRequestError("DATE_IN_FUTURE", "The date cannot be in the future.", 400);
  }
  if (daysBetween(date, today) > windowDays) {
    throw new AttendanceRequestError(
      "OUTSIDE_WINDOW",
      `This date is older than the ${windowDays}-day ${what} window. Ask HR or Super Admin to enter it manually.`,
      400,
    );
  }
}

/** PRD 8.2 field rules by correction type (pure). */
export function validateCorrectionProposal(input: {
  date: string;
  type: AttendanceCorrectionType;
  proposedIn?: Date | null;
  proposedOut?: Date | null;
  reason: string;
  now?: Date;
}) {
  assertReason(input.reason);
  const now = input.now ?? new Date();
  const { proposedIn, proposedOut } = input;
  if (NEEDS_IN.includes(input.type) && !proposedIn) {
    throw new AttendanceRequestError("PROPOSED_IN_REQUIRED", "Proposed IN time is required for this type.", 400);
  }
  if (NEEDS_OUT.includes(input.type) && !proposedOut) {
    throw new AttendanceRequestError("PROPOSED_OUT_REQUIRED", "Proposed OUT time is required for this type.", 400);
  }
  // Types that only concern one side must not carry the other.
  if (!NEEDS_IN.includes(input.type) && proposedIn) {
    throw new AttendanceRequestError("PROPOSED_IN_NOT_ALLOWED", "This type does not take an IN time.", 400);
  }
  if (!NEEDS_OUT.includes(input.type) && proposedOut) {
    throw new AttendanceRequestError("PROPOSED_OUT_NOT_ALLOWED", "This type does not take an OUT time.", 400);
  }
  for (const t of [proposedIn, proposedOut]) {
    if (!t) continue;
    if (Number.isNaN(t.getTime())) {
      throw new AttendanceRequestError("INVALID_TIME", "Invalid time.", 400);
    }
    if (istDateOf(t) !== input.date) {
      throw new AttendanceRequestError("TIME_NOT_ON_DATE", "Proposed times must fall on the selected date.", 400);
    }
    if (t.getTime() > now.getTime()) {
      throw new AttendanceRequestError("TIME_IN_FUTURE", "Proposed times cannot be in the future.", 400);
    }
  }
  if (proposedIn && proposedOut && proposedOut.getTime() <= proposedIn.getTime()) {
    throw new AttendanceRequestError("OUT_BEFORE_IN", "OUT time must be after IN time.", 400);
  }
}

// ------------------------------------------------------------------- create

export async function createCorrection(
  db: PrismaClient,
  input: {
    actorUserId: string;
    date: string;
    type: AttendanceCorrectionType;
    proposedIn?: Date | null;
    proposedOut?: Date | null;
    reason: string;
    attachmentUrl?: string | null;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const employee = await getSelfEmployee(db, input.actorUserId);
  const today = getBusinessToday(now);
  const settings = await getRequestSettings(db);

  validateCorrectionProposal({ ...input, now });
  assertWithinWindow(input.date, today, settings.correctionWindowDays);
  if (dateToString(employee.joinDate) > input.date) {
    throw new AttendanceRequestError("BEFORE_JOIN_DATE", "The date is before your joining date.", 400);
  }
  await assertMonthsOpen(db, [input.date]);

  const duplicate = await db.attendanceCorrection.findFirst({
    where: {
      employeeId: employee.id,
      date: parseBusinessDate(input.date),
      type: input.type,
      status: "PENDING",
    },
    select: { id: true },
  });
  if (duplicate) {
    throw new AttendanceRequestError(
      "DUPLICATE_PENDING",
      "You already have a pending correction of this type for this date.",
      409,
    );
  }
  await assertPunchOrder(db, employee.id, input.date, {
    inAt: input.proposedIn,
    outAt: input.proposedOut,
  });

  return db.$transaction(async (tx) => {
    const created = await tx.attendanceCorrection.create({
      data: {
        employeeId: employee.id,
        date: parseBusinessDate(input.date),
        type: input.type,
        proposedIn: input.proposedIn ?? null,
        proposedOut: input.proposedOut ?? null,
        reason: input.reason.trim(),
        attachmentUrl: input.attachmentUrl ?? null,
      },
    });
    await notifyApprovers(tx, employee, {
      title: "Attendance correction request",
      message: `${employee.name} requested a correction for ${input.date}.`,
    });
    return created;
  });
}

export async function withdrawCorrection(
  db: PrismaClient,
  input: { actorUserId: string; id: string },
) {
  const row = await db.attendanceCorrection.findUnique({
    where: { id: input.id },
    include: { employee: true },
  });
  if (!row) throw new AttendanceRequestError("NOT_FOUND", "Correction request not found.", 404);
  if (row.employee.userId !== input.actorUserId) {
    throw new AttendanceRequestError("FORBIDDEN", "Only the applicant can withdraw a request.", 403);
  }
  const res = await db.attendanceCorrection.updateMany({
    where: { id: input.id, status: "PENDING" },
    data: { status: "WITHDRAWN" },
  });
  if (res.count === 0) {
    throw new AttendanceRequestError(
      "NOT_PENDING",
      "This request is no longer pending, so it cannot be withdrawn.",
      409,
    );
  }
  return { id: input.id, status: "WITHDRAWN" as AttendanceCorrectionStatus };
}

// ------------------------------------------------------------------- decide

export function alreadyDecidedError(status: string) {
  return new AttendanceRequestError(
    "ALREADY_DECIDED",
    `This request was already decided (${status.toLowerCase()}) by someone else.`,
    409,
  );
}

export async function decideCorrection(
  db: PrismaClient,
  input: {
    actorUserId: string;
    actorRoles: string[];
    id: string;
    decision: "APPROVE" | "REJECT";
    comment?: string | null;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const row = await db.attendanceCorrection.findUnique({
    where: { id: input.id },
    include: { employee: true },
  });
  if (!row) throw new AttendanceRequestError("NOT_FOUND", "Correction request not found.", 404);
  if (row.status !== "PENDING") throw alreadyDecidedError(row.status);

  if (
    !canApproveRequests({
      roles: input.actorRoles,
      userId: input.actorUserId,
      applicantUserId: row.employee.userId,
      managerUserId: row.employee.reportsToId,
    })
  ) {
    throw new AttendanceRequestError(
      "FORBIDDEN",
      row.employee.userId === input.actorUserId
        ? "You cannot decide your own request."
        : "You are not an approver for this request.",
      403,
    );
  }

  const comment = input.comment?.trim() || null;
  if (input.decision === "REJECT" && !comment) {
    throw new AttendanceRequestError("COMMENT_REQUIRED", "A comment is required to reject.", 400);
  }

  const dateStr = dateToString(row.date);
  if (input.decision === "APPROVE") {
    await assertMonthsOpen(db, [dateStr]);
    await assertPunchOrder(db, row.employeeId, dateStr, {
      inAt: row.proposedIn,
      outAt: row.proposedOut,
    });
  }

  const status: AttendanceCorrectionStatus = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";

  return db.$transaction(async (tx) => {
    // Atomic claim: the first decision wins, a concurrent second one updates 0 rows.
    const claim = await tx.attendanceCorrection.updateMany({
      where: { id: row.id, status: "PENDING" },
      data: { status, approverId: input.actorUserId, decidedAt: now, decisionComment: comment },
    });
    if (claim.count === 0) throw alreadyDecidedError("decided");

    let punches: { id: string; type: AttendancePunchType; at: Date }[] = [];
    if (input.decision === "APPROVE") {
      // Re-check inside the transaction so a concurrent finalize cannot slip through.
      await assertMonthsOpen(tx, [dateStr]);
      await assertPunchOrder(tx, row.employeeId, dateStr, {
        inAt: row.proposedIn,
        outAt: row.proposedOut,
      });
      punches = await writeManualPunches(tx, {
        employeeId: row.employeeId,
        date: dateStr,
        inAt: row.proposedIn,
        outAt: row.proposedOut,
        correctionId: row.id,
        createdById: input.actorUserId,
        reason: row.reason,
        supersededBy: `correction ${row.id}`,
        now,
      });
    }

    await writeAuditLogTx(tx, {
      tableName: ATTENDANCE_AUDIT_TABLES.CORRECTION,
      recordId: row.id,
      action: input.decision === "APPROVE" ? "APPROVE" : "UPDATE",
      performedBy: input.actorUserId,
      reference: row.employee.name,
      reason: input.decision === "APPROVE" ? "Attendance correction approved" : "Attendance correction rejected",
      oldValue: { status: "PENDING" },
      newValue: {
        eventType: input.decision === "APPROVE" ? "CORRECTION_APPROVED" : "CORRECTION_REJECTED",
        status,
        comment,
        date: dateStr,
        punchIds: punches.map((p) => p.id),
      },
    });

    await notifyEmployee(tx, row.employee.userId, {
      title: `Correction ${status.toLowerCase()}`,
      message: `Your correction for ${dateStr} was ${status.toLowerCase()}${comment ? `: ${comment}` : "."}`,
    });

    return { id: row.id, status, punches };
  }, { isolationLevel: "Serializable" });
}

// --------------------------------------------------------------------- list

export async function listCorrections(
  db: PrismaClient,
  input: {
    actorUserId: string;
    actorRoles: string[];
    status?: AttendanceCorrectionStatus;
    employeeId?: string;
    from?: string;
    to?: string;
    /** Pending requests this user can decide (excludes own). */
    pendingForMe?: boolean;
  },
) {
  const scope = attendanceEmployeeScope(input.actorUserId, input.actorRoles);
  const where: Prisma.AttendanceCorrectionWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.employeeId ? { employeeId: input.employeeId } : {}),
    ...(input.from || input.to
      ? {
          date: {
            ...(input.from ? { gte: parseBusinessDate(input.from) } : {}),
            ...(input.to ? { lte: parseBusinessDate(input.to) } : {}),
          },
        }
      : {}),
    employee: {
      ...(scope ?? {}),
      ...(input.pendingForMe ? { NOT: { userId: input.actorUserId } } : {}),
    },
    ...(input.pendingForMe ? { status: "PENDING" as const } : {}),
  };
  return db.attendanceCorrection.findMany({
    where,
    orderBy: [{ createdAt: "desc" }],
    take: 500,
    include: {
      employee: { select: { id: true, name: true, userId: true, reportsToId: true } },
      approver: { select: { id: true, name: true } },
    },
  });
}

// ------------------------------------------------------------ manual entry

export async function createManualEntry(
  db: PrismaClient,
  input: {
    actorUserId: string;
    actorRoles: string[];
    employeeId: string;
    date: string;
    inAt?: Date | null;
    outAt?: Date | null;
    reason: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  if (!canEnterManualLogs(input.actorRoles)) {
    throw new AttendanceRequestError("FORBIDDEN", "Only HR or Super Admin can enter manual logs.", 403);
  }
  assertReason(input.reason);
  if (!input.inAt && !input.outAt) {
    throw new AttendanceRequestError("TIME_REQUIRED", "Provide an IN time, an OUT time, or both.", 400);
  }
  if (input.date > getBusinessToday(now)) {
    throw new AttendanceRequestError("DATE_IN_FUTURE", "The date cannot be in the future.", 400);
  }
  for (const t of [input.inAt, input.outAt]) {
    if (!t) continue;
    if (Number.isNaN(t.getTime()) || istDateOf(t) !== input.date) {
      throw new AttendanceRequestError("TIME_NOT_ON_DATE", "Times must fall on the selected date.", 400);
    }
    if (t.getTime() > now.getTime()) {
      throw new AttendanceRequestError("TIME_IN_FUTURE", "Times cannot be in the future.", 400);
    }
  }
  const employee = await db.attendanceEmployee.findUnique({ where: { id: input.employeeId } });
  if (!employee) throw new AttendanceRequestError("NOT_FOUND", "Employee not found.", 404);
  if (employee.mode !== "SELF") {
    throw new AttendanceRequestError(
      "MANUAL_EMPLOYEE",
      "Manual employees are entered through the daily sheet, not manual log entry.",
      400,
    );
  }
  await assertMonthsOpen(db, [input.date]);
  await assertPunchOrder(db, employee.id, input.date, { inAt: input.inAt, outAt: input.outAt });

  return db.$transaction(async (tx) => {
    const punches = await writeManualPunches(tx, {
      employeeId: employee.id,
      date: input.date,
      inAt: input.inAt,
      outAt: input.outAt,
      createdById: input.actorUserId,
      reason: input.reason.trim(),
      supersededBy: "manual entry",
      now,
    });
    for (const p of punches) {
      await writeAuditLogTx(tx, {
        tableName: ATTENDANCE_AUDIT_TABLES.PUNCH,
        recordId: p.id,
        action: "CREATE",
        performedBy: input.actorUserId,
        reference: employee.name,
        reason: "Attendance manual entry",
        newValue: {
          eventType: "MANUAL_ENTRY",
          employeeId: employee.id,
          date: input.date,
          type: p.type,
          at: p.at.toISOString(),
          reason: input.reason.trim(),
        },
      });
    }
    await notifyEmployee(tx, employee.userId, {
      title: "Attendance entry added",
      message: `A manual attendance entry was added for ${input.date}.`,
      href: "/attendance",
    });
    return { employeeId: employee.id, date: input.date, punches };
  });
}

export async function voidPunch(
  db: PrismaClient,
  input: {
    actorUserId: string;
    actorRoles: string[];
    punchId: string;
    reason: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  if (!canEnterManualLogs(input.actorRoles)) {
    throw new AttendanceRequestError("FORBIDDEN", "Only HR or Super Admin can void a punch.", 403);
  }
  assertReason(input.reason);
  const punch = await db.attendancePunch.findUnique({
    where: { id: input.punchId },
    include: { employee: { select: { id: true, name: true, userId: true } } },
  });
  if (!punch) throw new AttendanceRequestError("NOT_FOUND", "Punch not found.", 404);
  if (punch.source !== "MANUAL") {
    throw new AttendanceRequestError("CANNOT_VOID_AUTO", "Only manual logs can be voided.", 400);
  }
  if (punch.voidedAt) {
    throw new AttendanceRequestError("ALREADY_VOIDED", "This punch is already voided.", 409);
  }
  const dateStr = dateToString(punch.date);
  await assertMonthsOpen(db, [dateStr]);

  return db.$transaction(async (tx) => {
    const res = await tx.attendancePunch.updateMany({
      where: { id: punch.id, voidedAt: null },
      data: { voidedAt: now, voidedById: input.actorUserId, voidReason: input.reason.trim() },
    });
    if (res.count === 0) {
      throw new AttendanceRequestError("ALREADY_VOIDED", "This punch is already voided.", 409);
    }
    await writeAuditLogTx(tx, {
      tableName: ATTENDANCE_AUDIT_TABLES.PUNCH,
      recordId: punch.id,
      action: "UPDATE",
      performedBy: input.actorUserId,
      reference: punch.employee.name,
      reason: "Attendance manual log voided",
      oldValue: { voidedAt: null },
      newValue: {
        eventType: "PUNCH_VOIDED",
        date: dateStr,
        type: punch.type,
        voidReason: input.reason.trim(),
      },
    });
    await notifyEmployee(tx, punch.employee.userId, {
      title: "Attendance entry voided",
      message: `A manual ${punch.type} entry for ${dateStr} was voided.`,
      href: "/attendance",
    });
    return { id: punch.id, voidedAt: now };
  });
}
