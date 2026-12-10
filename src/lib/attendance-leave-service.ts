/**
 * Attendance leave: request, decision, cancel.
 * PRD: docs/PRD-ATTENDANCE-LEAVE.md v0.5 sections 5, 9, 14, 16.
 */
import {
  type AttendanceDayPart,
  type AttendanceLeaveCategory,
  type AttendanceLeaveStatus,
  type Prisma,
  type PrismaClient,
} from "@prisma/client";

import {
  AttendanceRequestError,
  ATTENDANCE_AUDIT_TABLES,
  addDaysToDate,
  alreadyDecidedError,
  assertMonthsOpen,
  assertReason,
  attendanceEmployeeScope,
  dateToString,
  daysBetween,
  getRequestSettings,
  getSelfEmployee,
  notifyApprovers,
  notifyEmployee,
} from "@/lib/attendance-correction-service";
import { dayOfWeek, resolveShift, type EmployeeShift } from "@/lib/attendance-calc";
import { canApproveRequests, canEnterManualLogs } from "@/lib/attendance-permissions";
import { writeAuditLogTx } from "@/lib/audit";
import { getBusinessToday, parseBusinessDate } from "@/lib/business-dates";

type Db = PrismaClient | Prisma.TransactionClient;

export const MAX_LEAVE_RANGE_DAYS = 92;
export const MAX_LEAVE_ADVANCE_DAYS = 366;

// ------------------------------------------------------------------- pure

/** Every date from..to inclusive. */
export function enumerateDates(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysToDate(d, 1)) out.push(d);
  return out;
}

/**
 * Dates that count as leave: skips the employee's weekly offs (shift in effect
 * on each date) and declared holidays (PRD 9.2).
 */
export function countedLeaveDates(input: {
  from: string;
  to: string;
  shiftHistory: EmployeeShift[];
  holidays: Set<string>;
}): string[] {
  return enumerateDates(input.from, input.to).filter((date) => {
    if (input.holidays.has(date)) return false;
    return !resolveShift(input.shiftHistory, date).weeklyOffDays.includes(dayOfWeek(date));
  });
}

export function validateLeaveRequest(input: {
  from: string;
  to: string;
  dayPart: AttendanceDayPart;
  reason: string;
  today: string;
  backdateWindowDays: number;
}) {
  assertReason(input.reason);
  if (input.to < input.from) {
    throw new AttendanceRequestError("INVALID_RANGE", "To date cannot be before From date.", 400);
  }
  if (input.dayPart !== "FULL_DAY" && input.from !== input.to) {
    throw new AttendanceRequestError(
      "HALF_DAY_SINGLE_DATE",
      "A half-day leave can only be for a single date.",
      400,
    );
  }
  if (daysBetween(input.from, input.to) + 1 > MAX_LEAVE_RANGE_DAYS) {
    throw new AttendanceRequestError(
      "RANGE_TOO_LONG",
      `A leave request cannot span more than ${MAX_LEAVE_RANGE_DAYS} days.`,
      400,
    );
  }
  if (daysBetween(input.today, input.to) > MAX_LEAVE_ADVANCE_DAYS) {
    throw new AttendanceRequestError("TOO_FAR_AHEAD", "That date is too far in the future.", 400);
  }
  if (daysBetween(input.from, input.today) > input.backdateWindowDays) {
    throw new AttendanceRequestError(
      "OUTSIDE_WINDOW",
      `Leave can be back-dated by at most ${input.backdateWindowDays} days. Ask HR or Super Admin.`,
      400,
    );
  }
}

// ---------------------------------------------------------------- db reads

async function loadShiftHistory(db: Db, employee: { id: string; shiftStart: string; shiftEnd: string; weeklyOffDays: number[] }) {
  const rows = await db.attendanceEmployeeShift.findMany({ where: { employeeId: employee.id } });
  if (!rows.length) {
    return [{ start: employee.shiftStart, end: employee.shiftEnd, weeklyOffDays: employee.weeklyOffDays }];
  }
  return rows.map<EmployeeShift>((r) => ({
    start: r.shiftStart,
    end: r.shiftEnd,
    weeklyOffDays: r.weeklyOffDays,
    effectiveFrom: dateToString(r.effectiveFrom),
  }));
}

async function loadCountedDates(
  db: Db,
  employee: { id: string; shiftStart: string; shiftEnd: string; weeklyOffDays: number[] },
  from: string,
  to: string,
) {
  const [shiftHistory, holidayRows] = await Promise.all([
    loadShiftHistory(db, employee),
    db.attendanceHoliday.findMany({
      where: { date: { gte: parseBusinessDate(from), lte: parseBusinessDate(to) } },
      select: { date: true },
    }),
  ]);
  return countedLeaveDates({
    from,
    to,
    shiftHistory,
    holidays: new Set(holidayRows.map((h) => dateToString(h.date))),
  });
}

/** Overlap with approved leave days or pending requests, and presence on full-day leave. */
async function assertNoConflicts(
  db: Db,
  input: {
    employeeId: string;
    dates: string[];
    dayPart: AttendanceDayPart;
    excludeLeaveId?: string;
    checkPending: boolean;
  },
) {
  if (!input.dates.length) return;
  const dateObjs = input.dates.map(parseBusinessDate);

  const activeDays = await db.attendanceLeaveDay.findMany({
    where: {
      employeeId: input.employeeId,
      isActive: true,
      date: { in: dateObjs },
      leave: { status: "APPROVED" },
      ...(input.excludeLeaveId ? { leaveId: { not: input.excludeLeaveId } } : {}),
    },
    select: { date: true },
  });
  const clash = new Set(activeDays.map((d) => dateToString(d.date)));

  if (input.checkPending) {
    const pending = await db.attendanceLeave.findMany({
      where: {
        employeeId: input.employeeId,
        status: "PENDING",
        fromDate: { lte: dateObjs[dateObjs.length - 1] },
        toDate: { gte: dateObjs[0] },
        ...(input.excludeLeaveId ? { id: { not: input.excludeLeaveId } } : {}),
      },
      select: { fromDate: true, toDate: true },
    });
    for (const p of pending) {
      const pf = dateToString(p.fromDate);
      const pt = dateToString(p.toDate);
      for (const d of input.dates) if (d >= pf && d <= pt) clash.add(d);
    }
  }
  if (clash.size) {
    throw new AttendanceRequestError(
      "LEAVE_OVERLAP",
      `Leave already exists (pending or approved) for: ${[...clash].sort().join(", ")}.`,
      409,
      { dates: [...clash].sort() },
    );
  }

  if (input.dayPart === "FULL_DAY") {
    const present = await db.attendancePunch.findMany({
      where: { employeeId: input.employeeId, date: { in: dateObjs }, voidedAt: null },
      select: { date: true },
    });
    if (present.length) {
      const dates = [...new Set(present.map((p) => dateToString(p.date)))].sort();
      throw new AttendanceRequestError(
        "PRESENCE_ON_LEAVE_DAY",
        `Full-day leave is not possible on days with attendance: ${dates.join(", ")}. Use a half-day leave or correct the punches.`,
        409,
        { dates },
      );
    }
  }
}

// ------------------------------------------------------------------ create

export async function createLeave(
  db: PrismaClient,
  input: {
    actorUserId: string;
    fromDate: string;
    toDate: string;
    dayPart: AttendanceDayPart;
    category: AttendanceLeaveCategory;
    reason: string;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const employee = await getSelfEmployee(db, input.actorUserId);
  const settings = await getRequestSettings(db);
  validateLeaveRequest({
    from: input.fromDate,
    to: input.toDate,
    dayPart: input.dayPart,
    reason: input.reason,
    today: getBusinessToday(now),
    backdateWindowDays: settings.leaveBackdateWindowDays,
  });
  const dates = await loadCountedDates(db, employee, input.fromDate, input.toDate);
  if (!dates.length) {
    throw new AttendanceRequestError(
      "NO_WORKING_DAYS",
      "The selected dates are all weekly offs or holidays. No leave is needed.",
      400,
    );
  }
  await assertMonthsOpen(db, dates);
  await assertNoConflicts(db, {
    employeeId: employee.id,
    dates,
    dayPart: input.dayPart,
    checkPending: true,
  });

  return db.$transaction(async (tx) => {
    const created = await tx.attendanceLeave.create({
      data: {
        employeeId: employee.id,
        fromDate: parseBusinessDate(input.fromDate),
        toDate: parseBusinessDate(input.toDate),
        dayPart: input.dayPart,
        category: input.category,
        reason: input.reason.trim(),
      },
    });
    await notifyApprovers(tx, employee, {
      title: "Leave request",
      message: `${employee.name} requested leave ${input.fromDate}${input.toDate !== input.fromDate ? ` to ${input.toDate}` : ""}.`,
    });
    return { ...created, countedDates: dates };
  });
}

// ------------------------------------------------------------------ decide

export async function decideLeave(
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
  const row = await db.attendanceLeave.findUnique({
    where: { id: input.id },
    include: { employee: true },
  });
  if (!row) throw new AttendanceRequestError("NOT_FOUND", "Leave request not found.", 404);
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

  const from = dateToString(row.fromDate);
  const to = dateToString(row.toDate);
  let dates: string[] = [];
  if (input.decision === "APPROVE") {
    // Recompute: a holiday may have been declared since the request was raised.
    dates = await loadCountedDates(db, row.employee, from, to);
    if (!dates.length) {
      throw new AttendanceRequestError(
        "NO_WORKING_DAYS",
        "No working days remain in this range (holidays or weekly offs). Reject the request instead.",
        400,
      );
    }
    await assertMonthsOpen(db, dates);
    await assertNoConflicts(db, {
      employeeId: row.employeeId,
      dates,
      dayPart: row.dayPart,
      excludeLeaveId: row.id,
      checkPending: false,
    });
  }

  const status: AttendanceLeaveStatus = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";
  return db.$transaction(async (tx) => {
    const claim = await tx.attendanceLeave.updateMany({
      where: { id: row.id, status: "PENDING" },
      data: { status, approverId: input.actorUserId, decidedAt: now, decisionComment: comment },
    });
    if (claim.count === 0) throw alreadyDecidedError("decided");

    if (input.decision === "APPROVE") {
      // Re-check inside the transaction so a concurrent finalize or overlapping approval cannot slip through.
      await assertMonthsOpen(tx, dates);
      await assertNoConflicts(tx, {
        employeeId: row.employeeId,
        dates,
        dayPart: row.dayPart,
        excludeLeaveId: row.id,
        checkPending: false,
      });
      await tx.attendanceLeaveDay.createMany({
        data: dates.map((d) => ({
          leaveId: row.id,
          employeeId: row.employeeId,
          date: parseBusinessDate(d),
          dayPart: row.dayPart,
        })),
      });
    }
    await writeAuditLogTx(tx, {
      tableName: ATTENDANCE_AUDIT_TABLES.LEAVE,
      recordId: row.id,
      action: input.decision === "APPROVE" ? "APPROVE" : "UPDATE",
      performedBy: input.actorUserId,
      reference: row.employee.name,
      reason: input.decision === "APPROVE" ? "Attendance leave approved" : "Attendance leave rejected",
      oldValue: { status: "PENDING" },
      newValue: {
        eventType: input.decision === "APPROVE" ? "LEAVE_APPROVED" : "LEAVE_REJECTED",
        status,
        comment,
        from,
        to,
        dates,
      },
    });
    await notifyEmployee(tx, row.employee.userId, {
      title: `Leave ${status.toLowerCase()}`,
      message: `Your leave ${from}${to !== from ? ` to ${to}` : ""} was ${status.toLowerCase()}${comment ? `: ${comment}` : "."}`,
    });
    return { id: row.id, status, dates };
  }, { isolationLevel: "Serializable" });
}

// ------------------------------------------------------------------ cancel

/**
 * Employee: withdraw a pending request, or cancel an approved one before its
 * first day. HR / Super Admin: cancel any time with a reason.
 */
export async function cancelLeave(
  db: PrismaClient,
  input: {
    actorUserId: string;
    actorRoles: string[];
    id: string;
    reason?: string | null;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const row = await db.attendanceLeave.findUnique({
    where: { id: input.id },
    include: { employee: true },
  });
  if (!row) throw new AttendanceRequestError("NOT_FOUND", "Leave request not found.", 404);
  if (row.status !== "PENDING" && row.status !== "APPROVED") {
    throw new AttendanceRequestError("NOT_CANCELLABLE", "This leave is already closed.", 409);
  }

  const isOwner = row.employee.userId === input.actorUserId;
  const isAdmin = canEnterManualLogs(input.actorRoles);
  if (!isOwner && !isAdmin) {
    throw new AttendanceRequestError("FORBIDDEN", "You cannot cancel this leave.", 403);
  }
  const today = getBusinessToday(now);
  const from = dateToString(row.fromDate);

  // Owner acting on their own request (admins cancelling their own still follow admin path only with a reason).
  const ownerPath = isOwner && !isAdmin;
  if (ownerPath && row.status === "APPROVED" && from <= today) {
    throw new AttendanceRequestError(
      "ALREADY_STARTED",
      "Leave that has started can only be cancelled by HR or Super Admin.",
      409,
    );
  }
  const withdrawing = row.status === "PENDING" && isOwner;
  if (!withdrawing) assertReason(input.reason, "A cancellation reason");

  const status: AttendanceLeaveStatus = withdrawing ? "WITHDRAWN" : "CANCELLED";

  if (row.status === "APPROVED") {
    const days = await db.attendanceLeaveDay.findMany({
      where: { leaveId: row.id, isActive: true },
      select: { date: true },
    });
    await assertMonthsOpen(db, days.map((d) => dateToString(d.date)));
  }

  return db.$transaction(async (tx) => {
    const res = await tx.attendanceLeave.updateMany({
      where: { id: row.id, status: row.status },
      data: {
        status,
        cancelledById: input.actorUserId,
        cancelledAt: now,
        cancelReason: input.reason?.trim() || null,
      },
    });
    if (res.count === 0) {
      throw new AttendanceRequestError("NOT_CANCELLABLE", "This leave changed state. Refresh and retry.", 409);
    }
    await tx.attendanceLeaveDay.updateMany({
      where: { leaveId: row.id, isActive: true },
      data: { isActive: false },
    });
    await writeAuditLogTx(tx, {
      tableName: ATTENDANCE_AUDIT_TABLES.LEAVE,
      recordId: row.id,
      action: "CANCEL",
      performedBy: input.actorUserId,
      reference: row.employee.name,
      reason: withdrawing ? "Attendance leave withdrawn" : "Attendance leave cancelled",
      oldValue: { status: row.status },
      newValue: { eventType: withdrawing ? "LEAVE_WITHDRAWN" : "LEAVE_CANCELLED", status, cancelReason: input.reason?.trim() ?? null },
    });
    if (!isOwner) {
      await notifyEmployee(tx, row.employee.userId, {
        title: "Leave cancelled",
        message: `Your leave from ${from} was cancelled: ${input.reason?.trim()}`,
      });
    }
    return { id: row.id, status };
  });
}

// ------------------------------------------------------------ holiday hook

/**
 * Called by the holiday module when a holiday is declared: voids leave days on
 * that date (a holiday is paid anyway, so the leave day no longer counts).
 * Pass the caller's transaction client as `tx` to keep it atomic.
 */
export async function voidLeaveDaysOnHoliday(
  date: string | Date,
  tx?: Prisma.TransactionClient,
  client?: PrismaClient,
) {
  const day = typeof date === "string" ? parseBusinessDate(date) : date;
  let db: Db | undefined = tx ?? client;
  if (!db) {
    const mod = await import("@/lib/prisma");
    db = mod.prisma;
  }
  const affected = await db.attendanceLeaveDay.findMany({
    where: { date: day, isActive: true },
    select: { id: true, leaveId: true, employeeId: true },
  });
  if (!affected.length) return { count: 0, leaveIds: [] as string[] };
  await db.attendanceLeaveDay.updateMany({
    where: { id: { in: affected.map((a) => a.id) } },
    data: { isActive: false },
  });
  return { count: affected.length, leaveIds: [...new Set(affected.map((a) => a.leaveId))] };
}

// -------------------------------------------------------------------- list

export async function listLeaves(
  db: PrismaClient,
  input: {
    actorUserId: string;
    actorRoles: string[];
    status?: AttendanceLeaveStatus;
    employeeId?: string;
    from?: string;
    to?: string;
    pendingForMe?: boolean;
  },
) {
  const scope = attendanceEmployeeScope(input.actorUserId, input.actorRoles);
  const where: Prisma.AttendanceLeaveWhereInput = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.employeeId ? { employeeId: input.employeeId } : {}),
    ...(input.from ? { toDate: { gte: parseBusinessDate(input.from) } } : {}),
    ...(input.to ? { fromDate: { lte: parseBusinessDate(input.to) } } : {}),
    employee: {
      ...(scope ?? {}),
      ...(input.pendingForMe ? { NOT: { userId: input.actorUserId } } : {}),
    },
    ...(input.pendingForMe ? { status: "PENDING" as const } : {}),
  };
  return db.attendanceLeave.findMany({
    where,
    orderBy: [{ createdAt: "desc" }],
    take: 500,
    include: {
      employee: { select: { id: true, name: true, userId: true, reportsToId: true } },
      approver: { select: { id: true, name: true } },
      days: { where: { isActive: true }, select: { date: true, dayPart: true }, orderBy: { date: "asc" } },
    },
  });
}
