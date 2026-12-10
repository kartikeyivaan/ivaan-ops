import { describe, expect, it } from "vitest";
import {
  canApproveRequests,
  canEnterManualLogs,
  canFinalizeMonth,
  canManageAttendanceAdmin,
  canShowQrDisplay,
  canToggleQrRequired,
  canViewAllAttendance,
  canViewEmployee,
} from "@/lib/attendance-permissions";
import { ROLES } from "@/lib/rbac";

describe("attendance permissions", () => {
  it("lets HR and Super Admin manage admin, manual logs and the QR switch", () => {
    for (const fn of [canManageAttendanceAdmin, canEnterManualLogs, canToggleQrRequired, canViewAllAttendance]) {
      expect(fn([ROLES.HR])).toBe(true);
      expect(fn([ROLES.SUPER_ADMIN])).toBe(true);
      expect(fn([ROLES.ACCOUNTS])).toBe(false);
      expect(fn([ROLES.ATTENDANCE_DISPLAY])).toBe(false);
    }
  });

  it("restricts month finalize to Super Admin", () => {
    expect(canFinalizeMonth([ROLES.SUPER_ADMIN])).toBe(true);
    expect(canFinalizeMonth([ROLES.HR])).toBe(false);
  });

  it("restricts the QR display to Super Admin and the display login", () => {
    expect(canShowQrDisplay([ROLES.SUPER_ADMIN])).toBe(true);
    expect(canShowQrDisplay([ROLES.ATTENDANCE_DISPLAY])).toBe(true);
    expect(canShowQrDisplay([ROLES.HR])).toBe(false);
    expect(canShowQrDisplay([ROLES.SALES_EXECUTIVE])).toBe(false);
  });

  it("lets the manager, HR or Super Admin approve, never the applicant", () => {
    const base = { applicantUserId: "emp", managerUserId: "mgr" };
    expect(canApproveRequests({ ...base, roles: [ROLES.SALES_EXECUTIVE], userId: "mgr" })).toBe(true);
    expect(canApproveRequests({ ...base, roles: [ROLES.HR], userId: "hr" })).toBe(true);
    expect(canApproveRequests({ ...base, roles: [ROLES.SUPER_ADMIN], userId: "sa" })).toBe(true);
    expect(canApproveRequests({ ...base, roles: [ROLES.SALES_EXECUTIVE], userId: "other" })).toBe(false);
    expect(canApproveRequests({ ...base, roles: [ROLES.SUPER_ADMIN], userId: "emp" })).toBe(false);
    expect(canApproveRequests({ ...base, roles: [ROLES.HR], userId: "emp" })).toBe(false);
    expect(canApproveRequests({ ...base, roles: [ROLES.SALES_EXECUTIVE], userId: "emp" })).toBe(false);
  });

  it("does not let a manager of nobody approve when no manager is set", () => {
    expect(
      canApproveRequests({ roles: [ROLES.SALES_MANAGER], userId: "x", applicantUserId: "emp", managerUserId: null }),
    ).toBe(false);
  });

  it("lets self, manager, HR and Super Admin view an employee", () => {
    const base = { employeeUserId: "emp", managerUserId: "mgr" };
    expect(canViewEmployee({ ...base, roles: [ROLES.WAREHOUSE], userId: "emp" })).toBe(true);
    expect(canViewEmployee({ ...base, roles: [ROLES.WAREHOUSE], userId: "mgr" })).toBe(true);
    expect(canViewEmployee({ ...base, roles: [ROLES.HR], userId: "hr" })).toBe(true);
    expect(canViewEmployee({ ...base, roles: [ROLES.SUPER_ADMIN], userId: "sa" })).toBe(true);
    expect(canViewEmployee({ ...base, roles: [ROLES.WAREHOUSE], userId: "peer" })).toBe(false);
    expect(
      canViewEmployee({ employeeUserId: null, managerUserId: null, roles: [ROLES.WAREHOUSE], userId: "peer" }),
    ).toBe(false);
  });
});
