import { describe, expect, it } from "vitest";
import {
  ALL_ROLES,
  canAccessNav,
  canAttendanceDisplayAccessPath,
  hasRole,
  isAttendanceDisplayOnly,
  isSuperAdmin,
  NAV_ITEMS,
  ROLES,
} from "@/lib/rbac";

describe("rbac", () => {
  it("identifies super admin", () => {
    expect(isSuperAdmin([ROLES.SUPER_ADMIN])).toBe(true);
    expect(isSuperAdmin([ROLES.SALES_EXECUTIVE])).toBe(false);
  });

  it("checks role membership", () => {
    expect(hasRole([ROLES.WAREHOUSE], [ROLES.WAREHOUSE, ROLES.PURCHASE])).toBe(true);
    expect(hasRole([ROLES.ACCOUNTS], [ROLES.WAREHOUSE])).toBe(false);
  });

  it("exposes all configured roles", () => {
    expect(ALL_ROLES).toHaveLength(12);
    expect(ALL_ROLES).toContain(ROLES.PROJECTS_MANAGER);
    expect(ALL_ROLES).toContain(ROLES.PROJECTS_SALES_EXECUTIVE);
    expect(ALL_ROLES).toContain(ROLES.SERVICE_EXECUTIVE);
    expect(ALL_ROLES).toContain(ROLES.DOCUMENTATION_EXECUTIVE);
    expect(ALL_ROLES).toContain(ROLES.HR);
    expect(ALL_ROLES).toContain(ROLES.ATTENDANCE_DISPLAY);
  });

  it("restricts admin navigation to super admin", () => {
    const usersNav = NAV_ITEMS.find((item) => item.href === "/admin/users");
    expect(usersNav).toBeDefined();
    expect(canAccessNav([ROLES.SUPER_ADMIN], usersNav!)).toBe(true);
    expect(canAccessNav([ROLES.SALES_EXECUTIVE], usersNav!)).toBe(false);
  });

  it("allows documentation and sales executives to access QR History", () => {
    const qrHistoryNav = NAV_ITEMS.find((item) => item.href === "/inventory/qr-history");
    expect(qrHistoryNav).toBeDefined();
    expect(canAccessNav([ROLES.DOCUMENTATION_EXECUTIVE], qrHistoryNav!)).toBe(true);
    expect(canAccessNav([ROLES.SALES_EXECUTIVE], qrHistoryNav!)).toBe(true);
  });

  it("allows accounts to open inwarded lots from inventory nav", () => {
    const inwardedLotsNav = NAV_ITEMS.filter((item) => item.href === "/accounts/inwarded-lots");
    expect(inwardedLotsNav).toHaveLength(1);
    expect(inwardedLotsNav[0]?.group).toBe("Inventory");
    expect(canAccessNav([ROLES.ACCOUNTS], inwardedLotsNav[0]!)).toBe(true);
    expect(canAccessNav([ROLES.SUPER_ADMIN], inwardedLotsNav[0]!)).toBe(true);
    expect(canAccessNav([ROLES.DOCUMENTATION_EXECUTIVE], inwardedLotsNav[0]!)).toBe(true);
    expect(canAccessNav([ROLES.WAREHOUSE], inwardedLotsNav[0]!)).toBe(false);
    expect(canAccessNav([ROLES.SALES_EXECUTIVE], inwardedLotsNav[0]!)).toBe(false);
  });

  it("gives the Attendance Display role only the QR display nav", () => {
    const visible = NAV_ITEMS.filter((item) => canAccessNav([ROLES.ATTENDANCE_DISPLAY], item));
    expect(visible.map((item) => item.href)).toEqual(["/attendance/qr-display"]);
  });

  it("scopes attendance nav by role", () => {
    const find = (href: string) => NAV_ITEMS.find((item) => item.href === href)!;
    expect(canAccessNav([ROLES.SALES_EXECUTIVE], find("/attendance"))).toBe(true);
    expect(canAccessNav([ROLES.SALES_EXECUTIVE], find("/attendance/team"))).toBe(true);
    expect(canAccessNav([ROLES.SALES_EXECUTIVE], find("/attendance/manual"))).toBe(false);
    expect(canAccessNav([ROLES.HR], find("/attendance/manual"))).toBe(true);
    expect(canAccessNav([ROLES.HR], find("/attendance/reports"))).toBe(true);
    expect(canAccessNav([ROLES.SALES_MANAGER], find("/attendance/reports"))).toBe(true);
    expect(canAccessNav([ROLES.SALES_MANAGER], find("/attendance/team"))).toBe(true);
    expect(canAccessNav([ROLES.SALES_MANAGER], find("/attendance/manual"))).toBe(false);
    expect(canAccessNav([ROLES.ATTENDANCE_DISPLAY], find("/attendance/reports"))).toBe(false);
    expect(canAccessNav([ROLES.HR], find("/admin/attendance"))).toBe(true);
    expect(canAccessNav([ROLES.SALES_MANAGER], find("/admin/attendance"))).toBe(false);
    expect(canAccessNav([ROLES.SUPER_ADMIN], find("/attendance/qr-display"))).toBe(true);
    expect(canAccessNav([ROLES.HR], find("/attendance/qr-display"))).toBe(false);
  });

  it("restricts the Attendance Display login to the QR page", () => {
    expect(isAttendanceDisplayOnly([ROLES.ATTENDANCE_DISPLAY])).toBe(true);
    expect(isAttendanceDisplayOnly([ROLES.ATTENDANCE_DISPLAY, ROLES.HR])).toBe(false);
    expect(canAttendanceDisplayAccessPath("/attendance/qr-display")).toBe(true);
    expect(canAttendanceDisplayAccessPath("/api/attendance/qr")).toBe(true);
    expect(canAttendanceDisplayAccessPath("/dashboard")).toBe(false);
    expect(canAttendanceDisplayAccessPath("/attendance")).toBe(false);
    expect(canAttendanceDisplayAccessPath("/api/attendance/punch")).toBe(false);
  });
});

describe("Approvals nav item", () => {
  it("includes HR so HR can open the attendance approvals inbox", () => {
    const item = NAV_ITEMS.find((n) => n.href === "/approvals");
    expect(item?.roles).toContain(ROLES.HR);
    expect(item?.roles).not.toContain(ROLES.ATTENDANCE_DISPLAY);
  });
});
