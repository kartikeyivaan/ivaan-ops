/**
 * Attendance month loader (PRD-ATTENDANCE-LEAVE.md v0.5, sections 7.5, 8, 10, 11).
 *
 * Integration layer between Prisma and the pure calc engine
 * (attendance-calc.ts). It loads rules, shift history, effective punches,
 * approved leave days, declared holidays and Manual-employee day entries, builds
 * DayInput[] and returns computeMonth results. Finalized months are read back
 * from AttendanceMonthSnapshot instead of being recomputed.
 *
 * All dates are Asia/Kolkata "YYYY-MM-DD" strings. Prisma `@db.Date` values are
 * UTC-midnight Dates, so `toISOString().slice(0, 10)` is the calendar date.
 */
import { prisma } from "@/lib/prisma";
import { getBusinessToday } from "@/lib/business-dates";
import {
  DEFAULT_ATTENDANCE_RULES,
  computeMonth,
  daysInMonth,
  instantToMinutes,
  type AttendanceEmployee as CalcEmployee,
  type AttendanceRules,
  type DayInput,
  type DayResult,
  type DeductionEntry,
  type EmployeeShift,
  type LeaveDayPart,
  type ManualEntryStatus,
  type MarkEntry,
  type MonthCounts,
  type MonthResult,
} from "@/lib/attendance-calc";

// ---------------------------------------------------------------- types

/** Minimal structural db handle: the Prisma client or a transaction client. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AttendanceDb = any;

export interface LoaderOptions {
  /** Month close: an incomplete day becomes absent. */
  closing?: boolean;
  /**
   * Current IST date for an open month (default: today, from the business-date
   * helper). Days after it are Upcoming and today with no punch is pending.
   * Ignored when closing.
   */
  asOf?: string;
  tx?: AttendanceDb;
}

export type PunchSourceTag = "AUTO" | "MANUAL";

export interface DayMeta {
  /** "HH:mm" IST of the effective IN, or null. */
  in: string | null;
  out: string | null;
  /** Source of the effective punches: AUTO, MANUAL (any manual log in effect), or null when none. */
  source: PunchSourceTag | null;
  /** True where a manual log is in effect (the "M" tag). */
  manual: boolean;
  shiftStart: string;
  shiftEnd: string;
}

export interface EmployeeMonthComputation extends MonthResult {
  employeeId: string;
  rules: AttendanceRules;
  dayMeta: Record<string, DayMeta>;
}

export interface MonthEmployeeRecord {
  id: string;
  userId: string | null;
  mode: "SELF" | "MANUAL";
  name: string;
  employeeCode: string | null;
  designation: string | null;
  reportsToId: string | null;
  joinDate: string;
  exitDate: string | null;
  isActive: boolean;
}

export interface MonthEntry {
  employee: MonthEmployeeRecord;
  result: EmployeeMonthComputation;
}

export interface EmployeeFilter {
  employeeId?: string;
  employeeIds?: string[];
  /** Direct reports of this user id (AttendanceEmployee.reportsToId). */
  reportsToId?: string;
  /** Scope for non-admin viewers: the user's own row plus their direct reports. */
  scopeUserId?: string;
  mode?: "SELF" | "MANUAL";
  search?: string;
}

export interface MonthState {
  month: string;
  state: "OPEN" | "FINALIZED";
  version: number;
  finalizedAt: Date | null;
}

export interface MonthLoadResult {
  state: MonthState;
  /** LIVE = computed now; SNAPSHOT = stored figures of a finalized month. */
  source: "LIVE" | "SNAPSHOT";
  entries: MonthEntry[];
}

// ---------------------------------------------------------------- helpers

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidMonth(month: string): boolean {
  return MONTH_RE.test(month);
}

export function monthRange(month: string): { start: string; end: string } {
  return { start: `${month}-01`, end: `${month}-${String(daysInMonth(month)).padStart(2, "0")}` };
}

export function dateToStr(d: Date | string): string {
  return typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10);
}

function dateOnly(s: string): Date {
  return new Date(`${s}T00:00:00.000Z`);
}

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  return typeof v === "number" ? v : Number(v);
}

/** "HH:mm" in IST for an instant that belongs to calendar `date`. */
export function formatIstTime(instant: Date | string, date: string): string {
  const mins = instantToMinutes(instant, date);
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function formatWorked(minutes: number): string {
  if (!minutes || minutes <= 0) return "";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

// ---------------------------------------------------------------- rules / state

export async function loadRules(db: AttendanceDb): Promise<AttendanceRules> {
  const row = await db.attendanceSettings.findFirst();
  if (!row) return { ...DEFAULT_ATTENDANCE_RULES };
  return {
    lateGraceMin: row.lateGraceMinutes ?? DEFAULT_ATTENDANCE_RULES.lateGraceMin,
    earlyGraceMin: row.earlyGraceMinutes ?? DEFAULT_ATTENDANCE_RULES.earlyGraceMin,
    veryLateLimitMin: row.veryLateLimitMinutes ?? DEFAULT_ATTENDANCE_RULES.veryLateLimitMin,
    marksPerPenalty: row.marksPerPenalty ?? DEFAULT_ATTENDANCE_RULES.marksPerPenalty,
    penaltyDays: row.penaltyDays != null ? num(row.penaltyDays) : DEFAULT_ATTENDANCE_RULES.penaltyDays,
    unapprovedAbsenceCost:
      row.absenceCostDays != null ? num(row.absenceCostDays) : DEFAULT_ATTENDANCE_RULES.unapprovedAbsenceCost,
  };
}

export async function getMonthState(month: string, tx?: AttendanceDb): Promise<MonthState> {
  const db = tx ?? prisma;
  const row = await db.attendanceMonth.findUnique({ where: { month } });
  if (!row) return { month, state: "OPEN", version: 0, finalizedAt: null };
  return {
    month,
    state: row.state === "FINALIZED" ? "FINALIZED" : "OPEN",
    version: row.version ?? 0,
    finalizedAt: row.finalizedAt ?? null,
  };
}

// ---------------------------------------------------------------- employees

function buildEmployeeWhere(month: string, filter: EmployeeFilter) {
  const { start, end } = monthRange(month);
  const and: Record<string, unknown>[] = [
    { joinDate: { lte: dateOnly(end) } },
    {
      OR: [
        { exitDate: null, isActive: true },
        { exitDate: { gte: dateOnly(start) } },
      ],
    },
  ];
  if (filter.employeeId) and.push({ id: filter.employeeId });
  if (filter.employeeIds) and.push({ id: { in: filter.employeeIds } });
  if (filter.reportsToId) and.push({ reportsToId: filter.reportsToId });
  if (filter.mode) and.push({ mode: filter.mode });
  if (filter.scopeUserId) {
    and.push({ OR: [{ userId: filter.scopeUserId }, { reportsToId: filter.scopeUserId }] });
  }
  if (filter.search?.trim()) {
    const q = filter.search.trim();
    and.push({
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { employeeCode: { contains: q, mode: "insensitive" } },
      ],
    });
  }
  return { AND: and };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toEmployeeRecord(row: any): MonthEmployeeRecord {
  return {
    id: row.id,
    userId: row.userId ?? null,
    mode: row.mode === "MANUAL" ? "MANUAL" : "SELF",
    name: row.name,
    employeeCode: row.employeeCode ?? null,
    designation: row.designation ?? null,
    reportsToId: row.reportsToId ?? null,
    joinDate: dateToStr(row.joinDate),
    exitDate: row.exitDate ? dateToStr(row.exitDate) : null,
    isActive: row.isActive !== false,
  };
}

async function findEmployees(db: AttendanceDb, month: string, filter: EmployeeFilter) {
  return db.attendanceEmployee.findMany({
    where: buildEmployeeWhere(month, filter),
    include: { shifts: true },
    orderBy: [{ name: "asc" }],
  });
}

// ---------------------------------------------------------------- effective punches

interface RawPunch {
  employeeId: string;
  date: Date | string;
  type: "IN" | "OUT";
  at: Date | string;
  source: "AUTO" | "MANUAL";
  createdAt?: Date | string;
}

interface EffectivePunches {
  in?: Date | string;
  out?: Date | string;
  inSource?: PunchSourceTag;
  outSource?: PunchSourceTag;
}

function ms(v: Date | string | undefined): number {
  if (!v) return 0;
  return (v instanceof Date ? v : new Date(v)).getTime();
}

/**
 * One IN and one OUT per day. An approved MANUAL punch of a type replaces the
 * AUTO punch of that type; among AUTO punches the first IN and the last OUT win,
 * among MANUAL punches the most recently created wins. Voided rows must already
 * be filtered out.
 */
export function pickEffectivePunches(punches: RawPunch[]): EffectivePunches {
  const out: EffectivePunches = {};
  for (const type of ["IN", "OUT"] as const) {
    const ofType = punches.filter((p) => p.type === type);
    const manual = ofType.filter((p) => p.source === "MANUAL");
    const auto = ofType.filter((p) => p.source === "AUTO");
    let chosen: RawPunch | undefined;
    let src: PunchSourceTag | undefined;
    if (manual.length) {
      chosen = [...manual].sort((a, b) => ms(b.createdAt ?? b.at) - ms(a.createdAt ?? a.at))[0];
      src = "MANUAL";
    } else if (auto.length) {
      const sorted = [...auto].sort((a, b) => ms(a.at) - ms(b.at));
      chosen = type === "IN" ? sorted[0] : sorted[sorted.length - 1];
      src = "AUTO";
    }
    if (chosen && src) {
      if (type === "IN") { out.in = chosen.at; out.inSource = src; }
      else { out.out = chosen.at; out.outSource = src; }
    }
  }
  return out;
}

function leavePartFromDayPart(p: string): LeaveDayPart {
  if (p === "FIRST_HALF") return "FIRST_HALF";
  if (p === "SECOND_HALF") return "SECOND_HALF";
  return "FULL";
}

// ---------------------------------------------------------------- bulk data

interface BulkData {
  rules: AttendanceRules;
  holidays: Set<string>;
  punches: Map<string, RawPunch[]>; // employeeId|date
  leaves: Map<string, string[]>; // employeeId|date -> day parts
  entries: Map<string, { status: ManualEntryStatus; dayPart: string; inAt: Date | null; outAt: Date | null; createdAt: Date | string }>;
}

function key(employeeId: string, date: string) {
  return `${employeeId}|${date}`;
}

async function loadBulk(db: AttendanceDb, month: string, employeeIds: string[]): Promise<BulkData> {
  const { start, end } = monthRange(month);
  const range = { gte: dateOnly(start), lte: dateOnly(end) };
  const rules = await loadRules(db);

  const [holidayRows, punchRows, leaveRows, entryRows] = await Promise.all([
    db.attendanceHoliday.findMany({ where: { date: range } }),
    db.attendancePunch.findMany({
      where: { employeeId: { in: employeeIds }, date: range, voidedAt: null },
      orderBy: { at: "asc" },
    }),
    db.attendanceLeaveDay.findMany({
      where: { employeeId: { in: employeeIds }, date: range, isActive: true, leave: { status: "APPROVED" } },
    }),
    db.attendanceDayEntry.findMany({
      where: { employeeId: { in: employeeIds }, date: range, voidedAt: null },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const holidays = new Set<string>(holidayRows.map((h: { date: Date }) => dateToStr(h.date)));
  const punches = new Map<string, RawPunch[]>();
  for (const p of punchRows) {
    const k = key(p.employeeId, dateToStr(p.date));
    (punches.get(k) ?? punches.set(k, []).get(k)!).push(p);
  }
  const leaves = new Map<string, string[]>();
  for (const l of leaveRows) {
    const k = key(l.employeeId, dateToStr(l.date));
    (leaves.get(k) ?? leaves.set(k, []).get(k)!).push(l.dayPart);
  }
  const entries: BulkData["entries"] = new Map();
  for (const e of entryRows) {
    // rows are ordered oldest first, so the latest non-voided entry wins
    entries.set(key(e.employeeId, dateToStr(e.date)), {
      status: e.status,
      dayPart: e.dayPart,
      inAt: e.inAt ?? null,
      outAt: e.outAt ?? null,
      createdAt: e.createdAt,
    });
  }
  return { rules, holidays, punches, leaves, entries };
}

/** Combine one or more approved leave rows on a date into one part. */
function combineLeaveParts(parts: string[] | undefined): LeaveDayPart | null {
  if (!parts || parts.length === 0) return null;
  const mapped = parts.map(leavePartFromDayPart);
  if (mapped.includes("FULL")) return "FULL";
  if (mapped.includes("FIRST_HALF") && mapped.includes("SECOND_HALF")) return "FULL";
  return mapped[0];
}

function buildEmployeeMonth(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  row: any,
  month: string,
  bulk: BulkData,
  closing: boolean,
  asOf: string | null,
): EmployeeMonthComputation {
  const isManualMode = row.mode === "MANUAL";
  const selfFrom = row.selfPunchFrom ? dateToStr(row.selfPunchFrom) : null;

  const history: EmployeeShift[] = (row.shifts ?? []).map(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (s: any): EmployeeShift => ({
      start: s.shiftStart,
      end: s.shiftEnd,
      weeklyOffDays: s.weeklyOffDays ?? [],
      effectiveFrom: dateToStr(s.effectiveFrom),
    }),
  );
  const shiftHistory: EmployeeShift[] =
    history.length > 0
      ? history
      : [{ start: row.shiftStart ?? "10:00", end: row.shiftEnd ?? "18:30", weeklyOffDays: row.weeklyOffDays ?? [0] }];

  const calcEmployee: CalcEmployee = {
    joinDate: dateToStr(row.joinDate),
    exitDate: row.exitDate ? dateToStr(row.exitDate) : null,
    shiftHistory,
    isManualEmployee: isManualMode,
  };

  const inputs: DayInput[] = [];
  const meta: Record<string, DayMeta> = {};
  const n = daysInMonth(month);

  for (let i = 1; i <= n; i++) {
    const date = `${month}-${String(i).padStart(2, "0")}`;
    const dayManualMode = isManualMode || (selfFrom !== null && date < selfFrom);
    const effective = pickEffectivePunches(bulk.punches.get(key(row.id, date)) ?? []);
    const entry = bulk.entries.get(key(row.id, date));
    let leave = combineLeaveParts(bulk.leaves.get(key(row.id, date)));

    let inAt: Date | string | null = effective.in ?? null;
    let outAt: Date | string | null = effective.out ?? null;
    let manualEntry: ManualEntryStatus | null = null;
    let entrySource = false;

    if (dayManualMode && entry) {
      entrySource = true;
      if (entry.status === "ABSENT") {
        manualEntry = "ABSENT";
      } else if (entry.status === "LEAVE") {
        if (entry.dayPart === "FULL_DAY") {
          if (!leave) manualEntry = "LEAVE";
        } else if (!leave) {
          leave = leavePartFromDayPart(entry.dayPart);
        }
        if (entry.dayPart !== "FULL_DAY") manualEntry = null;
      } else {
        manualEntry = "PRESENT";
      }
      // Entry times back up the punches HR wrote alongside the entry.
      if (inAt == null && entry.inAt) inAt = entry.inAt;
      if (outAt == null && entry.outAt) outAt = entry.outAt;
    }

    const input: DayInput = {
      date,
      in: inAt,
      out: outAt,
      leave,
      holiday: bulk.holidays.has(date),
      isManualEmployee: dayManualMode,
      manualEntry,
    };
    inputs.push(input);

    const shift = shiftForMeta(shiftHistory, date);
    const manualSrc = effective.inSource === "MANUAL" || effective.outSource === "MANUAL" || entrySource;
    meta[date] = {
      in: inAt ? formatIstTime(inAt, date) : null,
      out: outAt ? formatIstTime(outAt, date) : null,
      source: inAt || outAt ? (manualSrc ? "MANUAL" : "AUTO") : manualSrc ? "MANUAL" : null,
      manual: manualSrc,
      shiftStart: shift.start,
      shiftEnd: shift.end,
    };
  }

  const result = computeMonth(month, calcEmployee, inputs, bulk.rules, { closing, asOf });
  return { ...result, employeeId: row.id, rules: bulk.rules, dayMeta: meta };
}

function shiftForMeta(history: EmployeeShift[], date: string): EmployeeShift {
  const sorted = [...history].sort((a, b) => (a.effectiveFrom ?? "").localeCompare(b.effectiveFrom ?? ""));
  let chosen = sorted[0];
  for (const s of sorted) if ((s.effectiveFrom ?? "") <= date) chosen = s;
  return chosen;
}

// ---------------------------------------------------------------- public: live compute

/** asOf for a live computation: none when closing, else the given or current IST date. */
function resolveAsOf(opts: LoaderOptions): string | null {
  if (opts.closing) return null;
  return opts.asOf ?? getBusinessToday();
}

/** Live computation for one employee and month. Throws NOT_FOUND when the employee does not exist. */
export async function computeEmployeeMonth(
  employeeId: string,
  month: string,
  opts: LoaderOptions = {},
): Promise<EmployeeMonthComputation> {
  if (!isValidMonth(month)) throw new Error("INVALID_MONTH");
  const db = opts.tx ?? prisma;
  // No month-overlap filter here: an explicit id always resolves.
  const rows = await db.attendanceEmployee.findMany({
    where: { id: employeeId },
    include: { shifts: true },
  });
  const row = rows[0];
  if (!row) throw new Error("NOT_FOUND");
  const bulk = await loadBulk(db, month, [row.id]);
  return buildEmployeeMonth(row, month, bulk, !!opts.closing, resolveAsOf(opts));
}

/** Live computation for every employee matching the filter. */
export async function computeMonthForAll(
  month: string,
  filter: EmployeeFilter = {},
  opts: LoaderOptions = {},
): Promise<MonthEntry[]> {
  if (!isValidMonth(month)) throw new Error("INVALID_MONTH");
  const db = opts.tx ?? prisma;
  const rows = await findEmployees(db, month, filter);
  if (rows.length === 0) return [];
  const bulk = await loadBulk(db, month, rows.map((r: { id: string }) => r.id));
  const asOf = resolveAsOf(opts);
  return rows.map((row: { id: string }) => ({
    employee: toEmployeeRecord(row),
    result: buildEmployeeMonth(row, month, bulk, !!opts.closing, asOf),
  }));
}

// ---------------------------------------------------------------- snapshots

export interface SnapshotColumns {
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
  detail: Record<string, unknown>;
}

/**
 * Map a month result to the AttendanceMonthSnapshot columns. The finalize job
 * adds monthId, month, employeeId and version. `detail` holds everything the
 * reports need to render a finalized month without recomputing.
 */
export function snapshotRowFromResult(
  result: MonthResult & Partial<Pick<EmployeeMonthComputation, "rules" | "dayMeta">>,
): SnapshotColumns {
  const lateMarks = result.marks.filter((m) => m.type === "LATE").length;
  const earlyMarks = result.marks.filter((m) => m.type === "EARLY").length;
  const sum = (kind: DeductionEntry["kind"][]) =>
    Math.round(result.deductions.filter((d) => kind.includes(d.kind)).reduce((s, d) => s + d.days, 0) * 1000) / 1000;
  return {
    calendarDays: result.calendarDays,
    presentDays: result.counts.present,
    halfDays: result.counts.halfDay,
    leaveDays: result.counts.leave,
    holidayDays: result.counts.holiday,
    weeklyOffDays: result.counts.weeklyOff,
    absentDays: result.counts.absent,
    incompleteDays: result.counts.incomplete,
    veryLateDays: result.days.filter((d) => d.veryLate).length,
    lateMarks,
    earlyMarks,
    absenceDeduction: sum(["ABSENT", "INCOMPLETE"]),
    halfDayDeduction: sum(["HALF_DAY"]),
    penaltyDeduction: sum(["PENALTY"]),
    totalDeductions: result.totalDeductions,
    payableDays: result.payableDays,
    detail: {
      closing: result.closing,
      counts: result.counts,
      days: result.days,
      marks: result.marks,
      totalMarks: result.totalMarks,
      penalties: result.penalties,
      deductions: result.deductions,
      notEnteredDates: result.notEnteredDates,
      rules: result.rules ?? null,
      dayMeta: result.dayMeta ?? null,
    },
  };
}

const EMPTY_COUNTS: MonthCounts = {
  present: 0, halfDay: 0, leave: 0, holiday: 0, weeklyOff: 0,
  absent: 0, incomplete: 0, notEntered: 0, notApplicable: 0, upcoming: 0,
};

/** Rebuild a month result from a stored snapshot row (detail when present, else the columns). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function resultFromSnapshot(row: any): EmployeeMonthComputation {
  const d = (row.detail ?? {}) as Record<string, unknown>;
  const counts: MonthCounts = d.counts ? { ...EMPTY_COUNTS, ...(d.counts as Partial<MonthCounts>) } : {
    ...EMPTY_COUNTS,
    present: num(row.presentDays),
    halfDay: row.halfDays ?? 0,
    leave: num(row.leaveDays),
    holiday: row.holidayDays ?? 0,
    weeklyOff: row.weeklyOffDays ?? 0,
    absent: row.absentDays ?? 0,
    incomplete: row.incompleteDays ?? 0,
  };
  const marks = (d.marks as MarkEntry[] | undefined) ?? [];
  const deductions = (d.deductions as DeductionEntry[] | undefined) ?? [];
  const days = (d.days as DayResult[] | undefined) ?? [];
  const penaltyDays = num(row.penaltyDeduction);
  const rules = (d.rules as AttendanceRules | null | undefined) ?? { ...DEFAULT_ATTENDANCE_RULES };
  return {
    month: row.month,
    closing: true,
    asOf: null,
    calendarDays: row.calendarDays,
    counts,
    days,
    marks,
    totalMarks: (d.totalMarks as number | undefined) ?? (row.lateMarks ?? 0) + (row.earlyMarks ?? 0),
    penalties: (d.penalties as { count: number; days: number } | undefined) ?? {
      count: rules.penaltyDays > 0 ? Math.round(penaltyDays / rules.penaltyDays) : 0,
      days: penaltyDays,
    },
    deductions,
    totalDeductions: num(row.totalDeductions),
    payableDays: num(row.payableDays),
    notEnteredDates: (d.notEnteredDates as string[] | undefined) ?? [],
    employeeId: row.employeeId,
    rules,
    dayMeta: (d.dayMeta as Record<string, DayMeta> | null | undefined) ?? {},
  };
}

/**
 * Stored figures of a finalized month, for the employees matching the filter.
 * Returns null when the month is not finalized. Employees with no snapshot
 * (joined after finalize) are left out.
 */
export async function loadFinalizedMonth(
  month: string,
  filter: EmployeeFilter = {},
  opts: Pick<LoaderOptions, "tx"> = {},
): Promise<MonthEntry[] | null> {
  const db = opts.tx ?? prisma;
  const state = await getMonthState(month, db);
  if (state.state !== "FINALIZED") return null;
  return loadSnapshotEntries(db, month, state.version, filter);
}

async function loadSnapshotEntries(
  db: AttendanceDb,
  month: string,
  version: number,
  filter: EmployeeFilter,
): Promise<MonthEntry[]> {
  // Snapshot employees may have exited since; no employment-window filter applies to them.
  const snaps = await db.attendanceMonthSnapshot.findMany({
    where: { month, version },
  });
  if (snaps.length === 0) return [];
  const ids: string[] = snaps.map((s: { employeeId: string }) => s.employeeId);
  const where: Record<string, unknown>[] = [{ id: { in: ids } }];
  if (filter.employeeId) where.push({ id: filter.employeeId });
  if (filter.employeeIds) where.push({ id: { in: filter.employeeIds } });
  if (filter.reportsToId) where.push({ reportsToId: filter.reportsToId });
  if (filter.mode) where.push({ mode: filter.mode });
  if (filter.scopeUserId) {
    where.push({ OR: [{ userId: filter.scopeUserId }, { reportsToId: filter.scopeUserId }] });
  }
  if (filter.search?.trim()) {
    const q = filter.search.trim();
    where.push({
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { employeeCode: { contains: q, mode: "insensitive" } },
      ],
    });
  }
  const employees = await db.attendanceEmployee.findMany({ where: { AND: where }, orderBy: [{ name: "asc" }] });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byEmployee = new Map<string, any>(snaps.map((s: { employeeId: string }) => [s.employeeId, s]));
  const entries: MonthEntry[] = [];
  for (const e of employees) {
    const snap = byEmployee.get(e.id);
    if (!snap) continue;
    entries.push({ employee: toEmployeeRecord(e), result: resultFromSnapshot(snap) });
  }
  return entries;
}

/**
 * The entry point reports use: stored snapshot for a finalized month, a live
 * computation otherwise.
 */
export async function loadMonth(
  month: string,
  filter: EmployeeFilter = {},
  opts: Pick<LoaderOptions, "tx"> = {},
): Promise<MonthLoadResult> {
  if (!isValidMonth(month)) throw new Error("INVALID_MONTH");
  const db = opts.tx ?? prisma;
  const state = await getMonthState(month, db);
  if (state.state === "FINALIZED") {
    const entries = await loadSnapshotEntries(db, month, state.version, filter);
    return { state, source: "SNAPSHOT", entries };
  }
  const entries = await computeMonthForAll(month, filter, { tx: db });
  return { state, source: "LIVE", entries };
}
