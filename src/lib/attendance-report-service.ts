/**
 * Attendance reports and employee self-view (PRD-ATTENDANCE-LEAVE.md v0.5,
 * sections 5, 12.1 to 12.3). Scope by role:
 *   employee: own record; manager: own plus direct reports
 *   (AttendanceEmployee.reportsToId = user id); HR and Super Admin: everyone.
 * Open-month figures are Provisional. Finalized months read the stored snapshot.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  canManageAttendanceSettings,
  canViewAllAttendance,
  canViewEmployee,
} from "@/lib/attendance-permissions";
import {
  computeEmployeeMonth,
  dateToStr,
  formatIstTime,
  formatWorked,
  getMonthState,
  isValidMonth,
  loadMonth,
  monthRange,
  resultFromSnapshot,
  toEmployeeRecord,
  type EmployeeFilter,
  type EmployeeMonthComputation,
  type MonthEmployeeRecord,
  type MonthEntry,
  type MonthState,
} from "@/lib/attendance-month-loader";
import { dayOfWeek, type DayStatus } from "@/lib/attendance-calc";
import { getBusinessToday } from "@/lib/business-dates";

// ---------------------------------------------------------------- errors / viewer

export interface Viewer {
  userId: string;
  roles: string[];
}

export class AttendanceReportError extends Error {
  constructor(
    public code: "FORBIDDEN" | "NOT_FOUND" | "INVALID_MONTH" | "VALIDATION_ERROR",
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export function attendanceErrorResponse(error: unknown) {
  if (error instanceof AttendanceReportError) {
    return NextResponse.json({ code: error.code, message: error.message }, { status: error.status });
  }
  console.error("Attendance report error", error);
  return NextResponse.json({ code: "INTERNAL_ERROR", message: "Something went wrong." }, { status: 500 });
}

function assertMonth(month: string) {
  if (!isValidMonth(month)) {
    throw new AttendanceReportError("INVALID_MONTH", "Month must be YYYY-MM.", 400);
  }
}

export interface ReportFilters {
  employeeId?: string;
  /** Reporting manager's user id. */
  reportsToId?: string;
  mode?: "SELF" | "MANUAL";
  search?: string;
}

function scopeFilter(viewer: Viewer, f: ReportFilters = {}): EmployeeFilter {
  const filter: EmployeeFilter = {
    employeeId: f.employeeId,
    reportsToId: f.reportsToId,
    mode: f.mode,
    search: f.search,
  };
  if (!canViewAllAttendance(viewer.roles)) filter.scopeUserId = viewer.userId;
  return filter;
}

export function currentIstMonth(): string {
  return getBusinessToday().slice(0, 7);
}

// ---------------------------------------------------------------- shared shapes

export interface MonthMeta {
  month: string;
  monthState: "OPEN" | "FINALIZED";
  /** True while the month is open: figures can still change. */
  provisional: boolean;
  generatedAt: string;
  source: "LIVE" | "SNAPSHOT";
}

function metaOf(month: string, state: MonthState, source: "LIVE" | "SNAPSHOT"): MonthMeta {
  return {
    month,
    monthState: state.state,
    provisional: state.state !== "FINALIZED",
    generatedAt: new Date().toISOString(),
    source,
  };
}

export const STATUS_CODE: Record<DayStatus, string> = {
  PRESENT: "P",
  HALF_DAY: "H",
  LEAVE: "L",
  HOLIDAY: "HOL",
  WEEKLY_OFF: "WO",
  ABSENT: "A",
  INCOMPLETE: "I",
  NOT_ENTERED: "NE",
  NOT_APPLICABLE: "-",
  UPCOMING: "UP",
};

export const STATUS_LABEL: Record<DayStatus, string> = {
  PRESENT: "Present",
  HALF_DAY: "Half Day",
  LEAVE: "Leave",
  HOLIDAY: "Holiday",
  WEEKLY_OFF: "Weekly Off",
  ABSENT: "Absent",
  INCOMPLETE: "Incomplete",
  NOT_ENTERED: "Not entered",
  NOT_APPLICABLE: "Not applicable",
  UPCOMING: "Upcoming",
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---------------------------------------------------------------- monthly summary

export interface MonthlySummaryRow {
  employeeId: string;
  name: string;
  employeeCode: string | null;
  /** SELF-punch or MANUAL employee tag. */
  mode: "SELF" | "MANUAL";
  reportsToId: string | null;
  calendarDays: number;
  present: number;
  halfDays: number;
  leave: number;
  holidays: number;
  weeklyOffs: number;
  absent: number;
  incomplete: number;
  notEntered: number;
  /** Open month: days not yet judged (future days, today before the first punch). */
  upcoming: number;
  lateMarks: number;
  earlyMarks: number;
  veryLateDays: number;
  deductions: number;
  payableDays: number;
  monthState: "OPEN" | "FINALIZED";
  provisional: boolean;
}

export interface MonthlySummaryReport extends MonthMeta {
  rows: MonthlySummaryRow[];
}

function summaryRow(entry: MonthEntry, state: MonthState): MonthlySummaryRow {
  const { employee: e, result: r } = entry;
  return {
    employeeId: e.id,
    name: e.name,
    employeeCode: e.employeeCode,
    mode: e.mode,
    reportsToId: e.reportsToId,
    calendarDays: r.calendarDays,
    present: r.counts.present,
    halfDays: r.counts.halfDay,
    leave: r.counts.leave,
    holidays: r.counts.holiday,
    weeklyOffs: r.counts.weeklyOff,
    absent: r.counts.absent,
    incomplete: r.counts.incomplete,
    notEntered: r.counts.notEntered,
    upcoming: r.counts.upcoming ?? 0,
    lateMarks: r.marks.filter((m) => m.type === "LATE").length,
    earlyMarks: r.marks.filter((m) => m.type === "EARLY").length,
    veryLateDays: r.days.filter((d) => d.veryLate).length,
    deductions: r.totalDeductions,
    payableDays: r.payableDays,
    monthState: state.state,
    provisional: state.state !== "FINALIZED",
  };
}

export async function getMonthlySummary(
  viewer: Viewer,
  month: string,
  filters: ReportFilters = {},
): Promise<MonthlySummaryReport> {
  assertMonth(month);
  const loaded = await loadMonth(month, scopeFilter(viewer, filters));
  return {
    ...metaOf(month, loaded.state, loaded.source),
    rows: loaded.entries.map((e) => summaryRow(e, loaded.state)),
  };
}

// ---------------------------------------------------------------- daily grid

export interface DailyGridCell {
  /** P, H, L, HOL, WO, A, I, NE, UP (upcoming) or "-" (not applicable). */
  code: string;
  /** True where a manual log is in effect (the "M" tag). */
  manual: boolean;
}

export interface DailyGridRow {
  employeeId: string;
  name: string;
  employeeCode: string | null;
  mode: "SELF" | "MANUAL";
  /** Aligned with DailyGridReport.dates. */
  cells: DailyGridCell[];
}

export interface DailyGridReport extends MonthMeta {
  dates: string[];
  rows: DailyGridRow[];
}

export async function getDailyGrid(
  viewer: Viewer,
  month: string,
  filters: ReportFilters = {},
): Promise<DailyGridReport> {
  assertMonth(month);
  const loaded = await loadMonth(month, scopeFilter(viewer, filters));
  const { start, end } = monthRange(month);
  const dates: string[] = [];
  for (let d = Number(start.slice(8)); d <= Number(end.slice(8)); d++) {
    dates.push(`${month}-${String(d).padStart(2, "0")}`);
  }
  const rows: DailyGridRow[] = loaded.entries.map(({ employee, result }) => {
    const byDate = new Map(result.days.map((d) => [d.date, d]));
    return {
      employeeId: employee.id,
      name: employee.name,
      employeeCode: employee.employeeCode,
      mode: employee.mode,
      cells: dates.map((date) => {
        const day = byDate.get(date);
        return {
          code: day ? STATUS_CODE[day.status] : "-",
          manual: !!result.dayMeta[date]?.manual && day?.status !== "NOT_APPLICABLE",
        };
      }),
    };
  });
  return { ...metaOf(month, loaded.state, loaded.source), dates, rows };
}

// ---------------------------------------------------------------- employee detail

export interface DetailDay {
  date: string;
  weekday: string;
  status: DayStatus;
  statusLabel: string;
  code: string;
  in: string | null;
  out: string | null;
  workedMinutes: number;
  workedText: string;
  late: boolean;
  lateMinutes: number;
  early: boolean;
  earlyMinutes: number;
  veryLate: boolean;
  veryLateMinutes: number;
  halfLeave: "FIRST_HALF" | "SECOND_HALF" | null;
  /** AUTO, MANUAL or null when there are no logs. */
  source: "AUTO" | "MANUAL" | null;
  manual: boolean;
  remark: string;
  deduction: { days: number; reason: string } | null;
}

export interface EmployeeMonthDetail extends MonthMeta {
  employee: MonthEmployeeRecord;
  summary: MonthlySummaryRow;
  days: DetailDay[];
  marks: EmployeeMonthComputation["marks"];
  deductions: EmployeeMonthComputation["deductions"];
}

function detailDays(result: EmployeeMonthComputation): DetailDay[] {
  return result.days.map((d) => {
    const m = result.dayMeta[d.date];
    return {
      date: d.date,
      weekday: WEEKDAYS[dayOfWeek(d.date)],
      status: d.status,
      statusLabel: STATUS_LABEL[d.status],
      code: STATUS_CODE[d.status],
      in: m?.in ?? null,
      out: m?.out ?? null,
      workedMinutes: d.workedMinutes,
      workedText: formatWorked(d.workedMinutes),
      late: d.late,
      lateMinutes: d.lateMinutes,
      early: d.early,
      earlyMinutes: d.earlyMinutes,
      veryLate: d.veryLate,
      veryLateMinutes: d.veryLateMinutes,
      halfLeave: d.halfLeave,
      source: m?.source ?? null,
      manual: !!m?.manual,
      remark: d.remark,
      deduction: d.deduction,
    };
  });
}

/** Resolve one employee's month (live or snapshot) after a permission check. */
async function loadEmployeeMonth(
  viewer: Viewer,
  employeeId: string,
  month: string,
): Promise<{ employee: MonthEmployeeRecord; result: EmployeeMonthComputation; state: MonthState; source: "LIVE" | "SNAPSHOT" }> {
  const row = await prisma.attendanceEmployee.findUnique({ where: { id: employeeId } });
  if (!row) throw new AttendanceReportError("NOT_FOUND", "Employee not found.", 404);
  if (
    !canViewEmployee({
      roles: viewer.roles,
      userId: viewer.userId,
      employeeUserId: row.userId ?? null,
      managerUserId: row.reportsToId ?? null,
    })
  ) {
    throw new AttendanceReportError("FORBIDDEN", "You do not have permission to view this employee.", 403);
  }
  const state = await getMonthState(month);
  const employee = toEmployeeRecord(row);
  if (state.state === "FINALIZED") {
    const snap = await prisma.attendanceMonthSnapshot.findFirst({
      where: { month, employeeId, version: state.version },
    });
    if (snap) return { employee, result: resultFromSnapshot(snap), state, source: "SNAPSHOT" };
  }
  const result = await computeEmployeeMonth(employeeId, month);
  return { employee, result, state, source: "LIVE" };
}

export async function getEmployeeMonthDetail(
  viewer: Viewer,
  employeeId: string,
  month: string,
): Promise<EmployeeMonthDetail> {
  assertMonth(month);
  const { employee, result, state, source } = await loadEmployeeMonth(viewer, employeeId, month);
  return {
    ...metaOf(month, state, source),
    employee,
    summary: summaryRow({ employee, result }, state),
    days: detailDays(result),
    marks: result.marks,
    deductions: result.deductions,
  };
}

// ---------------------------------------------------------------- late / early

export interface LateEarlyRow {
  employeeId: string;
  name: string;
  date: string;
  type: "LATE" | "EARLY";
  /** Shift start (late) or end (early). */
  expectedTime: string | null;
  /** Actual IN (late) or OUT (early). */
  actualTime: string | null;
  minutes: number;
  runningCount: number;
}

export interface LateEarlyEmployeeTotal {
  employeeId: string;
  name: string;
  lateMarks: number;
  earlyMarks: number;
  totalMarks: number;
  veryLateDays: number;
  penaltyDays: number;
}

export interface LateEarlyReport extends MonthMeta {
  rows: LateEarlyRow[];
  totals: LateEarlyEmployeeTotal[];
}

export async function getLateEarlyReport(
  viewer: Viewer,
  month: string,
  filters: ReportFilters = {},
): Promise<LateEarlyReport> {
  assertMonth(month);
  const loaded = await loadMonth(month, scopeFilter(viewer, filters));
  const rows: LateEarlyRow[] = [];
  const totals: LateEarlyEmployeeTotal[] = [];
  for (const { employee, result } of loaded.entries) {
    for (const m of result.marks) {
      const meta = result.dayMeta[m.date];
      rows.push({
        employeeId: employee.id,
        name: employee.name,
        date: m.date,
        type: m.type,
        expectedTime: m.type === "LATE" ? meta?.shiftStart ?? null : meta?.shiftEnd ?? null,
        actualTime: m.type === "LATE" ? meta?.in ?? null : meta?.out ?? null,
        minutes: m.minutes,
        runningCount: m.runningCount,
      });
    }
    const veryLateDays = result.days.filter((d) => d.veryLate).length;
    if (result.totalMarks > 0 || veryLateDays > 0) {
      totals.push({
        employeeId: employee.id,
        name: employee.name,
        lateMarks: result.marks.filter((m) => m.type === "LATE").length,
        earlyMarks: result.marks.filter((m) => m.type === "EARLY").length,
        totalMarks: result.totalMarks,
        veryLateDays,
        penaltyDays: result.penalties.days,
      });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  return { ...metaOf(month, loaded.state, loaded.source), rows, totals };
}

// ---------------------------------------------------------------- registers

/** Employee ids the viewer may see in registers (undefined = all). */
async function scopedEmployeeIds(viewer: Viewer, filters: ReportFilters): Promise<string[] | undefined> {
  const all = canViewAllAttendance(viewer.roles);
  if (all && !filters.reportsToId && !filters.mode && !filters.search) {
    return filters.employeeId ? [filters.employeeId] : undefined;
  }
  const and: Record<string, unknown>[] = [];
  if (!all) and.push({ OR: [{ userId: viewer.userId }, { reportsToId: viewer.userId }] });
  if (filters.employeeId) and.push({ id: filters.employeeId });
  if (filters.reportsToId) and.push({ reportsToId: filters.reportsToId });
  if (filters.mode) and.push({ mode: filters.mode });
  if (filters.search?.trim()) {
    and.push({ name: { contains: filters.search.trim(), mode: "insensitive" } });
  }
  const rows = await prisma.attendanceEmployee.findMany({ where: { AND: and }, select: { id: true } });
  return rows.map((r: { id: string }) => r.id);
}

export interface PeriodFilter {
  /** Either a month (YYYY-MM) or an explicit from/to (YYYY-MM-DD). */
  month?: string;
  from?: string;
  to?: string;
}

function periodRange(p: PeriodFilter): { from: string; to: string } {
  if (p.from && p.to) return { from: p.from, to: p.to };
  const month = p.month ?? currentIstMonth();
  assertMonth(month);
  const { start, end } = monthRange(month);
  return { from: start, to: end };
}

export interface LeaveRegisterRow {
  id: string;
  employeeId: string;
  employeeName: string;
  fromDate: string;
  toDate: string;
  dayPart: string;
  category: string;
  reason: string;
  status: string;
  approverName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
  createdAt: string;
}

export async function getLeaveRegister(
  viewer: Viewer,
  period: PeriodFilter,
  filters: ReportFilters & { status?: string } = {},
): Promise<{ from: string; to: string; rows: LeaveRegisterRow[] }> {
  const { from, to } = periodRange(period);
  const ids = await scopedEmployeeIds(viewer, filters);
  const where: Record<string, unknown> = {
    // Overlaps the period.
    fromDate: { lte: new Date(`${to}T00:00:00.000Z`) },
    toDate: { gte: new Date(`${from}T00:00:00.000Z`) },
  };
  if (ids) where.employeeId = { in: ids };
  if (filters.status) where.status = filters.status;
  const leaves = await prisma.attendanceLeave.findMany({
    where,
    include: { employee: { select: { name: true } }, approver: { select: { name: true } } },
    orderBy: [{ fromDate: "asc" }, { createdAt: "asc" }],
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = leaves.map((l: any): LeaveRegisterRow => ({
    id: l.id,
    employeeId: l.employeeId,
    employeeName: l.employee?.name ?? "",
    fromDate: dateToStr(l.fromDate),
    toDate: dateToStr(l.toDate),
    dayPart: l.dayPart,
    category: l.category,
    reason: l.reason,
    status: l.status,
    approverName: l.approver?.name ?? null,
    decidedAt: l.decidedAt ? new Date(l.decidedAt).toISOString() : null,
    decisionComment: l.decisionComment ?? null,
    createdAt: new Date(l.createdAt).toISOString(),
  }));
  return { from, to, rows };
}

export interface CorrectionRegisterRow {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string;
  type: string;
  reason: string;
  status: string;
  /** Original (auto) punches on that date, IST "HH:mm". */
  originalIn: string | null;
  originalOut: string | null;
  proposedIn: string | null;
  proposedOut: string | null;
  /** Times now in effect from the approved manual logs of this correction. */
  approvedIn: string | null;
  approvedOut: string | null;
  approverName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
  createdAt: string;
}

function hhmm(at: Date | string | null | undefined, date: string): string | null {
  if (!at) return null;
  return formatIstTime(at, date);
}

export async function getCorrectionsRegister(
  viewer: Viewer,
  period: PeriodFilter,
  filters: ReportFilters & { status?: string } = {},
): Promise<{ from: string; to: string; rows: CorrectionRegisterRow[] }> {
  const { from, to } = periodRange(period);
  const ids = await scopedEmployeeIds(viewer, filters);
  const where: Record<string, unknown> = {
    date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) },
  };
  if (ids) where.employeeId = { in: ids };
  if (filters.status) where.status = filters.status;
  const corrections = await prisma.attendanceCorrection.findMany({
    where,
    include: {
      employee: { select: { name: true } },
      approver: { select: { name: true } },
      punches: { where: { voidedAt: null }, select: { type: true, at: true, source: true } },
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
  // Original auto punches for those employee-dates.
  const employeeIds = [...new Set(corrections.map((c: { employeeId: string }) => c.employeeId))];
  const autoPunches = employeeIds.length
    ? await prisma.attendancePunch.findMany({
        where: {
          employeeId: { in: employeeIds },
          date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) },
          source: "AUTO",
          voidedAt: null,
        },
        orderBy: { at: "asc" },
      })
    : [];
  const autoByKey = new Map<string, { in?: Date; out?: Date }>();
  for (const p of autoPunches) {
    const k = `${p.employeeId}|${dateToStr(p.date)}`;
    const cur = autoByKey.get(k) ?? {};
    if (p.type === "IN" && !cur.in) cur.in = p.at;
    if (p.type === "OUT") cur.out = p.at;
    autoByKey.set(k, cur);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = corrections.map((c: any): CorrectionRegisterRow => {
    const date = dateToStr(c.date);
    const auto = autoByKey.get(`${c.employeeId}|${date}`) ?? {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const manualIn = (c.punches ?? []).find((p: any) => p.type === "IN");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const manualOut = (c.punches ?? []).find((p: any) => p.type === "OUT");
    const approved = c.status === "APPROVED";
    return {
      id: c.id,
      employeeId: c.employeeId,
      employeeName: c.employee?.name ?? "",
      date,
      type: c.type,
      reason: c.reason,
      status: c.status,
      originalIn: hhmm(auto.in, date),
      originalOut: hhmm(auto.out, date),
      proposedIn: hhmm(c.proposedIn, date),
      proposedOut: hhmm(c.proposedOut, date),
      approvedIn: approved ? hhmm(manualIn?.at, date) : null,
      approvedOut: approved ? hhmm(manualOut?.at, date) : null,
      approverName: c.approver?.name ?? null,
      decidedAt: c.decidedAt ? new Date(c.decidedAt).toISOString() : null,
      decisionComment: c.decisionComment ?? null,
      createdAt: new Date(c.createdAt).toISOString(),
    };
  });
  return { from, to, rows };
}

export interface RejectedPunchRow {
  id: string;
  employeeId: string;
  employeeName: string;
  at: string;
  failedCheck: string;
  reason: string;
  ip: string | null;
  distanceM: number | null;
  accuracyM: number | null;
}

/** Super Admin only (PRD 12.1). */
export async function getRejectedPunchLog(
  viewer: Viewer,
  month: string,
  filters: ReportFilters = {},
): Promise<{ month: string; rows: RejectedPunchRow[] }> {
  assertMonth(month);
  if (!canManageAttendanceSettings(viewer.roles)) {
    throw new AttendanceReportError("FORBIDDEN", "Only Super Admin can view the rejected punch log.", 403);
  }
  const { start, end } = monthRange(month);
  const where: Record<string, unknown> = {
    at: { gte: new Date(`${start}T00:00:00+05:30`), lt: new Date(new Date(`${end}T00:00:00+05:30`).getTime() + 86400000) },
  };
  if (filters.employeeId) where.employeeId = filters.employeeId;
  const attempts = await prisma.attendanceAttempt.findMany({
    where,
    include: { employee: { select: { name: true } } },
    orderBy: { at: "desc" },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = attempts.map((a: any): RejectedPunchRow => ({
    id: a.id,
    employeeId: a.employeeId,
    employeeName: a.employee?.name ?? "",
    at: new Date(a.at).toISOString(),
    failedCheck: a.failedCheck,
    reason: a.reason,
    ip: a.ip ?? null,
    distanceM: a.distanceM ?? null,
    accuracyM: a.accuracyM ?? null,
  }));
  return { month, rows };
}

// ---------------------------------------------------------------- self-view

export interface SelfMark {
  date: string;
  type: "LATE" | "EARLY";
  minutes: number;
  runningCount: number;
  /** Position in the current penalty cycle, e.g. 2 of 3. */
  cycleCount: number;
  marksPerPenalty: number;
  /** "2 of 3 marks" */
  label: string;
  /** True when this mark completed a cycle and triggered a penalty. */
  triggersPenalty: boolean;
}

export interface SelfDeduction {
  date: string | null;
  kind: "ABSENT" | "HALF_DAY" | "INCOMPLETE" | "PENALTY";
  days: number;
  reason: string;
}

export interface MySummary extends MonthMeta {
  employee: { id: string; name: string; mode: "SELF" | "MANUAL" };
  today: {
    date: string;
    status: DayStatus;
    statusLabel: string;
    in: string | null;
    out: string | null;
    workedMinutes: number;
    workedText: string;
    flags: string[];
    remark: string;
  } | null;
  days: DetailDay[];
  marks: SelfMark[];
  marksPerPenalty: number;
  deductions: SelfDeduction[];
  totalDeducted: number;
  payable: {
    calendarDays: number;
    paidDays: number;
    halfDayCredit: number;
    /** Open month: days not yet judged; assumed paid in the projection. */
    upcomingDays: number;
    totalDeductions: number;
    projectedPayableDays: number;
    provisional: boolean;
  };
  requests: {
    corrections: Array<{
      id: string; date: string; type: string; status: string; reason: string;
      approverName: string | null; decisionComment: string | null;
    }>;
    leaves: Array<{
      id: string; fromDate: string; toDate: string; dayPart: string; category: string; status: string;
      reason: string; approverName: string | null; decisionComment: string | null;
    }>;
  };
}

function todayFlags(day: DetailDay | undefined): string[] {
  if (!day) return [];
  const flags: string[] = [];
  if (day.veryLate) flags.push(`Very late ${day.veryLateMinutes} min`);
  if (day.late) flags.push(`Late ${day.lateMinutes} min`);
  if (day.early) flags.push(`Early ${day.earlyMinutes} min`);
  if (day.status === "INCOMPLETE") flags.push("Incomplete, correction needed");
  return flags;
}

/** The logged-in employee's own record. Never reads any other employee. */
export async function getMySummary(viewer: Viewer, month?: string): Promise<MySummary> {
  const m = month ?? currentIstMonth();
  assertMonth(m);
  const emp = await prisma.attendanceEmployee.findFirst({ where: { userId: viewer.userId } });
  if (!emp) {
    throw new AttendanceReportError("NOT_FOUND", "You are not set up for attendance.", 404);
  }
  const employeeId: string = emp.id;
  const employee = toEmployeeRecord(emp);
  const state = await getMonthState(m);

  let result: EmployeeMonthComputation | null = null;
  let source: "LIVE" | "SNAPSHOT" = "LIVE";
  if (state.state === "FINALIZED") {
    const snap = await prisma.attendanceMonthSnapshot.findFirst({
      where: { month: m, employeeId, version: state.version },
    });
    if (snap) {
      result = resultFromSnapshot(snap);
      source = "SNAPSHOT";
    }
  }
  if (!result) result = await computeEmployeeMonth(employeeId, m);

  const days = detailDays(result);
  const todayStr = getBusinessToday();
  let todayDay = todayStr.startsWith(m) ? days.find((d) => d.date === todayStr) : undefined;
  if (!todayDay && todayStr.slice(0, 7) !== m) {
    // Viewing another month: today still comes from the current month.
    const cm = todayStr.slice(0, 7);
    const cur = await computeEmployeeMonth(employeeId, cm);
    todayDay = detailDays(cur).find((d) => d.date === todayStr);
  }

  const N = result.rules.marksPerPenalty;
  const marks: SelfMark[] = result.marks.map((mk) => {
    const cycle = N > 0 ? ((mk.runningCount - 1) % N) + 1 : mk.runningCount;
    return {
      date: mk.date,
      type: mk.type,
      minutes: mk.minutes,
      runningCount: mk.runningCount,
      cycleCount: cycle,
      marksPerPenalty: N,
      label: `${cycle} of ${N} marks`,
      triggersPenalty: N > 0 && mk.runningCount % N === 0,
    };
  });

  const [corrections, leaves] = await Promise.all([
    prisma.attendanceCorrection.findMany({
      where: {
        employeeId,
        date: { gte: new Date(`${m}-01T00:00:00.000Z`), lte: new Date(`${monthRange(m).end}T00:00:00.000Z`) },
      },
      include: { approver: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.attendanceLeave.findMany({
      where: {
        employeeId,
        fromDate: { lte: new Date(`${monthRange(m).end}T00:00:00.000Z`) },
        toDate: { gte: new Date(`${m}-01T00:00:00.000Z`) },
      },
      include: { approver: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const c = result.counts;
  const provisional = state.state !== "FINALIZED";
  return {
    ...metaOf(m, state, source),
    employee: { id: employee.id, name: employee.name, mode: employee.mode },
    today: todayDay
      ? {
          date: todayDay.date,
          status: todayDay.status,
          // Today before the first punch is pending, not an absence.
          statusLabel: todayDay.status === "UPCOMING" ? "No punch yet" : todayDay.statusLabel,
          in: todayDay.in,
          out: todayDay.out,
          workedMinutes: todayDay.workedMinutes,
          workedText: todayDay.workedText,
          flags: todayFlags(todayDay),
          remark: todayDay.remark,
        }
      : null,
    days,
    marks,
    marksPerPenalty: N,
    deductions: result.deductions.map((d) => ({ date: d.date, kind: d.kind, days: d.days, reason: d.reason })),
    totalDeducted: result.totalDeductions,
    payable: {
      calendarDays: result.calendarDays,
      paidDays: c.present + c.leave + c.holiday + c.weeklyOff,
      halfDayCredit: c.halfDay * 0.5,
      upcomingDays: c.upcoming ?? 0,
      totalDeductions: result.totalDeductions,
      projectedPayableDays: result.payableDays,
      provisional,
    },
    requests: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      corrections: corrections.map((x: any) => ({
        id: x.id,
        date: dateToStr(x.date),
        type: x.type,
        status: x.status,
        reason: x.reason,
        approverName: x.approver?.name ?? null,
        decisionComment: x.decisionComment ?? null,
      })),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      leaves: leaves.map((x: any) => ({
        id: x.id,
        fromDate: dateToStr(x.fromDate),
        toDate: dateToStr(x.toDate),
        dayPart: x.dayPart,
        category: x.category,
        status: x.status,
        reason: x.reason,
        approverName: x.approver?.name ?? null,
        decisionComment: x.decisionComment ?? null,
      })),
    },
  };
}

// ---------------------------------------------------------------- query parsing


const querySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must be YYYY-MM").optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  employeeId: z.string().uuid().optional(),
  reportsToId: z.string().uuid().optional(),
  mode: z.enum(["SELF", "MANUAL"]).optional(),
  status: z.string().max(20).optional(),
  search: z.string().max(100).optional(),
  report: z.string().max(40).optional(),
  format: z.enum(["csv", "xlsx"]).optional(),
});

export type ReportQuery = z.infer<typeof querySchema> & { month: string };

/** Parse and validate report query params; month defaults to the current IST month. */
export function parseReportQuery(searchParams: URLSearchParams): ReportQuery {
  const raw: Record<string, string | undefined> = {};
  for (const k of Object.keys(querySchema.shape)) {
    const v = searchParams.get(k);
    if (v !== null && v !== "") raw[k] = v;
  }
  const parsed = querySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AttendanceReportError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid query.",
      400,
    );
  }
  return { ...parsed.data, month: parsed.data.month ?? currentIstMonth() };
}

export function filtersFromQuery(q: ReportQuery): ReportFilters {
  return { employeeId: q.employeeId, reportsToId: q.reportsToId, mode: q.mode, search: q.search };
}
