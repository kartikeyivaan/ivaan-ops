import { describe, expect, it, vi } from "vitest";

const listAtt = vi.fn();
vi.mock("@/lib/attendance-approvals", () => ({
  listPendingAttendanceApprovals: (...args: unknown[]) => listAtt(...args),
}));

import { approvalTypeLabel, listPendingApprovals } from "@/lib/approvals-service";
import { ROLES } from "@/lib/rbac";

const item = {
  id: "c1",
  type: "ATTENDANCE_CORRECTION" as const,
  moduleId: "attendance",
  documentNo: "Correction 2026-12-01",
  subjectName: "Asha",
  reason: "Forgot",
  requestedByName: "Asha",
  requestedAt: "2026-12-02T00:00:00.000Z",
  href: "/attendance/team",
  canReject: true as const,
};

describe("attendance items in the approvals inbox", () => {
  it("labels the new types", () => {
    expect(approvalTypeLabel("ATTENDANCE_CORRECTION")).toBe("Attendance correction");
    expect(approvalTypeLabel("ATTENDANCE_LEAVE")).toBe("Leave request");
  });

  it("HR sees only attendance items (no workflow queries run)", async () => {
    listAtt.mockResolvedValueOnce([item]);
    const prisma = {} as never;
    const res = await listPendingApprovals(prisma, ["co1"], [ROLES.HR], "hr1");
    expect(res).toEqual([{ ...item, companyId: undefined }].map(({ companyId: _c, ...r }) => r));
    expect(listAtt).toHaveBeenCalledWith(prisma, "hr1", [ROLES.HR]);
  });

  it("does not query attendance without a user id", async () => {
    listAtt.mockClear();
    await listPendingApprovals({} as never, [], [ROLES.HR]);
    expect(listAtt).not.toHaveBeenCalled();
  });
});
