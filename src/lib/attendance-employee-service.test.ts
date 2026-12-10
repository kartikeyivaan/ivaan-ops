/* eslint-disable @typescript-eslint/no-explicit-any -- hand-rolled Prisma mocks */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ writeAuditLogTx: vi.fn(async () => ({})) }));

import { writeAuditLogTx } from "@/lib/audit";
import {
  AttendanceServiceError,
  addUsersAsEmployees,
  createEmployee,
  createEmployeeSchema,
  hhmmToMinutes,
  instantToIstHHmm,
  istInstant,
  istToday,
  linkLogin,
  monthRange,
  updateEmployee,
  validateShift,
} from "@/lib/attendance-employee-service";
import { ROLES } from "@/lib/rbac";

const SA = { id: "sa", roles: [ROLES.SUPER_ADMIN] };
const HR = { id: "hr", roles: [ROLES.HR] };
const U1 = "11111111-1111-4111-8111-111111111111";

function makeDb(overrides: Record<string, unknown> = {}) {
  const db: any = {
    attendanceSettings: { findFirst: vi.fn(async () => null) },
    attendanceMonth: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => ({ id: U1, name: "Real User" })) },
    attendanceEmployee: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => ({ id: "e1", selfPunchFrom: null, ...data })),
      update: vi.fn(async ({ data }: any) => ({ ...baseEmp, ...data })),
    },
    attendanceEmployeeShift: { create: vi.fn(async () => ({})), upsert: vi.fn(async () => ({})) },
    ...overrides,
  };
  db.$transaction = async (fn: any) => fn(db);
  return db;
}

const baseEmp = {
  id: "e1",
  userId: null,
  mode: "MANUAL",
  name: "Ravi",
  employeeCode: "M1",
  mobile: null,
  designation: null,
  reportsToId: null,
  joinDate: new Date("2026-01-01T00:00:00Z"),
  exitDate: null,
  selfPunchFrom: null,
  isActive: true,
  shiftStart: "10:00",
  shiftEnd: "18:30",
  weeklyOffDays: [0],
};

beforeEach(() => vi.clearAllMocks());

describe("date helpers", () => {
  it("converts IST times to UTC instants and back", () => {
    expect(istInstant("2026-12-09", "10:00").toISOString()).toBe("2026-12-09T04:30:00.000Z");
    expect(instantToIstHHmm(new Date("2026-12-09T04:30:00.000Z"))).toBe("10:00");
  });
  it("uses the IST calendar date for today", () => {
    expect(istToday(new Date("2026-12-09T20:00:00Z"))).toBe("2026-12-10");
  });
  it("lists month days", () => {
    expect(monthRange("2026-02").days).toHaveLength(28);
    expect(hhmmToMinutes("18:30")).toBe(1110);
  });
});

describe("validateShift", () => {
  it("accepts a sane shift", () => expect(() => validateShift("10:00", "18:30", [0])).not.toThrow());
  it("rejects bad format, end before start and bad weekdays", () => {
    expect(() => validateShift("9:00", "18:30", [0])).toThrow(AttendanceServiceError);
    expect(() => validateShift("18:30", "10:00", [0])).toThrow(/after/);
    expect(() => validateShift("10:00", "18:30", [7])).toThrow(/Weekly off/);
  });
});

describe("createEmployeeSchema", () => {
  it("requires code and name for MANUAL", () => {
    expect(createEmployeeSchema.safeParse({ mode: "MANUAL", joinDate: "2026-01-01" }).success).toBe(false);
    expect(
      createEmployeeSchema.safeParse({ mode: "MANUAL", name: "A", employeeCode: "X", joinDate: "2026-01-01" }).success,
    ).toBe(true);
  });
  it("dedupes and sorts weekly off, rejects 7", () => {
    const ok = createEmployeeSchema.parse({
      mode: "MANUAL", name: "A", employeeCode: "X", joinDate: "2026-01-01", weeklyOffDays: [6, 0, 6],
    });
    expect(ok.weeklyOffDays).toEqual([0, 6]);
    expect(
      createEmployeeSchema.safeParse({
        mode: "MANUAL", name: "A", employeeCode: "X", joinDate: "2026-01-01", weeklyOffDays: [7],
      }).success,
    ).toBe(false);
  });
});

describe("createEmployee", () => {
  it("lets HR add a manual employee and writes initial shift history + audit", async () => {
    const db = makeDb();
    const input = createEmployeeSchema.parse({
      mode: "MANUAL", name: "Ravi", employeeCode: "M1", joinDate: "2026-01-01",
    });
    const res = await createEmployee(db, input, HR);
    expect(res.mode).toBe("MANUAL");
    expect(res.shiftStart).toBe("10:00");
    expect(db.attendanceEmployeeShift.create).toHaveBeenCalledOnce();
    expect(writeAuditLogTx).toHaveBeenCalledOnce();
  });

  it("rejects a duplicate employee code", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue({ id: "other" });
    const input = createEmployeeSchema.parse({
      mode: "MANUAL", name: "Ravi", employeeCode: "M1", joinDate: "2026-01-01",
    });
    await expect(createEmployee(db, input, HR)).rejects.toMatchObject({ code: "DUPLICATE_CODE" });
  });

  it("only Super Admin can flag a real user for self-punch", async () => {
    const db = makeDb();
    const input = createEmployeeSchema.parse({ mode: "SELF", userId: U1, joinDate: "2026-01-01" });
    await expect(createEmployee(db, input, HR)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const res = await createEmployee(db, input, SA);
    expect(res.userId).toBe(U1);
    expect(res.name).toBe("Real User");
  });
});

describe("addUsersAsEmployees", () => {
  const U2 = "22222222-2222-4222-8222-222222222222";
  const U3 = "33333333-3333-4333-8333-333333333333";
  const user = (id: string, role: string) => ({ id, name: id, roles: [{ role: { name: role } }] });
  const input = { userIds: [U1, U2, U3], joinDate: "2026-12-10" };

  function bulkDb() {
    const db = makeDb();
    db.user.findMany = vi.fn(async () => [
      user(U1, ROLES.ACCOUNTS),
      user(U2, ROLES.WAREHOUSE),
      user(U3, ROLES.ATTENDANCE_DISPLAY),
    ]);
    return db;
  }

  it("is Super Admin only", async () => {
    await expect(addUsersAsEmployees(bulkDb(), input, HR)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("adds eligible users, skipping existing employees and the display login", async () => {
    const db = bulkDb();
    db.attendanceEmployee.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "x" });
    await expect(addUsersAsEmployees(db, input, SA)).resolves.toEqual({ added: 1, skipped: 2 });
    expect(db.attendanceEmployee.create).toHaveBeenCalledOnce();
    expect(db.user.findMany.mock.calls[0][0].where).toMatchObject({ status: "ACTIVE", isDemo: false });
  });
});

describe("updateEmployee", () => {
  const now = new Date("2026-12-09T06:00:00Z");

  it("writes a shift history row and updates current shift when effective today", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue(baseEmp);
    await updateEmployee(db, "e1", { shiftStart: "09:00", shiftEnd: "17:30" }, HR, now);
    const arg = db.attendanceEmployeeShift.upsert.mock.calls[0][0];
    expect(arg.create.shiftStart).toBe("09:00");
    expect(arg.create.effectiveFrom.toISOString()).toBe("2026-12-09T00:00:00.000Z");
    expect(db.attendanceEmployee.update.mock.calls[0][0].data.shiftStart).toBe("09:00");
  });

  it("future-dated shift change only adds history, current shift unchanged", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue(baseEmp);
    await updateEmployee(db, "e1", { weeklyOffDays: [0, 6], shiftEffectiveFrom: "2027-01-01" }, HR, now);
    expect(db.attendanceEmployeeShift.upsert).toHaveBeenCalledOnce();
    expect(db.attendanceEmployee.update).not.toHaveBeenCalled();
  });

  it("rejects backdated shift changes", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue(baseEmp);
    await expect(
      updateEmployee(db, "e1", { shiftStart: "09:00", shiftEffectiveFrom: "2026-12-01" }, HR, now),
    ).rejects.toMatchObject({ code: "SHIFT_BACKDATED" });
  });

  it("rejects a shift change in a finalized month", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue(baseEmp);
    db.attendanceMonth.findUnique.mockResolvedValue({ state: "FINALIZED" });
    await expect(updateEmployee(db, "e1", { shiftStart: "09:00" }, HR, now)).rejects.toMatchObject({
      code: "MONTH_FINALIZED",
    });
  });

  it("turning off keeps the record, sets isActive false and exit date", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue(baseEmp);
    await updateEmployee(db, "e1", { isActive: false, effectiveDate: "2026-12-15" }, HR, now);
    const data = db.attendanceEmployee.update.mock.calls[0][0].data;
    expect(data.isActive).toBe(false);
    expect(data.exitDate.toISOString()).toBe("2026-12-15T00:00:00.000Z");
  });

  it("HR cannot change reporting line or scope of a self-punch employee", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue({ ...baseEmp, userId: U1, mode: "SELF" });
    await expect(updateEmployee(db, "e1", { isActive: false }, HR, now)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(updateEmployee(db, "e1", { isActive: false }, SA, now)).resolves.toBeTruthy();
  });
});

describe("location check exception", () => {
  it("can only be changed by Super Admin", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValue(baseEmp);
    await expect(updateEmployee(db, "e1", { allowEitherCheck: true }, HR)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateEmployee(db, "e1", { allowEitherCheck: true }, SA)).resolves.toMatchObject({
      allowEitherCheck: true,
    });
  });
});

describe("linkLogin", () => {
  it("switches a manual employee to SELF from the effective date", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique
      .mockResolvedValueOnce(baseEmp) // employee
      .mockResolvedValueOnce(null); // user not already employee
    await linkLogin(db, "e1", { userId: U1, effectiveFrom: "2026-12-10" }, HR);
    const data = db.attendanceEmployee.update.mock.calls[0][0].data;
    expect(data.mode).toBe("SELF");
    expect(data.userId).toBe(U1);
    expect(data.selfPunchFrom.toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(writeAuditLogTx).toHaveBeenCalledOnce();
  });

  it("rejects when the user is already an attendance employee", async () => {
    const db = makeDb();
    db.attendanceEmployee.findUnique.mockResolvedValueOnce(baseEmp).mockResolvedValueOnce({ id: "x" });
    await expect(linkLogin(db, "e1", { userId: U1, effectiveFrom: "2026-12-10" }, HR)).rejects.toMatchObject({
      code: "ALREADY_EMPLOYEE",
    });
  });
});
