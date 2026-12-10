import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => {
  const fn = () => vi.fn();
  return {
    db: {
      attendanceSettings: { findFirst: fn() },
      attendanceMonth: { findUnique: fn() },
      attendanceEmployee: { findMany: fn(), findUnique: fn(), findFirst: fn() },
      attendanceHoliday: { findMany: fn() },
      attendancePunch: { findMany: fn() },
      attendanceLeaveDay: { findMany: fn() },
      attendanceDayEntry: { findMany: fn() },
      attendanceMonthSnapshot: { findMany: fn(), findFirst: fn() },
      attendanceLeave: { findMany: fn() },
      attendanceCorrection: { findMany: fn() },
      attendanceAttempt: { findMany: fn() },
    },
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  AttendanceReportError,
  getCorrectionsRegister,
  getDailyGrid,
  getEmployeeMonthDetail,
  getLateEarlyReport,
  getLeaveRegister,
  getMonthlySummary,
  getMySummary,
  getRejectedPunchLog,
  parseReportQuery,
} from "@/lib/attendance-report-service";
import { snapshotRowFromResult, computeEmployeeMonth } from "@/lib/attendance-month-loader";
import { ROLES } from "@/lib/rbac";

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

function emp(id: string, userId: string | null, reportsToId: string | null, name = id, mode = "SELF") {
  return {
    id, userId, mode, name, employeeCode: null, designation: null, reportsToId,
    joinDate: d("2026-01-01"), exitDate: null, isActive: true, selfPunchFrom: null,
    shiftStart: "10:00", shiftEnd: "18:30", weeklyOffDays: [0], shifts: [],
  };
}
const punch = (employeeId: string, date: string, type: "IN" | "OUT", hhmm: string, source = "AUTO") => ({
  employeeId, date: d(date), type, at: ist(date, hhmm), source, createdAt: ist(date, hhmm),
});

const EMPLOYEES = [emp("e1", "u1", "mgr", "Asha"), emp("e2", "u2", "other", "Bala"), emp("e3", null, null, "Ravi", "MANUAL")];
const PUNCHES = [
  punch("e1", "2026-03-02", "IN", "10:00"), punch("e1", "2026-03-02", "OUT", "18:30"),
  punch("e1", "2026-03-03", "IN", "10:12"), punch("e1", "2026-03-03", "OUT", "18:45"),
  punch("e1", "2026-03-04", "IN", "10:00", "MANUAL"), punch("e1", "2026-03-04", "OUT", "18:30", "MANUAL"),
];

// Emulates the where-clauses we rely on: scope filter via scopeUserId.
function applyEmployeeWhere(args: { where: { AND?: Array<Record<string, unknown>>; id?: string } }) {
  if (args.where.id) return EMPLOYEES.filter((e) => e.id === args.where.id);
  const and = args.where.AND ?? [];
  let rows = EMPLOYEES;
  for (const c of and) {
    const or = c.OR as Array<Record<string, string>> | undefined;
    if (or && or.some((o) => "userId" in o)) {
      const uid = or[0].userId;
      rows = rows.filter((e) => e.userId === uid || e.reportsToId === or[1].reportsToId);
      void uid;
    }
    if (typeof c.id === "string") rows = rows.filter((e) => e.id === c.id);
  }
  return rows;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.attendanceSettings.findFirst.mockResolvedValue(null);
  db.attendanceMonth.findUnique.mockResolvedValue(null);
  db.attendanceEmployee.findMany.mockImplementation(async (a) => applyEmployeeWhere(a));
  db.attendanceEmployee.findUnique.mockImplementation(async ({ where }) => EMPLOYEES.find((e) => e.id === where.id) ?? null);
  db.attendanceEmployee.findFirst.mockImplementation(async ({ where }) => EMPLOYEES.find((e) => e.userId === where.userId) ?? null);
  db.attendanceHoliday.findMany.mockResolvedValue([]);
  db.attendancePunch.findMany.mockResolvedValue(PUNCHES);
  db.attendanceLeaveDay.findMany.mockResolvedValue([]);
  db.attendanceDayEntry.findMany.mockResolvedValue([]);
  db.attendanceMonthSnapshot.findMany.mockResolvedValue([]);
  db.attendanceMonthSnapshot.findFirst.mockResolvedValue(null);
  db.attendanceLeave.findMany.mockResolvedValue([]);
  db.attendanceCorrection.findMany.mockResolvedValue([]);
  db.attendanceAttempt.findMany.mockResolvedValue([]);
});

const admin = { userId: "hr1", roles: [ROLES.HR] };
const manager = { userId: "mgr", roles: ["Sales Executive"] };
const employee = { userId: "u1", roles: ["Sales Executive"] };

describe("monthly summary", () => {
  it("returns a row per employee with provisional labelling for an open month", async () => {
    const rep = await getMonthlySummary(admin, "2026-03");
    expect(rep.provisional).toBe(true);
    expect(rep.monthState).toBe("OPEN");
    expect(rep.rows.map((r) => r.name)).toEqual(["Asha", "Bala", "Ravi"]);
    const asha = rep.rows[0];
    expect(asha.present).toBe(3);
    expect(asha.lateMarks).toBe(1);
    expect(asha.mode).toBe("SELF");
    expect(rep.rows[2].mode).toBe("MANUAL");
    expect(rep.rows[0].provisional).toBe(true);
  });

  it("scopes non-admins to own row plus direct reports", async () => {
    await getMonthlySummary(manager, "2026-03");
    const where = JSON.stringify(db.attendanceEmployee.findMany.mock.calls[0][0].where);
    expect(where).toContain('"userId":"mgr"');
    expect(where).toContain('"reportsToId":"mgr"');
    await getMonthlySummary(admin, "2026-03");
    const adminWhere = JSON.stringify(db.attendanceEmployee.findMany.mock.calls[1][0].where);
    expect(adminWhere).not.toContain('"userId":"hr1"');
  });

  it("rejects a bad month", async () => {
    await expect(getMonthlySummary(admin, "2026-13")).rejects.toBeInstanceOf(AttendanceReportError);
  });

  it("reads the stored snapshot for a finalized month", async () => {
    const live = await computeEmployeeMonth("e1", "2026-03");
    const snap = { ...snapshotRowFromResult(live), month: "2026-03", employeeId: "e1", version: 1, payableDays: 12.5 };
    db.attendanceMonth.findUnique.mockResolvedValue({ state: "FINALIZED", version: 1, finalizedAt: new Date() });
    db.attendanceMonthSnapshot.findMany.mockResolvedValue([snap]);
    db.attendancePunch.findMany.mockClear();
    const rep = await getMonthlySummary(admin, "2026-03");
    expect(rep.provisional).toBe(false);
    expect(rep.source).toBe("SNAPSHOT");
    expect(rep.rows).toHaveLength(1);
    expect(rep.rows[0].payableDays).toBe(12.5);
    expect(db.attendancePunch.findMany).not.toHaveBeenCalled();
  });
});

describe("daily grid", () => {
  it("emits status codes with the M tag", async () => {
    const rep = await getDailyGrid(admin, "2026-03");
    expect(rep.dates).toHaveLength(31);
    const asha = rep.rows.find((r) => r.name === "Asha")!;
    expect(asha.cells[0]).toEqual({ code: "WO", manual: false }); // Mar 1 Sunday
    expect(asha.cells[1]).toEqual({ code: "P", manual: false });
    expect(asha.cells[3]).toEqual({ code: "P", manual: true });
    const ravi = rep.rows.find((r) => r.name === "Ravi")!;
    expect(ravi.cells[1].code).toBe("NE");
  });
});

describe("employee detail", () => {
  it("returns every date with in/out/source for an admin", async () => {
    const rep = await getEmployeeMonthDetail(admin, "e1", "2026-03");
    expect(rep.days).toHaveLength(31);
    const d3 = rep.days.find((x) => x.date === "2026-03-03")!;
    expect(d3.in).toBe("10:12");
    expect(d3.out).toBe("18:45");
    expect(d3.workedText).toBe("8h 33m");
    expect(d3.late).toBe(true);
    expect(d3.source).toBe("AUTO");
    expect(rep.days.find((x) => x.date === "2026-03-04")!.source).toBe("MANUAL");
  });

  it("allows self and manager, forbids others", async () => {
    await expect(getEmployeeMonthDetail(employee, "e1", "2026-03")).resolves.toBeTruthy();
    await expect(getEmployeeMonthDetail(manager, "e1", "2026-03")).resolves.toBeTruthy();
    await expect(getEmployeeMonthDetail(employee, "e2", "2026-03")).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(getEmployeeMonthDetail(admin, "nope", "2026-03")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("late / early report", () => {
  it("lists marks with expected and actual times and totals", async () => {
    const rep = await getLateEarlyReport(admin, "2026-03");
    expect(rep.rows).toHaveLength(1);
    expect(rep.rows[0]).toMatchObject({ name: "Asha", date: "2026-03-03", type: "LATE", expectedTime: "10:00", actualTime: "10:12", minutes: 12, runningCount: 1 });
    expect(rep.totals).toEqual([expect.objectContaining({ employeeId: "e1", lateMarks: 1, earlyMarks: 0, totalMarks: 1 })]);
    expect(rep.provisional).toBe(true);
  });
});

describe("registers", () => {
  it("leave register scopes non-admins and maps rows", async () => {
    db.attendanceLeave.findMany.mockResolvedValue([
      {
        id: "l1", employeeId: "e1", employee: { name: "Asha" }, approver: { name: "Boss" },
        fromDate: d("2026-03-10"), toDate: d("2026-03-11"), dayPart: "FULL_DAY", category: "MEDICAL",
        reason: "Fever", status: "APPROVED", decidedAt: new Date("2026-03-09T10:00:00Z"), decisionComment: null,
        createdAt: new Date("2026-03-08T10:00:00Z"),
      },
    ]);
    const rep = await getLeaveRegister(manager, { month: "2026-03" }, { status: "APPROVED" });
    expect(rep.rows[0]).toMatchObject({ employeeName: "Asha", approverName: "Boss", fromDate: "2026-03-10", status: "APPROVED" });
    const args = db.attendanceLeave.findMany.mock.calls[0][0];
    expect(args.where.status).toBe("APPROVED");
    expect(args.where.employeeId.in).toBeDefined(); // manager scope resolved to ids
  });

  it("corrections register shows original and approved times", async () => {
    db.attendanceCorrection.findMany.mockResolvedValue([
      {
        id: "c1", employeeId: "e1", employee: { name: "Asha" }, approver: { name: "Boss" }, date: d("2026-03-03"),
        type: "WRONG_IN_TIME", reason: "x", status: "APPROVED", proposedIn: ist("2026-03-03", "10:00"), proposedOut: null,
        decidedAt: new Date(), decisionComment: "ok", createdAt: new Date(),
        punches: [{ type: "IN", at: ist("2026-03-03", "10:00"), source: "MANUAL" }],
      },
    ]);
    db.attendancePunch.findMany.mockResolvedValue([punch("e1", "2026-03-03", "IN", "10:12")]);
    const rep = await getCorrectionsRegister(admin, { month: "2026-03" });
    expect(rep.rows[0]).toMatchObject({ originalIn: "10:12", proposedIn: "10:00", approvedIn: "10:00", approvedOut: null });
  });

  it("rejected punch log is Super Admin only", async () => {
    await expect(getRejectedPunchLog(admin, "2026-03")).rejects.toMatchObject({ status: 403 });
    await expect(getRejectedPunchLog({ userId: "s", roles: [ROLES.SUPER_ADMIN] }, "2026-03")).resolves.toEqual({ month: "2026-03", rows: [] });
  });
});

describe("my summary", () => {
  it("returns only the caller's own record with running mark counts and itemised deductions", async () => {
    db.attendancePunch.findMany.mockResolvedValue([
      punch("e1", "2026-03-02", "IN", "10:12"), punch("e1", "2026-03-02", "OUT", "18:45"),
      punch("e1", "2026-03-03", "IN", "10:15"), punch("e1", "2026-03-03", "OUT", "18:45"),
      punch("e1", "2026-03-04", "IN", "10:00"), punch("e1", "2026-03-04", "OUT", "14:30"), // half day
      punch("e1", "2026-03-05", "IN", "11:20"), punch("e1", "2026-03-05", "OUT", "18:45"), // very late half day
    ]);
    const rep = await getMySummary(employee, "2026-03");
    expect(rep.employee.id).toBe("e1");
    expect(db.attendanceEmployee.findFirst).toHaveBeenCalledWith({ where: { userId: "u1" } });
    expect(rep.provisional).toBe(true);
    expect(rep.marks.map((m) => m.label)).toEqual(["1 of 3 marks", "2 of 3 marks", "3 of 3 marks"]);
    expect(rep.marks[2].triggersPenalty).toBe(true); // 2 late marks + early on the half day
    const reasons = rep.deductions.map((x) => x.kind).sort();
    expect(reasons).toContain("HALF_DAY");
    expect(reasons).toContain("PENALTY");
    expect(rep.deductions.every((x) => x.reason.length > 0)).toBe(true);
    expect(rep.totalDeducted).toBeCloseTo(rep.deductions.reduce((s, x) => s + x.days, 0), 3);
    expect(rep.payable.projectedPayableDays).toBe(rep.payable.calendarDays - rep.totalDeducted);
    expect(rep.days).toHaveLength(31);
  });

  it("404s when the caller is not an attendance employee", async () => {
    await expect(getMySummary({ userId: "ghost", roles: [] }, "2026-03")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("parseReportQuery", () => {
  it("validates month and defaults to the current month", () => {
    expect(parseReportQuery(new URLSearchParams("month=2026-03")).month).toBe("2026-03");
    expect(parseReportQuery(new URLSearchParams("")).month).toMatch(/^\d{4}-\d{2}$/);
    expect(() => parseReportQuery(new URLSearchParams("month=2026-3"))).toThrow(AttendanceReportError);
    expect(() => parseReportQuery(new URLSearchParams("format=pdf"))).toThrow();
  });
});
