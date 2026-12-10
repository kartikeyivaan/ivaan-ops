import { describe, expect, it } from "vitest";
import { canAccessApprovalsInbox, canApproveAnyWorkflow } from "@/lib/approvals-permissions";
import { ROLES } from "@/lib/rbac";

describe("approvals inbox access", () => {
  it("keeps existing approver roles", () => {
    for (const role of [ROLES.SUPER_ADMIN, ROLES.SALES_MANAGER, ROLES.PROJECTS_MANAGER, ROLES.PURCHASE, ROLES.ACCOUNTS]) {
      expect(canAccessApprovalsInbox([role])).toBe(true);
    }
  });

  it("does not widen other roles", () => {
    for (const role of [ROLES.SALES_EXECUTIVE, ROLES.WAREHOUSE, ROLES.ATTENDANCE_DISPLAY]) {
      expect(canAccessApprovalsInbox([role])).toBe(false);
    }
  });

  it("admits HR, but HR has no other approval workflow", () => {
    expect(canAccessApprovalsInbox([ROLES.HR])).toBe(true);
    expect(canApproveAnyWorkflow([ROLES.HR])).toBe(false);
  });

  it("admits a reporting manager of attendance employees only when flagged", () => {
    expect(canAccessApprovalsInbox([ROLES.SALES_EXECUTIVE], { isAttendanceManager: true })).toBe(true);
    expect(canAccessApprovalsInbox([ROLES.SALES_EXECUTIVE], { isAttendanceManager: false })).toBe(false);
  });
});
