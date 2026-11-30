import { describe, expect, it } from "vitest";
import {
  canApproveSimpleProjectDelete,
  canCancelSimpleProjectDispatch,
  canConfirmSimpleProjectDispatch,
  canCreateMinimalProject,
  canDecideSimpleProjectDispatchCancel,
  canManageSimpleProjectStatus,
  canPrepareSimpleProjectDispatch,
} from "@/lib/project-permissions";
import { ROLES } from "@/lib/rbac";

describe("Project Dispatch channel RBAC (PRD v0.3)", () => {
  it("gives Documentation Executive prepare, confirm, cancel-request and status access", () => {
    const roles = [ROLES.DOCUMENTATION_EXECUTIVE];
    expect(canPrepareSimpleProjectDispatch(roles)).toBe(true);
    expect(canCreateMinimalProject(roles)).toBe(true);
    expect(canConfirmSimpleProjectDispatch(roles)).toBe(true);
    expect(canCancelSimpleProjectDispatch(roles)).toBe(true);
    expect(canManageSimpleProjectStatus(roles)).toBe(true);
  });

  it("removes Warehouse from the channel", () => {
    const roles = [ROLES.WAREHOUSE];
    expect(canPrepareSimpleProjectDispatch(roles)).toBe(false);
    expect(canConfirmSimpleProjectDispatch(roles)).toBe(false);
    expect(canCancelSimpleProjectDispatch(roles)).toBe(false);
  });

  it("lets projects manager prepare, confirm, and request cancel, but not decide it", () => {
    const roles = [ROLES.PROJECTS_MANAGER];
    expect(canPrepareSimpleProjectDispatch(roles)).toBe(true);
    expect(canConfirmSimpleProjectDispatch(roles)).toBe(true);
    expect(canCancelSimpleProjectDispatch(roles)).toBe(true);
    expect(canDecideSimpleProjectDispatchCancel(roles)).toBe(false);
    expect(canApproveSimpleProjectDelete(roles)).toBe(false);
  });

  it("gives Super Admin decide-cancel and Dropped-delete approval", () => {
    const roles = [ROLES.SUPER_ADMIN];
    expect(canPrepareSimpleProjectDispatch(roles)).toBe(true);
    expect(canDecideSimpleProjectDispatchCancel(roles)).toBe(true);
    expect(canApproveSimpleProjectDelete(roles)).toBe(true);
  });
});
