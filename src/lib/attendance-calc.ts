/**
 * Attendance calculation engine (PRD-ATTENDANCE-LEAVE.md v0.5, sections 4, 6.3,
 * 7.5, 7.6, 9, 10, 11). Pure functions: no Prisma, no DB, no clock.
 *
 * All dates are Asia/Kolkata local dates ("YYYY-MM-DD"). Times are minutes
 * since local midnight or "HH:mm". Punch instants are ISO strings or Date and
 * are converted to IST; seconds are truncated (10:05:59 counts as 10:05).
 */

export type DayStatus =
  | "PRESENT"
  | "HALF_DAY"
  | "LEAVE"
  | "HOLIDAY"
  | "WEEKLY_OFF"
  | "ABSENT"
  | "INCOMPLETE"
  | "NOT_ENTERED"
  | "NOT_APPLICABLE"
  /**
   * Open month only (PRD 11.8): a day after `asOf`, or today with no punch yet.
   * Counts as neither paid nor deducted; the projection assumes it is paid.
   */
  | "UPCOMING";

export type LeaveDayPart = "FULL" | "FIRST_HALF" | "SECOND_HALF";
export type ManualEntryStatus = "PRESENT" | "LEAVE" | "ABSENT";

export interface AttendanceRules {
  lateGraceMin: number;
  earlyGraceMin: number;
  veryLateLimitMin: number;
  marksPerPenalty: number;
  penaltyDays: number;
  /** U: unapproved absence cost in days. Half-day cost = U / 2. */
  unapprovedAbsenceCost: number;
}

export const DEFAULT_ATTENDANCE_RULES: AttendanceRules = {
  lateGraceMin: 5,
  earlyGraceMin: 0,
  veryLateLimitMin: 60,
  marksPerPenalty: 3,
  penaltyDays: 0.5,
  unapprovedAbsenceCost: 1.25,
};

export interface EmployeeShift {
  /** "HH:mm" local */
  start: string;
  /** "HH:mm" local */
  end: string;
  /** 0 = Sunday ... 6 = Saturday */
  weeklyOffDays: number[];
  /** "YYYY-MM-DD"; entry applies from this date. Omitted = from the beginning. */
  effectiveFrom?: string;
}

export const DEFAULT_SHIFT: EmployeeShift = {
  start: "10:00",
  end: "18:30",
  weeklyOffDays: [0],
};

/** Date, ISO string with offset/Z, or "HH:mm" (local time on the day). */
export type Instant = Date | string;

export interface DayInput {
  date: string;
  /** Effective IN/OUT after voiding and manual-over-auto replacement. */
  in?: Instant | null;
  out?: Instant | null;
  /** Approved leave on this date. */
  leave?: LeaveDayPart | null;
  holiday?: boolean;
  /** True for Manual employees (no login; HR enters the day). */
  isManualEmployee?: boolean;
  /** Manual employee entry; null/undefined = not entered. */
  manualEntry?: ManualEntryStatus | null;
}

export interface DayDeduction {
  days: number;
  reason: string;
}

export interface DayResult {
  date: string;
  status: DayStatus;
  workedMinutes: number;
  late: boolean;
  lateMinutes: number;
  early: boolean;
  earlyMinutes: number;
  veryLate: boolean;
  veryLateMinutes: number;
  /** Approved half-day leave on the day, if any. */
  halfLeave: "FIRST_HALF" | "SECOND_HALF" | null;
  /** Late/early marks counted (0..2); only on PRESENT / HALF_DAY. */
  marks: number;
  remark: string;
  deduction: DayDeduction | null;
}

export interface DayOptions {
  /** Month close: INCOMPLETE becomes ABSENT. */
  closing?: boolean;
  /**
   * Current IST date "YYYY-MM-DD" for an open month. Days after it, and today
   * with no punch, are UPCOMING (no deduction). Ignored when `closing`.
   */
  asOf?: string | null;
  joinDate?: string | null;
  exitDate?: string | null;
}

// ---------------------------------------------------------------- helpers

export function round3(n: number): number {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

export function parseHHmm(t: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m) throw new Error(`Invalid time "${t}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function parseDate(d: string): { y: number; m: number; d: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) throw new Error(`Invalid date "${d}"`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/** 0 = Sunday */
export function dayOfWeek(date: string): number {
  const { y, m, d } = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysInMonth(month: string): number {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new Error(`Invalid month "${month}"`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
}

const IST_OFFSET_MS = 330 * 60 * 1000;

/** Whole minutes since local midnight of `date` for an instant (can be <0 or >=1440 off-day). */
export function instantToMinutes(instant: Instant, date: string): number {
  if (typeof instant === "string" && /^\d{1,2}:\d{2}$/.test(instant)) {
    return parseHHmm(instant);
  }
  const ms = instant instanceof Date ? instant.getTime() : new Date(instant).getTime();
  if (Number.isNaN(ms)) throw new Error(`Invalid instant "${String(instant)}"`);
  const { y, m, d } = parseDate(date);
  const midnightIst = Date.UTC(y, m - 1, d);
  return Math.floor((ms + IST_OFFSET_MS - midnightIst) / 60000);
}

/** The shift in effect on `date` (latest effectiveFrom <= date; else the earliest entry). */
export function resolveShift(history: EmployeeShift[] | null | undefined, date: string): EmployeeShift {
  if (!history || history.length === 0) return DEFAULT_SHIFT;
  const sorted = [...history].sort((a, b) =>
    (a.effectiveFrom ?? "0000-00-00").localeCompare(b.effectiveFrom ?? "0000-00-00"),
  );
  let chosen = sorted[0];
  for (const s of sorted) {
    if ((s.effectiveFrom ?? "0000-00-00") <= date) chosen = s;
  }
  return chosen;
}

// ---------------------------------------------------------------- day

function blank(date: string, status: DayStatus, remark = ""): DayResult {
  return {
    date,
    status,
    workedMinutes: 0,
    late: false,
    lateMinutes: 0,
    early: false,
    earlyMinutes: 0,
    veryLate: false,
    veryLateMinutes: 0,
    halfLeave: null,
    marks: 0,
    remark,
    deduction: null,
  };
}

/** Day status per PRD section 10, with flags per 7.6 and costs per 11. */
export function computeDay(
  day: DayInput,
  shift: EmployeeShift,
  rules: AttendanceRules,
  opts: DayOptions = {},
): DayResult {
  const date = day.date;
  const U = rules.unapprovedAbsenceCost;

  if ((opts.joinDate && date < opts.joinDate) || (opts.exitDate && date > opts.exitDate)) {
    return blank(date, "NOT_APPLICABLE", "Not applicable");
  }
  if (day.holiday) return blank(date, "HOLIDAY", "Holiday");
  if (shift.weeklyOffDays.includes(dayOfWeek(date))) return blank(date, "WEEKLY_OFF", "Weekly off");

  let leave: LeaveDayPart | null = day.leave ?? null;
  const manual = !!day.isManualEmployee;
  if (manual && day.manualEntry === "LEAVE" && !leave) leave = "FULL";
  if (leave === "FULL") return blank(date, "LEAVE", "Approved leave");

  const halfLeave = leave === "FIRST_HALF" || leave === "SECOND_HALF" ? leave : null;
  const hasIn = day.in != null;
  const hasOut = day.out != null;
  const hasTimes = hasIn || hasOut;

  // Open month: a day not yet judged. Future days (no data) and today with no
  // punch yet cost nothing until the day has ended.
  const asOf = opts.closing ? null : (opts.asOf ?? null);
  if (asOf && !hasTimes) {
    if (date > asOf && !(manual && day.manualEntry)) {
      const r = blank(date, "UPCOMING", "Upcoming");
      r.halfLeave = halfLeave;
      return r;
    }
    if (date === asOf && !manual) {
      const r = blank(date, "UPCOMING", "Today, no punch yet");
      r.halfLeave = halfLeave;
      return r;
    }
  }

  if (manual) {
    const entry = day.manualEntry ?? (hasTimes ? "PRESENT" : null);
    if (entry === null) return blank(date, "NOT_ENTERED", "Not entered");
    if (entry === "LEAVE" && !hasTimes) return blank(date, "NOT_ENTERED", "Not entered");
    if (entry === "PRESENT" && !hasTimes) return blank(date, "NOT_ENTERED", "Not entered");
    if (entry === "ABSENT") return absent(date, halfLeave, U, "Absent");
  }

  if (hasIn !== hasOut) {
    if (opts.closing) {
      const r = absent(date, halfLeave, U, "Incomplete, treated as absent at month close");
      return r;
    }
    const r = blank(date, "INCOMPLETE", "Incomplete, correction needed");
    r.halfLeave = halfLeave;
    return r;
  }
  if (!hasIn) return absent(date, halfLeave, U, "Absent");

  // Presence rules
  const start = parseHHmm(shift.start);
  const end = parseHHmm(shift.end);
  const fullMin = end - start;
  const halfMin = fullMin / 2;
  const inM = instantToMinutes(day.in as Instant, date);
  const outM = instantToMinutes(day.out as Instant, date);
  const worked = Math.max(0, outM - inM);

  const lateBy = inM - start;
  const veryLate = lateBy > rules.veryLateLimitMin;
  const firstHalfCovered = halfLeave === "FIRST_HALF";
  const late = !veryLate && !firstHalfCovered && lateBy > rules.lateGraceMin;
  const earlyBy = end - outM;
  const early = !(halfLeave === "SECOND_HALF") && earlyBy > rules.earlyGraceMin;

  const r = blank(date, "ABSENT");
  r.workedMinutes = worked;
  r.halfLeave = halfLeave;
  r.late = late;
  r.lateMinutes = late ? lateBy : 0;
  r.early = early;
  r.earlyMinutes = early ? earlyBy : 0;
  r.veryLate = veryLate;
  r.veryLateMinutes = veryLate ? lateBy : 0;

  const parts: string[] = [];
  const vlText = `Very late ${lateBy} min`;

  if (halfLeave) {
    const veryLateCovered = veryLate && firstHalfCovered;
    const veryLateUncovered = veryLate && !firstHalfCovered;
    if (worked < halfMin) {
      r.status = "ABSENT";
      r.deduction = { days: U / 2, reason: "Uncovered half day (worked below half-day minimum)" };
      parts.push("Worked below half day");
    } else if (veryLateUncovered) {
      r.status = "HALF_DAY";
      r.deduction = { days: U / 2, reason: `Very late ${lateBy} min, not covered by first-half leave` };
      parts.push(`${vlText}, half day`);
    } else {
      r.status = "PRESENT";
      if (veryLateCovered) parts.push(`${vlText}, covered by first-half leave`);
      else parts.push(halfLeave === "FIRST_HALF" ? "First-half leave" : "Second-half leave");
    }
  } else if (veryLate) {
    if (worked < halfMin) {
      r.status = "ABSENT";
      r.deduction = { days: U, reason: `Very late ${lateBy} min, worked below half-day minimum` };
      parts.push(`${vlText}, absent`);
    } else {
      r.status = "HALF_DAY";
      r.deduction = { days: U / 2, reason: `Very late ${lateBy} min, half day` };
      parts.push(`${vlText}, half day`);
    }
  } else if (worked >= fullMin) {
    r.status = "PRESENT";
  } else if (worked >= halfMin) {
    r.status = "HALF_DAY";
    r.deduction = { days: U / 2, reason: "Half day (worked below full-day minimum)" };
    parts.push("Half day");
  } else {
    r.status = "ABSENT";
    r.deduction = { days: U, reason: "Absent (worked below half-day minimum)" };
    parts.push("Absent, worked below half day");
  }

  if (r.late) parts.unshift(`Late ${r.lateMinutes} min`);
  if (r.early) parts.splice(r.late ? 1 : 0, 0, `Early ${r.earlyMinutes} min`);

  if (r.status === "PRESENT" || r.status === "HALF_DAY") {
    r.marks = (r.late ? 1 : 0) + (r.early ? 1 : 0);
  }
  if (r.deduction) r.deduction.days = round3(r.deduction.days);
  r.remark = parts.join(", ");
  return r;
}

function absent(date: string, halfLeave: DayResult["halfLeave"], U: number, remark: string): DayResult {
  const r = blank(date, "ABSENT", remark);
  r.halfLeave = halfLeave;
  r.deduction = halfLeave
    ? { days: round3(U / 2), reason: `${remark} (uncovered half of day)` }
    : { days: round3(U), reason: remark };
  return r;
}

// ---------------------------------------------------------------- month

export interface AttendanceEmployee {
  joinDate: string;
  exitDate?: string | null;
  shiftHistory: EmployeeShift[];
  isManualEmployee?: boolean;
}

export interface MarkEntry {
  date: string;
  type: "LATE" | "EARLY";
  minutes: number;
  /** Running mark count including this one. */
  runningCount: number;
}

export interface DeductionEntry {
  /** null for the monthly penalty line */
  date: string | null;
  kind: "ABSENT" | "HALF_DAY" | "INCOMPLETE" | "PENALTY";
  reason: string;
  days: number;
}

export interface MonthCounts {
  present: number;
  halfDay: number;
  leave: number;
  holiday: number;
  weeklyOff: number;
  absent: number;
  incomplete: number;
  notEntered: number;
  notApplicable: number;
  /** Days not yet judged in an open month; assumed paid in the projection. */
  upcoming: number;
}

export interface MonthResult {
  month: string;
  closing: boolean;
  /** The as-of date used for an open month, or null (closing / not given). */
  asOf: string | null;
  calendarDays: number;
  counts: MonthCounts;
  days: DayResult[];
  marks: MarkEntry[];
  totalMarks: number;
  penalties: { count: number; days: number };
  deductions: DeductionEntry[];
  totalDeductions: number;
  payableDays: number;
  notEnteredDates: string[];
}

export function computeMonth(
  month: string,
  employee: AttendanceEmployee,
  inputs: DayInput[],
  rules: AttendanceRules,
  opts: { closing?: boolean; asOf?: string | null } = {},
): MonthResult {
  const closing = !!opts.closing;
  const asOf = closing ? null : (opts.asOf ?? null);
  const n = daysInMonth(month);
  const byDate = new Map(inputs.map((d) => [d.date, d]));

  const counts: MonthCounts = {
    present: 0, halfDay: 0, leave: 0, holiday: 0, weeklyOff: 0,
    absent: 0, incomplete: 0, notEntered: 0, notApplicable: 0, upcoming: 0,
  };
  const days: DayResult[] = [];
  const marks: MarkEntry[] = [];
  const deductions: DeductionEntry[] = [];
  let running = 0;

  for (let i = 1; i <= n; i++) {
    const date = `${month}-${String(i).padStart(2, "0")}`;
    const input: DayInput = { ...(byDate.get(date) ?? { date }), date };
    if (employee.isManualEmployee) input.isManualEmployee = true;
    const shift = resolveShift(employee.shiftHistory, date);
    const r = computeDay(input, shift, rules, {
      closing,
      asOf,
      joinDate: employee.joinDate,
      exitDate: employee.exitDate ?? null,
    });
    days.push(r);

    switch (r.status) {
      case "PRESENT": counts.present++; break;
      case "HALF_DAY": counts.halfDay++; break;
      case "LEAVE": counts.leave++; break;
      case "HOLIDAY": counts.holiday++; break;
      case "WEEKLY_OFF": counts.weeklyOff++; break;
      case "ABSENT": counts.absent++; break;
      case "INCOMPLETE": counts.incomplete++; break;
      case "NOT_ENTERED": counts.notEntered++; break;
      case "NOT_APPLICABLE": counts.notApplicable++; break;
      case "UPCOMING": counts.upcoming++; break;
    }

    if (r.status === "PRESENT" || r.status === "HALF_DAY") {
      if (r.late) marks.push({ date, type: "LATE", minutes: r.lateMinutes, runningCount: ++running });
      if (r.early) marks.push({ date, type: "EARLY", minutes: r.earlyMinutes, runningCount: ++running });
    }

    if (r.deduction) {
      let kind: DeductionEntry["kind"] = "ABSENT";
      if (r.status === "HALF_DAY") kind = "HALF_DAY";
      else if (r.remark.startsWith("Incomplete")) kind = "INCOMPLETE";
      deductions.push({ date, kind, reason: r.deduction.reason, days: r.deduction.days });
    }
  }

  const penaltyCount = rules.marksPerPenalty > 0 ? Math.floor(running / rules.marksPerPenalty) : 0;
  const penaltyDays = round3(penaltyCount * rules.penaltyDays);
  if (penaltyCount > 0) {
    deductions.push({
      date: null,
      kind: "PENALTY",
      reason: `${running} late/early marks: ${penaltyCount} x ${rules.penaltyDays} day`,
      days: penaltyDays,
    });
  }

  const calendarDays = n - counts.notApplicable;
  const totalDeductions = round3(deductions.reduce((s, d) => s + d.days, 0));
  const payableDays = round3(Math.max(0, calendarDays - totalDeductions));

  return {
    month,
    closing,
    asOf,
    calendarDays,
    counts,
    days,
    marks,
    totalMarks: running,
    penalties: { count: penaltyCount, days: penaltyDays },
    deductions,
    totalDeductions,
    payableDays,
    notEnteredDates: days.filter((d) => d.status === "NOT_ENTERED").map((d) => d.date),
  };
}

/**
 * Manual employees: a month cannot be finalized while any working day is
 * NOT_ENTERED. Returns those dates; finalizable iff the list is empty.
 */
export function isManualEmployeeMonthFinalizable(results: DayResult[]): string[] {
  return results.filter((r) => r.status === "NOT_ENTERED").map((r) => r.date);
}
