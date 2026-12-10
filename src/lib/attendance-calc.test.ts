import { describe, expect, it } from "vitest";
import {
  DEFAULT_ATTENDANCE_RULES as R,
  DEFAULT_SHIFT,
  computeDay,
  computeMonth,
  isManualEmployeeMonthFinalizable,
  resolveShift,
  type AttendanceRules,
  type DayInput,
  type EmployeeShift,
} from "./attendance-calc";

// 2026-06-01 is a Monday; Sundays are 7, 14, 21, 28.
const MON = "2026-06-01";
const SUN = "2026-06-07";
const day = (over: Partial<DayInput> = {}): DayInput => ({ date: MON, ...over });
const calc = (over: Partial<DayInput>, rules: AttendanceRules = R, shift = DEFAULT_SHIFT, closing = false) =>
  computeDay(day(over), shift, rules, { closing });

describe("day order", () => {
  it("holiday beats everything", () => {
    expect(calc({ holiday: true, leave: "FULL", in: "10:00", out: "18:30" }).status).toBe("HOLIDAY");
  });
  it("weekly off", () => {
    expect(computeDay({ date: SUN }, DEFAULT_SHIFT, R).status).toBe("WEEKLY_OFF");
  });
  it("holiday on weekly off is HOLIDAY (counted once)", () => {
    const m = computeMonth("2026-06", { joinDate: "2026-01-01", shiftHistory: [DEFAULT_SHIFT] },
      [{ date: SUN, holiday: true }], R);
    expect(m.counts.holiday).toBe(1);
    expect(m.counts.weeklyOff).toBe(3);
    expect(m.calendarDays).toBe(30);
  });
  it("approved full leave beats presence", () => {
    expect(calc({ leave: "FULL", in: "10:00", out: "18:30" }).status).toBe("LEAVE");
  });
  it("no deduction on holiday/weekly off/leave, no flags", () => {
    const r = calc({ leave: "FULL", in: "12:00", out: "13:00" });
    expect(r.deduction).toBeNull();
    expect(r.late || r.early || r.veryLate).toBe(false);
  });
});

describe("presence rules", () => {
  it("present: worked >= shift length (8h30)", () => {
    const r = calc({ in: "10:00", out: "18:30" });
    expect(r.status).toBe("PRESENT");
    expect(r.workedMinutes).toBe(510);
    expect(r.deduction).toBeNull();
    expect(r.remark).toBe("");
  });
  it("worked 509 min is a half day costing U/2", () => {
    const r = calc({ in: "10:00", out: "18:29" });
    expect(r.status).toBe("HALF_DAY");
    expect(r.deduction?.days).toBe(0.625);
    expect(r.early).toBe(true);
    expect(r.earlyMinutes).toBe(1);
  });
  it("half day boundary 255 min (4h15) vs 254", () => {
    expect(calc({ in: "10:00", out: "14:15" }).status).toBe("HALF_DAY");
    const r = calc({ in: "10:00", out: "14:14" });
    expect(r.status).toBe("ABSENT");
    expect(r.deduction?.days).toBe(1.25);
  });
  it("no punches is absent U", () => {
    const r = calc({});
    expect(r.status).toBe("ABSENT");
    expect(r.deduction?.days).toBe(1.25);
  });
  it("accepts ISO strings and Dates in IST", () => {
    const r = calc({ in: "2026-06-01T04:30:00Z", out: new Date("2026-06-01T18:30:00+05:30") });
    expect(r.status).toBe("PRESENT"); // 10:00 -> 18:30 IST
    expect(r.workedMinutes).toBe(510);
    const late = calc({ in: "2026-06-01T10:12:40+05:30", out: "2026-06-01T19:00:00+05:30" });
    expect(late.lateMinutes).toBe(12);
    expect(late.remark).toBe("Late 12 min");
  });
  it("seconds truncated: 10:05:59 is not late (grace 5)", () => {
    const r = calc({ in: "2026-06-01T10:05:59+05:30", out: "2026-06-01T19:00:00+05:30" });
    expect(r.late).toBe(false);
  });
});

describe("late / early / very late flags", () => {
  it("grace: 10:05 not late, 10:06 late", () => {
    expect(calc({ in: "10:05", out: "19:00" }).late).toBe(false);
    const r = calc({ in: "10:06", out: "19:00" });
    expect(r.late).toBe(true);
    expect(r.lateMinutes).toBe(6);
    expect(r.marks).toBe(1);
  });
  it("early out grace 0: 18:29 early", () => {
    const r = calc({ in: "09:30", out: "18:00" });
    expect(r.status).toBe("PRESENT");
    expect(r.early).toBe(true);
    expect(r.remark).toBe("Early 30 min");
  });
  it("early grace setting respected", () => {
    const r = calc({ in: "09:00", out: "18:20" }, { ...R, earlyGraceMin: 10 });
    expect(r.early).toBe(false);
    expect(calc({ in: "09:00", out: "18:19" }, { ...R, earlyGraceMin: 10 }).early).toBe(true);
  });
  it("late + early same day = 2 marks", () => {
    const r = calc({ in: "10:20", out: "18:50" }); // late 20, worked 510 -> no early. adjust:
    expect(r.marks).toBe(1);
    const both = calc({ in: "10:10", out: "18:40" });
    expect(both.marks).toBe(1);
    const two = calc({ in: "09:00", out: "18:00" });
    expect(two.marks).toBe(1);
    // late and early with full worked time is impossible on a regular shift; use half day
    const half = calc({ in: "10:10", out: "15:00" });
    expect(half.status).toBe("HALF_DAY");
    expect(half.late).toBe(true);
    expect(half.early).toBe(true);
    expect(half.marks).toBe(2);
    expect(half.remark).toBe("Late 10 min, Early 210 min, Half day");
  });
  it("very late (>60) is half day, not a late mark", () => {
    const r = calc({ in: "11:15", out: "20:00" });
    expect(r.status).toBe("HALF_DAY");
    expect(r.veryLate).toBe(true);
    expect(r.veryLateMinutes).toBe(75);
    expect(r.late).toBe(false);
    expect(r.marks).toBe(0);
    expect(r.deduction?.days).toBe(0.625);
    expect(r.remark).toBe("Very late 75 min, half day");
  });
  it("exactly 60 min late is late, 61 is very late", () => {
    expect(calc({ in: "11:00", out: "20:00" }).late).toBe(true);
    expect(calc({ in: "11:00", out: "20:00" }).status).toBe("PRESENT");
    expect(calc({ in: "11:01", out: "20:00" }).veryLate).toBe(true);
  });
  it("very late never exceeds half day even with full hours worked", () => {
    expect(calc({ in: "11:30", out: "21:00" }).status).toBe("HALF_DAY");
  });
  it("very late with worked below half-day minimum is absent", () => {
    const r = calc({ in: "15:00", out: "18:30" }); // 3h30
    expect(r.status).toBe("ABSENT");
    expect(r.deduction?.days).toBe(1.25);
    expect(r.marks).toBe(0);
  });
  it("very-late limit is editable", () => {
    const r = calc({ in: "10:40", out: "19:30" }, { ...R, veryLateLimitMin: 30 });
    expect(r.veryLate).toBe(true);
    expect(r.status).toBe("HALF_DAY");
  });
  it("marks only count on Present or Half Day (not Absent)", () => {
    const r = calc({ in: "10:10", out: "11:00" });
    expect(r.status).toBe("ABSENT");
    expect(r.late).toBe(true);
    expect(r.marks).toBe(0);
  });
  it("corrected punch removes the flag", () => {
    expect(calc({ in: "10:20", out: "19:00" }).late).toBe(true);
    expect(calc({ in: "10:00", out: "19:00" }).late).toBe(false);
  });
});

describe("approved half-day leave", () => {
  it("first-half leave + second-half presence = full paid day", () => {
    const r = calc({ leave: "FIRST_HALF", in: "14:15", out: "18:30" });
    expect(r.status).toBe("PRESENT");
    expect(r.deduction).toBeNull();
  });
  it("very late covered by first-half leave: no cost, no marks", () => {
    const r = calc({ leave: "FIRST_HALF", in: "13:00", out: "18:30" });
    expect(r.status).toBe("PRESENT");
    expect(r.veryLate).toBe(true);
    expect(r.late).toBe(false);
    expect(r.deduction).toBeNull();
    expect(r.marks).toBe(0);
    expect(r.remark).toBe("Very late 180 min, covered by first-half leave");
  });
  it("second-half leave + first-half presence = full paid day, no early flag", () => {
    const r = calc({ leave: "SECOND_HALF", in: "10:00", out: "14:15" });
    expect(r.status).toBe("PRESENT");
    expect(r.early).toBe(false);
    expect(r.deduction).toBeNull();
  });
  it("second-half leave: late still flagged and counted", () => {
    const r = calc({ leave: "SECOND_HALF", in: "10:30", out: "14:45" });
    expect(r.status).toBe("PRESENT");
    expect(r.late).toBe(true);
    expect(r.marks).toBe(1);
  });
  it("second-half leave + very late is not covered: half day U/2", () => {
    const r = calc({ leave: "SECOND_HALF", in: "12:00", out: "16:30" });
    expect(r.status).toBe("HALF_DAY");
    expect(r.deduction?.days).toBe(0.625);
  });
  it("half leave but worked below half: uncovered half costs U/2", () => {
    const r = calc({ leave: "FIRST_HALF", in: "16:00", out: "17:00" });
    expect(r.status).toBe("ABSENT");
    expect(r.deduction?.days).toBe(0.625);
  });
  it("half leave and no punches: U/2", () => {
    expect(calc({ leave: "SECOND_HALF" }).deduction?.days).toBe(0.625);
  });
});

describe("incomplete days", () => {
  it("IN without OUT is INCOMPLETE with no cost while open", () => {
    const r = calc({ in: "10:00" });
    expect(r.status).toBe("INCOMPLETE");
    expect(r.remark).toBe("Incomplete, correction needed");
    expect(r.deduction).toBeNull();
  });
  it("becomes ABSENT costing U at close", () => {
    const r = calc({ in: "10:00" }, R, DEFAULT_SHIFT, true);
    expect(r.status).toBe("ABSENT");
    expect(r.deduction?.days).toBe(1.25);
  });
  it("OUT without IN is also incomplete", () => {
    expect(calc({ out: "18:30" }).status).toBe("INCOMPLETE");
  });
  it("month: closing flag converts and itemises", () => {
    const emp = { joinDate: "2026-01-01", shiftHistory: [DEFAULT_SHIFT] };
    const inputs = [{ date: MON, in: "10:00" }];
    const open = computeMonth("2026-06", emp, inputs, R);
    const closed = computeMonth("2026-06", emp, inputs, R, { closing: true });
    expect(open.counts.incomplete).toBe(1);
    expect(open.days[0].deduction).toBeNull();
    expect(closed.counts.incomplete).toBe(0);
    expect(closed.days[0].status).toBe("ABSENT");
    expect(closed.deductions[0]).toMatchObject({ date: MON, kind: "INCOMPLETE", days: 1.25 });
  });
});

describe("editable U", () => {
  const U15 = { ...R, unapprovedAbsenceCost: 1.5 };
  const U2 = { ...R, unapprovedAbsenceCost: 2 };
  it("absent costs U", () => {
    expect(calc({}, U15).deduction?.days).toBe(1.5);
    expect(calc({}, U2).deduction?.days).toBe(2);
  });
  it("half day costs U/2", () => {
    expect(calc({ in: "10:00", out: "15:00" }, U15).deduction?.days).toBe(0.75);
    expect(calc({ in: "10:00", out: "15:00" }, U2).deduction?.days).toBe(1);
    expect(calc({ in: "11:30", out: "20:00" }, U2).deduction?.days).toBe(1);
  });
  it("incomplete at close costs U", () => {
    expect(calc({ in: "10:00" }, U2, DEFAULT_SHIFT, true).deduction?.days).toBe(2);
  });
});

describe("shift history", () => {
  const history: EmployeeShift[] = [
    { start: "10:00", end: "18:30", weeklyOffDays: [0] },
    { start: "09:00", end: "17:00", weeklyOffDays: [0, 6], effectiveFrom: "2026-06-16" },
  ];
  it("resolveShift picks the one in effect", () => {
    expect(resolveShift(history, "2026-06-15").start).toBe("10:00");
    expect(resolveShift(history, "2026-06-16").start).toBe("09:00");
    expect(resolveShift([history[1], history[0]], "2026-06-20").start).toBe("09:00");
    expect(resolveShift([], "2026-06-20")).toEqual(DEFAULT_SHIFT);
  });
  it("month uses each date's shift (thresholds and weekly off)", () => {
    const emp = { joinDate: "2026-01-01", shiftHistory: history };
    const m = computeMonth("2026-06", emp, [
      { date: "2026-06-15", in: "09:00", out: "17:00" }, // old shift: early and 8h < 8.5h -> half day
      { date: "2026-06-17", in: "09:00", out: "17:00" }, // new shift 8h -> present
      { date: "2026-06-20" }, // Saturday: weekly off under new shift
      { date: "2026-06-13" }, // Saturday under old shift: absent
    ], R);
    expect(m.days[14].status).toBe("HALF_DAY");
    expect(m.days[16].status).toBe("PRESENT");
    expect(m.days[19].status).toBe("WEEKLY_OFF");
    expect(m.days[12].status).toBe("ABSENT");
  });
});

describe("joining and exit mid-month", () => {
  it("NOT_APPLICABLE outside employment and calendar days shrink", () => {
    const emp = { joinDate: "2026-06-10", exitDate: "2026-06-24", shiftHistory: [DEFAULT_SHIFT] };
    const m = computeMonth("2026-06", emp, [], R);
    expect(m.counts.notApplicable).toBe(9 + 6);
    expect(m.calendarDays).toBe(15);
    expect(m.days[8].status).toBe("NOT_APPLICABLE");
    expect(m.days[9].status).not.toBe("NOT_APPLICABLE");
    expect(m.days[23].status).not.toBe("NOT_APPLICABLE");
    expect(m.days[24].status).toBe("NOT_APPLICABLE");
    // Jun 10-24: Sundays 14, 21 -> 2 weekly offs, 13 absent days
    expect(m.counts.weeklyOff).toBe(2);
    expect(m.counts.absent).toBe(13);
    expect(m.payableDays).toBe(0);
  });
});

describe("month: marks and penalties", () => {
  const emp = { joinDate: "2026-01-01", shiftHistory: [DEFAULT_SHIFT] };
  const lateDay = (d: number) => ({ date: `2026-06-${String(d).padStart(2, "0")}`, in: "10:10", out: "18:40" });

  it("7 marks, N=3 -> 2 penalties = 1.0 day; remainder not rolled", () => {
    const inputs = [2, 3, 4, 5, 6, 8, 9].map(lateDay);
    const m = computeMonth("2026-06", emp, inputs, R);
    expect(m.totalMarks).toBe(7);
    expect(m.marks.map((x) => x.runningCount)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(m.penalties).toEqual({ count: 2, days: 1 });
  });
  it("very-late days not counted as marks", () => {
    const m = computeMonth("2026-06", emp, [{ date: MON, in: "11:30", out: "20:00" }], R);
    expect(m.totalMarks).toBe(0);
  });
  it("marks per penalty and penalty size editable", () => {
    const inputs = [2, 3, 4, 5].map(lateDay);
    const m = computeMonth("2026-06", emp, inputs, { ...R, marksPerPenalty: 2, penaltyDays: 0.25 });
    expect(m.penalties).toEqual({ count: 2, days: 0.5 });
  });
  it("two marks on one day listed separately", () => {
    const m = computeMonth("2026-06", emp, [{ date: MON, in: "10:10", out: "15:00" }], R);
    expect(m.marks).toHaveLength(2);
    expect(m.marks.map((x) => x.type)).toEqual(["LATE", "EARLY"]);
  });
  it("payable days never below 0", () => {
    const m = computeMonth("2026-06", { ...emp, joinDate: "2026-06-29" }, [], R);
    // Jun 29, 30 absent: 2 x 1.25 = 2.5 > 2 calendar days
    expect(m.calendarDays).toBe(2);
    expect(m.payableDays).toBe(0);
  });
  it("deductions are itemised with date, reason, days", () => {
    const m = computeMonth("2026-06", { ...emp, joinDate: "2026-06-29" }, [
      { date: "2026-06-29", in: "10:00", out: "15:00" },
    ], R);
    expect(m.deductions[0]).toMatchObject({ date: "2026-06-29", kind: "HALF_DAY", days: 0.625 });
    expect(m.deductions[1]).toMatchObject({ date: "2026-06-30", kind: "ABSENT", days: 1.25 });
    expect(m.payableDays).toBe(0.125);
  });
  it("rounds to 3 decimals", () => {
    const rules = { ...R, unapprovedAbsenceCost: 1.3333 };
    const m = computeMonth("2026-06", { ...emp, joinDate: "2026-06-30" }, [], rules);
    expect(m.deductions[0].days).toBe(1.333);
    expect(m.payableDays).toBe(0);
    const m2 = computeMonth("2026-06", { ...emp, joinDate: "2026-06-29" }, [
      { date: "2026-06-30", holiday: true },
    ], { ...R, unapprovedAbsenceCost: 1.0005 });
    expect(m2.totalDeductions).toBe(1.001);
    expect(m2.payableDays).toBe(0.999);
  });
});

describe("PRD 11.7 worked example", () => {
  it("reproduces 26.375", () => {
    const emp = { joinDate: "2026-01-01", shiftHistory: [DEFAULT_SHIFT] };
    const d = (n: number) => `2026-06-${String(n).padStart(2, "0")}`;
    const inputs: DayInput[] = [];
    inputs.push({ date: d(3), holiday: true });
    inputs.push({ date: d(4), leave: "FULL" }, { date: d(5), leave: "FULL" });
    inputs.push({ date: d(8), in: "10:00", out: "14:30" }); // half day
    inputs.push({ date: d(9) }, { date: d(10) }); // absent x2
    const worked = [1, 2, 6, 11, 12, 13, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 29, 30];
    expect(worked).toHaveLength(20);
    worked.forEach((n, i) => {
      if (i < 3) inputs.push({ date: d(n), in: "10:10", out: "18:40" }); // 3 late marks (+1 early on the half day = 4)
      else inputs.push({ date: d(n), in: "10:00", out: "18:30" });
    });
    const m = computeMonth("2026-06", emp, inputs, R);
    expect(m.counts).toMatchObject({
      weeklyOff: 4, holiday: 1, leave: 2, present: 20, halfDay: 1, absent: 2,
    });
    expect(m.totalMarks).toBe(4);
    expect(m.totalDeductions).toBe(3.625);
    expect(m.payableDays).toBe(26.375);
  });
});

describe("manual employees", () => {
  const emp = { joinDate: "2026-01-01", shiftHistory: [DEFAULT_SHIFT], isManualEmployee: true };
  it("working day with no entry is NOT_ENTERED and blocks finalize", () => {
    const m = computeMonth("2026-06", emp, [{ date: MON, manualEntry: "PRESENT", in: "10:00", out: "18:30" }], R);
    expect(m.days[0].status).toBe("PRESENT");
    expect(m.days[1].status).toBe("NOT_ENTERED");
    const blocked = isManualEmployeeMonthFinalizable(m.days);
    expect(blocked).toHaveLength(30 - 4 - 1);
    expect(blocked[0]).toBe("2026-06-02");
    expect(m.totalDeductions).toBe(0);
  });
  it("weekly off and holiday need no entry", () => {
    const m = computeMonth("2026-06", emp, [{ date: MON, holiday: true }], R);
    expect(m.days[0].status).toBe("HOLIDAY");
    expect(m.days[6].status).toBe("WEEKLY_OFF");
  });
  it("finalizable when everything entered", () => {
    const inputs: DayInput[] = [];
    for (let i = 1; i <= 30; i++) inputs.push({ date: `2026-06-${String(i).padStart(2, "0")}`, manualEntry: "ABSENT" });
    const m = computeMonth("2026-06", emp, inputs, R);
    expect(isManualEmployeeMonthFinalizable(m.days)).toEqual([]);
    expect(m.counts.absent).toBe(26);
  });
  it("manual ABSENT costs U; LEAVE is paid; times drive flags", () => {
    expect(computeDay(day({ isManualEmployee: true, manualEntry: "ABSENT" }), DEFAULT_SHIFT, R).deduction?.days).toBe(1.25);
    expect(computeDay(day({ isManualEmployee: true, manualEntry: "LEAVE" }), DEFAULT_SHIFT, R).status).toBe("LEAVE");
    const r = computeDay(day({ isManualEmployee: true, manualEntry: "PRESENT", in: "10:20", out: "19:00" }), DEFAULT_SHIFT, R);
    expect(r.late).toBe(true);
    expect(r.lateMinutes).toBe(20);
  });
  it("manual half leave with times follows half-leave rules", () => {
    const r = computeDay(day({ isManualEmployee: true, manualEntry: "LEAVE", leave: "FIRST_HALF", in: "14:15", out: "18:30" }), DEFAULT_SHIFT, R);
    expect(r.status).toBe("PRESENT");
  });
});

describe("overlaps", () => {
  it("full leave on a weekly off stays weekly off; leave on holiday stays holiday", () => {
    expect(computeDay({ date: SUN, leave: "FULL" }, DEFAULT_SHIFT, R).status).toBe("WEEKLY_OFF");
    expect(calc({ holiday: true, leave: "FIRST_HALF" }).status).toBe("HOLIDAY");
  });
  it("presence on weekly off earns no extra and no flags", () => {
    const r = computeDay({ date: SUN, in: "12:00", out: "13:00" }, DEFAULT_SHIFT, R);
    expect(r.status).toBe("WEEKLY_OFF");
    expect(r.late).toBe(false);
  });
});

describe("asOf (open month, PRD 11.8)", () => {
  // 2026-06: Sundays are 7, 14, 21, 28. Weekly off only; asOf is Wednesday the 10th.
  const emp = { joinDate: "2026-01-01", shiftHistory: [DEFAULT_SHIFT] };
  const d = (n: number) => `2026-06-${String(n).padStart(2, "0")}`;
  const ASOF = d(10);
  const full = (n: number): DayInput => ({ date: d(n), in: "10:00", out: "18:30" });

  it("days after asOf are UPCOMING with no deduction, and future leave/holiday/weekly off keep their status", () => {
    const m = computeMonth("2026-06", emp, [{ date: d(15), leave: "FULL" }, { date: d(16), holiday: true }], R, { asOf: ASOF });
    expect(m.days[10].status).toBe("UPCOMING"); // 11th
    expect(m.days[10].deduction).toBeNull();
    expect(m.days[13].status).toBe("WEEKLY_OFF"); // 14th, Sunday
    expect(m.days[14].status).toBe("LEAVE");
    expect(m.days[15].status).toBe("HOLIDAY");
    expect(m.deductions.every((x) => x.date !== null && x.date <= ASOF)).toBe(true);
  });

  it("past days with no punch are still absent and deducted", () => {
    const m = computeMonth("2026-06", emp, [full(1), full(2)], R, { asOf: ASOF });
    // 3, 4, 5, 6, 8, 9 are past working days with no data (7 is Sunday).
    expect(m.counts.absent).toBe(6);
    expect(m.totalDeductions).toBe(7.5);
    expect(m.deductions.map((x) => x.date)).toEqual([d(3), d(4), d(5), d(6), d(8), d(9)]);
  });

  it("today with no punch is pending (UPCOMING), not absent", () => {
    const r = computeDay({ date: ASOF }, DEFAULT_SHIFT, R, { asOf: ASOF });
    expect(r.status).toBe("UPCOMING");
    expect(r.deduction).toBeNull();
    expect(r.remark).toMatch(/no punch yet/i);
    // The same day once it is past is an absence.
    expect(computeDay({ date: ASOF }, DEFAULT_SHIFT, R, { asOf: d(11) }).status).toBe("ABSENT");
  });

  it("today with IN only stays INCOMPLETE without deduction; today with a full punch pair is judged", () => {
    const inOnly = computeDay({ date: ASOF, in: "10:00" }, DEFAULT_SHIFT, R, { asOf: ASOF });
    expect(inOnly.status).toBe("INCOMPLETE");
    expect(inOnly.deduction).toBeNull();
    const pair = computeDay({ date: ASOF, in: "10:00", out: "18:30" }, DEFAULT_SHIFT, R, { asOf: ASOF });
    expect(pair.status).toBe("PRESENT");
  });

  it("today before the first punch costs nothing in the month and counts as upcoming", () => {
    const m = computeMonth("2026-06", emp, [], R, { asOf: ASOF });
    expect(m.days[9].status).toBe("UPCOMING");
    // Jun 1-9 minus Sunday 7 = 8 absences.
    expect(m.counts.absent).toBe(8);
    expect(m.totalDeductions).toBe(10);
    // 10th plus 11th..30th minus Sundays 14, 21, 28 = 18 upcoming.
    expect(m.counts.upcoming).toBe(18);
    expect(m.counts.weeklyOff).toBe(4);
  });

  it("late/early marks only come from past days and today's punches", () => {
    const inputs: DayInput[] = [
      { date: d(1), in: "10:20", out: "18:30" },
      { date: d(2), in: "10:00", out: "18:00" },
      { date: d(3), in: "10:15", out: "18:30" },
      { date: ASOF, in: "10:30", out: "18:30" },
    ];
    const m = computeMonth("2026-06", emp, inputs, R, { asOf: ASOF });
    expect(m.marks.length).toBeGreaterThan(0);
    expect(m.marks.every((x) => x.date <= ASOF)).toBe(true);
    expect(m.days.filter((x) => x.date > ASOF).every((x) => x.marks === 0)).toBe(true);
  });

  it("projected payable days = calendar days minus deductions so far (future assumed paid)", () => {
    const inputs: DayInput[] = [1, 2, 3, 4, 5, 6, 8, 9].map(full);
    const m = computeMonth("2026-06", emp, inputs, R, { asOf: ASOF });
    expect(m.totalDeductions).toBe(0);
    expect(m.payableDays).toBe(30);
    // One absence so far: 30 - 1.25.
    const m2 = computeMonth("2026-06", emp, [1, 2, 3, 4, 5, 6, 8].map(full), R, { asOf: ASOF });
    expect(m2.counts.absent).toBe(1);
    expect(m2.payableDays).toBe(28.75);
    expect(m2.asOf).toBe(ASOF);
  });

  it("closing ignores asOf: every day is judged, nothing is UPCOMING", () => {
    const m = computeMonth("2026-06", emp, [], R, { closing: true, asOf: ASOF });
    expect(m.counts.upcoming).toBe(0);
    expect(m.counts.absent).toBe(26);
    expect(m.asOf).toBeNull();
    expect(computeDay({ date: d(20) }, DEFAULT_SHIFT, R, { closing: true, asOf: ASOF }).status).toBe("ABSENT");
    expect(computeDay({ date: ASOF, in: "10:00" }, DEFAULT_SHIFT, R, { closing: true, asOf: ASOF }).status).toBe("ABSENT");
  });

  it("without asOf behaviour is unchanged (no UPCOMING)", () => {
    const m = computeMonth("2026-06", emp, [], R);
    expect(m.counts.upcoming).toBe(0);
    expect(m.counts.absent).toBe(26);
  });

  it("manual employees: future days are UPCOMING, today and past with no entry stay NOT_ENTERED", () => {
    const manual = { ...emp, isManualEmployee: true };
    const m = computeMonth("2026-06", manual, [], R, { asOf: ASOF });
    expect(m.days[8].status).toBe("NOT_ENTERED"); // 9th
    expect(m.days[9].status).toBe("NOT_ENTERED"); // today
    expect(m.days[10].status).toBe("UPCOMING");
    expect(m.totalDeductions).toBe(0);
  });

  it("PRD 11.7 example still gives 26.375 with closing semantics", () => {
    const dd = (n: number) => `2026-06-${String(n).padStart(2, "0")}`;
    const inputs: DayInput[] = [
      { date: dd(3), holiday: true }, { date: dd(4), leave: "FULL" }, { date: dd(5), leave: "FULL" },
      { date: dd(8), in: "10:00", out: "14:30" },
    ];
    [1, 2, 6, 11, 12, 13, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 29, 30].forEach((n, i) => {
      inputs.push(i < 3 ? { date: dd(n), in: "10:10", out: "18:40" } : { date: dd(n), in: "10:00", out: "18:30" });
    });
    const m = computeMonth("2026-06", emp, inputs, R, { closing: true, asOf: "2026-06-05" });
    expect(m.payableDays).toBe(26.375);
  });
});
